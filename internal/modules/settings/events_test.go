package settings

import (
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"panel/internal/platform/config"
	"panel/internal/platform/database"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/eventpolicy"
	"panel/internal/platform/notifications"
)

func newTestEventsSettingsService(t *testing.T) (*Service, *database.Store) {
	t.Helper()
	t.Cleanup(eventpolicy.ResetForTest)
	t.Cleanup(notifications.ResetForTest)

	dir := t.TempDir()
	cfg := config.Config{
		ListenAddress: ":8443",
		AppDatabase:   dir + "/app.db",
		MetricsDatabase: dir + "/metrics.db",
		DataRoot:      dir,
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
	return svc, store
}

func TestEventsSettingsDefaultsAndCatalog(t *testing.T) {
	svc, _ := newTestEventsSettingsService(t)
	rt := svc.Runtime()

	if rt.Events.NotifyMinLevel != eventpolicy.LevelInfo {
		t.Fatalf("default notifyMinLevel = %q, want info", rt.Events.NotifyMinLevel)
	}
	if len(rt.Events.LevelOverrides) != 0 {
		t.Fatalf("default levelOverrides = %#v, want empty", rt.Events.LevelOverrides)
	}
	if len(rt.Events.Catalog) == 0 {
		t.Fatal("events catalog must be populated")
	}
	if got := eventpolicy.NotifyMinLevel(); got != eventpolicy.LevelInfo {
		t.Fatalf("eventpolicy.NotifyMinLevel() = %q, want info", got)
	}
}

func TestUpdateEventsPartitionPersistenceAndHotReload(t *testing.T) {
	svc, store := newTestEventsSettingsService(t)
	ctx := context.Background()

	// Update notifyMinLevel and overrides; default-matching override should be stripped.
	minWarn := "warn"
	overrides := map[string]string{
		"server_agent_check":  "info",  // default is debug -> kept
		"server_agent_deploy": "debug", // default is info -> kept
		"server_restart":      "warn",  // matches default warn -> omitted
	}
	updated, err := svc.UpdateEvents(ctx, RuntimeEventsUpdate{
		NotifyMinLevel: &minWarn,
		LevelOverrides: &overrides,
	})
	if err != nil {
		t.Fatalf("UpdateEvents failed: %v", err)
	}
	if updated.Events.NotifyMinLevel != "warn" {
		t.Fatalf("notifyMinLevel = %q, want warn", updated.Events.NotifyMinLevel)
	}
	if len(updated.Events.LevelOverrides) != 2 ||
		updated.Events.LevelOverrides["server_agent_check"] != "info" ||
		updated.Events.LevelOverrides["server_agent_deploy"] != "debug" {
		t.Fatalf("levelOverrides = %#v, want 2 cleaned entries", updated.Events.LevelOverrides)
	}

	// Verify hot-reload to eventpolicy and notifications hub.
	if eventpolicy.NotifyMinLevel() != "warn" {
		t.Fatalf("hot-reloaded notifyMinLevel = %q, want warn", eventpolicy.NotifyMinLevel())
	}
	if got := eventpolicy.ResolveLevel("server_agent_check", "debug", false); got != "info" {
		t.Fatalf("hot-reloaded server_agent_check = %q, want info", got)
	}
	hub := notifications.NewHub()
	hub.PublishProcess(notifications.ProcessEvent{EventID: "e-info", Module: "tasks", State: "running", Level: "info"})
	hub.PublishProcess(notifications.ProcessEvent{EventID: "e-warn", Module: "tasks", State: "running", Level: "warn"})
	items, cursor := hub.Wait(ctx, 1, 0)
	if cursor != 1 || len(items) != 0 {
		// seq 1 is e-warn; waiting after 0 establishes baseline 1.
		_, base := hub.Wait(ctx, 0, 0)
		if base != 1 {
			t.Fatalf("hub base seq = %d, want 1 (only warn published)", base)
		}
	}

	// Pointer omission semantics: updating only notifyMinLevel preserves levelOverrides.
	minOff := "off"
	updated, err = svc.UpdateEvents(ctx, RuntimeEventsUpdate{NotifyMinLevel: &minOff})
	if err != nil {
		t.Fatalf("UpdateEvents partial failed: %v", err)
	}
	if updated.Events.NotifyMinLevel != "off" || len(updated.Events.LevelOverrides) != 2 {
		t.Fatalf("partial update result = %#v", updated.Events)
	}

	// Explicit empty map clears all overrides.
	empty := map[string]string{}
	updated, err = svc.UpdateEvents(ctx, RuntimeEventsUpdate{LevelOverrides: &empty})
	if err != nil {
		t.Fatalf("UpdateEvents clear overrides failed: %v", err)
	}
	if len(updated.Events.LevelOverrides) != 0 || updated.Events.NotifyMinLevel != "off" {
		t.Fatalf("clear overrides result = %#v", updated.Events)
	}

	// Reload from DB (simulates restart).
	reloaded, err := NewService(store.AppDB(), svc.cfg)
	if err != nil {
		t.Fatalf("reload service: %v", err)
	}
	if reloaded.Runtime().Events.NotifyMinLevel != "off" || len(reloaded.Runtime().Events.LevelOverrides) != 0 {
		t.Fatalf("reloaded events = %#v", reloaded.Runtime().Events)
	}
}

func TestUpdateEventsValidationRejectsInvalidInputs(t *testing.T) {
	svc, _ := newTestEventsSettingsService(t)
	h := NewHandler(svc)

	cases := []struct {
		name     string
		body     string
		wantCode string
	}{
		{
			name:     "invalid notifyMinLevel",
			body:     `{"notifyMinLevel":"verbose"}`,
			wantCode: "invalid_event_notify_min_level",
		},
		{
			name:     "unknown event key",
			body:     `{"levelOverrides":{"nonexistent_event":"warn"}}`,
			wantCode: "invalid_event_type",
		},
		{
			name:     "invalid override level",
			body:     `{"levelOverrides":{"server_agent_check":"off"}}`,
			wantCode: "invalid_event_level",
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := httptest.NewRequest(http.MethodPut, "/api/v1/settings/runtime/events", strings.NewReader(tc.body))
			rec := httptest.NewRecorder()
			h.UpdateEvents(rec, req)
			if rec.Code != http.StatusUnprocessableEntity {
				t.Fatalf("status = %d, want 422; body=%s", rec.Code, rec.Body.String())
			}
			var payload struct {
				Error struct {
					Code string `json:"code"`
				} `json:"error"`
			}
			if err := json.Unmarshal(rec.Body.Bytes(), &payload); err != nil {
				t.Fatalf("decode error body: %v", err)
			}
			if payload.Error.Code != tc.wantCode {
				t.Fatalf("error code = %q, want %q", payload.Error.Code, tc.wantCode)
			}
			// Must remain untouched.
			if svc.Runtime().Events.NotifyMinLevel != "info" || len(svc.Runtime().Events.LevelOverrides) != 0 {
				t.Fatalf("invalid update mutated runtime settings: %#v", svc.Runtime().Events)
			}
		})
	}
	_ = panelerr.Validation
}
