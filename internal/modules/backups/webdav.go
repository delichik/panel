package backups

import (
	"context"
	"os"
	"path"
	"path/filepath"
	"strings"

	"golang.org/x/net/webdav"
)

const (
	WebDAVLatestSystemFilename = "latest.panel-backup"
	WebDAVLatestAppFilename    = "latest.app-backup"
)

// NewReadOnlyFS returns a strictly read-only webdav.FileSystem over
// <dataRoot>/backups/. It hides dotfiles and .tmp files and exposes virtual
// latest aliases:
//   - /system/latest.panel-backup -> newest .panel-backup in system/
//   - /apps/<app>/latest.app-backup -> newest .app-backup in apps/<app>/
func NewReadOnlyFS(dataRoot string) webdav.FileSystem {
	return readOnlyBackupFS{root: BackupsRootDir(dataRoot)}
}

// readOnlyBackupFS wraps webdav.Dir to enforce read-only access, hide dot/temp
// files, and expose virtual latest aliases.
type readOnlyBackupFS struct {
	root string
}

func (fs readOnlyBackupFS) hiddenPath(name string) bool {
	clean := path.Clean("/" + strings.ReplaceAll(name, "\\", "/"))
	for _, seg := range strings.Split(strings.Trim(clean, "/"), "/") {
		if strings.HasPrefix(seg, ".") || strings.HasSuffix(seg, ".tmp") {
			return true
		}
	}
	return false
}

// latestAliasForDir checks whether cleanDir (e.g. "/system" or "/apps/wiki-123")
// supports a virtual latest alias and returns the alias filename and matching suffix.
func latestAliasForDir(cleanDir string) (aliasName string, ext string, ok bool) {
	trimmed := strings.Trim(cleanDir, "/")
	if trimmed == "system" {
		return WebDAVLatestSystemFilename, ".panel-backup", true
	}
	parts := strings.Split(trimmed, "/")
	if len(parts) == 2 && parts[0] == "apps" && parts[1] != "" {
		return WebDAVLatestAppFilename, ".app-backup", true
	}
	return "", "", false
}

// resolveVirtualLatest maps /system/latest.panel-backup or
// /apps/<app>/latest.app-backup to the newest real archive in that directory.
func (fs readOnlyBackupFS) resolveVirtualLatest(name string) (realWebDAVPath string, aliasName string, isVirtual bool, err error) {
	clean := path.Clean("/" + strings.ReplaceAll(name, "\\", "/"))
	dir := path.Dir(clean)
	base := path.Base(clean)
	wantAlias, ext, supported := latestAliasForDir(dir)
	if !supported || base != wantAlias {
		return "", "", false, nil
	}
	realDir := filepath.Join(fs.root, filepath.FromSlash(strings.TrimPrefix(dir, "/")))
	newestName, _, found := findNewestArchiveInDir(realDir, ext, wantAlias)
	if !found {
		return "", wantAlias, true, os.ErrNotExist
	}
	return path.Join(dir, newestName), wantAlias, true, nil
}

func findNewestArchiveInDir(realDir, ext, excludeName string) (string, os.FileInfo, bool) {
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
		if strings.HasPrefix(n, ".") || strings.HasSuffix(n, ".tmp") || n == excludeName {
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
	if realPath, aliasName, isVirtual, err := fs.resolveVirtualLatest(name); isVirtual {
		if err != nil {
			return nil, err
		}
		info, statErr := webdav.Dir(fs.root).Stat(ctx, realPath)
		if statErr != nil {
			return nil, statErr
		}
		return renamedFileInfo{FileInfo: info, name: aliasName}, nil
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
	if realPath, aliasName, isVirtual, err := fs.resolveVirtualLatest(name); isVirtual {
		if err != nil {
			return nil, err
		}
		f, openErr := webdav.Dir(fs.root).OpenFile(ctx, realPath, os.O_RDONLY, 0)
		if openErr != nil {
			return nil, openErr
		}
		return renamedWebDAVFile{File: f, aliasName: aliasName}, nil
	}
	f, err := webdav.Dir(fs.root).OpenFile(ctx, name, os.O_RDONLY, 0)
	if err != nil {
		return nil, err
	}
	clean := path.Clean("/" + strings.ReplaceAll(name, "\\", "/"))
	return readOnlyWebDAVFile{
		File:     f,
		cleanDir: clean,
		realDir:  filepath.Join(fs.root, filepath.FromSlash(strings.TrimPrefix(clean, "/"))),
	}, nil
}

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

type readOnlyWebDAVFile struct {
	webdav.File
	cleanDir string
	realDir  string
}

func (f readOnlyWebDAVFile) Write(p []byte) (int, error) {
	return 0, os.ErrPermission
}

func (f readOnlyWebDAVFile) Readdir(count int) ([]os.FileInfo, error) {
	entries, err := f.File.Readdir(count)
	if err != nil {
		return nil, err
	}
	filtered := make([]os.FileInfo, 0, len(entries)+1)
	aliasName, ext, hasLatest := latestAliasForDir(f.cleanDir)
	hasExistingAlias := false
	for _, entry := range entries {
		name := entry.Name()
		if strings.HasPrefix(name, ".") || strings.HasSuffix(name, ".tmp") {
			continue
		}
		if hasLatest && name == aliasName {
			hasExistingAlias = true
		}
		filtered = append(filtered, entry)
	}
	if hasLatest && !hasExistingAlias {
		if _, newestInfo, found := findNewestArchiveInDir(f.realDir, ext, aliasName); found {
			filtered = append(filtered, renamedFileInfo{FileInfo: newestInfo, name: aliasName})
		}
	}
	return filtered, nil
}
