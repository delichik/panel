package facilityapps

import (
	"bytes"
	"context"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
	"time"

	"panel/internal/modules/applications"
	"panel/internal/modules/certificates/dns"
	"panel/internal/modules/servers"
	"panel/internal/modules/tasks"
	"panel/internal/platform/config"
	storage "panel/internal/platform/database"
	panelerr "panel/internal/platform/errors"
)

func TestFacilityConfigRecordRenamePreservesAssetsAndRendersNewDomain(t *testing.T) {
	svc, trigger := newConfigRecordsTestService(t)
	ctx := context.Background()
	saveConfigRecordGateways(t, svc, "srv-a", "srv-b")
	svc.servers = facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", Host: "10.0.0.11"},
		"srv-b": {ID: "srv-b", Host: "10.0.0.12"},
	}}

	oldRecord := seedConfigRecordForTest(t, svc, "old.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, &configRecordAssetFixture{Name: "site", Content: "v1-html"})
	otherRecord := seedConfigRecordForTest(t, svc, "other.example.test", []string{"srv-b"}, applications.AnyAccessConfig{}, nil)
	if oldRecord.Version != 1 || otherRecord.Version != 1 {
		t.Fatalf("initial versions = %d/%d, want 1/1", oldRecord.Version, otherRecord.Version)
	}
	trigger.reset()

	session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "old.example.test"})
	if err != nil {
		t.Fatalf("begin rename edit session: %v", err)
	}
	patchedDraft := session.Draft
	patchedDraft.Domain = "NEW.Example.Test "
	session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
		Revision:            session.Revision,
		BaseResourceVersion: session.BaseResourceVersion.Value,
		Draft:               patchedDraft,
	})
	if err != nil {
		t.Fatalf("patch rename draft: %v", err)
	}
	preview, err := svc.PreviewFacilityEditSession(ctx, session.ID, session.Revision)
	if err != nil {
		t.Fatalf("preview rename draft: %v", err)
	}
	if facilityDiagnosticsBlock(preview.Diagnostics) {
		t.Fatalf("unexpected blocking diagnostics on rename preview: %#v", preview.Diagnostics)
	}
	result, err := svc.CommitFacilityEditSession(ctx, session.ID, "rename-old-to-new", CommitFacilityEditSessionInput{
		Revision:            session.Revision,
		BaseResourceVersion: session.BaseResourceVersion.Value,
		PreviewToken:        preview.Token.Value,
	})
	if err != nil {
		t.Fatalf("commit rename: %v", err)
	}
	if result.Record.RecordID != "new.example.test" || result.Record.Domain.Domain != "new.example.test" {
		t.Fatalf("committed record identity = %q/%q, want new.example.test", result.Record.RecordID, result.Record.Domain.Domain)
	}
	if result.Record.Version != 2 {
		t.Fatalf("committed version = %d, want 2", result.Record.Version)
	}

	if _, err := svc.GetConfigRecord(ctx, "old.example.test"); !isPanelNotFound(err) {
		t.Fatalf("old record lookup error = %v, want not found", err)
	}
	newRecord := mustGetConfigRecord(t, svc, "new.example.test")
	if newRecord.Version != 2 {
		t.Fatalf("reloaded version = %d, want 2", newRecord.Version)
	}
	assertConfigRecordAssetContent(t, svc, newRecord, "site", "v1-html")

	download, err := svc.GetStaticAssetDownloadForRecord(ctx, "new.example.test", "site")
	if err != nil {
		t.Fatalf("download migrated asset on new record: %v", err)
	}
	raw, err := os.ReadFile(filepath.Join(download.Root, "index.html"))
	if err != nil || string(raw) != "v1-html" {
		t.Fatalf("downloaded asset content = %q err=%v, want v1-html", string(raw), err)
	}
	if _, err := svc.GetStaticAssetDownloadForRecord(ctx, "old.example.test", "site"); !isPanelNotFound(err) {
		t.Fatalf("old record asset lookup error = %v, want not found", err)
	}
	if got := mustGetConfigRecord(t, svc, "other.example.test").Version; got != 1 {
		t.Fatalf("unrelated record version = %d, want 1", got)
	}

	spec, handled, err := svc.RuntimeSpecForServer(ctx, applications.Application{ID: proxyApplicationID}, server.Server{ID: "srv-a"})
	if err != nil || !handled {
		t.Fatalf("runtime spec err=%v handled=%v", err, handled)
	}
	var confContents strings.Builder
	for _, file := range spec.Files {
		if strings.HasPrefix(file.Path, proxyConfigDir+"/") {
			confContents.Write(file.Content)
		}
	}
	rendered := confContents.String()
	if !strings.Contains(rendered, "server_name new.example.test;") {
		t.Fatalf("rendered nginx config missing new.example.test:\n%s", rendered)
	}
	if strings.Contains(rendered, "old.example.test") {
		t.Fatalf("rendered nginx config still contains old.example.test:\n%s", rendered)
	}
}

func TestFacilityConfigRecordRenameConflictsAndStaleVersion(t *testing.T) {
	svc, _ := newConfigRecordsTestService(t)
	ctx := context.Background()
	saveConfigRecordGateways(t, svc, "srv-a")
	svc.apps = facilityTestApplicationRoutesProvider{configs: []applications.ApplicationReverseProxyConfig{{
		ApplicationID:   "app-1",
		ApplicationName: "Storefront",
		Routes:          []applications.ReverseProxyRoute{{Domain: "app.example.test", TargetPort: 8080, OriginServerIDs: []string{"srv-a"}}},
	}}}

	seedConfigRecordForTest(t, svc, "a.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, &configRecordAssetFixture{Name: "site-a", Content: "a"})
	seedConfigRecordForTest(t, svc, "b.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, &configRecordAssetFixture{Name: "site-b", Content: "b"})

	t.Run("validate rejects duplicate facility domain and application domain", func(t *testing.T) {
		session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "a.example.test"})
		if err != nil {
			t.Fatal(err)
		}
		for _, tc := range []struct {
			target string
			code   string
		}{
			{target: "b.example.test", code: "facility_domain_duplicate"},
			{target: "app.example.test", code: "facility_domain_owner_conflict"},
		} {
			draft := session.Draft
			draft.Domain = tc.target
			session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
				Revision:            session.Revision,
				BaseResourceVersion: session.BaseResourceVersion.Value,
				Draft:               draft,
			})
			if err != nil {
				t.Fatalf("patch %s: %v", tc.target, err)
			}
			validation, err := svc.ValidateFacilityEditSession(ctx, session.ID, session.Revision)
			if err != nil {
				t.Fatalf("validate %s: %v", tc.target, err)
			}
			if validation.Valid || len(validation.Diagnostics) == 0 || validation.Diagnostics[0].Code != tc.code {
				t.Fatalf("validate %s = %#v, want code %s", tc.target, validation, tc.code)
			}
		}
	})

	t.Run("commit race into existing target domain fails without corrupting either record", func(t *testing.T) {
		session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "a.example.test"})
		if err != nil {
			t.Fatal(err)
		}
		draft := session.Draft
		draft.Domain = "race.example.test"
		session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
			Revision:            session.Revision,
			BaseResourceVersion: session.BaseResourceVersion.Value,
			Draft:               draft,
		})
		if err != nil {
			t.Fatal(err)
		}
		preview, err := svc.PreviewFacilityEditSession(ctx, session.ID, session.Revision)
		if err != nil {
			t.Fatal(err)
		}
		// 模拟预览通过后、提交前另一个客户端新建了 race.example.test。
		seedConfigRecordForTest(t, svc, "race.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, &configRecordAssetFixture{Name: "site-race", Content: "race"})

		_, err = svc.CommitFacilityEditSession(ctx, session.ID, "race-rename", CommitFacilityEditSessionInput{
			Revision:            session.Revision,
			BaseResourceVersion: session.BaseResourceVersion.Value,
			PreviewToken:        preview.Token.Value,
		})
		assertFacilityPanelError(t, err, "facility_domain_duplicate")
		assertConfigRecordAssetContent(t, svc, mustGetConfigRecord(t, svc, "a.example.test"), "site-a", "a")
		assertConfigRecordAssetContent(t, svc, mustGetConfigRecord(t, svc, "race.example.test"), "site-race", "race")
	})

	t.Run("stale baseResourceVersion rejects rename with resource_version_conflict", func(t *testing.T) {
		session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "a.example.test"})
		if err != nil {
			t.Fatal(err)
		}
		draft := session.Draft
		draft.Domain = "stale-target.example.test"
		session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
			Revision:            session.Revision,
			BaseResourceVersion: session.BaseResourceVersion.Value,
			Draft:               draft,
		})
		if err != nil {
			t.Fatal(err)
		}
		preview, err := svc.PreviewFacilityEditSession(ctx, session.ID, session.Revision)
		if err != nil {
			t.Fatal(err)
		}
		// 模拟另一会话先更新了 a.example.test。
		updatedDraft := configRecordDraftForTest("a.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, &configRecordAssetFixture{Name: "site-a", Content: "a"})
		updatedDraft.Paths = []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://a.example.test/v2", RedirectCode: 302}}
		commitConfigRecordForTest(t, svc, "advance-a", updatedDraft, nil)

		_, err = svc.CommitFacilityEditSession(ctx, session.ID, "stale-rename", CommitFacilityEditSessionInput{
			Revision:            session.Revision,
			BaseResourceVersion: session.BaseResourceVersion.Value,
			PreviewToken:        preview.Token.Value,
		})
		assertFacilityPanelError(t, err, "resource_version_conflict")
		if got := mustGetConfigRecord(t, svc, "a.example.test").Version; got != 2 {
			t.Fatalf("a version = %d, want 2", got)
		}
		if _, err := svc.GetConfigRecord(ctx, "stale-target.example.test"); !isPanelNotFound(err) {
			t.Fatalf("stale target lookup = %v, want not found", err)
		}
	})
}

func TestFacilityConfigRecordRenameSyncsOldAndNewDNS(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	store, err := storage.Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	taskSvc := tasks.NewService(store.AppDB())
	syncer := &fakeDNSProxySyncer{
		zones:   []dns.Domain{{Name: "example.test"}},
		results: []dns.ProxyZoneResult{{Zone: "example.test"}},
	}
	svc := NewService(
		store.AppDB(),
		nil,
		facilityTestServers{items: map[string]server.Server{
			"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
		}},
		nil,
		WithDataRoot(cfg.DataRoot),
		WithDNSProvider(syncer),
		WithTaskService(taskSvc),
		WithApplicationReconcileTrigger(&configRecordReconcileTrigger{}),
	)
	ctx := context.Background()
	saveConfigRecordGateways(t, svc, "srv-a")
	seedConfigRecordForTest(t, svc, "old.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, nil)

	session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "old.example.test"})
	if err != nil {
		t.Fatal(err)
	}
	draft := session.Draft
	draft.Domain = "new.example.test"
	session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
		Revision:            session.Revision,
		BaseResourceVersion: session.BaseResourceVersion.Value,
		Draft:               draft,
	})
	if err != nil {
		t.Fatal(err)
	}
	preview, err := svc.PreviewFacilityEditSession(ctx, session.ID, session.Revision)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.CommitFacilityEditSession(ctx, session.ID, "rename-dns", CommitFacilityEditSessionInput{
		Revision:            session.Revision,
		BaseResourceVersion: session.BaseResourceVersion.Value,
		PreviewToken:        preview.Token.Value,
	}); err != nil {
		t.Fatal(err)
	}

	deadline := time.Now().Add(3 * time.Second)
	for {
		loaded, loadErr := svc.loadConfig(ctx)
		if loadErr != nil {
			t.Fatal(loadErr)
		}
		_, hasOld := loaded.DNSSync["old.example.test"]
		if !hasOld && loaded.DNSSync["new.example.test"].State == DNSSyncSynced {
			break
		}
		if time.Now().After(deadline) {
			t.Fatalf("dns sync did not clean old and sync new: %#v", loaded.DNSSync)
		}
		time.Sleep(25 * time.Millisecond)
	}
	if len(syncer.targets) != 1 {
		t.Fatalf("dns sync targets = %#v, want 1 zone target", syncer.targets)
	}
	names := append([]string(nil), syncer.targets[0].Names...)
	if !containsString(names, "old.example.test") || !containsString(names, "new.example.test") {
		t.Fatalf("dns sync names = %#v, want both old.example.test and new.example.test", names)
	}
	if len(syncer.targets[0].Records) != 1 || syncer.targets[0].Records[0].Name != "new.example.test" {
		t.Fatalf("dns sync records = %#v, want only new.example.test A record", syncer.targets[0].Records)
	}
}

func TestFacilityConfigRecordRenameAndOriginChangeAppliesAllAffectedGateways(t *testing.T) {
	svc, trigger := newConfigRecordsTestService(t)
	ctx := context.Background()
	saveConfigRecordGateways(t, svc, "srv-a", "srv-b")
	seedConfigRecordForTest(t, svc, "old.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, nil)
	trigger.reset()

	session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "old.example.test"})
	if err != nil {
		t.Fatal(err)
	}
	draft := session.Draft
	draft.Domain = "new.example.test"
	draft.OriginServerIDs = []string{"srv-b"}
	session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
		Revision:            session.Revision,
		BaseResourceVersion: session.BaseResourceVersion.Value,
		Draft:               draft,
	})
	if err != nil {
		t.Fatal(err)
	}
	preview, err := svc.PreviewFacilityEditSession(ctx, session.ID, session.Revision)
	if err != nil {
		t.Fatal(err)
	}
	result, err := svc.CommitFacilityEditSession(ctx, session.ID, "rename-move-origin", CommitFacilityEditSessionInput{
		Revision:            session.Revision,
		BaseResourceVersion: session.BaseResourceVersion.Value,
		PreviewToken:        preview.Token.Value,
	})
	if err != nil {
		t.Fatal(err)
	}
	if !reflect.DeepEqual(result.ApplyServerIDs, []string{"srv-a", "srv-b"}) {
		t.Fatalf("applyServerIds = %#v, want [srv-a srv-b]", result.ApplyServerIDs)
	}

	handler := NewHandler(svc)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux, func(next http.Handler) http.Handler { return next })
	payload, _ := json.Marshal(map[string]any{"serverIds": append(append([]string(nil), result.ApplyServerIDs...), "non-gateway")})
	req := httptest.NewRequest(http.MethodPost, "/api/v1/facility-apps/reverse-proxy/config-records/new.example.test/apply", bytes.NewReader(payload))
	req.Header.Set("Content-Type", "application/json")
	rec := httptest.NewRecorder()
	mux.ServeHTTP(rec, req)
	if rec.Code != http.StatusAccepted {
		t.Fatalf("apply status = %d, want 202 (%s)", rec.Code, rec.Body.String())
	}
	triggers := trigger.snapshot()
	if len(triggers) != 1 {
		t.Fatalf("triggered %d reconciles, want 1", len(triggers))
	}
	if got := configRecordTriggerServerIDs(t, triggers[0]); !reflect.DeepEqual(got, []string{"srv-a", "srv-b"}) {
		t.Fatalf("applied gateways = %#v, want [srv-a srv-b]", got)
	}
}

func TestFacilityConfigRecordRenameCrashRecovery(t *testing.T) {
	svc, store, closeStore := newFacilityEditTestService(t)
	defer closeStore()
	trigger := &configRecordReconcileTrigger{}
	svc.reconciler = trigger
	syncer := &fakeDNSProxySyncer{zones: []dns.Domain{{Name: "example.test"}}, results: []dns.ProxyZoneResult{{Zone: "example.test"}}}
	svc.dns = syncer
	svc.tasks = tasks.NewService(store.AppDB())
	svc.servers = facilityTestServers{items: map[string]server.Server{"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"}}}
	ctx := context.Background()
	saveConfigRecordGateways(t, svc, "srv-a")
	seedConfigRecordForTest(t, svc, "recover-old.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, &configRecordAssetFixture{Name: "site", Content: "v1"})

	prepareRenameCrash := func(targetDomain string) (string, string, facilityCommitManifest) {
		session, err := svc.BeginFacilityEditSession(ctx, BeginFacilityEditSessionInput{RecordID: "recover-old.example.test"})
		if err != nil {
			t.Fatal(err)
		}
		draft := session.Draft
		draft.Domain = targetDomain
		session, err = svc.PatchFacilityEditSession(ctx, session.ID, PatchFacilityEditSessionInput{
			Revision:            session.Revision,
			BaseResourceVersion: session.BaseResourceVersion.Value,
			Draft:               draft,
		})
		if err != nil {
			t.Fatal(err)
		}
		session, err = svc.PutFacilityEditAsset(ctx, session.ID, "site", "crash-put-"+targetDomain, FacilityEditAssetInput{
			Revision:          session.Revision,
			ClientOperationID: "crash-put-" + targetDomain,
			Name:              "site",
			Kind:              StaticSourceUploadedFile,
			ContentMode:       "text",
			FileName:          "index.html",
			Content:           []byte("v2-" + targetDomain),
		})
		if err != nil {
			t.Fatal(err)
		}
		var blobDir string
		if err := store.AppDB().QueryRow(`SELECT blob_dir FROM facility_edit_session_assets WHERE session_id=? AND name='site'`, session.ID).Scan(&blobDir); err != nil {
			t.Fatal(err)
		}
		record, err := svc.loadFacilityEditSession(ctx, session.ID)
		if err != nil {
			t.Fatal(err)
		}
		manifest, err := svc.prepareFacilityCommitManifest(record)
		if err != nil {
			t.Fatal(err)
		}
		manifestPath := filepath.Join(svc.facilityEditPath(session.ID), "commit-manifest.json")
		if err := writeFacilityManifest(manifestPath, manifest); err != nil {
			t.Fatal(err)
		}
		past := formatTime(time.Now().UTC().Add(-time.Minute))
		if _, err := store.AppDB().Exec(`UPDATE facility_edit_sessions SET state=?,commit_lease_owner='crashed',commit_lease_expires_at=?,manifest_path=? WHERE id=?`, FacilityEditSessionCommitting, past, manifestPath, session.ID); err != nil {
			t.Fatal(err)
		}
		if err := svc.moveFacilityManifestFiles(&manifest); err != nil {
			t.Fatal(err)
		}
		manifest.FilesMoved = true
		if err := writeFacilityManifest(manifestPath, manifest); err != nil {
			t.Fatal(err)
		}
		return session.ID, blobDir, manifest
	}

	t.Run("pre-db-commit rollback keeps old domain and files", func(t *testing.T) {
		trigger.reset()
		sessionID, blobDir, _ := prepareRenameCrash("recover-rollback.example.test")
		recovered, err := svc.GetFacilityEditSession(ctx, sessionID)
		if err != nil {
			t.Fatal(err)
		}
		if recovered.State != FacilityEditSessionActive {
			t.Fatalf("recovered state = %q, want active", recovered.State)
		}
		if _, err := os.Stat(blobDir); err != nil {
			t.Fatalf("staged blob missing after rollback: %v", err)
		}
		old := mustGetConfigRecord(t, svc, "recover-old.example.test")
		if old.Version != 1 {
			t.Fatalf("old version = %d, want 1", old.Version)
		}
		assertConfigRecordAssetContent(t, svc, old, "site", "v1")
	})

	t.Run("post-db-commit recovery detects renamed domain and syncs dns", func(t *testing.T) {
		trigger.reset()
		sessionID, _, manifest := prepareRenameCrash("recover-new.example.test")
		if err := svc.commitFacilityManifestDB(ctx, manifest); err != nil {
			t.Fatal(err)
		}
		recovered, err := svc.GetFacilityEditSession(ctx, sessionID)
		if err != nil {
			t.Fatal(err)
		}
		if recovered.State != FacilityEditSessionCommitted || recovered.CommitResult == nil {
			t.Fatalf("recovered session = %#v, want committed", recovered)
		}
		if recovered.CommitResult.Record.RecordID != "recover-new.example.test" || recovered.CommitResult.Record.Version != 2 {
			t.Fatalf("recovered record = %#v", recovered.CommitResult.Record)
		}
		assertConfigRecordAssetContent(t, svc, mustGetConfigRecord(t, svc, "recover-new.example.test"), "site", "v2-recover-new.example.test")
		if triggers := trigger.snapshot(); len(triggers) != 1 {
			t.Fatalf("recovery triggers = %d, want 1", len(triggers))
		}
		var rawSync string
		if err := store.AppDB().QueryRow(`SELECT dns_sync_json FROM facility_app_configs WHERE id=?`, ReverseProxyID).Scan(&rawSync); err != nil {
			t.Fatal(err)
		}
		var syncMap map[string]DNSSyncState
		_ = json.Unmarshal([]byte(rawSync), &syncMap)
		if syncMap["recover-new.example.test"].State != DNSSyncPending || syncMap["recover-old.example.test"].State != DNSSyncPending {
			t.Fatalf("expected recovery to enqueue dns sync for old+new domains, got %#v", syncMap)
		}
		var _ = panelerr.Error{}
	})
}
