package webdav

import (
	"bytes"
	"context"
	"fmt"
	"html/template"
	"io"
	"net"
	"net/http"
	"net/url"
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
	verifier CredentialsVerifier
	fs       *multiMountFS
	dav      *xwebdav.Handler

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

// --- Browser HTML directory index ---

type htmlCrumb struct {
	Label string
	Href  string
}

type htmlEntry struct {
	Name    string
	Href    string
	IsDir   bool
	Size    string
	ModTime string
}

type htmlDirPage struct {
	DisplayPath string
	ParentHref  string
	Crumbs      []htmlCrumb
	Entries     []htmlEntry
}

var dirIndexTemplate = template.Must(template.New("webdav-dir").Parse(`<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Seamark WebDAV — {{.DisplayPath}}</title>
<style>
:root {
  color-scheme: light dark;
  --bg: #f6f7f9;
  --card: #ffffff;
  --border: #e2e5ea;
  --text: #1c2026;
  --muted: #5f6977;
  --accent: #0067c0;
  --row-hover: #f0f3f7;
  --badge-bg: #eef2f7;
}
@media (prefers-color-scheme: dark) {
  :root {
    --bg: #181a1f;
    --card: #22252c;
    --border: #323741;
    --text: #eef1f5;
    --muted: #9aa4b2;
    --accent: #60cdff;
    --row-hover: #2a2e37;
    --badge-bg: #2c313c;
  }
}
* { box-sizing: border-box; }
body {
  margin: 0;
  padding: 24px 16px;
  font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, "Helvetica Neue", Arial, sans-serif;
  background: var(--bg);
  color: var(--text);
  line-height: 1.5;
}
.container { max-width: 980px; margin: 0 auto; }
header {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  margin-bottom: 16px;
}
h1 { margin: 0; font-size: 18px; font-weight: 600; }
.badge {
  display: inline-flex;
  align-items: center;
  padding: 2px 10px;
  border-radius: 999px;
  font-size: 12px;
  background: var(--badge-bg);
  color: var(--muted);
  border: 1px solid var(--border);
}
.crumbs {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  margin-bottom: 14px;
  font-size: 13px;
  color: var(--muted);
}
.crumbs a { color: var(--accent); text-decoration: none; }
.crumbs a:hover { text-decoration: underline; }
.card {
  background: var(--card);
  border: 1px solid var(--border);
  border-radius: 8px;
  overflow: hidden;
}
table { width: 100%; border-collapse: collapse; font-size: 14px; }
th, td { padding: 10px 14px; text-align: left; border-bottom: 1px solid var(--border); }
th { font-size: 12px; font-weight: 600; color: var(--muted); }
tr:last-child td { border-bottom: none; }
tbody tr:hover { background: var(--row-hover); }
td.num, th.num { text-align: right; white-space: nowrap; font-variant-numeric: tabular-nums; }
td.time, th.time { white-space: nowrap; color: var(--muted); font-size: 13px; }
a.entry { color: var(--text); text-decoration: none; font-weight: 500; word-break: break-all; }
a.entry:hover { color: var(--accent); text-decoration: underline; }
.empty { padding: 32px 16px; text-align: center; color: var(--muted); font-size: 14px; }
</style>
</head>
<body>
<div class="container">
  <header>
    <h1>Seamark WebDAV</h1>
    <span class="badge">Read-only</span>
  </header>
  <nav class="crumbs" aria-label="Breadcrumb">
    {{range $i, $c := .Crumbs}}{{if $i}}<span>/</span>{{end}}<a href="{{$c.Href}}">{{$c.Label}}</a>{{end}}
  </nav>
  <div class="card">
    <table>
      <thead>
        <tr>
          <th>Name</th>
          <th class="num">Size</th>
          <th class="time">Modified (UTC)</th>
        </tr>
      </thead>
      <tbody>
        {{if .ParentHref}}
        <tr>
          <td><a class="entry" href="{{.ParentHref}}">..</a></td>
          <td class="num">—</td>
          <td class="time">—</td>
        </tr>
        {{end}}
        {{range .Entries}}
        <tr>
          <td><a class="entry" href="{{.Href}}">{{.Name}}{{if .IsDir}}/{{end}}</a></td>
          <td class="num">{{.Size}}</td>
          <td class="time">{{.ModTime}}</td>
        </tr>
        {{end}}
      </tbody>
    </table>
    {{if and (not .Entries) (not .ParentHref)}}
    <div class="empty">No mounted directories are currently enabled.</div>
    {{else if not .Entries}}
    <div class="empty">This directory is empty.</div>
    {{end}}
  </div>
</div>
</body>
</html>
`))

func (h *Handler) serveDirHTML(w http.ResponseWriter, r *http.Request, relPath string) {
	f, err := h.fs.OpenFile(r.Context(), relPath, os.O_RDONLY, 0)
	if err != nil {
		if os.IsNotExist(err) {
			http.NotFound(w, r)
			return
		}
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}
	defer f.Close()

	w.Header().Set("Content-Type", "text/html; charset=utf-8")
	w.Header().Set("X-Content-Type-Options", "nosniff")
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Content-Security-Policy", "default-src 'none'; style-src 'unsafe-inline'")
	if r.Method == http.MethodHead {
		w.WriteHeader(http.StatusOK)
		return
	}

	rawEntries, err := f.Readdir(-1)
	if err != nil && err != io.EOF {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}

	sort.Slice(rawEntries, func(i, j int) bool {
		if rawEntries[i].IsDir() != rawEntries[j].IsDir() {
			return rawEntries[i].IsDir()
		}
		return strings.ToLower(rawEntries[i].Name()) < strings.ToLower(rawEntries[j].Name())
	})

	entries := make([]htmlEntry, 0, len(rawEntries))
	for _, info := range rawEntries {
		name := info.Name()
		href := url.PathEscape(name)
		size := formatBytes(info.Size())
		if info.IsDir() {
			href += "/"
			size = "—"
		}
		modTime := "—"
		if !info.ModTime().IsZero() {
			modTime = info.ModTime().UTC().Format("2006-01-02 15:04:05 UTC")
		}
		entries = append(entries, htmlEntry{
			Name:    name,
			Href:    href,
			IsDir:   info.IsDir(),
			Size:    size,
			ModTime: modTime,
		})
	}

	displayPath := Prefix + "/"
	if relPath != "/" {
		displayPath = Prefix + relPath + "/"
	}

	crumbs := []htmlCrumb{{Label: "webdav", Href: Prefix + "/"}}
	parentHref := ""
	if relPath != "/" {
		segments := strings.Split(strings.Trim(relPath, "/"), "/")
		built := Prefix
		for i, seg := range segments {
			if i == len(segments)-1 {
				parentHref = built + "/"
			}
			built += "/" + url.PathEscape(seg)
			crumbs = append(crumbs, htmlCrumb{Label: seg, Href: built + "/"})
		}
	}

	var buf bytes.Buffer
	if err := dirIndexTemplate.Execute(&buf, htmlDirPage{
		DisplayPath: displayPath,
		ParentHref:  parentHref,
		Crumbs:      crumbs,
		Entries:     entries,
	}); err != nil {
		http.Error(w, "Internal Server Error", http.StatusInternalServerError)
		return
	}
	w.WriteHeader(http.StatusOK)
	_, _ = w.Write(buf.Bytes())
}

func formatBytes(size int64) string {
	if size < 0 {
		return "0 B"
	}
	units := []string{"B", "KiB", "MiB", "GiB", "TiB"}
	val := float64(size)
	idx := 0
	for val >= 1024 && idx < len(units)-1 {
		val /= 1024
		idx++
	}
	if idx == 0 {
		return fmt.Sprintf("%d B", size)
	}
	return fmt.Sprintf("%.1f %s", val, units[idx])
}
