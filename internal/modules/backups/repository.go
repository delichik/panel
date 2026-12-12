package backups

import (
	"context"
	"crypto/rand"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"errors"
	"fmt"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"regexp"
	"strings"
	"time"

	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
)

const (
	preflightUploadMaxAge = 30 * time.Minute
)

var slugSanitizePattern = regexp.MustCompile(`[^a-zA-Z0-9._-]+`)

func BackupsRootDir(dataRoot string) string {
	return filepath.Join(dataRoot, "backups")
}

func SystemBackupsDir(dataRoot string) string {
	return filepath.Join(BackupsRootDir(dataRoot), "system")
}

func AppBackupsDir(dataRoot, appName, appID string) string {
	slug := sanitizeSlug(appName)
	shortID := shortToken(appID, 8)
	folder := slug
	if shortID != "" {
		folder = slug + "-" + shortID
	}
	return filepath.Join(BackupsRootDir(dataRoot), "apps", folder)
}

func RestoreUploadsDir(dataRoot string) string {
	return filepath.Join(dataRoot, "tmp", "backup-uploads")
}

func TempBackupsDir(dataRoot string) string {
	return filepath.Join(dataRoot, "tmp", "backups")
}

func sanitizeSlug(raw string) string {
	s := strings.TrimSpace(strings.ToLower(raw))
	s = slugSanitizePattern.ReplaceAllString(s, "-")
	s = strings.Trim(s, "-.")
	if s == "" {
		return "app"
	}
	if len(s) > 48 {
		s = strings.TrimRight(s[:48], "-.")
		if s == "" {
			return "app"
		}
	}
	return s
}

func shortToken(id string, max int) string {
	clean := slugSanitizePattern.ReplaceAllString(strings.TrimSpace(strings.ToLower(id)), "")
	if len(clean) > max {
		return clean[:max]
	}
	return clean
}

func randomHexID(nBytes int) string {
	b := make([]byte, nBytes)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UTC().UnixNano())
	}
	return hex.EncodeToString(b)
}

func fileSHA256AndSize(path string) (string, int64, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", 0, err
	}
	defer f.Close()
	h := sha256.New()
	n, err := io.Copy(h, f)
	if err != nil {
		return "", 0, err
	}
	return hex.EncodeToString(h.Sum(nil)), n, nil
}

// publishArchiveToRepository atomically moves a finalized archive into
// <dataRoot>/backups/<relPath> and returns its size and sha256.
func publishArchiveToRepository(dataRoot, srcPath, relPath string) (int64, string, error) {
	relPath = filepath.ToSlash(filepath.Clean(relPath))
	if !safeArchivePath(relPath) {
		return 0, "", errors.New("unsafe backup repository relative path")
	}
	dstPath := filepath.Join(BackupsRootDir(dataRoot), filepath.FromSlash(relPath))
	dstDir := filepath.Dir(dstPath)
	if err := os.MkdirAll(dstDir, 0o700); err != nil {
		return 0, "", err
	}
	sum, size, err := fileSHA256AndSize(srcPath)
	if err != nil {
		return 0, "", err
	}
	if err := os.Chmod(srcPath, 0o600); err != nil {
		return 0, "", err
	}
	if err := os.Rename(srcPath, dstPath); err != nil {
		// Cross-device fallback: copy to hidden temp inside dstDir then rename.
		tmpDst, tmpErr := os.CreateTemp(dstDir, ".publish-*.tmp")
		if tmpErr != nil {
			return 0, "", err
		}
		tmpDstPath := tmpDst.Name()
		_ = tmpDst.Close()
		if copyErr := copyFileStream(srcPath, tmpDstPath, 0o600); copyErr != nil {
			_ = os.Remove(tmpDstPath)
			return 0, "", copyErr
		}
		if renErr := os.Rename(tmpDstPath, dstPath); renErr != nil {
			_ = os.Remove(tmpDstPath)
			return 0, "", renErr
		}
		_ = os.Remove(srcPath)
	}
	_ = syncDirectory(dstDir)
	return size, sum, nil
}

func backupNotFoundErr(msg string) error {
	return panelerr.New(http.StatusNotFound, "backup_not_found", msg)
}

func (s *Service) resolveRecordAbsolutePath(relPath string) (string, error) {
	clean := filepath.ToSlash(filepath.Clean(relPath))
	if !safeArchivePath(clean) {
		return "", backupNotFoundErr("Backup record file not found")
	}
	root := BackupsRootDir(s.cfg.DataRoot)
	full := filepath.Join(root, filepath.FromSlash(clean))
	rel, err := filepath.Rel(root, full)
	if err != nil || strings.HasPrefix(rel, "..") || filepath.IsAbs(rel) {
		return "", backupNotFoundErr("Backup record file not found")
	}
	return full, nil
}

func toBackupRecordItem(m models.BackupRecord) BackupRecordItem {
	includes := m.IncludesJSON
	if includes == nil {
		includes = []string{}
	}
	return BackupRecordItem{
		ID:              m.ID,
		Kind:            m.Kind,
		ApplicationID:   m.ApplicationID,
		ApplicationName: m.ApplicationName,
		ServerID:        m.ServerID,
		ServerName:      m.ServerName,
		Filename:        m.Filename,
		RelativePath:    m.RelativePath,
		SizeBytes:       m.SizeBytes,
		SHA256:          m.SHA256,
		PanelVersion:    m.PanelVersion,
		FormatVersion:   m.FormatVersion,
		Encrypted:       m.Encrypted,
		Includes:        includes,
		FileCount:       m.FileCount,
		Trigger:         m.Trigger,
		CreatedAt:       m.CreatedAt.UTC(),
	}
}

func (s *Service) saveRecord(ctx context.Context, rec models.BackupRecord) error {
	if s.db == nil {
		return nil
	}
	return orm.New(s.db).From("backup_records").Insert(ctx, &rec)
}

func (s *Service) ListRecords(ctx context.Context, kind, applicationID string) (BackupListResponse, error) {
	if s.db == nil {
		return BackupListResponse{Items: []BackupRecordItem{}}, nil
	}
	q := orm.New(s.db).From("backup_records")
	if k := strings.TrimSpace(kind); k != "" {
		q = q.Where("kind = ?", k)
	}
	if appID := strings.TrimSpace(applicationID); appID != "" {
		if strings.TrimSpace(kind) != "" {
			q = q.And("application_id = ?", appID)
		} else {
			q = q.Where("application_id = ?", appID)
		}
	}
	var rows []models.BackupRecord
	if err := q.OrderBy("created_at DESC").All(ctx, &rows); err != nil {
		return BackupListResponse{}, err
	}
	items := make([]BackupRecordItem, 0, len(rows))
	var totalBytes int64
	for _, row := range rows {
		absPath, err := s.resolveRecordAbsolutePath(row.RelativePath)
		if err != nil {
			continue
		}
		info, err := os.Stat(absPath)
		if err != nil || info.IsDir() {
			// Reconcile orphan row if file was removed externally.
			_ = orm.New(s.db).From("backup_records").Where("id = ?", row.ID).Delete(ctx)
			continue
		}
		item := toBackupRecordItem(row)
		item.SizeBytes = info.Size()
		items = append(items, item)
		totalBytes += info.Size()
	}
	return BackupListResponse{Items: items, TotalBytes: totalBytes}, nil
}

func (s *Service) GetRecord(ctx context.Context, id string) (BackupRecordItem, string, error) {
	if s.db == nil {
		return BackupRecordItem{}, "", backupNotFoundErr("Backup record not found")
	}
	var row models.BackupRecord
	if err := orm.New(s.db).From("backup_records").Where("id = ?", strings.TrimSpace(id)).One(ctx, &row); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return BackupRecordItem{}, "", backupNotFoundErr("Backup record not found")
		}
		return BackupRecordItem{}, "", err
	}
	absPath, err := s.resolveRecordAbsolutePath(row.RelativePath)
	if err != nil {
		return BackupRecordItem{}, "", err
	}
	info, err := os.Stat(absPath)
	if err != nil || info.IsDir() {
		_ = orm.New(s.db).From("backup_records").Where("id = ?", row.ID).Delete(ctx)
		return BackupRecordItem{}, "", backupNotFoundErr("Backup archive file no longer exists")
	}
	item := toBackupRecordItem(row)
	item.SizeBytes = info.Size()
	return item, absPath, nil
}

func (s *Service) DeleteRecord(ctx context.Context, id string) error {
	if s.db == nil {
		return backupNotFoundErr("Backup record not found")
	}
	var row models.BackupRecord
	if err := orm.New(s.db).From("backup_records").Where("id = ?", strings.TrimSpace(id)).One(ctx, &row); err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return backupNotFoundErr("Backup record not found")
		}
		return err
	}
	if absPath, err := s.resolveRecordAbsolutePath(row.RelativePath); err == nil {
		if rmErr := os.Remove(absPath); rmErr != nil && !errors.Is(rmErr, os.ErrNotExist) {
			return rmErr
		}
	}
	return orm.New(s.db).From("backup_records").Where("id = ?", row.ID).Delete(ctx)
}

func (s *Service) applyRetention(ctx context.Context, kind, applicationID string, keepCount int) error {
	if s.db == nil || keepCount < 1 {
		return nil
	}
	q := orm.New(s.db).From("backup_records").Where("kind = ?", kind)
	if kind == BackupKindApplication {
		q = q.And("application_id = ?", applicationID)
	}
	var rows []models.BackupRecord
	if err := q.OrderBy("created_at DESC").All(ctx, &rows); err != nil {
		return err
	}
	if len(rows) <= keepCount {
		return nil
	}
	for _, old := range rows[keepCount:] {
		if absPath, err := s.resolveRecordAbsolutePath(old.RelativePath); err == nil {
			_ = os.Remove(absPath)
		}
		_ = orm.New(s.db).From("backup_records").Where("id = ?", old.ID).Delete(ctx)
	}
	return nil
}

// PruneAllToRetention enforces the maximum history backup count across system
// backups and every application's backups immediately (e.g. when the user
// lowers retentionCount in settings).
func (s *Service) PruneAllToRetention(ctx context.Context, keepCount int) error {
	if s.db == nil || keepCount < 1 {
		return nil
	}
	if err := s.applyRetention(ctx, BackupKindSystem, "", keepCount); err != nil {
		return err
	}
	var rows []models.BackupRecord
	if err := orm.New(s.db).From("backup_records").Where("kind = ?", BackupKindApplication).All(ctx, &rows); err != nil {
		return err
	}
	seenApps := make(map[string]struct{})
	for _, row := range rows {
		if row.ApplicationID == "" {
			continue
		}
		if _, ok := seenApps[row.ApplicationID]; ok {
			continue
		}
		seenApps[row.ApplicationID] = struct{}{}
		if err := s.applyRetention(ctx, BackupKindApplication, row.ApplicationID, keepCount); err != nil {
			return err
		}
	}
	return nil
}

// StorePreflightUpload persists a preflighted restore archive temporarily so
// confirm or password retry can reuse it without re-uploading.
func (s *Service) StorePreflightUpload(srcPath string) (string, error) {
	dir := RestoreUploadsDir(s.cfg.DataRoot)
	if err := os.MkdirAll(dir, 0o700); err != nil {
		return "", err
	}
	s.cleanupStalePreflightUploads()
	uploadID := randomHexID(16)
	dstPath := filepath.Join(dir, uploadID+".panel-backup")
	if err := os.Rename(srcPath, dstPath); err != nil {
		if copyErr := copyFileStream(srcPath, dstPath, 0o600); copyErr != nil {
			return "", copyErr
		}
		_ = os.Remove(srcPath)
	}
	_ = os.Chmod(dstPath, 0o600)
	return uploadID, nil
}

func (s *Service) ResolvePreflightUpload(uploadID string) (string, error) {
	id := strings.TrimSpace(uploadID)
	if id == "" || strings.ContainsAny(id, `/\.`) || len(id) > 64 {
		return "", panelerr.BadRequest("restore_upload_invalid", "Uploaded backup reference is invalid or expired")
	}
	path := filepath.Join(RestoreUploadsDir(s.cfg.DataRoot), id+".panel-backup")
	info, err := os.Stat(path)
	if err != nil || info.IsDir() {
		return "", panelerr.BadRequest("restore_upload_expired", "Uploaded backup has expired; please upload again")
	}
	return path, nil
}

func (s *Service) DeletePreflightUpload(uploadID string) {
	if path, err := s.ResolvePreflightUpload(uploadID); err == nil {
		_ = os.Remove(path)
	}
}

func (s *Service) cleanupStalePreflightUploads() {
	dir := RestoreUploadsDir(s.cfg.DataRoot)
	entries, err := os.ReadDir(dir)
	if err != nil {
		return
	}
	cutoff := time.Now().Add(-preflightUploadMaxAge)
	for _, entry := range entries {
		if entry.IsDir() {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		if info.ModTime().Before(cutoff) {
			_ = os.Remove(filepath.Join(dir, entry.Name()))
		}
	}
}
