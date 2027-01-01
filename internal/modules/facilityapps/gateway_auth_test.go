package facilityapps

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/applications"
	"panel/internal/modules/certificates/proxycert"
	"panel/internal/modules/gatewayauth"
	"panel/internal/modules/servers"
	panelerr "panel/internal/platform/errors"
)

type facilityGatewayAuthStatusProvider struct {
	statuses []gatewayauth.NodeStatus
	err      error
	domain   string
}

func (p *facilityGatewayAuthStatusProvider) NodeStatuses(_ context.Context, domain string) ([]gatewayauth.NodeStatus, error) {
	p.domain = domain
	return p.statuses, p.err
}

func gatewayAuthServerTraits(capable, connected bool) map[string]string {
	capabilities := `["runtime-reconcile","gateway-auth"]`
	if !capable {
		capabilities = `["runtime-reconcile"]`
	}
	reportStatus := agentcontract.ReportStatusConnected
	if !connected {
		reportStatus = "disconnected"
	}
	return map[string]string{
		"agent.capabilities":            capabilities,
		agentcontract.TraitReportStatus: reportStatus,
	}
}

func gatewayAuthServersFixture(capable bool) facilityTestServers {
	return facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", Name: "node-a", Traits: gatewayAuthServerTraits(capable, true)},
	}}
}

func gatewayAuthCertificates(domains ...string) facilityTestCertificateProvider {
	out := make([]proxycert.Certificate, 0, len(domains))
	for index, domain := range domains {
		out = append(out, proxycert.Certificate{
			ID:             "cert-" + domain,
			Name:           "cert-" + domain,
			Source:         HTTPSDomainCertificate,
			Domains:        []string{domain},
			CertificatePEM: "certificate",
			PrivateKeyPEM:  "private-key",
		})
		_ = index
	}
	return facilityTestCertificateProvider{certificates: out}
}

func gatewayAuthDraft(domain string, origins []string) FacilityRouteDomain {
	draft := configRecordDraftForTest(domain, origins, applications.AnyAccessConfig{}, nil)
	draft.AuthEnabled = true
	draft.AuthVer = 0
	draft.AuthStrictOffline = true
	return draft
}

func panelErrorCode(t *testing.T, err error) string {
	t.Helper()
	var target *panelerr.Error
	if !errors.As(err, &target) {
		t.Fatalf("error = %v, want panelerr", err)
	}
	return target.Code
}

// TestFacilityGatewayAuthRoundTripPreservesAuthVer covers: auth 字段在 DTO/DB/
// 编辑会话往返；普通保存/提交保留旧 auth_ver；只有显式失效端点递增 auth_ver
// 与 version 并触发受影响网关 reload。
func TestFacilityGatewayAuthRoundTripPreservesAuthVer(t *testing.T) {
	svc, trigger := newConfigRecordsTestService(t)
	svc.servers = gatewayAuthServersFixture(true)
	svc.certificates = gatewayAuthCertificates("auth.example.test")
	ctx := context.Background()
	saveConfigRecordGateways(t, svc, "srv-a")

	draft := gatewayAuthDraft("auth.example.test", []string{"srv-a"})
	result := commitConfigRecordForTest(t, svc, "create-auth", draft, nil)
	record := result.Record
	if !record.Domain.AuthEnabled || record.Domain.AuthVer != 1 || !record.Domain.AuthStrictOffline {
		t.Fatalf("created auth record = %+v, want enabled, authVer=1, strict=true", record.Domain)
	}

	// 编辑会话再次提交（草稿携带过期 authVer=1）不得递增 auth_ver。
	update := gatewayAuthDraft("auth.example.test", []string{"srv-a"})
	update.AuthStrictOffline = false
	update.AuthVer = 1
	updated := commitConfigRecordForTest(t, svc, "update-auth", update, nil)
	if got := updated.Record.Domain; !got.AuthEnabled || got.AuthVer != 1 || got.AuthStrictOffline {
		t.Fatalf("edit-session commit auth domain = %+v, want authVer preserved at 1, strict=false", got)
	}

	// 整站 save（delete+insert）同样保留旧 auth_ver。
	whole := ReverseProxySaveInput{DeploymentServers: []string{"srv-a"}, Domains: []FacilityRouteDomain{gatewayAuthDraft("auth.example.test", []string{"srv-a"})}}
	whole.Domains[0].AuthVer = 0
	if _, err := svc.SaveReverseProxy(ctx, whole); err != nil {
		t.Fatalf("save whole facility config: %v", err)
	}
	afterWhole := mustGetConfigRecord(t, svc, "auth.example.test")
	if afterWhole.Domain.AuthVer != 1 {
		t.Fatalf("whole-site save authVer = %d, want preserved 1", afterWhole.Domain.AuthVer)
	}

	// 显式失效：auth_ver/version 同时 +1 并触发受影响节点 reload。
	trigger.reset()
	invalidated, err := svc.InvalidateGatewayAuth(ctx, "auth.example.test")
	if err != nil {
		t.Fatalf("invalidate gateway auth: %v", err)
	}
	if invalidated.Domain.AuthVer != 2 {
		t.Fatalf("invalidated authVer = %d, want 2", invalidated.Domain.AuthVer)
	}
	if invalidated.Version <= afterWhole.Version {
		t.Fatalf("invalidated version = %d, want > %d", invalidated.Version, afterWhole.Version)
	}
	var dbAuthVer, dbVersion int
	if err := svc.db.QueryRowContext(ctx, `SELECT auth_ver,version FROM reverse_proxy_routes WHERE domain=?`, "auth.example.test").Scan(&dbAuthVer, &dbVersion); err != nil {
		t.Fatal(err)
	}
	if dbAuthVer != 2 || dbVersion != invalidated.Version {
		t.Fatalf("db auth_ver/version = %d/%d, want 2/%d", dbAuthVer, dbVersion, invalidated.Version)
	}
	triggers := trigger.snapshot()
	if len(triggers) != 1 {
		t.Fatalf("invalidate reload triggers = %d, want 1", len(triggers))
	}
	servers := configRecordTriggerServerIDs(t, triggers[0])
	if len(servers) != 1 || servers[0] != "srv-a" {
		t.Fatalf("invalidate reload serverIds = %#v, want [srv-a]", servers)
	}

	// 失效后再编辑保存：authVer 保持 2，不能被草稿里的 1 覆盖。
	again := gatewayAuthDraft("auth.example.test", []string{"srv-a"})
	again.AuthVer = 1
	againResult := commitConfigRecordForTest(t, svc, "update-after-invalidate", again, nil)
	if got := againResult.Record.Domain.AuthVer; got != 2 {
		t.Fatalf("authVer after invalidate+edit = %d, want 2", got)
	}

	// 列表/GET 也回填认证字段。
	records, err := svc.ListConfigRecords(ctx)
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, item := range records {
		if item.RecordID == "auth.example.test" {
			found = true
			if !item.Domain.AuthEnabled || item.Domain.AuthVer != 2 || !item.Domain.AuthStrictOffline {
				t.Fatalf("listed auth record = %+v", item.Domain)
			}
		}
	}
	if !found {
		t.Fatal("auth.example.test record missing from list")
	}
}

func TestFacilityGatewayAuthValidationErrors(t *testing.T) {
	svc, _ := newConfigRecordsTestService(t)
	svc.servers = gatewayAuthServersFixture(true)
	svc.certificates = gatewayAuthCertificates("secure.example.test")
	ctx := context.Background()

	// 1) 无证书：authEnabled 必须 effectiveHTTPS。
	noCert := ReverseProxySaveInput{DeploymentServers: []string{"srv-a"}, Domains: []FacilityRouteDomain{gatewayAuthDraft("nocert.example.test", []string{"srv-a"})}}
	if _, err := svc.SaveReverseProxy(ctx, noCert); panelErrorCode(t, err) != "gateway_auth_https_required" {
		t.Fatalf("missing certificate error = %v", err)
	}

	// 2) HTTPS 关闭。
	httpsOff := ReverseProxySaveInput{DeploymentServers: []string{"srv-a"}, Domains: []FacilityRouteDomain{gatewayAuthDraft("secure.example.test", []string{"srv-a"})}}
	disabled := false
	httpsOff.Domains[0].HTTPSEnabled = &disabled
	if _, err := svc.SaveReverseProxy(ctx, httpsOff); panelErrorCode(t, err) != "gateway_auth_https_required" {
		t.Fatalf("https disabled error = %v", err)
	}

	// 3) 实际 serve 节点 Agent 未声明 gateway-auth 能力。
	svc.servers = gatewayAuthServersFixture(false)
	capable := ReverseProxySaveInput{DeploymentServers: []string{"srv-a"}, Domains: []FacilityRouteDomain{gatewayAuthDraft("secure.example.test", []string{"srv-a"})}}
	_, err := svc.SaveReverseProxy(ctx, capable)
	if got := panelErrorCode(t, err); got != "gateway_auth_agent_capability_missing" {
		t.Fatalf("missing capability code = %q, err=%v", got, err)
	}
	var pe *panelerr.Error
	if !errors.As(err, &pe) {
		t.Fatalf("missing capability error type = %v", err)
	}
	ids, _ := pe.Details["serverIds"].([]string)
	if len(ids) != 1 || ids[0] != "srv-a" {
		t.Fatalf("missing capability serverIds = %#v", pe.Details["serverIds"])
	}

	// 4) 保留回调路径禁止业务路径占用。
	reserved := configRecordDraftForTest("reserved.example.test", []string{"srv-a"}, applications.AnyAccessConfig{}, nil)
	reserved.Paths = []FacilityRoutePath{{Path: gatewayAuthCallbackPath, RuleType: StaticRuleRedirect, RedirectURL: "https://target.example.test"}}
	if _, err := normalizeInput(ReverseProxySaveInput{DeploymentServers: []string{"srv-a"}, Domains: []FacilityRouteDomain{reserved}}); panelErrorCode(t, err) != "facility_route_path_reserved" {
		t.Fatalf("reserved path error = %v", err)
	}

	// 5) 应用反代规则：ValidateApplicationReverseProxy 同样校验 HTTPS 与能力。
	saveConfigRecordGateways(t, svc, "srv-a")
	httpsOn := true
	rule := applications.ReverseProxyRule{
		Domain:          "app-auth.example.test",
		TargetPort:      8080,
		OriginServerIDs: []string{"srv-a"},
		AnyAccess:       applications.AnyAccessConfig{},
		HTTPSEnabled:    &httpsOn,
		AuthEnabled:     true,
		Paths:           []applications.ReverseProxyPath{{Path: "/"}},
	}
	svc.certificates = gatewayAuthCertificates("app-auth.example.test")
	err = svc.ValidateApplicationReverseProxy(ctx, "app-1", applications.DeploymentModeSelected, []string{"srv-a"}, []applications.ReverseProxyRule{rule})
	if panelErrorCode(t, err) != "gateway_auth_agent_capability_missing" {
		t.Fatalf("application route missing capability error = %v", err)
	}
	svc.servers = gatewayAuthServersFixture(true)
	svc.certificates = gatewayAuthCertificates("other.example.test")
	err = svc.ValidateApplicationReverseProxy(ctx, "app-1", applications.DeploymentModeSelected, []string{"srv-a"}, []applications.ReverseProxyRule{rule})
	if panelErrorCode(t, err) != "gateway_auth_https_required" {
		t.Fatalf("application route https error = %v", err)
	}
}

// TestFacilityGatewayAuthMembershipAndNodeStatus 覆盖 GatewayMembership /
// GatewayNodeSource：返回实际 serve 节点的受保护路由，并依据 traits 的
// agent.capabilities JSON 数组与 agent.report.status 判断 capable/connected。
func TestFacilityGatewayAuthMembershipAndNodeStatus(t *testing.T) {
	svc, _ := newConfigRecordsTestService(t)
	svc.servers = facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", Name: "node-a", Traits: gatewayAuthServerTraits(true, true)},
		"srv-b": {ID: "srv-b", Name: "node-b", Traits: gatewayAuthServerTraits(true, false)},
		"srv-c": {ID: "srv-c", Name: "node-c", Traits: gatewayAuthServerTraits(true, true)},
	}}
	svc.certificates = gatewayAuthCertificates("fac.example.test", "relay.example.test")
	ctx := context.Background()

	// 设施域名：fac 仅 origin(a) 服务；relay 启用 AnyAccess 且未指定 relay 列表，
	// 由所有网关(a/b/c)共同 serve。
	facDraft := gatewayAuthDraft("fac.example.test", []string{"srv-a"})
	facDraft.AuthVer = 3
	relayDraft := gatewayAuthDraft("relay.example.test", []string{"srv-a"})
	relayDraft.AuthStrictOffline = false
	relayDraft.AnyAccess = applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin}
	if _, err := svc.SaveReverseProxy(ctx, ReverseProxySaveInput{DeploymentServers: []string{"srv-a", "srv-b", "srv-c"}, Domains: []FacilityRouteDomain{facDraft, relayDraft}}); err != nil {
		t.Fatalf("save facility auth config: %v", err)
	}
	// 模拟显式失效端点递增后的服务端 auth_ver（客户端草稿值不参与）。
	if _, err := svc.db.ExecContext(ctx, `UPDATE reverse_proxy_routes SET auth_ver=3 WHERE domain=?`, "fac.example.test"); err != nil {
		t.Fatal(err)
	}
	// 应用反代：origin a + 指定 relay b。
	appRoute := applications.ReverseProxyRoute{
		Domain:          "app.example.test",
		TargetPort:      8080,
		TargetContainer: "panel-app-1",
		OriginServerIDs: []string{"srv-a"},
		AnyAccess:       applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin, RelayServerIDs: []string{"srv-b"}},
		Paths:           []applications.ReverseProxyPath{{Path: "/"}},
		HTTPSEnabled:    true,
		AuthEnabled:     true,
		AuthVer:         4,
	}
	svc.apps = facilityTestAppsWithRoutes{routes: []applications.ApplicationReverseProxyConfig{{
		ApplicationID: "app-1", ApplicationName: "web", Routes: []applications.ReverseProxyRoute{appRoute},
	}}}

	assertRoutes := func(serverID string, want []gatewayauth.ProtectedRoute) {
		t.Helper()
		got, err := svc.GatewayAuthRoutes(ctx, serverID)
		if err != nil {
			t.Fatalf("GatewayAuthRoutes(%s): %v", serverID, err)
		}
		if len(got) != len(want) {
			t.Fatalf("GatewayAuthRoutes(%s) = %#v, want %#v", serverID, got, want)
		}
		for i := range want {
			if got[i] != want[i] {
				t.Fatalf("GatewayAuthRoutes(%s)[%d] = %#v, want %#v", serverID, i, got[i], want[i])
			}
		}
	}
	assertRoutes("srv-a", []gatewayauth.ProtectedRoute{
		{Domain: "app.example.test", AuthVer: 4},
		{Domain: "fac.example.test", AuthVer: 3, StrictOffline: true},
		{Domain: "relay.example.test", AuthVer: 1},
	})
	assertRoutes("srv-b", []gatewayauth.ProtectedRoute{
		{Domain: "app.example.test", AuthVer: 4},
		{Domain: "relay.example.test", AuthVer: 1},
	})
	assertRoutes("srv-c", []gatewayauth.ProtectedRoute{
		{Domain: "relay.example.test", AuthVer: 1},
	})
	assertRoutes("srv-outside", []gatewayauth.ProtectedRoute{})

	gateway, err := svc.IsGatewayForDomain(ctx, "srv-b", "fac.example.test")
	if err != nil || gateway {
		t.Fatalf("IsGatewayForDomain(srv-b, fac) = %v, %v; want false", gateway, err)
	}
	gateway, err = svc.IsGatewayForDomain(ctx, "srv-b", "app.example.test")
	if err != nil || !gateway {
		t.Fatalf("IsGatewayForDomain(srv-b, app) = %v, %v; want true", gateway, err)
	}
	ids, err := svc.GatewayServerIDs(ctx, "relay.example.test")
	if err != nil || strings.Join(ids, ",") != "srv-a,srv-b,srv-c" {
		t.Fatalf("GatewayServerIDs(relay) = %v, %v", ids, err)
	}
	ids, err = svc.GatewayServerIDs(ctx, "app.example.test")
	if err != nil || strings.Join(ids, ",") != "srv-a,srv-b" {
		t.Fatalf("GatewayServerIDs(app) = %v, %v", ids, err)
	}

	nodes, err := svc.GatewayNodesForDomain(ctx, "relay.example.test")
	if err != nil || len(nodes) != 3 {
		t.Fatalf("GatewayNodesForDomain(relay) = %#v, %v", nodes, err)
	}
	if nodes[0] != (gatewayauth.GatewayNode{ServerID: "srv-a", Name: "node-a", Connected: true, Capable: true}) ||
		nodes[1] != (gatewayauth.GatewayNode{ServerID: "srv-b", Name: "node-b", Connected: false, Capable: true}) ||
		nodes[2] != (gatewayauth.GatewayNode{ServerID: "srv-c", Name: "node-c", Connected: true, Capable: true}) {
		t.Fatalf("GatewayNodesForDomain(relay) = %#v", nodes)
	}
	cluster, err := svc.GatewayClusterNodes(ctx)
	if err != nil || len(cluster) != 3 {
		t.Fatalf("GatewayClusterNodes() = %#v, %v", cluster, err)
	}
	if cluster[0].ServerID != "srv-a" || cluster[1].ServerID != "srv-b" || cluster[2].ServerID != "srv-c" {
		t.Fatalf("GatewayClusterNodes() ids = %#v", cluster)
	}

	// 状态端点：优先使用注入的 gatewayauth NodeStatuses，外层组装记录字段。
	provider := &facilityGatewayAuthStatusProvider{statuses: []gatewayauth.NodeStatus{
		{ServerID: "srv-a", ServerName: "node-a", Status: gatewayauth.NodeStatusActive, AppliedAuthVer: 3},
		{ServerID: "srv-b", ServerName: "node-b", Status: gatewayauth.NodeStatusSyncing, Detail: "waiting for ack"},
	}}
	svc.SetGatewayAuthStatusProvider(provider)
	status, err := svc.GatewayAuthStatus(ctx, "fac.example.test")
	if err != nil {
		t.Fatal(err)
	}
	if provider.domain != "fac.example.test" {
		t.Fatalf("NodeStatuses domain = %q", provider.domain)
	}
	if status.Domain != "fac.example.test" || !status.AuthEnabled || status.AuthVer != 3 || !status.StrictOffline {
		t.Fatalf("status outer fields = %+v", status)
	}
	if len(status.Nodes) != 2 || status.Nodes[0].Status != gatewayauth.NodeStatusActive || status.Nodes[0].AppliedAuthVer != 3 || status.Nodes[1].Detail != "waiting for ack" {
		t.Fatalf("status nodes = %#v", status.Nodes)
	}

	// 未注入提供者时按节点状态退化（capable+connected=syncing，断连=offline，无能力=incompatible）。
	svc.SetGatewayAuthStatusProvider(nil)
	svc.servers = facilityTestServers{items: map[string]server.Server{
		"srv-b": {ID: "srv-b", Name: "node-b", Traits: gatewayAuthServerTraits(true, false)},
		"srv-c": {ID: "srv-c", Name: "node-c", Traits: gatewayAuthServerTraits(false, true)},
	}}
	fallback, err := svc.GatewayAuthStatus(ctx, "relay.example.test")
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]GatewayAuthNodeStatus{}
	for _, node := range fallback.Nodes {
		byID[node.ServerID] = node
	}
	if byID["srv-a"].Status != gatewayauth.NodeStatusIncompatible ||
		byID["srv-b"].Status != gatewayauth.NodeStatusOffline ||
		byID["srv-c"].Status != gatewayauth.NodeStatusIncompatible {
		t.Fatalf("fallback statuses = %#v", fallback.Nodes)
	}
}

func TestFacilityGatewayAuthEndpointsReturnPlanShape(t *testing.T) {
	svc, _ := newConfigRecordsTestService(t)
	svc.servers = gatewayAuthServersFixture(true)
	svc.certificates = gatewayAuthCertificates("api.example.test")
	svc.SetGatewayAuthStatusProvider(&facilityGatewayAuthStatusProvider{statuses: []gatewayauth.NodeStatus{
		{ServerID: "srv-a", ServerName: "node-a", Status: gatewayauth.NodeStatusActive, AppliedAuthVer: 1},
	}})
	saveConfigRecordGateways(t, svc, "srv-a")
	commitConfigRecordForTest(t, svc, "endpoint-auth", gatewayAuthDraft("api.example.test", []string{"srv-a"}), nil)

	handler := NewHandler(svc)
	mux := http.NewServeMux()
	handler.RegisterRoutes(mux, func(next http.Handler) http.Handler { return next })

	statusRecorder := httptest.NewRecorder()
	mux.ServeHTTP(statusRecorder, httptest.NewRequest(http.MethodGet, "/api/v1/facility-apps/reverse-proxy/config-records/api.example.test/gateway-auth/status", nil))
	if statusRecorder.Code != http.StatusOK {
		t.Fatalf("status endpoint code = %d body=%s", statusRecorder.Code, statusRecorder.Body.String())
	}
	var body struct {
		Data struct {
			Domain        string `json:"domain"`
			AuthEnabled   bool   `json:"authEnabled"`
			AuthVer       int    `json:"authVer"`
			StrictOffline bool   `json:"strictOffline"`
			Nodes         []struct {
				ServerID       string `json:"serverId"`
				ServerName     string `json:"serverName"`
				Status         string `json:"status"`
				AppliedAuthVer int    `json:"appliedAuthVer"`
			} `json:"nodes"`
		} `json:"data"`
	}
	if err := json.Unmarshal(statusRecorder.Body.Bytes(), &body); err != nil {
		t.Fatalf("decode status response: %v (%s)", err, statusRecorder.Body.String())
	}
	if body.Data.Domain != "api.example.test" || !body.Data.AuthEnabled || body.Data.AuthVer != 1 || !body.Data.StrictOffline ||
		len(body.Data.Nodes) != 1 || body.Data.Nodes[0].ServerID != "srv-a" || body.Data.Nodes[0].Status != gatewayauth.NodeStatusActive || body.Data.Nodes[0].AppliedAuthVer != 1 {
		t.Fatalf("status response = %+v", body)
	}

	invalidateRecorder := httptest.NewRecorder()
	mux.ServeHTTP(invalidateRecorder, httptest.NewRequest(http.MethodPost, "/api/v1/facility-apps/reverse-proxy/config-records/api.example.test/gateway-auth/invalidate", nil))
	if invalidateRecorder.Code != http.StatusOK {
		t.Fatalf("invalidate endpoint code = %d body=%s", invalidateRecorder.Code, invalidateRecorder.Body.String())
	}
	var record ConfigRecord
	if err := json.Unmarshal(invalidateRecorder.Body.Bytes(), &struct {
		Data *ConfigRecord `json:"data"`
	}{Data: &record}); err != nil {
		t.Fatalf("decode invalidate response: %v (%s)", err, invalidateRecorder.Body.String())
	}
	if record.RecordID != "api.example.test" || record.Domain.AuthVer != 2 || record.Version != 2 {
		t.Fatalf("invalidate response record = %+v", record)
	}
}

func TestRenderNginxGatewayAuthConfigProtectedHost(t *testing.T) {
	svc := &Service{servers: facilityTestServers{items: map[string]server.Server{}}}
	certificates := []proxycert.Certificate{{
		ID: "auth-cert", Domains: []string{"auth.example.test"}, Source: HTTPSDomainCertificate,
		CertificatePEM: "certificate", PrivateKeyPEM: "private-key",
	}}
	httpsOn := true
	cfg := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
		Domains: []FacilityRouteDomain{{
			Domain:            "auth.example.test",
			OriginServerIDs:   []string{"srv-a"},
			HTTPSEnabled:      &httpsOn,
			AuthEnabled:       true,
			AuthVer:           2,
			AuthStrictOffline: true,
			Paths: []FacilityRoutePath{
				{Path: "/", RuleType: StaticRuleProxyPass, ProxyURL: "http://127.0.0.1:9000"},
				{Path: "/static", RuleType: StaticRuleRedirect, RedirectURL: "https://auth.example.test/static-home"},
			},
			CustomServerDirectives: []string{"error_page 401 = /custom-denied;", "proxy_intercept_errors on;"},
		}},
	}
	_, _, files, err := svc.renderNginxConfig(context.Background(), "srv-a", cfg, nil, certificates)
	if err != nil {
		t.Fatal(err)
	}
	config := ""
	for _, file := range files {
		if strings.Contains(file.Path, "auth.example.test") {
			config += string(file.Content)
		}
	}
	if config == "" {
		t.Fatalf("rendered config for auth.example.test missing: %#v", files)
	}
	for _, want := range []string{
		"error_page 401 = @pgw_login;",
		"error_page 404 @panel_upstream_unavailable;",
		"error_page 500 =503 @panel_upstream_unavailable;",
		"error_page 502 503 504 @panel_upstream_unavailable;",
		"proxy_intercept_errors off;",
		"location = /_platform/auth/callback {",
		"location = /_internal_pgw_verify {",
		"location @pgw_login {",
		"rewrite ^ /begin-login? break;",
		"proxy_pass http://unix:/run/panel-gateway-auth/auth.sock:/verify;",
		"proxy_pass http://unix:/run/panel-gateway-auth/auth.sock;",
		"proxy_pass http://unix:/run/panel-gateway-auth/auth.sock:/callback$is_args$args;",
		"proxy_set_header X-Original-URI $request_uri;",
		"proxy_set_header X-Original-Method $request_method;",
		"proxy_set_header X-Forwarded-Proto $scheme;",
		"proxy_pass_request_body off;",
		"access_log off;",
		"auth_request /_internal_pgw_verify;",
		"auth_request_set $pgw_upstream_cookie $upstream_http_x_pgw_upstream_cookie;",
		"proxy_set_header Cookie $pgw_upstream_cookie;",
		"header_filter_by_lua_block {",
		`ngx.header["Set-Cookie"] = kept`,
		"ngx.ctx.panel_not_found_body = html",
		"body_filter_by_lua_file /etc/panel-nginx/errors/not-found-body.lua;",
		"proxy_cache off;",
	} {
		if !strings.Contains(config, want) {
			t.Fatalf("protected nginx config missing %q:\n%s", want, config)
		}
	}
	if strings.Contains(config, "error_page 401 = /custom-denied;") {
		t.Fatalf("custom directive overrode reserved 401 login redirect:\n%s", config)
	}
	if strings.Contains(config, "auth.sock:/begin-login") {
		t.Fatalf("named login location must not put a URI in proxy_pass:\n%s", config)
	}
	// 回调保留路径必须先于业务 location 生成，且业务 location 不得吞掉它。
	callbackIndex := strings.Index(config, "location = /_platform/auth/callback {")
	proxyIndex := strings.Index(config, "location / {")
	if callbackIndex < 0 || proxyIndex < 0 || callbackIndex > proxyIndex {
		t.Fatalf("callback location must be generated before business locations (callback=%d proxy=%d)", callbackIndex, proxyIndex)
	}
	// 仅代理业务 location 挂 Lua：两个 server（80/443）各一个代理 location。
	if got := strings.Count(config, "header_filter_by_lua_block {"); got != 2 {
		t.Fatalf("header_filter_by_lua_block count = %d, want 2 (only proxy business locations):\n%s", got, config)
	}
	if strings.Contains(config, "location = /_internal_pgw_verify {\n            header_filter_by_lua_block") {
		t.Fatalf("Lua filter must not run on verify internal location")
	}
	// 语义：verify 内部 location 必须 internal；回调 location 为精确匹配且不 internal。
	if !strings.Contains(config, "location = /_internal_pgw_verify {\n            internal;") {
		t.Fatalf("verify location must be internal:\n%s", config)
	}
	if strings.Contains(config, "location = /_platform/auth/callback {\n            internal;") {
		t.Fatalf("callback location must remain externally reachable:\n%s", config)
	}
	// static/redirect location 也必须有认证 preamble。
	staticIndex := strings.Index(config, "location /static {")
	if staticIndex < 0 {
		t.Fatalf("static redirect location missing:\n%s", config)
	}
	staticBlock := config[staticIndex:minInt(len(config), staticIndex+500)]
	if !strings.Contains(staticBlock, "auth_request /_internal_pgw_verify;") {
		t.Fatalf("non-proxy business location missing auth preamble:\n%s", staticBlock)
	}
	if strings.Contains(staticBlock, "header_filter_by_lua_block") {
		t.Fatalf("static business location must not attach response cookie filter:\n%s", staticBlock)
	}
}

func TestRenderNginxGatewayAuthConfigUnprotectedHostAvoidsGatewayAuth(t *testing.T) {
	svc := &Service{servers: facilityTestServers{items: map[string]server.Server{}}}
	cfg := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a"},
		Domains: []FacilityRouteDomain{{
			Domain:          "plain.example.test",
			OriginServerIDs: []string{"srv-a"},
			Paths:           []FacilityRoutePath{{Path: "/", RuleType: StaticRuleProxyPass, ProxyURL: "http://127.0.0.1:9000"}},
		}},
	}
	_, _, files, err := svc.renderNginxConfig(context.Background(), "srv-a", cfg, nil, nil)
	if err != nil {
		t.Fatal(err)
	}
	config := ""
	for _, file := range files {
		if strings.Contains(file.Path, "plain.example.test") {
			config += string(file.Content)
		}
	}
	for _, forbidden := range []string{"auth_request", "@pgw_login", "/run/panel-gateway-auth"} {
		if strings.Contains(config, forbidden) {
			t.Fatalf("auth disabled config must not contain %q:\n%s", forbidden, config)
		}
	}
	if !strings.Contains(config, "error_page 404 @panel_upstream_unavailable;") ||
		!strings.Contains(config, "ngx.ctx.panel_not_found_body = html") {
		t.Fatalf("auth disabled proxy must still render the custom 404 page:\n%s", config)
	}
}

func TestRenderNginxGatewayAuthConfigRelayProtected(t *testing.T) {
	svc := &Service{servers: facilityTestServers{items: map[string]server.Server{
		"srv-a": {ID: "srv-a", Host: "10.0.0.5"},
		"srv-b": {ID: "srv-b", Host: "10.0.0.6"},
	}}}
	certificates := []proxycert.Certificate{{
		ID: "relay-cert", Domains: []string{"relay.example.test"}, Source: HTTPSDomainCertificate,
		CertificatePEM: "certificate", PrivateKeyPEM: "private-key",
	}}
	cfg := ReverseProxyConfig{
		DeploymentServers: []string{"srv-a", "srv-b"},
		Domains: []FacilityRouteDomain{{
			Domain:          "relay.example.test",
			OriginServerIDs: []string{"srv-a"},
			AnyAccess:       applications.AnyAccessConfig{Enabled: true, Strategy: applications.AnyAccessStrategyRoundRobin},
			AuthEnabled:     true,
			AuthVer:         1,
			Paths:           []FacilityRoutePath{{Path: "/", RuleType: StaticRuleRedirect, RedirectURL: "https://auth.example.test/"}},
		}},
	}
	_, _, files, err := svc.renderNginxConfig(context.Background(), "srv-b", cfg, nil, certificates)
	if err != nil {
		t.Fatal(err)
	}
	config := ""
	for _, file := range files {
		if strings.Contains(file.Path, "relay.example.test") {
			config += string(file.Content)
		}
	}
	relayIndex := strings.Index(config, "location / {")
	if relayIndex < 0 {
		t.Fatalf("relay location missing:\n%s", config)
	}
	relayBlock := config[relayIndex:minInt(len(config), relayIndex+1400)]
	for _, want := range []string{
		"auth_request /_internal_pgw_verify;",
		"proxy_cache off;",
		"error_page 401 = @pgw_login;",
	} {
		if !strings.Contains(config, want) {
			t.Fatalf("relay protected config missing %q:\n%s", want, config)
		}
	}
	if !strings.Contains(relayBlock, "auth_request /_internal_pgw_verify;") {
		t.Fatalf("relay location missing auth check:\n%s", relayBlock)
	}
	// relay 上游是同样开启认证的 origin 网关：必须保留 PGW Cookie 供 origin
	// 本地验签，不能在这里剥离或做 Set-Cookie 过滤，否则 origin 返回 401 循环。
	for _, forbidden := range []string{
		"auth_request_set $pgw_upstream_cookie",
		"proxy_set_header Cookie $pgw_upstream_cookie;",
		"header_filter_by_lua_block",
	} {
		if strings.Contains(relayBlock, forbidden) {
			t.Fatalf("relay location must not strip gateway credentials (%q):\n%s", forbidden, relayBlock)
		}
	}
}

func minInt(a, b int) int {
	if a < b {
		return a
	}
	return b
}
