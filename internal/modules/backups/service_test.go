package backups

import (
	"os"
	"path/filepath"
	"testing"
)

func TestSavePendingRestoreSchedulesContainerRestart(t *testing.T) {
	dir := t.TempDir()
	appDatabase := filepath.Join(dir, "db", "app.db")
	writeMaintenanceAdmin(t, appDatabase)
	archive := filepath.Join(dir, "backup.panel-backup")
	sourceRoot := t.TempDir()
	if err := os.MkdirAll(sourceRoot, 0700); err != nil {
		t.Fatal(err)
	}
	raw, _, err := buildArchive(ArchiveConfig{
		DataRoot:     sourceRoot,
		PanelVersion: "test",
	}, false)
	if err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(archive, raw, 0600); err != nil {
		t.Fatal(err)
	}
	restarter := &fakeRestarter{supported: true}
	svc := NewService(ArchiveConfig{DataRoot: dir, AppDatabase: appDatabase}, WithRestarter(restarter))

	resp, err := svc.SavePendingRestore(archive, "")
	if err != nil {
		t.Fatal(err)
	}
	if !resp.Pending || !resp.RestartSupported {
		t.Fatalf("unexpected response: %+v", resp)
	}
	if restarter.calls != 1 {
		t.Fatalf("expected one scheduled restart, got %d", restarter.calls)
	}
	if _, err := os.Stat(filepath.Join(pendingDir(dir), "pending.json")); err != nil {
		t.Fatalf("expected pending restore marker: %v", err)
	}
	marker, err := readPending(dir)
	if err != nil {
		t.Fatal(err)
	}
	if marker.MaintenanceAuth == nil || marker.MaintenanceAuth.Username != "admin" || marker.MaintenanceAuth.PasswordHash == "" {
		t.Fatalf("expected restore pending to contain maintenance credential snapshot, got %+v", marker.MaintenanceAuth)
	}
}

type fakeRestarter struct {
	supported bool
	calls     int
	modes     []string
}

func (r *fakeRestarter) Supported() bool { return r.supported }
func (r *fakeRestarter) RestartSoon(mode string) {
	r.calls++
	r.modes = append(r.modes, mode)
}
