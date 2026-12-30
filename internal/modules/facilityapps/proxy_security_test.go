package facilityapps

import (
	"context"
	"path/filepath"
	"strings"
	"testing"
	"time"

	agentclient "panel/internal/agent/client"
	"panel/internal/modules/applications"
	"panel/internal/modules/certificates/proxycert"
	"panel/internal/platform/config"
	"panel/internal/platform/database"
	"panel/internal/platform/database/models"
)

func openTestSecurityStore(t *testing.T) *database.Store {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.SecurityDatabase = filepath.Join(dir, "security.db")
	store, err := database.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	return store
}

func TestNormalizeSecuritySettingsRejections(t *testing.T) {
	// HSTS preload requires includeSubDomains and maxAge >= 31536000.
	badHSTS := defaultFacilityProxySettings()
	badHSTS.HSTS = HSTSConfig{Enabled: true, MaxAgeSeconds: 3600, IncludeSubDomains: true, Preload: true}
	if _, err := normalizeFacilityProxySettings(badHSTS); err == nil {
		t.Fatal("expected HSTS preload validation error for short max-age")
	}
	badHSTS.HSTS = HSTSConfig{Enabled: true, MaxAgeSeconds: 31536000, IncludeSubDomains: false, Preload: true}
	if _, err := normalizeFacilityProxySettings(badHSTS); err == nil {
		t.Fatal("expected HSTS preload validation error without includeSubDomains")
	}

	// Real IP rejects wildcard /0 CIDRs and empty list when enabled.
	badRealIP := defaultFacilityProxySettings()
	badRealIP.RealIP = applications.RealIPConfig{Enabled: true, Header: "X-Forwarded-For", TrustedProxies: []string{"0.0.0.0/0"}}
	if _, err := normalizeFacilityProxySettings(badRealIP); err == nil {
		t.Fatal("expected wildcard CIDR rejection for real IP")
	}
	badRealIP.RealIP.TrustedProxies = []string{}
	if _, err := normalizeFacilityProxySettings(badRealIP); err == nil {
		t.Fatal("expected empty trustedProxies rejection when real IP enabled")
	}

	// Allowlist cannot be empty.
	badIP := defaultFacilityProxySettings()
	badIP.IPAccess = applications.IPAccessConfig{Mode: applications.IPAccessModeAllowlist, Entries: []string{}}
	if _, err := normalizeFacilityProxySettings(badIP); err == nil {
		t.Fatal("expected empty allowlist rejection")
	}

	// Security header injection rejected.
	badHeaders := defaultFacilityProxySettings()
	badHeaders.SecurityHeaders = applications.SecurityHeadersConfig{
		Enabled:               true,
		ContentSecurityPolicy: "default-src 'self'; evil",
	}
	if _, err := normalizeFacilityProxySettings(badHeaders); err == nil {
		t.Fatal("expected semicolon rejection in CSP header")
	}
}

func TestRenderSecurityDirectivesAndHeaderInheritanceFix(t *testing.T) {
	settings := defaultFacilityProxySettings()
	settings.HSTS = HSTSConfig{Enabled: true, MaxAgeSeconds: 31536000, IncludeSubDomains: true, Preload: true}
	settings.SecurityHeaders = applications.SecurityHeadersConfig{
		Enabled:             true,
		XContentTypeOptions: "nosniff",
		XFrameOptions:       "DENY",
		ReferrerPolicy:      "no-referrer",
	}
	settings.RateLimit = applications.RateLimitConfig{Enabled: true, RequestsPerSecond: 20, Burst: 40, MaxConnections: 50}
	settings.RealIP = applications.RealIPConfig{Enabled: true, Header: "CF-Connecting-IP", Recursive: true, TrustedProxies: []string{"173.245.48.0/20"}}
	settings.IPAccess = applications.IPAccessConfig{Mode: applications.IPAccessModeDenylist, Entries: []string{"198.51.100.7"}}

	customZones := []customRateLimitZone{{ReqZone: applications.RateLimitZoneName("panel_req", "api.example.test"), RPS: 5}}
	mainCfg := renderMainNginxConfigWithZones(settings, customZones)
	for _, want := range []string{
		"host=$host",
		"set_real_ip_from 173.245.48.0/20;",
		"real_ip_header CF-Connecting-IP;",
		"real_ip_recursive on;",
		"limit_req_zone $binary_remote_addr zone=panel_req_global:10m rate=20r/s;",
		"limit_conn_zone $binary_remote_addr zone=panel_conn_global:10m;",
		"limit_req_zone $binary_remote_addr zone=" + customZones[0].ReqZone + ":10m rate=5r/s;",
		"limit_req_status 429;",
		"limit_conn_status 429;",
	} {
		if !strings.Contains(mainCfg, want) {
			t.Fatalf("main nginx config missing %q:\n%s", want, mainCfg)
		}
	}

	host := &proxyHost{}
	host.configure(proxyTransport{HTTPS: true, HTTP2: true, HTTP3: true}, nil, HTTPPortModeServe, nil, nil, nil, false, 1, false)
	host.Facility = []proxyFacilityRoute{
		{
			Path:     "/app/",
			RuleType: StaticRuleProxyPass,
			ProxyURL: "http://127.0.0.1:9000",
			Options: applications.HTTPRouteOptions{
				ResponseHeaders: []applications.HTTPHeader{
					{Name: "X-Custom", Value: "1"},
					// Explicit override must not duplicate X-Frame-Options.
					{Name: "X-Frame-Options", Value: "SAMEORIGIN"},
				},
			},
		},
	}
	cert := &proxycert.Certificate{ID: "cert-1"}
	var serverBuf strings.Builder
	writeProxyServer(&serverBuf, "app.example.test", host, cert, cert, true, settings, true)
	out := serverBuf.String()

	for _, want := range []string{
		"include /etc/panel-nginx/security-bans.conf;",
		"deny 198.51.100.7;",
		"allow all;",
		"limit_req zone=panel_req_global burst=40 nodelay;",
		"limit_conn panel_conn_global 50;",
		`Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always`,
	} {
		if !strings.Contains(out, want) {
			t.Fatalf("server config missing %q:\n%s", want, out)
		}
	}
	locStart := strings.Index(out, "location /app/")
	locEnd := strings.Index(out[locStart:], "    location @panel_upstream_unavailable")
	locBlock := out[locStart : locStart+locEnd]
	for _, want := range []string{
		`add_header Alt-Svc 'h3=":443"; ma=86400' always;`,
		`add_header Strict-Transport-Security "max-age=31536000; includeSubDomains; preload" always;`,
		`add_header X-Content-Type-Options "nosniff" always;`,
		`add_header Referrer-Policy "no-referrer" always;`,
		`add_header X-Frame-Options "SAMEORIGIN" always;`,
		`add_header X-Custom "1" always;`,
	} {
		if !strings.Contains(locBlock, want) {
			t.Fatalf("location block lost inherited header %q:\n%s", want, locBlock)
		}
	}
	if strings.Count(locBlock, "add_header X-Frame-Options") != 1 {
		t.Fatalf("expected overridden X-Frame-Options once in location block:\n%s", locBlock)
	}
}

func TestPerCategoryObserveVsAutoBanAndManualBanProtection(t *testing.T) {
	ctx := context.Background()
	store := openTestSecurityStore(t)

	svc := NewService(store.AppDB(), nil, nil, nil)
	svc.SetSecurityDB(store.SecurityDB())

	// Enable auto_ban only for path_scan; auth_bruteforce stays observe.
	settings := defaultFacilityProxySettings()
	settings.ThreatDetection.Rules = []applications.ThreatRuleConfig{
		{Category: applications.ThreatCategoryPathScan, Mode: applications.ThreatModeAutoBan, Threshold: 2, WindowSeconds: 300, BanDurationSeconds: 3600},
		{Category: applications.ThreatCategoryAuthBruteforce, Mode: applications.ThreatModeObserve, Threshold: 2, WindowSeconds: 300, BanDurationSeconds: 3600},
	}
	if err := svc.saveProxySettingsRow(ctx, 0, 0, settings); err != nil {
		t.Fatalf("save settings: %v", err)
	}

	now := time.Now().UTC().Unix()
	err := svc.SaveReportedProxySecurityEvents(ctx, "srv-1", []agentclient.ProxySecurityEvent{
		{ClientIP: "198.51.100.20", Category: applications.ThreatCategoryPathScan, Domain: "a.example.test", SamplePath: "/.env", LastStatus: 404, HitCount: 4, FirstSeenUnix: now, LastSeenUnix: now, ThresholdReached: true},
		{ClientIP: "198.51.100.21", Category: applications.ThreatCategoryAuthBruteforce, Domain: "b.example.test", SamplePath: "/login", LastStatus: 401, HitCount: 12, FirstSeenUnix: now, LastSeenUnix: now, ThresholdReached: true},
	})
	if err != nil {
		t.Fatalf("SaveReportedProxySecurityEvents: %v", err)
	}

	bans, err := svc.ListProxyIPBans(ctx)
	if err != nil {
		t.Fatalf("ListProxyIPBans: %v", err)
	}
	if len(bans) != 1 || bans[0].IPCidr != "198.51.100.20" || bans[0].Source != proxySecurityBanSourceAuto || bans[0].Category != applications.ThreatCategoryPathScan {
		t.Fatalf("unexpected bans: %+v", bans)
	}
	if got := svc.ActiveBanEntries(ctx); len(got) != 1 || got[0] != "198.51.100.20" {
		t.Fatalf("ActiveBanEntries = %v, want [198.51.100.20]", got)
	}

	// Verify events list marks banned vs observe correctly.
	resp, err := svc.ListProxySecurityEvents(ctx, "", "", false, 50)
	if err != nil {
		t.Fatalf("ListProxySecurityEvents: %v", err)
	}
	if resp.Summary.ActiveBans != 1 || resp.Summary.AutoBans != 1 || resp.Summary.SuspiciousIPs != 2 {
		t.Fatalf("unexpected summary: %+v", resp.Summary)
	}

	// Manual permanent ban must not be downgraded by subsequent auto-ban reports.
	if _, err := svc.CreateProxyIPBan(ctx, CreateProxyIPBanInput{IPCidr: "198.51.100.20", DurationSeconds: 0, Note: "confirmed attacker"}); err != nil {
		t.Fatalf("CreateProxyIPBan: %v", err)
	}
	if err := svc.SaveReportedProxySecurityEvents(ctx, "srv-1", []agentclient.ProxySecurityEvent{
		{ClientIP: "198.51.100.20", Category: applications.ThreatCategoryPathScan, HitCount: 2, FirstSeenUnix: now, LastSeenUnix: now, ThresholdReached: true},
	}); err != nil {
		t.Fatalf("re-report: %v", err)
	}
	bans, _ = svc.ListProxyIPBans(ctx)
	if len(bans) != 1 || bans[0].Source != proxySecurityBanSourceManual || bans[0].ExpiresAt != nil {
		t.Fatalf("manual permanent ban was downgraded: %+v", bans)
	}

	// Delete ban unbans immediately.
	if err := svc.DeleteProxyIPBan(ctx, bans[0].ID); err != nil {
		t.Fatalf("DeleteProxyIPBan: %v", err)
	}
	if got := svc.ActiveBanEntries(ctx); len(got) != 0 {
		t.Fatalf("expected empty bans after delete, got %v", got)
	}
}

func TestReverseProxyRouteSecurityRoundTrip(t *testing.T) {
	store := openTestSecurityStore(t)

	// Ensure ReverseProxyRoute model has security_json column cleanly migrated.
	var cols int
	if err := store.AppDB().QueryRow(`SELECT COUNT(*) FROM pragma_table_info('reverse_proxy_routes') WHERE name='security_json'`).Scan(&cols); err != nil || cols != 1 {
		t.Fatalf("expected security_json column on reverse_proxy_routes, got %d (err=%v)", cols, err)
	}
	_ = models.ProxySecurityEvent{}
}
