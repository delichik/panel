package backups

import (
	"archive/zip"
	"bytes"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"time"
)

const (
	manifestName            = "manifest.json"
	appPersistentEntryName  = "application/persistent.zip"
	currentArchiveFormatVer = 2
)

type AppBackupMeta struct {
	PanelVersion    string
	ApplicationID   string
	ApplicationName string
	ServerID        string
}

func buildArchive(cfg ArchiveConfig, encrypted bool) ([]byte, Manifest, error) {
	tmpFile, err := os.CreateTemp("", "panel-backup-build-*.zip")
	if err != nil {
		return nil, Manifest{}, err
	}
	tmpPath := tmpFile.Name()
	_ = tmpFile.Close()
	defer os.Remove(tmpPath)

	manifest, err := buildArchiveToFile(cfg, tmpPath, encrypted)
	if err != nil {
		return nil, manifest, err
	}
	raw, err := os.ReadFile(tmpPath)
	if err != nil {
		return nil, manifest, err
	}
	return raw, manifest, nil
}

func buildArchiveToFile(cfg ArchiveConfig, outPath string, encrypted bool) (Manifest, error) {
	includes := []string{"dataRoot", "appDatabase"}
	metadata := map[string]string{}
	if cfg.LogDatabase != "" {
		includes = append(includes, "logDatabase")
		metadata["log"] = "included_history"
	} else {
		metadata["log"] = "excluded"
	}
	if cfg.CoordinationDatabase != "" {
		includes = append(includes, "coordinationDatabase")
	}
	if cfg.MetricsDatabase != "" {
		includes = append(includes, "metricsDatabase")
		metadata["metrics"] = "included_history"
	} else {
		metadata["metrics"] = "excluded"
	}
	if cfg.SecurityDatabase != "" {
		includes = append(includes, "securityDatabase")
	}
	manifest := Manifest{
		FormatVersion: currentArchiveFormatVer,
		Kind:          BackupKindSystem,
		PanelVersion:  cfg.PanelVersion,
		CreatedAt:     time.Now().UTC(),
		Encrypted:     encrypted,
		Includes:      includes,
		Metadata:      metadata,
	}

	outFile, err := os.OpenFile(outPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return manifest, err
	}
	zw := zip.NewWriter(outFile)
	seen := map[string]struct{}{}
	fail := func(err error) (Manifest, error) {
		_ = zw.Close()
		_ = outFile.Close()
		_ = os.Remove(outPath)
		return manifest, err
	}

	addRoot := func(root, prefix string) error {
		return filepath.WalkDir(root, func(path string, entry os.DirEntry, walkErr error) error {
			if walkErr != nil {
				return walkErr
			}
			if entry.IsDir() {
				if shouldSkipDir(root, path, cfg.ExcludeLogs) {
					return filepath.SkipDir
				}
				return nil
			}
			rel, err := filepath.Rel(root, path)
			if err != nil {
				return err
			}
			name := filepath.ToSlash(filepath.Join(prefix, rel))
			// Skip live SQLite database files inside dataRoot/databases since
			// consistent snapshots are explicitly added below.
			if isManagedDatabaseFile(name) {
				return nil
			}
			return addFile(zw, path, name, &manifest, seen)
		})
	}
	if err := addRoot(cfg.DataRoot, "dataRoot"); err != nil {
		return fail(err)
	}
	for _, item := range []struct {
		path string
		name string
	}{
		{cfg.AppDatabase, "databases/app.db"},
		{cfg.LogDatabase, "databases/log.db"},
		{cfg.CoordinationDatabase, "databases/coordination.db"},
		{cfg.MetricsDatabase, "databases/metrics.db"},
		{cfg.SecurityDatabase, "databases/security.db"},
	} {
		if item.path == "" {
			continue
		}
		if err := addFile(zw, item.path, item.name, &manifest, seen); err != nil {
			return fail(err)
		}
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		return fail(err)
	}
	w, err := zw.Create(manifestName)
	if err != nil {
		return fail(err)
	}
	if _, err := w.Write(manifestBytes); err != nil {
		return fail(err)
	}
	if err := zw.Close(); err != nil {
		_ = outFile.Close()
		_ = os.Remove(outPath)
		return manifest, err
	}
	if err := outFile.Sync(); err != nil {
		_ = outFile.Close()
		_ = os.Remove(outPath)
		return manifest, err
	}
	if err := outFile.Close(); err != nil {
		_ = os.Remove(outPath)
		return manifest, err
	}
	return manifest, nil
}

func buildApplicationBackupToFile(appZipPath string, meta AppBackupMeta, outPath string, password string) (Manifest, error) {
	if password == "" {
		return Manifest{}, errPasswordRequired
	}
	plainZip, err := os.CreateTemp(filepath.Dir(outPath), ".app-plain-*.zip")
	if err != nil {
		return Manifest{}, err
	}
	plainPath := plainZip.Name()
	_ = plainZip.Close()
	defer os.Remove(plainPath)

	manifest := Manifest{
		FormatVersion:   currentArchiveFormatVer,
		Kind:            BackupKindApplication,
		PanelVersion:    meta.PanelVersion,
		CreatedAt:       time.Now().UTC(),
		Encrypted:       true,
		Includes:        []string{"applicationPersistent"},
		ApplicationID:   meta.ApplicationID,
		ApplicationName: meta.ApplicationName,
		ServerID:        meta.ServerID,
	}

	outFile, err := os.OpenFile(plainPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, 0o600)
	if err != nil {
		return manifest, err
	}
	zw := zip.NewWriter(outFile)
	seen := map[string]struct{}{}
	if err := addFile(zw, appZipPath, appPersistentEntryName, &manifest, seen); err != nil {
		_ = zw.Close()
		_ = outFile.Close()
		return manifest, err
	}
	manifestBytes, err := json.MarshalIndent(manifest, "", "  ")
	if err != nil {
		_ = zw.Close()
		_ = outFile.Close()
		return manifest, err
	}
	w, err := zw.Create(manifestName)
	if err != nil {
		_ = zw.Close()
		_ = outFile.Close()
		return manifest, err
	}
	if _, err := w.Write(manifestBytes); err != nil {
		_ = zw.Close()
		_ = outFile.Close()
		return manifest, err
	}
	if err := zw.Close(); err != nil {
		_ = outFile.Close()
		return manifest, err
	}
	if err := outFile.Close(); err != nil {
		return manifest, err
	}
	if err := encryptFile(plainPath, outPath, password); err != nil {
		return manifest, err
	}
	return manifest, nil
}

func isManagedDatabaseFile(name string) bool {
	if !strings.HasPrefix(name, "dataRoot/databases/") {
		return false
	}
	base := filepath.Base(name)
	for _, dbName := range []string{"app.db", "log.db", "coordination.db", "metrics.db", "security.db", "tasks.db"} {
		if base == dbName || base == dbName+"-wal" || base == dbName+"-shm" || base == dbName+"-journal" {
			return true
		}
	}
	return false
}

func addFile(zw *zip.Writer, path, name string, manifest *Manifest, seen map[string]struct{}) error {
	name = filepath.ToSlash(filepath.Clean(name))
	if !safeArchivePath(name) {
		return errors.New("unsafe archive path")
	}
	if _, ok := seen[name]; ok {
		return nil
	}
	seen[name] = struct{}{}
	info, err := os.Lstat(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	if !info.Mode().IsRegular() {
		// Skip symlinks and special files so backups cannot escape DataRoot
		// by following links (BKP-API-005 / archive path safety).
		return nil
	}
	file, err := os.Open(path)
	if err != nil {
		if os.IsNotExist(err) {
			return nil
		}
		return err
	}
	defer file.Close()
	hasher := sha256.New()
	header, err := zip.FileInfoHeader(info)
	if err != nil {
		return err
	}
	header.Name = name
	header.Method = zip.Deflate
	w, err := zw.CreateHeader(header)
	if err != nil {
		return err
	}
	written, err := io.Copy(io.MultiWriter(w, hasher), file)
	if err != nil {
		return err
	}
	manifest.Files = append(manifest.Files, ManifestFile{
		Path:   name,
		Size:   written,
		SHA256: hex.EncodeToString(hasher.Sum(nil)),
	})
	return nil
}

func readManifest(raw []byte, password string) (Manifest, []byte, error) {
	plain, err := decryptBytes(raw, password)
	if err != nil {
		return Manifest{}, nil, err
	}
	zr, err := zip.NewReader(bytes.NewReader(plain), int64(len(plain)))
	if err != nil {
		return Manifest{}, nil, errArchiveInvalid
	}
	manifest, err := parseManifestFromZip(zr)
	if err != nil {
		return Manifest{}, nil, err
	}
	return manifest, plain, nil
}

func readManifestFromFile(archivePath, password string) (Manifest, bool, error) {
	encrypted, err := isEncryptedFile(archivePath)
	if err != nil {
		return Manifest{}, false, err
	}
	zipPath := archivePath
	if encrypted {
		if password == "" {
			return Manifest{}, true, errPasswordRequired
		}
		tmpZip, err := os.CreateTemp("", "panel-backup-manifest-*.zip")
		if err != nil {
			return Manifest{}, true, err
		}
		zipPath = tmpZip.Name()
		_ = tmpZip.Close()
		defer os.Remove(zipPath)
		if _, err := decryptFile(archivePath, zipPath, password); err != nil {
			return Manifest{}, true, err
		}
	}
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return Manifest{}, encrypted, errArchiveInvalid
	}
	defer zr.Close()
	manifest, err := parseManifestFromZip(&zr.Reader)
	if err != nil {
		return Manifest{}, encrypted, err
	}
	return manifest, encrypted, nil
}

func parseManifestFromZip(zr *zip.Reader) (Manifest, error) {
	for _, file := range zr.File {
		if file.Name != manifestName {
			continue
		}
		rc, err := file.Open()
		if err != nil {
			return Manifest{}, err
		}
		defer rc.Close()
		var manifest Manifest
		if err := json.NewDecoder(rc).Decode(&manifest); err != nil {
			return Manifest{}, errArchiveInvalid
		}
		if manifest.FormatVersion != 1 && manifest.FormatVersion != 2 {
			return Manifest{}, errArchiveUnsupported
		}
		if manifest.Kind == "" {
			manifest.Kind = BackupKindSystem
		}
		for _, item := range manifest.Files {
			if !safeArchivePath(item.Path) {
				return Manifest{}, errArchiveInvalid
			}
		}
		return manifest, nil
	}
	return Manifest{}, errArchiveInvalid
}

func extractArchive(plain []byte, target string, manifest Manifest) error {
	zr, err := zip.NewReader(bytes.NewReader(plain), int64(len(plain)))
	if err != nil {
		return errArchiveInvalid
	}
	return extractArchiveReader(zr, target, manifest)
}

func extractArchiveFromFile(archivePath, password, target string, manifest Manifest) error {
	encrypted, err := isEncryptedFile(archivePath)
	if err != nil {
		return err
	}
	zipPath := archivePath
	if encrypted {
		if password == "" {
			return errPasswordRequired
		}
		tmpZip, err := os.CreateTemp("", "panel-backup-extract-*.zip")
		if err != nil {
			return err
		}
		zipPath = tmpZip.Name()
		_ = tmpZip.Close()
		defer os.Remove(zipPath)
		if _, err := decryptFile(archivePath, zipPath, password); err != nil {
			return err
		}
	}
	zr, err := zip.OpenReader(zipPath)
	if err != nil {
		return errArchiveInvalid
	}
	defer zr.Close()
	return extractArchiveReader(&zr.Reader, target, manifest)
}

func extractApplicationZipFromBackup(archivePath, password, outZipPath string) (Manifest, error) {
	manifest, _, err := readManifestFromFile(archivePath, password)
	if err != nil {
		return Manifest{}, err
	}
	if manifest.Kind != BackupKindApplication {
		return Manifest{}, errArchiveUnsupported
	}
	tmpDir, err := os.MkdirTemp("", "panel-app-backup-extract-*")
	if err != nil {
		return Manifest{}, err
	}
	defer os.RemoveAll(tmpDir)
	if err := extractArchiveFromFile(archivePath, password, tmpDir, manifest); err != nil {
		return Manifest{}, err
	}
	srcZip := filepath.Join(tmpDir, filepath.FromSlash(appPersistentEntryName))
	if _, err := os.Stat(srcZip); err != nil {
		return Manifest{}, errArchiveInvalid
	}
	if err := copyFileStream(srcZip, outZipPath, 0o600); err != nil {
		return Manifest{}, err
	}
	return manifest, nil
}

func extractArchiveReader(zr *zip.Reader, target string, manifest Manifest) error {
	expected := make(map[string]ManifestFile, len(manifest.Files))
	for _, item := range manifest.Files {
		path := filepath.ToSlash(filepath.Clean(item.Path))
		if !safeArchivePath(path) {
			return errArchiveInvalid
		}
		if _, dup := expected[path]; dup {
			return errArchiveInvalid
		}
		expected[path] = ManifestFile{Path: path, Size: item.Size, SHA256: strings.ToLower(strings.TrimSpace(item.SHA256))}
	}
	seen := make(map[string]struct{}, len(expected))
	for _, file := range zr.File {
		if file.Name == manifestName {
			continue
		}
		info := file.FileInfo()
		if info.IsDir() {
			continue
		}
		name := filepath.ToSlash(filepath.Clean(file.Name))
		if !safeArchivePath(name) {
			return errArchiveInvalid
		}
		item, ok := expected[name]
		if !ok {
			return errArchiveInvalid
		}
		if _, dup := seen[name]; dup {
			return errArchiveInvalid
		}
		seen[name] = struct{}{}
		out := filepath.Join(target, filepath.FromSlash(name))
		if err := os.MkdirAll(filepath.Dir(out), 0o700); err != nil {
			return err
		}
		rc, err := file.Open()
		if err != nil {
			return err
		}
		err = writeExtractedFileVerified(out, rc, file.Mode(), item)
		_ = rc.Close()
		if err != nil {
			return err
		}
	}
	if len(seen) != len(expected) {
		return errArchiveInvalid
	}
	return nil
}

func writeExtractedFileVerified(path string, r io.Reader, mode os.FileMode, expected ManifestFile) error {
	if mode == 0 {
		mode = 0o600
	}
	f, err := os.OpenFile(path, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, mode.Perm())
	if err != nil {
		return err
	}
	defer f.Close()
	hasher := sha256.New()
	n, err := io.Copy(io.MultiWriter(f, hasher), r)
	if err != nil {
		return err
	}
	sum := hex.EncodeToString(hasher.Sum(nil))
	if n != expected.Size || !strings.EqualFold(sum, expected.SHA256) {
		return errArchiveInvalid
	}
	return nil
}

func copyFileStream(srcPath, dstPath string, perm os.FileMode) error {
	src, err := os.Open(srcPath)
	if err != nil {
		return err
	}
	defer src.Close()
	dst, err := os.OpenFile(dstPath, os.O_CREATE|os.O_TRUNC|os.O_WRONLY, perm)
	if err != nil {
		return err
	}
	if _, err := io.Copy(dst, src); err != nil {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		return err
	}
	if err := dst.Sync(); err != nil {
		_ = dst.Close()
		_ = os.Remove(dstPath)
		return err
	}
	return dst.Close()
}

func safeArchivePath(path string) bool {
	if path == "" || filepath.IsAbs(path) || strings.HasPrefix(path, "/") || strings.Contains(path, "\\") {
		return false
	}
	clean := filepath.ToSlash(filepath.Clean(path))
	return clean == path && clean != "." && !strings.HasPrefix(clean, "../") && clean != ".."
}

func shouldSkipDir(root, path string, excludeLogs bool) bool {
	rel, err := filepath.Rel(root, path)
	if err != nil || rel == "." {
		return false
	}
	parts := strings.Split(filepath.ToSlash(rel), "/")
	if len(parts) == 0 {
		return false
	}
	// Never recursively archive the persistent backups repository itself.
	if parts[0] == "backups" {
		return true
	}
	if excludeLogs && parts[0] == "logs" {
		return true
	}
	if len(parts) < 2 || parts[0] != "tmp" {
		return false
	}
	switch parts[1] {
	case "backups", "backup-export-pending", "backup-uploads", "restore-pending", "restore-pending.previous", "restore-staging", "maintenance", "key-assets", "key-asset-exports":
		// These directories hold temporary working data or encrypted/private
		// key material that must not be carried into a backup archive, and
		// restore media must not be resurrected.
		return true
	}
	return false
}

type ArchiveConfig struct {
	DataRoot             string
	AppDatabase          string
	LogDatabase          string
	CoordinationDatabase string
	MetricsDatabase      string
	SecurityDatabase     string
	PanelVersion         string
	ExcludeLogs          bool
}
