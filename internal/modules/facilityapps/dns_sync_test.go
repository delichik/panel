package facilityapps

import (
	"context"
	"encoding/json"
	"errors"
	"path/filepath"
	"testing"
	"time"

	"panel/internal/modules/applications"
	"panel/internal/modules/certificates/dns"
	"panel/internal/modules/servers"
	"panel/internal/modules/tasks"
	"panel/internal/platform/config"
	storage "panel/internal/platform/database"
)

type fakeDNSProxySyncer struct {
	zones   []dns.Domain
	targets []dns.ProxyRecordTarget
	results []dns.ProxyZoneResult
	err     error
	onSync  func()
}

func (f *fakeDNSProxySyncer) ListDomains(ctx context.Context) ([]dns.Domain, error) {
	return f.zones, nil
}

func (f *fakeDNSProxySyncer) SyncProxyRecords(ctx context.Context, targets []dns.ProxyRecordTarget) ([]dns.ProxyZoneResult, error) {
	f.targets = targets
	if f.onSync != nil {
		f.onSync()
	}
	if f.err != nil {
		return nil, f.err
	}
	return f.results, nil
}

func TestAffectedFacilityDomainsIgnoresPathOnlyChanges(t *testing.T) {
	previous := ReverseProxyConfig{Domains: []FacilityRouteDomain{{
		Domain: "app.example.test", OriginServerIDs: []string{"srv-a"},
		Paths: []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://old.example.test"}},
	}}}
	next := ReverseProxyConfig{Domains: []FacilityRouteDomain{{
		Domain: "app.example.test", OriginServerIDs: []string{"srv-a"},
		Paths: []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://new.example.test"}},
	}}}
	if affected := affectedFacilityDomains(previous, next); len(affected) != 0 {
		t.Fatalf("path-only change should not affect DNS: %#v", affected)
	}
}

func TestAffectedFacilityDomainsTracksServerChanges(t *testing.T) {
	previous := ReverseProxyConfig{
		Domains: []FacilityRouteDomain{{Domain: "app.example.test", OriginServerIDs: []string{"srv-a"}}},
	}
	next := ReverseProxyConfig{
		Domains: []FacilityRouteDomain{{Domain: "app.example.test", OriginServerIDs: []string{"srv-a", "srv-b"}}},
	}
	affected := affectedFacilityDomains(previous, next)
	if len(affected) != 1 || affected[0] != "app.example.test" {
		t.Fatalf("affected = %#v", affected)
	}
}

func TestDNSSyncDomainsOnSaveIncludesEveryCurrentDomain(t *testing.T) {
	previous := ReverseProxyConfig{Domains: []FacilityRouteDomain{
		{Domain: "app.example.test", OriginServerIDs: []string{"srv-a"}},
		{Domain: "gone.example.test", OriginServerIDs: []string{"srv-a"}},
	}}
	next := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a", "srv-b"},
		Domains: []FacilityRouteDomain{
			{Domain: "app.example.test", OriginServerIDs: []string{"srv-a"}},
			{Domain: "new.example.test", OriginServerIDs: []string{"srv-b"}},
		},
	}
	got := dnsSyncDomainsOnSave(previous, next)
	want := []string{"app.example.test", "gone.example.test", "new.example.test"}
	if len(got) != len(want) {
		t.Fatalf("domains = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("domains = %#v, want %#v", got, want)
		}
	}
}

func TestDNSSyncDomainsOnSaveIncludesApplicationRoutes(t *testing.T) {
	previous := ReverseProxyConfig{
		ApplicationRoutes: []applications.ApplicationReverseProxyConfig{{
			Routes: []applications.ReverseProxyRoute{{Domain: "old-app.example.test", OriginServerIDs: []string{"srv-a"}}},
		}},
	}
	next := ReverseProxyConfig{
		Domains: []FacilityRouteDomain{{Domain: "facility.example.test", OriginServerIDs: []string{"srv-a"}}},
		ApplicationRoutes: []applications.ApplicationReverseProxyConfig{{
			Routes: []applications.ReverseProxyRoute{{Domain: "user-app.example.test", OriginServerIDs: []string{"srv-b"}}},
		}},
	}
	got := dnsSyncDomainsOnSave(previous, next)
	want := []string{"facility.example.test", "old-app.example.test", "user-app.example.test"}
	if len(got) != len(want) {
		t.Fatalf("domains = %#v, want %#v", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("domains = %#v, want %#v", got, want)
		}
	}
}

func TestDomainDNSServersUsesAnyAccessDeploymentServers(t *testing.T) {
	cfg := ReverseProxyConfig{DeploymentServers: []string{"srv-a", "srv-b", "srv-c"}}
	domain := FacilityRouteDomain{OriginServerIDs: []string{"srv-a"}}
	if got := domainDNSServers(cfg, domain); len(got) != 1 || got[0] != "srv-a" {
		t.Fatalf("origins = %#v", got)
	}
	domain.AnyAccess = applications.AnyAccessConfig{Enabled: true}
	if got := domainDNSServers(cfg, domain); len(got) != 3 {
		t.Fatalf("any access servers = %#v", got)
	}
	domain.AnyAccess = applications.AnyAccessConfig{Enabled: true, OriginNoServe: true}
	if got := domainDNSServers(cfg, domain); len(got) != 2 || got[0] != "srv-b" || got[1] != "srv-c" {
		t.Fatalf("any access originNoServe all relays = %#v", got)
	}
	domain.AnyAccess = applications.AnyAccessConfig{Enabled: true, OriginNoServe: true, RelayServerIDs: []string{"srv-b"}}
	if got := domainDNSServers(cfg, domain); len(got) != 1 || got[0] != "srv-b" {
		t.Fatalf("any access originNoServe selected relay = %#v", got)
	}
}

func TestAffectedFacilityDomainsTracksOriginNoServeChanges(t *testing.T) {
	previous := ReverseProxyConfig{
		Domains: []FacilityRouteDomain{{
			Domain:          "app.example.test",
			OriginServerIDs: []string{"srv-a"},
			AnyAccess:       applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin},
		}},
	}
	next := ReverseProxyConfig{
		Domains: []FacilityRouteDomain{{
			Domain:          "app.example.test",
			OriginServerIDs: []string{"srv-a"},
			AnyAccess:       applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin, OriginNoServe: true},
		}},
	}
	affected := affectedFacilityDomains(previous, next)
	if len(affected) != 1 || affected[0] != "app.example.test" {
		t.Fatalf("affected = %#v", affected)
	}
}

func TestMatchProxyZonePrefersLongestZone(t *testing.T) {
	zones := []string{"test", "example.test", "api.example.test"}
	if got := matchProxyZone(zones, "app.api.example.test"); got != "api.example.test" {
		t.Fatalf("zone = %q", got)
	}
	if got := matchProxyZone(zones, "example.test"); got != "example.test" {
		t.Fatalf("zone = %q", got)
	}
	if got := matchProxyZone(zones, "*.example.test"); got != "example.test" {
		t.Fatalf("wildcard zone = %q", got)
	}
	if got := matchProxyZone(zones, "other.net"); got != "" {
		t.Fatalf("unmanaged zone = %q", got)
	}
}

func TestRunDNSSyncPersistsPerDomainStatus(t *testing.T) {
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
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
		"srv-b": {ID: "srv-b", IPv6: "2001:db8::10"},
	}}, nil, WithDataRoot(cfg.DataRoot))
	syncer := &fakeDNSProxySyncer{
		zones:   []dns.Domain{{Name: "example.test"}},
		results: []dns.ProxyZoneResult{{Zone: "example.test"}},
	}
	svc.dns = syncer
	ctx := context.Background()

	config := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a", "srv-b"},
		Domains: []FacilityRouteDomain{{
			Domain: "app.example.test", OriginServerIDs: []string{"srv-a"},
			Paths: []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://target.example.test"}},
		}},
	}
	if err := svc.saveConfig(ctx, config); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(ctx, []string{"app.example.test"}, false); err != nil {
		t.Fatal(err)
	}
	loaded, err := svc.loadConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.DNSSync["app.example.test"].State != DNSSyncSynced {
		t.Fatalf("dns sync = %#v", loaded.DNSSync)
	}
	if len(syncer.targets) != 1 || len(syncer.targets[0].Records) != 1 || syncer.targets[0].Records[0].Value != "203.0.113.10" {
		t.Fatalf("targets = %#v", syncer.targets)
	}

	syncer.err = errors.New("provider failed")
	if err := svc.runDNSSync(ctx, []string{"app.example.test"}, false); err == nil {
		t.Fatal("expected provider failure")
	}
	loaded, _ = svc.loadConfig(ctx)
	if loaded.DNSSync["app.example.test"].State != DNSSyncFailed {
		t.Fatalf("dns sync after failure = %#v", loaded.DNSSync)
	}
}

func TestRunDNSSyncSkipsServersWithoutAddresses(t *testing.T) {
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
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a"},
	}}, nil, WithDataRoot(cfg.DataRoot))
	syncer := &fakeDNSProxySyncer{zones: []dns.Domain{{Name: "example.test"}}}
	svc.dns = syncer
	config := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
		Domains: []FacilityRouteDomain{{
			Domain: "app.example.test", OriginServerIDs: []string{"srv-a"},
			Paths: []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://target.example.test"}},
		}},
	}
	if err := svc.saveConfig(context.Background(), config); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(context.Background(), []string{"app.example.test"}, false); err != nil {
		t.Fatal(err)
	}
	loaded, err := svc.loadConfig(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if loaded.DNSSync["app.example.test"].State != DNSSyncSkipped {
		t.Fatalf("dns sync = %#v", loaded.DNSSync)
	}
}

type facilityTestServersListError struct{}

func (facilityTestServersListError) List(context.Context) ([]server.Server, error) {
	return nil, errors.New("server list failed")
}

func (facilityTestServersListError) Get(context.Context, string) (server.Server, error) {
	return server.Server{}, errors.New("server not found")
}

func TestRunDNSSyncFailsWhenServerListErrors(t *testing.T) {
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
	svc := NewService(store.AppDB(), nil, facilityTestServersListError{}, nil, WithDataRoot(cfg.DataRoot))
	syncer := &fakeDNSProxySyncer{zones: []dns.Domain{{Name: "example.test"}}}
	svc.dns = syncer
	ctx := context.Background()
	config := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
		Domains:           []FacilityRouteDomain{{Domain: "app.example.test", OriginServerIDs: []string{"srv-a"}}},
	}
	if err := svc.saveConfig(ctx, config); err != nil {
		t.Fatal(err)
	}
	now := formatTime(time.Now().UTC())
	if err := svc.setDNSSyncStates(ctx, map[string]DNSSyncState{"app.example.test": {State: DNSSyncPending, UpdatedAt: now}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(ctx, []string{"app.example.test"}, false); err == nil {
		t.Fatal("expected server list error to fail the sync")
	}
	loaded, err := svc.loadConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.DNSSync["app.example.test"].State != DNSSyncPending {
		t.Fatalf("dns sync must remain pending after server list failure, got %#v", loaded.DNSSync["app.example.test"])
	}
	if len(syncer.targets) != 0 {
		t.Fatalf("no DNS provider call should happen when server list fails, got %#v", syncer.targets)
	}
}

func TestRunDNSSyncMergesPendingDomains(t *testing.T) {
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
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
	}}, nil, WithDataRoot(cfg.DataRoot))
	syncer := &fakeDNSProxySyncer{
		zones:   []dns.Domain{{Name: "example.test"}},
		results: []dns.ProxyZoneResult{{Zone: "example.test"}},
	}
	svc.dns = syncer
	ctx := context.Background()
	config := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
		Domains: []FacilityRouteDomain{
			{Domain: "app.example.test", OriginServerIDs: []string{"srv-a"}},
			{Domain: "extra.example.test", OriginServerIDs: []string{"srv-a"}},
		},
	}
	if err := svc.saveConfig(ctx, config); err != nil {
		t.Fatal(err)
	}
	now := formatTime(time.Now().UTC())
	if err := svc.setDNSSyncStates(ctx, map[string]DNSSyncState{"extra.example.test": {State: DNSSyncPending, UpdatedAt: now}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(ctx, []string{"app.example.test"}, false); err != nil {
		t.Fatal(err)
	}
	loaded, err := svc.loadConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.DNSSync["app.example.test"].State != DNSSyncSynced || loaded.DNSSync["extra.example.test"].State != DNSSyncSynced {
		t.Fatalf("pending domain must be merged into the running sync: %#v", loaded.DNSSync)
	}
	names := map[string]bool{}
	if len(syncer.targets) == 1 {
		for _, name := range syncer.targets[0].Names {
			names[name] = true
		}
	}
	if !names["app.example.test"] || !names["extra.example.test"] {
		t.Fatalf("sync targets must include both domains, got %#v", syncer.targets)
	}
}

type facilityTestAppsWithRoutes struct {
	routes []applications.ApplicationReverseProxyConfig
	err    error
}

func (p facilityTestAppsWithRoutes) ApplicationReverseProxyConfigs(context.Context) ([]applications.ApplicationReverseProxyConfig, error) {
	if p.err != nil {
		return nil, p.err
	}
	return p.routes, nil
}

func TestRunDNSSyncFailsClosedWhenApplicationRoutesError(t *testing.T) {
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
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
	}}, nil, WithDataRoot(cfg.DataRoot))
	svc.apps = facilityTestAppsWithRoutes{err: errors.New("broken app template")}
	syncer := &fakeDNSProxySyncer{zones: []dns.Domain{{Name: "example.test"}}}
	svc.dns = syncer
	ctx := context.Background()
	if err := svc.saveConfig(ctx, ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
	}); err != nil {
		t.Fatal(err)
	}
	now := formatTime(time.Now().UTC())
	if err := svc.setDNSSyncStates(ctx, map[string]DNSSyncState{"prod.example.test": {State: DNSSyncPending, UpdatedAt: now}}, nil); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(ctx, []string{"prod.example.test"}, false); err == nil {
		t.Fatal("expected application routes error to fail-closed DNS sync")
	}
	if len(syncer.targets) != 0 {
		t.Fatalf("no DNS provider call should happen when application routes fail, got %#v", syncer.targets)
	}
	loaded, err := svc.loadConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.DNSSync["prod.example.test"].State != DNSSyncPending {
		t.Fatalf("dns sync must remain pending after application routes error, got %#v", loaded.DNSSync["prod.example.test"])
	}
}

func TestRunDNSSyncTaskDrainsPendingMarkedDuringSync(t *testing.T) {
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
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
	}}, nil, WithDataRoot(cfg.DataRoot), WithTaskService(taskSvc))
	syncer := &fakeDNSProxySyncer{
		zones:   []dns.Domain{{Name: "example.test"}},
		results: []dns.ProxyZoneResult{{Zone: "example.test"}},
	}
	svc.dns = syncer
	ctx := context.Background()
	if err := svc.saveConfig(ctx, ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
		Domains: []FacilityRouteDomain{
			{Domain: "app.example.test", OriginServerIDs: []string{"srv-a"}},
			{Domain: "late.example.test", OriginServerIDs: []string{"srv-a"}},
		},
	}); err != nil {
		t.Fatal(err)
	}
	syncer.onSync = func() {
		now := formatTime(time.Now().UTC())
		_ = svc.setDNSSyncStates(ctx, map[string]DNSSyncState{
			"late.example.test": {State: DNSSyncPending, UpdatedAt: now},
		}, nil)
	}
	raw, _ := json.Marshal(dnsSyncParams{Domains: []string{"app.example.test"}})
	task, err := taskSvc.Create(ctx, tasks.CreateInput{
		Type:         dnsSyncTaskType,
		ResourceType: "facility_app",
		ResourceID:   ReverseProxyID,
		ParamsJSON:   string(raw),
		Summary:      "Syncing reverse proxy DNS records",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.RunDNSSyncTask(tasks.TaskContext{Context: ctx, Task: task, Service: taskSvc}); err != nil {
		t.Fatal(err)
	}
	deadline := time.Now().Add(3 * time.Second)
	for {
		loaded, loadErr := svc.loadConfig(ctx)
		if loadErr != nil {
			t.Fatal(loadErr)
		}
		if loaded.DNSSync["app.example.test"].State == DNSSyncSynced && loaded.DNSSync["late.example.test"].State == DNSSyncSynced {
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("late pending domain must be drained after sync completes: %#v", loaded.DNSSync)
		}
		time.Sleep(25 * time.Millisecond)
	}
}

func TestRunDNSSyncIncludesApplicationDomains(t *testing.T) {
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
	apps := facilityTestAppsWithRoutes{routes: []applications.ApplicationReverseProxyConfig{{
		ApplicationID: "app-1",
		Routes:        []applications.ReverseProxyRoute{{Domain: "user.example.test", OriginServerIDs: []string{"srv-a"}}},
	}}}
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
	}}, apps, WithDataRoot(cfg.DataRoot))
	syncer := &fakeDNSProxySyncer{
		zones:   []dns.Domain{{Name: "example.test"}},
		results: []dns.ProxyZoneResult{{Zone: "example.test"}},
	}
	svc.dns = syncer
	ctx := context.Background()
	if err := svc.saveConfig(ctx, ReverseProxyConfig{DeploymentServers: []string{"srv-a"}}); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(ctx, []string{"user.example.test"}, false); err != nil {
		t.Fatal(err)
	}
	loaded, err := svc.loadConfig(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if loaded.DNSSync["user.example.test"].State != DNSSyncSynced {
		t.Fatalf("application domain dns sync = %#v", loaded.DNSSync)
	}
	if len(syncer.targets) != 1 || len(syncer.targets[0].Records) != 1 || syncer.targets[0].Records[0].Value != "203.0.113.10" {
		t.Fatalf("targets = %#v", syncer.targets)
	}
}

func TestRunDNSSyncExcludesOriginIPsWhenOriginNoServeEnabled(t *testing.T) {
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
	apps := facilityTestAppsWithRoutes{routes: []applications.ApplicationReverseProxyConfig{{
		ApplicationID: "app-1",
		Routes: []applications.ReverseProxyRoute{{
			Domain:          "user.example.test",
			OriginServerIDs: []string{"srv-a"},
			AnyAccess:       applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin, OriginNoServe: true},
		}},
	}}}
	svc := NewService(store.AppDB(), nil, facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", IPv4: "203.0.113.10"},
		"srv-b": {ID: "srv-b", IPv4: "203.0.113.20"},
	}}, apps, WithDataRoot(cfg.DataRoot))
	syncer := &fakeDNSProxySyncer{
		zones:   []dns.Domain{{Name: "example.test"}},
		results: []dns.ProxyZoneResult{{Zone: "example.test"}},
	}
	svc.dns = syncer
	ctx := context.Background()
	if err := svc.saveConfig(ctx, ReverseProxyConfig{
		DeploymentServers: []string{"srv-a", "srv-b"},
		Domains: []FacilityRouteDomain{{
			Domain:          "ingress.example.test",
			OriginServerIDs: []string{"srv-a"},
			AnyAccess:       applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin, OriginNoServe: true},
			Paths:           []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://target.example.test"}},
		}},
	}); err != nil {
		t.Fatal(err)
	}
	if err := svc.runDNSSync(ctx, []string{"user.example.test", "ingress.example.test"}, false); err != nil {
		t.Fatal(err)
	}
	if len(syncer.targets) != 1 || len(syncer.targets[0].Records) != 2 {
		t.Fatalf("expected 2 relay-only records, got %#v", syncer.targets)
	}
	for _, rec := range syncer.targets[0].Records {
		if rec.Value != "203.0.113.20" {
			t.Fatalf("expected only relay IP 203.0.113.20, got %#v", rec)
		}
	}
}
