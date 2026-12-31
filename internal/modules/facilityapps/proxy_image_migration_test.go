package facilityapps

import (
	"context"
	"strings"
	"testing"
	"time"
)

func TestManagedProxyImageReferenceResetsLegacyImageLine(t *testing.T) {
	for _, input := range []string{
		"",
		"nginx:1.28-alpine",
		"nginx:1.28-alpine@sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
		"registry.example.com/team/nginx:1.28-alpine",
	} {
		if got := managedProxyImageReference(input); got != supportedProxyImage {
			t.Fatalf("managedProxyImageReference(%q) = %q, want %q", input, got, supportedProxyImage)
		}
	}
	repository := strings.SplitN(supportedProxyImage, ":", 2)[0]
	pinned := repository + "@sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"
	if got := managedProxyImageReference(pinned); got != pinned {
		t.Fatalf("current line pinned digest must be preserved, got %q", got)
	}
}

func TestMigrateLegacyProxyImageState(t *testing.T) {
	svc, store, closeStore := newFacilityEditTestService(t)
	defer closeStore()
	seedP1ProxyGateway(t, svc)
	ctx := context.Background()
	now := formatTime(time.Now().UTC())
	if _, err := store.AppDB().ExecContext(ctx, `
		INSERT INTO facility_proxy_image_states(
			server_id, reference, target_digest, observed_digest, previous_digest, status,
			pinned, last_error, checked_at, updated_at, auto_update_failures, failed_digest, image_version
		) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
	`, "srv-p1", "nginx:1.28-alpine", "sha256:old-target", "sha256:old-observed", "sha256:old-previous",
		ProxyImageStatusUpToDate, 1, "old failure", now, now, 3, "sha256:failed", "1.28.3"); err != nil {
		t.Fatalf("seed legacy proxy image state: %v", err)
	}
	// 启动迁移必须把旧镜像线状态重置为当前受管 OpenResty 线。
	if !svc.migrateLegacyProxyImageStates(ctx) {
		t.Fatal("legacy image state migration should report a change")
	}
	if svc.migrateLegacyProxyImageStates(ctx) {
		t.Fatal("image state migration must be idempotent")
	}
	state, err := svc.loadProxyImageState(ctx, "srv-p1")
	if err != nil {
		t.Fatalf("load migrated state: %v", err)
	}
	if state.Reference != supportedProxyImage || state.TargetDigest != "" || state.ObservedDigest != "" ||
		state.PreviousDigest != "" || state.Status != ProxyImageStatusUnknown || state.Pinned ||
		state.LastError != "" || state.AutoUpdateFailures != 0 || state.FailedDigest != "" || state.ImageVersion != "" {
		t.Fatalf("migrated state = %+v", state)
	}
}
