package backups

import (
	"context"
	"io"
	"os"
	"path"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"golang.org/x/net/webdav"
)

const (
	WebDAVLatestDirName        = "latest"
	WebDAVLatestSystemFilename = "system.panel-backup"
	WebDAVLatestAppSuffix      = ".app-backup"
)

// NewReadOnlyFS returns a strictly read-only webdav.FileSystem over
// <dataRoot>/backups/. It hides dotfiles and .tmp files and exposes a virtual
// latest directory:
//   - /latest/system.panel-backup -> newest .panel-backup in system/
//   - /latest/<app>.app-backup -> newest .app-backup in apps/<app>/
func NewReadOnlyFS(dataRoot string) webdav.FileSystem {
	return readOnlyBackupFS{root: BackupsRootDir(dataRoot)}
}

// readOnlyBackupFS wraps webdav.Dir to enforce read-only access, hide dot/temp
// files, and expose the virtual latest directory.
type readOnlyBackupFS struct {
	root string
}

func cleanWebDAVPath(name string) string {
	return path.Clean("/" + strings.ReplaceAll(name, "\\", "/"))
}

func (fs readOnlyBackupFS) hiddenPath(name string) bool {
	clean := cleanWebDAVPath(name)
	for _, seg := range strings.Split(strings.Trim(clean, "/"), "/") {
		if strings.HasPrefix(seg, ".") || strings.HasSuffix(seg, ".tmp") {
			return true
		}
	}
	return false
}

// latestArchive is one virtual entry in the latest directory: a stable name
// resolving to the newest real archive of the system or an application.
type latestArchive struct {
	name     string
	realPath string
	info     os.FileInfo
}

// collectLatestArchives lists the newest system archive plus the newest
// archive of every application folder that currently holds one.
func collectLatestArchives(root string) []latestArchive {
	archives := make([]latestArchive, 0, 8)
	if name, info, found := findNewestArchiveInDir(filepath.Join(root, "system"), ".panel-backup"); found {
		archives = append(archives, latestArchive{
			name:     WebDAVLatestSystemFilename,
			realPath: path.Join("/system", name),
			info:     info,
		})
	}
	entries, err := os.ReadDir(filepath.Join(root, "apps"))
	if err != nil {
		return archives
	}
	for _, entry := range entries {
		if !entry.IsDir() {
			continue
		}
		appFolder := entry.Name()
		if strings.HasPrefix(appFolder, ".") || strings.HasSuffix(appFolder, ".tmp") {
			continue
		}
		name, info, found := findNewestArchiveInDir(filepath.Join(root, "apps", appFolder), ".app-backup")
		if !found {
			continue
		}
		archives = append(archives, latestArchive{
			name:     appFolder + WebDAVLatestAppSuffix,
			realPath: path.Join("/apps", appFolder, name),
			info:     info,
		})
	}
	sort.Slice(archives, func(i, j int) bool { return archives[i].name < archives[j].name })
	return archives
}

func latestDirModTime(root string, archives []latestArchive) time.Time {
	var newest time.Time
	for _, archive := range archives {
		if archive.info.ModTime().After(newest) {
			newest = archive.info.ModTime()
		}
	}
	if !newest.IsZero() {
		return newest
	}
	if info, err := os.Stat(root); err == nil {
		return info.ModTime()
	}
	return time.Now().UTC()
}

func findNewestArchiveInDir(realDir, ext string) (string, os.FileInfo, bool) {
	entries, err := os.ReadDir(realDir)
	if err != nil {
		return "", nil, false
	}
	var newestName string
	var newestInfo os.FileInfo
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		n := entry.Name()
		if strings.HasPrefix(n, ".") || strings.HasSuffix(n, ".tmp") {
			continue
		}
		if ext != "" && !strings.HasSuffix(n, ext) {
			continue
		}
		info, err := entry.Info()
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		if newestInfo == nil ||
			info.ModTime().After(newestInfo.ModTime()) ||
			(info.ModTime().Equal(newestInfo.ModTime()) && n > newestName) {
			newestName = n
			newestInfo = info
		}
	}
	return newestName, newestInfo, newestInfo != nil
}

// resolveLatestFile maps /latest/<stable name> to the underlying archive.
// matched reports whether the path belongs to the virtual latest directory.
func (fs readOnlyBackupFS) resolveLatestFile(clean string) (realPath, virtualName string, matched bool, err error) {
	if path.Dir(clean) != "/"+WebDAVLatestDirName {
		return "", "", false, nil
	}
	base := path.Base(clean)
	for _, archive := range collectLatestArchives(fs.root) {
		if archive.name == base {
			return archive.realPath, archive.name, true, nil
		}
	}
	return "", "", true, os.ErrNotExist
}

func (fs readOnlyBackupFS) Mkdir(ctx context.Context, name string, perm os.FileMode) error {
	return os.ErrPermission
}

func (fs readOnlyBackupFS) RemoveAll(ctx context.Context, name string) error {
	return os.ErrPermission
}

func (fs readOnlyBackupFS) Rename(ctx context.Context, oldName, newName string) error {
	return os.ErrPermission
}

func (fs readOnlyBackupFS) Stat(ctx context.Context, name string) (os.FileInfo, error) {
	if fs.hiddenPath(name) {
		return nil, os.ErrNotExist
	}
	clean := cleanWebDAVPath(name)
	if clean == "/"+WebDAVLatestDirName {
		archives := collectLatestArchives(fs.root)
		return readOnlyDirInfo{name: WebDAVLatestDirName, modTime: latestDirModTime(fs.root, archives)}, nil
	}
	if realPath, virtualName, matched, err := fs.resolveLatestFile(clean); matched {
		if err != nil {
			return nil, err
		}
		info, statErr := webdav.Dir(fs.root).Stat(ctx, realPath)
		if statErr != nil {
			return nil, statErr
		}
		return renamedFileInfo{FileInfo: info, name: virtualName}, nil
	}
	return webdav.Dir(fs.root).Stat(ctx, name)
}

func (fs readOnlyBackupFS) OpenFile(ctx context.Context, name string, flag int, perm os.FileMode) (webdav.File, error) {
	if flag&(os.O_WRONLY|os.O_RDWR|os.O_CREATE|os.O_TRUNC|os.O_APPEND) != 0 {
		return nil, os.ErrPermission
	}
	if fs.hiddenPath(name) {
		return nil, os.ErrNotExist
	}
	clean := cleanWebDAVPath(name)
	if clean == "/"+WebDAVLatestDirName {
		return newLatestDirFile(fs.root), nil
	}
	if realPath, virtualName, matched, err := fs.resolveLatestFile(clean); matched {
		if err != nil {
			return nil, err
		}
		f, openErr := webdav.Dir(fs.root).OpenFile(ctx, realPath, os.O_RDONLY, 0)
		if openErr != nil {
			return nil, openErr
		}
		return renamedWebDAVFile{File: f, aliasName: virtualName}, nil
	}
	f, err := webdav.Dir(fs.root).OpenFile(ctx, name, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	return &readOnlyWebDAVFile{
		File:     f,
		cleanDir: clean,
		realDir:  filepath.Join(fs.root, filepath.FromSlash(strings.TrimPrefix(clean, "/"))),
	}, nil
}

type readOnlyDirInfo struct {
	name    string
	modTime time.Time
}

func (d readOnlyDirInfo) Name() string       { return d.name }
func (d readOnlyDirInfo) Size() int64        { return 0 }
func (d readOnlyDirInfo) Mode() os.FileMode  { return os.ModeDir | 0o555 }
func (d readOnlyDirInfo) ModTime() time.Time { return d.modTime }
func (d readOnlyDirInfo) IsDir() bool        { return true }
func (d readOnlyDirInfo) Sys() any           { return nil }

type renamedFileInfo struct {
	os.FileInfo
	name string
}

func (r renamedFileInfo) Name() string { return r.name }

type renamedWebDAVFile struct {
	webdav.File
	aliasName string
}

func (f renamedWebDAVFile) Write(p []byte) (int, error) { return 0, os.ErrPermission }

func (f renamedWebDAVFile) Stat() (os.FileInfo, error) {
	info, err := f.File.Stat()
	if err != nil {
		return nil, err
	}
	return renamedFileInfo{FileInfo: info, name: f.aliasName}, nil
}

type latestDirFile struct {
	entries []os.FileInfo
	offset  int
	modTime time.Time
}

func newLatestDirFile(root string) *latestDirFile {
	archives := collectLatestArchives(root)
	entries := make([]os.FileInfo, 0, len(archives))
	for _, archive := range archives {
		entries = append(entries, renamedFileInfo{FileInfo: archive.info, name: archive.name})
	}
	return &latestDirFile{entries: entries, modTime: latestDirModTime(root, archives)}
}

func (f *latestDirFile) Close() error                   { return nil }
func (f *latestDirFile) Read([]byte) (int, error)       { return 0, io.EOF }
func (f *latestDirFile) Write([]byte) (int, error)      { return 0, os.ErrPermission }
func (f *latestDirFile) Seek(int64, int) (int64, error) { return 0, nil }

func (f *latestDirFile) Stat() (os.FileInfo, error) {
	return readOnlyDirInfo{name: WebDAVLatestDirName, modTime: f.modTime}, nil
}

func (f *latestDirFile) Readdir(count int) ([]os.FileInfo, error) {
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

type readOnlyWebDAVFile struct {
	webdav.File
	cleanDir       string
	realDir        string
	latestInjected bool
}

func (f *readOnlyWebDAVFile) Write(p []byte) (int, error) {
	return 0, os.ErrPermission
}

func (f *readOnlyWebDAVFile) Readdir(count int) ([]os.FileInfo, error) {
	entries, err := f.File.Readdir(count)
	if err != nil {
		return nil, err
	}
	filtered := make([]os.FileInfo, 0, len(entries)+1)
	hasLatest := false
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".tmp") {
			continue
		}
		if name == WebDAVLatestDirName {
			hasLatest = true
		}
		filtered = append(filtered, entry)
	}
	if f.cleanDir == "/" && !hasLatest && !f.latestInjected {
		archives := collectLatestArchives(f.realDir)
		filtered = append(filtered, readOnlyDirInfo{
			name:    WebDAVLatestDirName,
			modTime: latestDirModTime(f.realDir, archives),
		})
		f.latestInjected = true
	}
	return filtered, nil
}
