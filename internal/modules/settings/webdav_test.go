package settings

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"testing"

	"golang.org/x/crypto/bcrypt"

	"panel/internal/platform/config"
	"panel/internal/platform/database"
	panelerr "panel/internal/platform/errors"
)

func newTestWebDAVSettingsService(t *testing.T) (*Service, config.Config) {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Config{
		ListenAddress:   ":8443",
		AppDatabase:     dir + "/app.db",
		MetricsDatabase: dir + "/metrics.db",
		DataRoot:        dir,
	}
	store, err := database.Open(cfg)
	if err != nil {
		t.Fatalf("open db: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	if err := store.Migrate(context.Background()); err != nil {
		t.Fatalf("migrate db: %v", err)
	}
	svc, err := NewService(store.AppDB(), cfg)
	if err != nil {
		t.Fatalf("new settings service: %v", err)
	}
	return svc, cfg
}

func assertPanelErrCode(t *testing.T, err error, want string) {
	t.Helper()
	var pe *panelerr.Error
	if !errors.As(err, &pe) || pe.Code != want {
		t.Fatalf("err = %v, want code %q", err, want)
	}
}

func TestWebDAVSettingsLifecycleAndValidation(t *testing.T) {
	svc, _ := newTestWebDAVSettingsService(t)
	ctx := context.Background()

	initial := svc.Runtime().WebDAV
	if initial.Enabled || initial.Endpoint != WebDAVEndpointPrefix || initial.Username != DefaultWebDAVUsername || initial.PasswordConfigured {
		t.Fatalf("unexpected default WebDAV settings: %+v", initial)
	}
	if len(initial.Mounts) != 1 || initial.Mounts[0].ID != WebDAVMountBackups || !initial.Mounts[0].ReadOnly || !initial.Mounts[0].Enabled {
		t.Fatalf("unexpected default WebDAV mounts: %+v", initial.Mounts)
	}

	// Enabling without password must fail with webdav_password_required and not persist.
	enableTrue := true
	_, err := svc.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{Enabled: &enableTrue})
	assertPanelErrCode(t, err, "webdav_password_required")
	if svc.WebDAVEnabled() {
		t.Fatal("failed UpdateWebDAV must not enable WebDAV")
	}

	// Password shorter than 8 characters must fail with invalid_webdav_password.
	shortPass := "1234567"
	_, err = svc.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{Password: &shortPass})
	assertPanelErrCode(t, err, "invalid_webdav_password")

	// Enabling with empty username must fail with invalid_webdav_username.
	emptyUser := "   "
	goodPass := "secret-webdav-pass"
	_, err = svc.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{Enabled: &enableTrue, Username: &emptyUser, Password: &goodPass})
	assertPanelErrCode(t, err, "invalid_webdav_username")

	// Unknown mount must fail with invalid_webdav_mount.
	badMounts := []RuntimeWebDAVMountUpdate{{ID: "unknown-mount", Enabled: true}}
	_, err = svc.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{Mounts: &badMounts})
	assertPanelErrCode(t, err, "invalid_webdav_mount")

	// Valid enable + credentials.
	user := "nas-pull"
	updated, err := svc.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{
		Enabled:  &enableTrue,
		Username: &user,
		Password: &goodPass,
	})
	if err != nil {
		t.Fatalf("UpdateWebDAV failed: %v", err)
	}
	if !updated.WebDAV.Enabled || updated.WebDAV.Username != "nas-pull" || !updated.WebDAV.PasswordConfigured {
		t.Fatalf("unexpected updated WebDAV: %+v", updated.WebDAV)
	}
	if !svc.WebDAVEnabled() || !svc.VerifyWebDAVCredentials("nas-pull", "secret-webdav-pass") || svc.VerifyWebDAVCredentials("nas-pull", "wrong") {
		t.Fatal("VerifyWebDAVCredentials failed")
	}

	// Pointer semantics: updating only mounts preserves enabled/username/password.
	disableBackups := []RuntimeWebDAVMountUpdate{{ID: WebDAVMountBackups, Enabled: false}}
	updated, err = svc.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{Mounts: &disableBackups})
	if err != nil {
		t.Fatalf("UpdateWebDAV mounts failed: %v", err)
	}
	if !updated.WebDAV.Enabled || updated.WebDAV.Username != "nas-pull" || !updated.WebDAV.PasswordConfigured {
		t.Fatalf("mount update should preserve credentials: %+v", updated.WebDAV)
	}
	if svc.WebDAVMountEnabled(WebDAVMountBackups) {
		t.Fatal("expected backups mount to be disabled")
	}
}

func TestWebDAVSettingsMigratesLegacyBackupKeys(t *testing.T) {
	svc, cfg := newTestWebDAVSettingsService(t)
	ctx := context.Background()

	hash, err := bcrypt.GenerateFromPassword([]byte("legacy-pass-123"), bcrypt.MinCost)
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.saveValues(ctx, map[string]string{
		legacyRuntimeSettingBackupWebDAVEnabled:      "true",
		legacyRuntimeSettingBackupWebDAVUsername:     "legacy-backup-user",
		legacyRuntimeSettingBackupWebDAVPasswordHash: string(hash),
	}); err != nil {
		t.Fatal(err)
	}

	reloaded, err := NewService(svc.db, cfg)
	if err != nil {
		t.Fatalf("NewService reload failed: %v", err)
	}
	if !reloaded.WebDAVEnabled() || reloaded.Runtime().WebDAV.Username != "legacy-backup-user" || !reloaded.Runtime().WebDAV.PasswordConfigured {
		t.Fatalf("legacy keys did not load into Runtime.WebDAV: %+v", reloaded.Runtime().WebDAV)
	}
	if !reloaded.VerifyWebDAVCredentials("legacy-backup-user", "legacy-pass-123") {
		t.Fatal("legacy WebDAV credentials should verify after reload")
	}

	// Saving a mount toggle without touching credentials migrates canonical keys including passwordHash.
	disableBackups := []RuntimeWebDAVMountUpdate{{ID: WebDAVMountBackups, Enabled: false}}
	if _, err := reloaded.UpdateWebDAV(ctx, RuntimeWebDAVUpdate{Mounts: &disableBackups}); err != nil {
		t.Fatalf("UpdateWebDAV after legacy load failed: %v", err)
	}
	reloaded2, err := NewService(svc.db, cfg)
	if err != nil {
		t.Fatalf("second reload failed: %v", err)
	}
	if !reloaded2.VerifyWebDAVCredentials("legacy-backup-user", "legacy-pass-123") || reloaded2.WebDAVMountEnabled(WebDAVMountBackups) {
		t.Fatalf("migrated settings did not persist across reload: %+v", reloaded2.Runtime().WebDAV)
	}
}

func TestWebDAVSettingsHandlerPartitionRoute(t *testing.T) {
	svc, _ := newTestWebDAVSettingsService(t)
	mux := http.NewServeMux()
	NewHandler(svc).RegisterRoutes(mux, func(next http.Handler) http.Handler { return next })

	// 422 when enabling without password.
	badBody := bytes.NewBufferString(`{"enabled":true}`)
	req := httptest.NewRequest(http.MethodPut, "/api/v1/settings/runtime/webdav", badBody)
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnprocessableEntity {
		t.Fatalf("PUT invalid webdav status = %d, want 422, body=%s", rec.Code, rec.Body.String())
	}

	// 200 returns full RuntimeSettings with webdav partition updated.
	goodBody := bytes.NewBufferString(`{"enabled":true,"username":"panel-dav","password":"strong-password-99"}`)
	req = httptest.NewRequest(http.MethodPut, "/api/v1/settings/runtime/webdav", goodBody)
	rec = httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusOK {
		t.Fatalf("PUT valid webdav status = %d, want 200, body=%s", rec.Code, rec.Body.String())
	}
	var env struct {
		Data  RuntimeSettings `json:"data"`
		Error json.RawMessage `json:"error"`
	}
	if err := json.Unmarshal(rec.Body.Bytes(), &env); err != nil {
		t.Fatal(err)
	}
	if !env.Data.WebDAV.Enabled || env.Data.WebDAV.Username != "panel-dav" || !env.Data.WebDAV.PasswordConfigured {
		t.Fatalf("unexpected response data: %+v", env.Data.WebDAV)
	}
}
