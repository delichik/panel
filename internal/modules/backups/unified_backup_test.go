package backups

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/internal/modules/settings"
	"panel/internal/platform/config"
	"panel/internal/platform/database"
	"panel/internal/platform/maintenance"
)

type fakeBackupSettings struct {
	rt         settings.RuntimeSettings
	password   string
	webdavUser string
	webdavPass string
}

func (f *fakeBackupSettings) Runtime() settings.RuntimeSettings { return f.rt }
func (f *fakeBackupSettings) BackupPassword() (string, bool, error) {
	return f.password, f.password != "", nil
}
func (f *fakeBackupSettings) WebDAVEnabled() bool { return f.rt.Backup.WebDAVEnabled }
func (f *fakeBackupSettings) VerifyWebDAVCredentials(username, password string) bool {
	return f.rt.Backup.WebDAVEnabled && username == f.webdavUser && password == f.webdavPass
}
func (f *fakeBackupSettings) BackupLastRun() settings.RuntimeBackupRunState {
	return settings.RuntimeBackupRunState{}
}
func (f *fakeBackupSettings) RecordBackupLastRun(context.Context, settings.RuntimeBackupRunState) error {
	return nil
}

type fakeAppBackupProvider struct {
	targets    []AppBackupTarget
	events     []string
	suppressed []bool
	streamErr  error
	zipPayload []byte
	restored   []byte
}

func (f *fakeAppBackupProvider) ListBackupTargets(context.Context) ([]AppBackupTarget, error) {
	return f.targets, nil
}
func (f *fakeAppBackupProvider) GetBackupTarget(_ context.Context, appID string) (AppBackupTarget, error) {
	for _, t := range f.targets {
		if t.ApplicationID == appID {
			return t, nil
		}
	}
	return AppBackupTarget{}, errors.New("not found")
}
func (f *fakeAppBackupProvider) StopContainerInPlace(_ context.Context, serverID, containerID string) error {
	f.events = append(f.events, "stop:"+serverID+":"+containerID)
	f.suppressed = append(f.suppressed, maintenance.IsReconcileSuppressed(f.targets[0].ApplicationID, serverID))
	return nil
}
func (f *fakeAppBackupProvider) StartContainerInPlace(_ context.Context, serverID, containerID string) error {
	f.events = append(f.events, "start:"+serverID+":"+containerID)
	f.suppressed = append(f.suppressed, maintenance.IsReconcileSuppressed(f.targets[0].ApplicationID, serverID))
	return nil
}
func (f *fakeAppBackupProvider) StreamPersistentArchive(_ context.Context, appID, serverID string, dst io.Writer) error {
	f.events = append(f.events, "stream:"+appID+":"+serverID)
	f.suppressed = append(f.suppressed, maintenance.IsReconcileSuppressed(appID, serverID))
	if f.streamErr != nil {
		return f.streamErr
	}
	_, err := dst.Write(f.zipPayload)
	return err
}
func (f *fakeAppBackupProvider) RestorePersistentArchiveInPlace(_ context.Context, appID, serverID string, zipBytes []byte) error {
	f.events = append(f.events, "restore:"+appID+":"+serverID)
	f.restored = append([]byte(nil), zipBytes...)
	return nil
}

func samplePersistentZip(t *testing.T) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	w, err := zw.Create("data.txt")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := w.Write([]byte("persistent-payload")); err != nil {
		t.Fatal(err)
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func openTestBackupStore(t *testing.T) (config.Config, *database.Store) {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(cfg.DataRoot, "databases", "app.db")
	cfg.LogDatabase = filepath.Join(cfg.DataRoot, "databases", "log.db")
	cfg.CoordinationDatabase = filepath.Join(cfg.DataRoot, "databases", "coordination.db")
	cfg.MetricsDatabase = filepath.Join(cfg.DataRoot, "databases", "metrics.db")
	store, err := database.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Migrate(context.Background()); err != nil {
		store.Close()
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return cfg, store
}

func TestSystemBackupRequiresPasswordAndHotSnapshotsWithRetention(t *testing.T) {
	cfg, store := openTestBackupStore(t)
	settingsFake := &fakeBackupSettings{
		rt: settings.RuntimeSettings{
			Backup: settings.RuntimeBackupSettings{
				RetentionCount: 1,
			},
		},
	}
	svc := NewService(ArchiveConfig{
		DataRoot:             cfg.DataRoot,
		AppDatabase:          cfg.AppDatabase,
		LogDatabase:          cfg.LogDatabase,
		CoordinationDatabase: cfg.CoordinationDatabase,
		MetricsDatabase:      cfg.MetricsDatabase,
		SecurityDatabase:     cfg.SecurityDatabasePath(),
		PanelVersion:         "test-v2",
	}, WithDB(store.AppDB()), WithSettings(settingsFake))

	// Must fail when password is not configured.
	if _, err := svc.RunSystemBackup(context.Background(), BackupTriggerManual); err == nil {
		t.Fatal("expected backup_password_required error when password is empty")
	}

	settingsFake.password = "super-secret-pass"
	rec1, err := svc.RunSystemBackup(context.Background(), BackupTriggerManual)
	if err != nil {
		t.Fatalf("first system backup failed: %v", err)
	}
	if rec1.Kind != BackupKindSystem || !rec1.Encrypted || rec1.SizeBytes <= 0 {
		t.Fatalf("unexpected record: %+v", rec1)
	}

	// Verify manifest decrypts with configured password and excludes backups/.
	_, abs1, err := svc.GetRecord(context.Background(), rec1.ID)
	if err != nil {
		t.Fatal(err)
	}
	manifest, encrypted, err := readManifestFromFile(abs1, "super-secret-pass")
	if err != nil || !encrypted || manifest.FormatVersion != 2 || manifest.Kind != BackupKindSystem {
		t.Fatalf("unexpected manifest=%+v encrypted=%v err=%v", manifest, encrypted, err)
	}
	for _, f := range manifest.Files {
		if strings.HasPrefix(f.Path, "dataRoot/backups/") {
			t.Fatalf("backup archive must not recursively include backups/: %s", f.Path)
		}
	}

	// Second backup should prune the first due to retentionCount=1.
	rec2, err := svc.RunSystemBackup(context.Background(), BackupTriggerManual)
	if err != nil {
		t.Fatalf("second system backup failed: %v", err)
	}
	list, err := svc.ListRecords(context.Background(), BackupKindSystem, "")
	if err != nil {
		t.Fatal(err)
	}
	if len(list.Items) != 1 || list.Items[0].ID != rec2.ID {
		t.Fatalf("expected retention=1 to keep only newest record %s, got %+v", rec2.ID, list.Items)
	}
}

func TestApplicationBackupStopsStreamsStartsWithReconcileSuppressed(t *testing.T) {
	cfg, store := openTestBackupStore(t)
	settingsFake := &fakeBackupSettings{
		password: "app-backup-password",
		rt: settings.RuntimeSettings{
			Backup: settings.RuntimeBackupSettings{
				AppsEnabled:    true,
				RetentionCount: 3,
			},
		},
	}
	provider := &fakeAppBackupProvider{
		zipPayload: samplePersistentZip(t),
		targets: []AppBackupTarget{
			{
				ApplicationID:   "app-1",
				ApplicationName: "My Wiki",
				BackupEnabled:   true,
				HasPersistent:   true,
				ServerID:        "srv-1",
				ServerName:      "node-1",
				ContainerID:     "cid-1",
				IsRunning:       true,
			},
		},
	}
	svc := NewService(ArchiveConfig{
		DataRoot:     cfg.DataRoot,
		PanelVersion: "test-v2",
	}, WithDB(store.AppDB()), WithSettings(settingsFake), WithAppProvider(provider))

	rec, err := svc.RunApplicationBackup(context.Background(), "app-1", BackupTriggerManual)
	if err != nil {
		t.Fatalf("app backup failed: %v", err)
	}
	if rec.Kind != BackupKindApplication || rec.ApplicationID != "app-1" {
		t.Fatalf("unexpected app backup record: %+v", rec)
	}
	wantEvents := []string{"stop:srv-1:cid-1", "stream:app-1:srv-1", "start:srv-1:cid-1"}
	if strings.Join(provider.events, ",") != strings.Join(wantEvents, ",") {
		t.Fatalf("unexpected lifecycle order: got %v want %v", provider.events, wantEvents)
	}
	for i, s := range provider.suppressed {
		if !s {
			t.Fatalf("expected reconcile suppression active during step %d (%s)", i, provider.events[i])
		}
	}
	if maintenance.IsReconcileSuppressed("app-1", "srv-1") {
		t.Fatal("reconcile suppression lease must be released after backup completes")
	}

	// Restore the application backup and verify container stop -> restore -> start.
	provider.events = nil
	if err := svc.RestoreApplicationBackup(context.Background(), rec.ID, ""); err != nil {
		t.Fatalf("app restore failed: %v", err)
	}
	wantRestoreEvents := []string{"stop:srv-1:cid-1", "restore:app-1:srv-1", "start:srv-1:cid-1"}
	if strings.Join(provider.events, ",") != strings.Join(wantRestoreEvents, ",") {
		t.Fatalf("unexpected restore lifecycle order: got %v want %v", provider.events, wantRestoreEvents)
	}
	if !bytes.Equal(provider.restored, provider.zipPayload) {
		t.Fatal("restored zip bytes did not match original persistent archive")
	}

	// Even when stream fails, the container must still be restarted in-place.
	provider.events = nil
	provider.streamErr = errors.New("network hiccup")
	if _, err := svc.RunApplicationBackup(context.Background(), "app-1", BackupTriggerManual); err == nil {
		t.Fatal("expected error when streaming fails")
	}
	wantFailEvents := []string{"stop:srv-1:cid-1", "stream:app-1:srv-1", "start:srv-1:cid-1"}
	if strings.Join(provider.events, ",") != strings.Join(wantFailEvents, ",") {
		t.Fatalf("container must restart after stream failure: got %v want %v", provider.events, wantFailEvents)
	}
}

func TestWebDAVReadOnlyAuthAndHiddenFiles(t *testing.T) {
	dataRoot := t.TempDir()
	sysDir := SystemBackupsDir(dataRoot)
	if err := os.MkdirAll(sysDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sysDir, "system-test.panel-backup"), []byte("encrypted-data"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(sysDir, ".in-progress.tmp"), []byte("partial"), 0o600); err != nil {
		t.Fatal(err)
	}

	verifier := &fakeBackupSettings{
		rt: settings.RuntimeSettings{
			Backup: settings.RuntimeBackupSettings{WebDAVEnabled: false},
		},
		webdavUser: "truenas",
		webdavPass: "strong-dav-pass",
	}
	h := NewWebDAVHandler(dataRoot, verifier)

	// Disabled -> 404.
	req := httptest.NewRequest(http.MethodGet, "/webdav/backups/system/system-test.panel-backup", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNotFound {
		t.Fatalf("disabled WebDAV status = %d, want 404", rec.Code)
	}

	// Enable WebDAV -> unauthenticated 401.
	verifier.rt.Backup.WebDAVEnabled = true
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated WebDAV status = %d, want 401", rec.Code)
	}

	// Authenticated mutating methods -> 405.
	for _, method := range []string{http.MethodPut, http.MethodDelete, "MKCOL", "MOVE", "COPY"} {
		mreq := httptest.NewRequest(method, "/webdav/backups/system/system-test.panel-backup", strings.NewReader("x"))
		mreq.SetBasicAuth("truenas", "strong-dav-pass")
		mrec := httptest.NewRecorder()
		h.ServeHTTP(mrec, mreq)
		if mrec.Code != http.StatusMethodNotAllowed {
			t.Fatalf("%s status = %d, want 405", method, mrec.Code)
		}
	}

	// Authenticated GET -> 200.
	greq := httptest.NewRequest(http.MethodGet, "/webdav/backups/system/system-test.panel-backup", nil)
	greq.SetBasicAuth("truenas", "strong-dav-pass")
	grec := httptest.NewRecorder()
	h.ServeHTTP(grec, greq)
	if grec.Code != http.StatusOK || grec.Body.String() != "encrypted-data" {
		t.Fatalf("GET status=%d body=%q", grec.Code, grec.Body.String())
	}

	// Hidden/temp file must be invisible (404).
	hreq := httptest.NewRequest(http.MethodGet, "/webdav/backups/system/.in-progress.tmp", nil)
	hreq.SetBasicAuth("truenas", "strong-dav-pass")
	hrec := httptest.NewRecorder()
	h.ServeHTTP(hrec, hreq)
	if hrec.Code != http.StatusNotFound {
		t.Fatalf("hidden temp file status = %d, want 404", hrec.Code)
	}

	// PROPFIND on /webdav/backups/system/ lists backup, virtual latest alias, and excludes hidden temp file.
	preq := httptest.NewRequest("PROPFIND", "/webdav/backups/system/", nil)
	preq.Header.Set("Depth", "1")
	preq.SetBasicAuth("truenas", "strong-dav-pass")
	prec := httptest.NewRecorder()
	h.ServeHTTP(prec, preq)
	if prec.Code != http.StatusMultiStatus {
		t.Fatalf("PROPFIND status = %d, want 207", prec.Code)
	}
	body := prec.Body.String()
	if !strings.Contains(body, "system-test.panel-backup") || !strings.Contains(body, WebDAVLatestSystemFilename) || strings.Contains(body, ".in-progress.tmp") {
		t.Fatalf("unexpected PROPFIND response: %s", body)
	}

	// Add a newer system backup and verify /system/latest.panel-backup resolves to the newest one.
	if err := os.WriteFile(filepath.Join(sysDir, "system-zzzz-newer.panel-backup"), []byte("newer-system-data"), 0o600); err != nil {
		t.Fatal(err)
	}
	lreq := httptest.NewRequest(http.MethodGet, "/webdav/backups/system/"+WebDAVLatestSystemFilename, nil)
	lreq.SetBasicAuth("truenas", "strong-dav-pass")
	lrec := httptest.NewRecorder()
	h.ServeHTTP(lrec, lreq)
	if lrec.Code != http.StatusOK || lrec.Body.String() != "newer-system-data" {
		t.Fatalf("GET system latest status=%d body=%q", lrec.Code, lrec.Body.String())
	}

	// Application directory exposes latest.app-backup pointing to the newest app archive.
	appDir := filepath.Join(BackupsRootDir(dataRoot), "apps", "wiki-1234")
	if err := os.MkdirAll(appDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "wiki-20261201-010000-aaaa.app-backup"), []byte("old-app"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(appDir, "wiki-20261203-030000-bbbb.app-backup"), []byte("new-app"), 0o600); err != nil {
		t.Fatal(err)
	}
	apreq := httptest.NewRequest("PROPFIND", "/webdav/backups/apps/wiki-1234/", nil)
	apreq.Header.Set("Depth", "1")
	apreq.SetBasicAuth("truenas", "strong-dav-pass")
	aprec := httptest.NewRecorder()
	h.ServeHTTP(aprec, apreq)
	if aprec.Code != http.StatusMultiStatus || !strings.Contains(aprec.Body.String(), WebDAVLatestAppFilename) {
		t.Fatalf("PROPFIND app dir missing latest alias: status=%d body=%s", aprec.Code, aprec.Body.String())
	}
	agreq := httptest.NewRequest(http.MethodGet, "/webdav/backups/apps/wiki-1234/"+WebDAVLatestAppFilename, nil)
	agreq.SetBasicAuth("truenas", "strong-dav-pass")
	agrec := httptest.NewRecorder()
	h.ServeHTTP(agrec, agreq)
	if agrec.Code != http.StatusOK || agrec.Body.String() != "new-app" {
		t.Fatalf("GET app latest status=%d body=%q", agrec.Code, agrec.Body.String())
	}
}
