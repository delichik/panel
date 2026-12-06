package webdav

import (
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"path"
	"sort"
	"strings"
	"sync"
	"time"

	xwebdav "golang.org/x/net/webdav"
)

const (
	Prefix              = "/webdav"
	maxAuthFailures     = 10
	authLockoutDuration = 15 * time.Minute
)

// CredentialsVerifier controls whether the WebDAV service is enabled and
// verifies HTTP Basic Auth credentials.
type CredentialsVerifier interface {
	WebDAVEnabled() bool
	VerifyWebDAVCredentials(username, password string) bool
}

// Mount describes a single read-only mount source exposed under /webdav/<Name>/.
type Mount struct {
	Name       string
	FileSystem xwebdav.FileSystem
	EnsureRoot func()
	Enabled    func() bool
}

type failureWindow struct {
	failures int
	lockedTo time.Time
}

// Handler exposes one or more read-only mount sources under /webdav/ over
// strictly read-only WebDAV (OPTIONS, PROPFIND, GET, HEAD) protected by HTTP
// Basic Auth and per-IP failure throttling.
//
// In addition to standard WebDAV protocol clients (TrueNAS SCALE Cloud Sync,
// rclone, Finder, etc.), GET requests on directories render a self-contained
// HTML index page so administrators can browse and download directly from the
// browser.
type Handler struct {
	verifier      CredentialsVerifier
	styleProvider PageStyleProvider
	fs            *multiMountFS
	dav           *xwebdav.Handler

	mu       sync.Mutex
	failures map[string]*failureWindow
}

func NewHandler(verifier CredentialsVerifier, mounts ...Mount) *Handler {
	mfs := newMultiMountFS(mounts...)
	h := &Handler{
		verifier: verifier,
		fs:       mfs,
		failures: make(map[string]*failureWindow),
	}
	h.dav = &xwebdav.Handler{
		Prefix:     Prefix,
		FileSystem: mfs,
		LockSystem: xwebdav.NewMemLS(),
	}
	return h
}

// SetStyleProvider connects Panel's appearance settings and language to the
// browser HTML directory index page.
func (h *Handler) SetStyleProvider(provider PageStyleProvider) {
	if h == nil {
		return
	}
	h.styleProvider = provider
}

// RegisterMount adds or replaces a named mount source on the handler.
func (h *Handler) RegisterMount(mount Mount) {
	if h == nil || h.fs == nil {
		return
	}
	h.fs.register(mount)
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	if h == nil || h.verifier == nil || !h.verifier.WebDAVEnabled() {
		http.NotFound(w, r)
		return
	}

	// Strictly read-only: reject all mutating WebDAV/HTTP methods.
	switch r.Method {
	case http.MethodOptions, "PROPFIND", http.MethodGet, http.MethodHead:
	default:
		w.Header().Set("Allow", "OPTIONS, PROPFIND, GET, HEAD")
		http.Error(w, "Method Not Allowed", http.StatusMethodNotAllowed)
		return
	}

	ip := clientIP(r)
	if h.isLocked(ip) {
		w.Header().Set("Retry-After", "900")
		http.Error(w, "Too Many Requests", http.StatusTooManyRequests)
		return
	}

	username, password, ok := r.BasicAuth()
	if !ok || !h.verifier.VerifyWebDAVCredentials(username, password) {
		h.recordFailure(ip)
		w.Header().Set("WWW-Authenticate", `Basic realm="Seamark WebDAV"`)
		http.Error(w, "Unauthorized", http.StatusUnauthorized)
		return
	}
	h.clearFailures(ip)

	relPath := stripPrefixPath(r.URL.Path)

	// Browser direct access: GET/HEAD on a directory serves a readable HTML
	// index page (redirecting bare directory paths to a trailing slash so
	// relative links resolve cleanly). Files and WebDAV protocol methods
	// (PROPFIND/OPTIONS) go straight through golang.org/x/net/webdav.
	if r.Method == http.MethodGet || r.Method == http.MethodHead {
		if info, err := h.fs.Stat(r.Context(), relPath); err == nil && info.IsDir() {
			if !strings.HasSuffix(r.URL.Path, "/") {
				http.Redirect(w, r, r.URL.Path+"/", http.StatusMovedPermanently)
				return
			}
			h.serveDirHTML(w, r, relPath)
			return
		}
	}

	// Normalize /webdav -> /webdav/ for PROPFIND/OPTIONS compatibility.
	if r.URL.Path == Prefix {
		r = r.Clone(r.Context())
		r.URL.Path = Prefix + "/"
	}

	h.dav.ServeHTTP(w, r)
}

func stripPrefixPath(urlPath string) string {
	trimmed := strings.TrimPrefix(urlPath, Prefix)
	if trimmed == "" {
		return "/"
	}
	if !strings.HasPrefix(trimmed, "/") {
		trimmed = "/" + trimmed
	}
	return path.Clean(trimmed)
}

func (h *Handler) isLocked(ip string) bool {
	h.mu.Lock()
	defer h.mu.Unlock()
	w, ok := h.failures[ip]
	if !ok {
		return false
	}
	now := time.Now()
	if !w.lockedTo.IsZero() && now.Before(w.lockedTo) {
		return true
	}
	if !w.lockedTo.IsZero() && !now.Before(w.lockedTo) {
		delete(h.failures, ip)
	}
	return false
}

func (h *Handler) recordFailure(ip string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	w, ok := h.failures[ip]
	if !ok {
		w = &failureWindow{}
		h.failures[ip] = w
	}
	w.failures++
	if w.failures >= maxAuthFailures {
		w.lockedTo = time.Now().Add(authLockoutDuration)
	}
}

func (h *Handler) clearFailures(ip string) {
	h.mu.Lock()
	defer h.mu.Unlock()
	delete(h.failures, ip)
}

func clientIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(strings.TrimSpace(r.RemoteAddr))
	if err == nil && host != "" {
		return host
	}
	return strings.TrimSpace(r.RemoteAddr)
}

// --- Multi-mount read-only WebDAV FileSystem ---

type multiMountFS struct {
	mu     sync.RWMutex
	mounts map[string]Mount
}

func newMultiMountFS(mounts ...Mount) *multiMountFS {
	mfs := &multiMountFS{mounts: make(map[string]Mount, len(mounts))}
	for _, m := range mounts {
		mfs.register(m)
	}
	return mfs
}

func (fs *multiMountFS) register(mount Mount) {
	name := strings.TrimSpace(mount.Name)
	if name == "" || strings.ContainsAny(name, `/\`) || name == "." || name == ".." || mount.FileSystem == nil {
		return
	}
	mount.Name = name
	fs.mu.Lock()
	fs.mounts[name] = mount
	fs.mu.Unlock()
}

func (fs *multiMountFS) enabledMounts() []Mount {
	fs.mu.RLock()
	out := make([]Mount, 0, len(fs.mounts))
	for _, m := range fs.mounts {
		if m.Enabled == nil || m.Enabled() {
			out = append(out, m)
		}
	}
	fs.mu.RUnlock()
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out
}

func (fs *multiMountFS) resolve(name string) (mount Mount, subPath string, isRoot bool, ok bool) {
	clean := path.Clean("/" + strings.ReplaceAll(name, "\\", "/"))
	if clean == "/" {
		return Mount{}, "/", true, true
	}
	trimmed := strings.TrimPrefix(clean, "/")
	mountName, rest, hasRest := strings.Cut(trimmed, "/")
	fs.mu.RLock()
	m, exists := fs.mounts[mountName]
	fs.mu.RUnlock()
	if !exists || (m.Enabled != nil && !m.Enabled()) {
		return Mount{}, "", false, false
	}
	if !hasRest || rest == "" {
		return m, "/", false, true
	}
	return m, "/" + rest, false, true
}

func (fs *multiMountFS) Mkdir(ctx context.Context, name string, perm os.FileMode) error {
	return os.ErrPermission
}

func (fs *multiMountFS) RemoveAll(ctx context.Context, name string) error {
	return os.ErrPermission
}

func (fs *multiMountFS) Rename(ctx context.Context, oldName, newName string) error {
	return os.ErrPermission
}

func (fs *multiMountFS) Stat(ctx context.Context, name string) (os.FileInfo, error) {
	mount, subPath, isRoot, ok := fs.resolve(name)
	if !ok {
		return nil, os.ErrNotExist
	}
	if isRoot {
		return virtualDirInfo{name: "", modTime: time.Now().UTC()}, nil
	}
	if mount.EnsureRoot != nil {
		mount.EnsureRoot()
	}
	info, err := mount.FileSystem.Stat(ctx, subPath)
	if err != nil {
		return nil, err
	}
	if subPath == "/" {
		return namedFileInfo{FileInfo: info, name: mount.Name}, nil
	}
	return info, nil
}

func (fs *multiMountFS) OpenFile(ctx context.Context, name string, flag int, perm os.FileMode) (xwebdav.File, error) {
	if flag&(os.O_WRONLY|os.O_RDWR|os.O_CREATE|os.O_TRUNC|os.O_APPEND) != 0 {
		return nil, os.ErrPermission
	}
	mount, subPath, isRoot, ok := fs.resolve(name)
	if !ok {
		return nil, os.ErrNotExist
	}
	if isRoot {
		mounts := fs.enabledMounts()
		entries := make([]os.FileInfo, 0, len(mounts))
		for _, m := range mounts {
			if m.EnsureRoot != nil {
				m.EnsureRoot()
			}
			var info os.FileInfo
			if st, err := m.FileSystem.Stat(ctx, "/"); err == nil {
				info = namedFileInfo{FileInfo: st, name: m.Name}
			} else {
				info = virtualDirInfo{name: m.Name, modTime: time.Now().UTC()}
			}
			entries = append(entries, info)
		}
		return &virtualRootFile{entries: entries, modTime: time.Now().UTC()}, nil
	}
	if mount.EnsureRoot != nil {
		mount.EnsureRoot()
	}
	f, err := mount.FileSystem.OpenFile(ctx, subPath, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	return readOnlyMountFile{File: f, overrideName: subPath == "/", mountName: mount.Name}, nil
}

type virtualDirInfo struct {
	name    string
	modTime time.Time
}

func (d virtualDirInfo) Name() string       { return d.name }
func (d virtualDirInfo) Size() int64        { return 0 }
func (d virtualDirInfo) Mode() os.FileMode  { return os.ModeDir | 0o555 }
func (d virtualDirInfo) ModTime() time.Time { return d.modTime }
func (d virtualDirInfo) IsDir() bool        { return true }
func (d virtualDirInfo) Sys() any           { return nil }

type namedFileInfo struct {
	os.FileInfo
	name string
}

func (n namedFileInfo) Name() string { return n.name }

type virtualRootFile struct {
	entries []os.FileInfo
	offset  int
	modTime time.Time
}

func (f *virtualRootFile) Close() error                       { return nil }
func (f *virtualRootFile) Read([]byte) (int, error)           { return 0, io.EOF }
func (f *virtualRootFile) Write([]byte) (int, error)          { return 0, os.ErrPermission }
func (f *virtualRootFile) Seek(int64, int) (int64, error)     { return 0, nil }
func (f *virtualRootFile) Stat() (os.FileInfo, error)         { return virtualDirInfo{name: "", modTime: f.modTime}, nil }
func (f *virtualRootFile) Readdir(count int) ([]os.FileInfo, error) {
	if count <= 0 {
		out := make([]os.FileInfo, len(f.entries))
		copy(out, f.entries)
		f.offset = len(f.entries)
		return out, nil
	}
	if f.offset >= len(f.entries) {
		return nil, io.EOF
	}
	end := f.offset + count
	if end > len(f.entries) {
		end = len(f.entries)
	}
	out := make([]os.FileInfo, end-f.offset)
	copy(out, f.entries[f.offset:end])
	f.offset = end
	return out, nil
}

type readOnlyMountFile struct {
	xwebdav.File
	overrideName bool
	mountName    string
}

func (f readOnlyMountFile) Write([]byte) (int, error) { return 0, os.ErrPermission }

func (f readOnlyMountFile) Stat() (os.FileInfo, error) {
	info, err := f.File.Stat()
	if err != nil {
		return nil, err
	}
	if f.overrideName {
		return namedFileInfo{FileInfo: info, name: f.mountName}, nil
	}
	return info, nil
}

