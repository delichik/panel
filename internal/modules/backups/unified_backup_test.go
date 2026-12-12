package backups

import (
	"archive/zip"
	"bytes"
	"context"
	"errors"
	"io"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/internal/modules/settings"
	"panel/internal/modules/tasks"
	"panel/internal/platform/config"
	"panel/internal/platform/database"
	platformevents "panel/internal/platform/events"
	"panel/internal/platform/logging"
	"panel/internal/platform/maintenance"
)

type fakeBackupSettings struct {
	rt       settings.RuntimeSettings
	password string
}

func (f *fakeBackupSettings) Runtime() settings.RuntimeSettings { return f.rt }
func (f *fakeBackupSettings) BackupPassword() (string, bool, error) {
	return f.password, f.password != "", nil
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

func TestBackupReadOnlyFSAndVirtualLatestDir(t *testing.T) {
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

	fs := NewReadOnlyFS(dataRoot)
	ctx := context.Background()

	// Mutating operations must fail with permission error.
	if err := fs.Mkdir(ctx, "/newdir", 0o700); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("Mkdir err = %v, want ErrPermission", err)
	}
	if err := fs.RemoveAll(ctx, "/system/system-test.panel-backup"); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("RemoveAll err = %v, want ErrPermission", err)
	}
	if err := fs.Rename(ctx, "/system/system-test.panel-backup", "/system/x"); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("Rename err = %v, want ErrPermission", err)
	}
	if _, err := fs.OpenFile(ctx, "/system/new.txt", os.O_CREATE|os.O_WRONLY, 0o600); !errors.Is(err, os.ErrPermission) {
		t.Fatalf("OpenFile write err = %v, want ErrPermission", err)
	}

	// Hidden/temp file must be invisible.
	if _, err := fs.Stat(ctx, "/system/.in-progress.tmp"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("hidden file Stat err = %v, want ErrNotExist", err)
	}

	// Per-directory latest aliases must no longer exist.
	if _, err := fs.Stat(ctx, "/system/latest.panel-backup"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy system latest alias Stat err = %v, want ErrNotExist", err)
	}

	// Add a newer system backup and verify /latest/system.panel-backup resolves to newest.
	if err := os.WriteFile(filepath.Join(sysDir, "system-zzzz-newer.panel-backup"), []byte("newer-system-data"), 0o600); err != nil {
		t.Fatal(err)
	}
	info, err := fs.Stat(ctx, "/latest")
	if err != nil || !info.IsDir() || info.Name() != WebDAVLatestDirName {
		t.Fatalf("latest dir Stat = %+v err=%v", info, err)
	}
	f, err := fs.OpenFile(ctx, "/latest/"+WebDAVLatestSystemFilename, os.O_RDONLY, 0)
	if err != nil {
		t.Fatalf("OpenFile system latest failed: %v", err)
	}
	data, err := io.ReadAll(f)
	_ = f.Close()
	if err != nil || string(data) != "newer-system-data" {
		t.Fatalf("read system latest = %q err=%v", string(data), err)
	}

	// The real system directory lists only archives and hides the temp file.
	df, err := fs.OpenFile(ctx, "/system", os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	entries, err := df.Readdir(-1)
	_ = df.Close()
	if err != nil {
		t.Fatal(err)
	}
	names := make(map[string]bool, len(entries))
	for _, entry := range entries {
		names[entry.Name()] = true
	}
	if !names["system-test.panel-backup"] || !names["system-zzzz-newer.panel-backup"] || names[WebDAVLatestSystemFilename] || names[".in-progress.tmp"] {
		t.Fatalf("unexpected system dir entries: %+v", names)
	}

	// Application latest resolves through the shared latest directory.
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
	if _, err := fs.Stat(ctx, "/apps/wiki-1234/latest.app-backup"); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy app latest alias Stat err = %v, want ErrNotExist", err)
	}
	af, err := fs.OpenFile(ctx, "/latest/wiki-1234"+WebDAVLatestAppSuffix, os.O_RDONLY, 0)
	if err != nil {
		t.Fatalf("OpenFile app latest failed: %v", err)
	}
	appData, err := io.ReadAll(af)
	_ = af.Close()
	if err != nil || string(appData) != "new-app" {
		t.Fatalf("read app latest = %q err=%v", string(appData), err)
	}

	// The latest directory contains exactly one stable entry per source.
	lf, err := fs.OpenFile(ctx, "/latest", os.O_RDONLY, 0)
	if err != nil {
		t.Fatalf("OpenFile latest dir failed: %v", err)
	}
	latestEntries, err := lf.Readdir(-1)
	_ = lf.Close()
	if err != nil {
		t.Fatal(err)
	}
	latestNames := make(map[string]bool, len(latestEntries))
	for _, entry := range latestEntries {
		latestNames[entry.Name()] = true
	}
	if len(latestNames) != 2 || !latestNames[WebDAVLatestSystemFilename] || !latestNames["wiki-1234"+WebDAVLatestAppSuffix] {
		t.Fatalf("unexpected latest dir entries: %+v", latestNames)
	}

	// The mount root exposes the virtual latest directory.
	rf, err := fs.OpenFile(ctx, "/", os.O_RDONLY, 0)
	if err != nil {
		t.Fatal(err)
	}
	rootEntries, err := rf.Readdir(-1)
	_ = rf.Close()
	if err != nil {
		t.Fatal(err)
	}
	rootNames := make(map[string]bool, len(rootEntries))
	for _, entry := range rootEntries {
		rootNames[entry.Name()] = true
	}
	if !rootNames[WebDAVLatestDirName] {
		t.Fatalf("root entries missing latest dir: %+v", rootNames)
	}
}

func TestAppsBackupTaskEventErrorVisibility(t *testing.T) {
	ctx := context.Background()
	cfg, store := openTestBackupStore(t)

	evStore := platformevents.NewStore(store.LogDB())
	logging.SetContextStore(evStore)
	defer logging.SetContextStore(nil)

	taskSvc := tasks.NewService(store.AppDB())
	settingsStub := &fakeBackupSettings{
		rt: settings.RuntimeSettings{
			Backup: settings.RuntimeBackupSettings{AppsEnabled: true, RetentionCount: 3},
		},
		password: "task-test-password",
	}

	// Case 1: 0 eligible apps -> completes cleanly with HadError=false (no false-positive from "0 failed").
	provider := &fakeAppBackupProvider{zipPayload: samplePersistentZip(t)}
	svc := NewService(ArchiveConfig{
		DataRoot:     cfg.DataRoot,
		AppDatabase:  cfg.AppDatabase,
		PanelVersion: "1.0.0",
	}, WithDB(store.AppDB()), WithSettings(settingsStub), WithAppProvider(provider))
	svc.RegisterTasks(taskSvc)

	task1, _, err := tasks.NewManager(taskSvc).Create(ctx, tasks.CreateInput{
		Type:         TaskTypeBackupApps,
		ResourceType: "application",
		ResourceID:   "applications-backup",
		TriggerType:  "user",
		Summary:      "Manual application data backup",
		ParamsJSON:   `{"trigger":"manual"}`,
	}, tasks.Trigger{Type: "user", Manual: true})
	if err != nil {
		t.Fatalf("create task1: %v", err)
	}
	if err := tasks.NewManager(taskSvc).Run(ctx, task1); err != nil {
		t.Fatalf("run task1: %v", err)
	}
	ev1, err := evStore.Get(ctx, task1.ID)
	if err != nil {
		t.Fatalf("get event1: %v", err)
	}
	if ev1.HadError {
		t.Fatalf("expected HadError=false when 0 apps failed, got HadError=true (summary=%q)", ev1.Summary)
	}
	if ev1.State != "succeeded" {
		t.Fatalf("expected state=succeeded, got %q", ev1.State)
	}

	// Case 2: enabled app succeeds -> completes cleanly with HadError=false.
	provider.targets = []AppBackupTarget{{
		ApplicationID:   "app-1",
		ApplicationName: "Wiki",
		BackupEnabled:   true,
		HasPersistent:   true,
		ServerID:        "srv-1",
		ContainerID:     "cid-1",
		IsRunning:       true,
	}}
	task2, _, err := tasks.NewManager(taskSvc).Create(ctx, tasks.CreateInput{
		Type:         TaskTypeBackupApps,
		ResourceType: "application",
		ResourceID:   "applications-backup",
		TriggerType:  "user",
		Summary:      "Manual application data backup",
		ParamsJSON:   `{"trigger":"manual"}`,
	}, tasks.Trigger{Type: "user", Manual: true})
	if err != nil {
		t.Fatalf("create task2: %v", err)
	}
	if err := tasks.NewManager(taskSvc).Run(ctx, task2); err != nil {
		t.Fatalf("run task2: %v", err)
	}
	ev2, err := evStore.Get(ctx, task2.ID)
	if err != nil {
		t.Fatalf("get event2: %v", err)
	}
	if ev2.HadError || ev2.State != "succeeded" {
		t.Fatalf("expected clean success event, got state=%q hadError=%v summary=%q", ev2.State, ev2.HadError, ev2.Summary)
	}

	// Case 3: enabled app fails -> event fails with HadError=true and includes the actual failure detail.
	provider.streamErr = errors.New("agent unreachable on srv-1")
	task3, _, err := tasks.NewManager(taskSvc).Create(ctx, tasks.CreateInput{
		Type:         TaskTypeBackupApps,
		ResourceType: "application",
		ResourceID:   "applications-backup",
		TriggerType:  "user",
		Summary:      "Manual application data backup",
		ParamsJSON:   `{"trigger":"manual"}`,
	}, tasks.Trigger{Type: "user", Manual: true})
	if err != nil {
		t.Fatalf("create task3: %v", err)
	}
	if err := tasks.NewManager(taskSvc).Run(ctx, task3); err != nil {
		t.Fatalf("run task3: %v", err)
	}
	ev3, err := evStore.Get(ctx, task3.ID)
	if err != nil {
		t.Fatalf("get event3: %v", err)
	}
	if !ev3.HadError || ev3.State != "failed" {
		t.Fatalf("expected failed event, got state=%q hadError=%v", ev3.State, ev3.HadError)
	}
	if !strings.Contains(ev3.Summary, "agent unreachable on srv-1") {
		t.Fatalf("expected event summary to contain actual error detail, got %q", ev3.Summary)
	}
}
