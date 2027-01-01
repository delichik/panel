package facilityapps

import (
	"context"
	"encoding/json"
	"sort"
	"strings"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/applications"
	"panel/internal/modules/certificates/proxycert"
	"panel/internal/modules/gatewayauth"
	"panel/internal/modules/servers"
	panelerr "panel/internal/platform/errors"
)

// GatewayAuthStatusProvider 由 gatewayauth.Service 实现，结合 Doctor ACK 与
// 节点连接/能力状态给出每个网关的同步状态。由 bootstrap 注入，避免设施模块
// 反向持有 gatewayauth.Service 的生命周期。
type GatewayAuthStatusProvider interface {
	NodeStatuses(ctx context.Context, domain string) ([]gatewayauth.NodeStatus, error)
}

// WithGatewayAuthStatusProvider 注入网关认证节点状态提供者。
func WithGatewayAuthStatusProvider(provider GatewayAuthStatusProvider) Option {
	return func(s *Service) { s.gatewayAuthStatus = provider }
}

// SetGatewayAuthStatusProvider 在 bootstrap 完成 gatewayauth.Service 构造后注入。
func (s *Service) SetGatewayAuthStatusProvider(provider GatewayAuthStatusProvider) {
	if s == nil {
		return
	}
	s.gatewayAuthStatus = provider
}

// normalizedAuthVer 归一化认证凭证版本：存量/新草稿 0 统一为 1，负值也回退 1。
func normalizedAuthVer(value int) int {
	if value < 1 {
		return 1
	}
	return value
}

// maxGatewayAuthVer 返回单调递增后的凭证版本，至少从 2 开始。
func nextGatewayAuthVer(current int) int {
	if current < 1 {
		current = 1
	}
	return current + 1
}

// serverCapabilities 解析 server traits 中的 agent.capabilities：约定为 JSON
// 数组字符串，兼容历史逗号分隔值。
func serverCapabilities(traits map[string]string) []string {
	if len(traits) == 0 {
		return nil
	}
	raw := strings.TrimSpace(traits["agent.capabilities"])
	if raw == "" {
		return nil
	}
	var list []string
	if strings.HasPrefix(raw, "[") {
		if err := json.Unmarshal([]byte(raw), &list); err != nil {
			return nil
		}
	} else {
		list = strings.Split(raw, ",")
	}
	out := make([]string, 0, len(list))
	for _, item := range list {
		item = strings.TrimSpace(item)
		if item != "" {
			out = append(out, item)
		}
	}
	return out
}

func serverSupportsGatewayAuth(traits map[string]string) bool {
	for _, capability := range serverCapabilities(traits) {
		if capability == gatewayAuthCapability {
			return true
		}
	}
	return false
}

func serverReportConnected(traits map[string]string) bool {
	return traits != nil && traits[agentcontract.TraitReportStatus] == agentcontract.ReportStatusConnected
}

// missingGatewayAuthCapableServers 返回实际 serve 该域名但 Agent 未声明
// gateway-auth 能力的网关节点；旧 Agent 不允许被静默当作受保护网关下发。
func (s *Service) missingGatewayAuthCapableServers(ctx context.Context, serverIDs []string) ([]string, error) {
	serverIDs = uniqueSorted(serverIDs)
	if len(serverIDs) == 0 || s.servers == nil {
		return nil, nil
	}
	byID := map[string]server.Server{}
	list, err := s.servers.List(ctx)
	if err != nil {
		return nil, err
	}
	for _, item := range list {
		byID[strings.TrimSpace(item.ID)] = item
	}
	missing := make([]string, 0)
	for _, id := range serverIDs {
		srv, ok := byID[id]
		if !ok {
			if fetched, getErr := s.servers.Get(ctx, id); getErr == nil {
				srv, ok = fetched, true
			}
		}
		if !ok || !serverSupportsGatewayAuth(srv.Traits) {
			missing = append(missing, id)
		}
	}
	return missing, nil
}

func gatewayAuthCapabilityError(domain string, missing []string) error {
	return panelerr.WithDetails(
		panelerr.Validation("gateway_auth_agent_capability_missing", "Gateway nodes serving this domain do not support platform authentication; upgrade the Agent first"),
		map[string]any{"domain": domain, "serverIds": missing},
	)
}

// checkGatewayAuthTarget 校验单个 auth-enabled 域名/路由：必须 effectiveHTTPS
// （HTTPS 开关开启且域名有匹配证书），且所有实际 serve 节点都具备 gateway-auth。
func (s *Service) checkGatewayAuthTarget(ctx context.Context, domain string, https bool, serveIDs []string, certificates []proxycert.Certificate) error {
	domain = strings.ToLower(strings.TrimSpace(domain))
	cert := bestCertificate(domain, certificates)
	if !effectiveHTTPS(proxyTransport{HTTPS: https}, cert != nil) {
		return panelerr.Validation("gateway_auth_https_required", "Platform authentication requires HTTPS enabled and a certificate for domain "+domain)
	}
	missing, err := s.missingGatewayAuthCapableServers(ctx, serveIDs)
	if err != nil {
		return err
	}
	if len(missing) > 0 {
		return gatewayAuthCapabilityError(domain, missing)
	}
	return nil
}

// validateGatewayAuthDomains 校验设施域名条的认证前置条件（保存/commit）。
func (s *Service) validateGatewayAuthDomains(ctx context.Context, domains []FacilityRouteDomain, gateways []string) error {
	anyAuth := false
	for _, domain := range domains {
		if domain.AuthEnabled {
			anyAuth = true
			break
		}
	}
	if !anyAuth {
		return nil
	}
	certificates, err := s.reverseProxyCertificates(ctx)
	if err != nil {
		return err
	}
	for _, domain := range domains {
		if !domain.AuthEnabled {
			continue
		}
		serveIDs := anyAccessRouteServerIDs(domain.AnyAccess, domain.OriginServerIDs, gateways)
		if err := s.checkGatewayAuthTarget(ctx, domain.Domain, domain.Transport().HTTPS, serveIDs, certificates); err != nil {
			return err
		}
	}
	return nil
}

// validateGatewayAuthApplicationRules 校验应用反代规则的认证前置条件。
func (s *Service) validateGatewayAuthApplicationRules(ctx context.Context, rules []applications.ReverseProxyRule, gateways []string) error {
	anyAuth := false
	for _, rule := range rules {
		if rule.AuthEnabled {
			anyAuth = true
			break
		}
	}
	if !anyAuth {
		return nil
	}
	certificates, err := s.reverseProxyCertificates(ctx)
	if err != nil {
		return err
	}
	for _, rule := range rules {
		if !rule.AuthEnabled {
			continue
		}
		https := rule.HTTPSEnabled == nil || *rule.HTTPSEnabled
		serveIDs := anyAccessRouteServerIDs(rule.AnyAccess, rule.OriginServerIDs, gateways)
		if err := s.checkGatewayAuthTarget(ctx, rule.Domain, https, serveIDs, certificates); err != nil {
			return err
		}
	}
	return nil
}

// validateGatewayAuthApplicationConfigs 校验当前已保存的应用反代路由在给定
// 网关集合下仍满足认证能力（例如网关集合变更）。证书前置条件仅对本次变更的
// 域名校验由各自保存入口负责，这里聚焦能力缺失。
func (s *Service) validateGatewayAuthApplicationConfigs(ctx context.Context, apps []applications.ApplicationReverseProxyConfig, gateways []string) error {
	for _, app := range apps {
		for _, route := range app.Routes {
			if !route.AuthEnabled {
				continue
			}
			serveIDs := anyAccessRouteServerIDs(route.AnyAccess, route.OriginServerIDs, gateways)
			missing, err := s.missingGatewayAuthCapableServers(ctx, serveIDs)
			if err != nil {
				return err
			}
			if len(missing) > 0 {
				return gatewayAuthCapabilityError(route.Domain, missing)
			}
		}
	}
	return nil
}

func facilityDomainServedBy(domain FacilityRouteDomain, serverID string) bool {
	if containsString(domain.OriginServerIDs, serverID) {
		return true
	}
	return domain.AnyAccess.Enabled && (len(domain.AnyAccess.RelayServerIDs) == 0 || containsString(domain.AnyAccess.RelayServerIDs, serverID))
}

func applicationRouteServedBy(route applications.ReverseProxyRoute, serverID string) bool {
	if containsString(route.OriginServerIDs, serverID) {
		return true
	}
	return route.AnyAccess.Enabled && (len(route.AnyAccess.RelayServerIDs) == 0 || containsString(route.AnyAccess.RelayServerIDs, serverID))
}

func (s *Service) gatewayAuthApplicationRoutes(ctx context.Context) ([]applications.ApplicationReverseProxyConfig, error) {
	if s.apps == nil {
		return nil, nil
	}
	return s.apps.ApplicationReverseProxyConfigs(ctx)
}

// GatewayAuthRoutes 实现 gatewayauth.GatewayMembership：返回 serverID 实际渲染
// 受保护 host 的域名策略（设施域名 + 应用反代路由，按 origin/relay 判断）。
func (s *Service) GatewayAuthRoutes(ctx context.Context, serverID string) ([]gatewayauth.ProtectedRoute, error) {
	serverID = strings.TrimSpace(serverID)
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]gatewayauth.ProtectedRoute, 0)
	if serverID == "" || !containsString(cfg.DeploymentServers, serverID) {
		return out, nil
	}
	seen := map[string]struct{}{}
	for _, domain := range cfg.Domains {
		if !domain.AuthEnabled || !facilityDomainServedBy(domain, serverID) {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(domain.Domain))
		if name == "" {
			continue
		}
		if _, ok := seen[name]; ok {
			continue
		}
		seen[name] = struct{}{}
		out = append(out, gatewayauth.ProtectedRoute{Domain: name, AuthVer: normalizedAuthVer(domain.AuthVer), StrictOffline: domain.AuthStrictOffline})
	}
	apps, err := s.gatewayAuthApplicationRoutes(ctx)
	if err != nil {
		return nil, err
	}
	for _, app := range apps {
		for _, route := range app.Routes {
			if !route.AuthEnabled || !applicationRouteServedBy(route, serverID) {
				continue
			}
			name := strings.ToLower(strings.TrimSpace(route.Domain))
			if name == "" {
				continue
			}
			if _, ok := seen[name]; ok {
				continue
			}
			seen[name] = struct{}{}
			out = append(out, gatewayauth.ProtectedRoute{Domain: name, AuthVer: normalizedAuthVer(route.AuthVer), StrictOffline: route.AuthStrictOffline})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Domain < out[j].Domain })
	return out, nil
}

// GatewayServiceTokenEntries 实现 gatewayauth.ServiceTokenEntrySource：返回
// 所有开启平台访问认证的入口域名（设施域名 + 应用反代路由），供服务令牌创建
// 时选择。服务令牌只绑定一个域名，不限制该入口下的路径或 HTTP 方法。
func (s *Service) GatewayServiceTokenEntries(ctx context.Context) ([]gatewayauth.ServiceTokenEntry, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return nil, err
	}
	seen := map[string]gatewayauth.ServiceTokenEntry{}
	for _, domain := range cfg.Domains {
		if !domain.AuthEnabled {
			continue
		}
		name := strings.ToLower(strings.TrimSpace(domain.Domain))
		if name == "" {
			continue
		}
		seen[name] = gatewayauth.ServiceTokenEntry{Domain: name, Kind: "facility", Label: name}
	}
	apps, err := s.gatewayAuthApplicationRoutes(ctx)
	if err != nil {
		return nil, err
	}
	for _, app := range apps {
		for _, route := range app.Routes {
			if !route.AuthEnabled {
				continue
			}
			name := strings.ToLower(strings.TrimSpace(route.Domain))
			if name == "" {
				continue
			}
			label := strings.TrimSpace(app.ApplicationName)
			if label == "" {
				label = name
			}
			seen[name] = gatewayauth.ServiceTokenEntry{Domain: name, Kind: "application", Label: label}
		}
	}
	out := make([]gatewayauth.ServiceTokenEntry, 0, len(seen))
	for _, entry := range seen {
		out = append(out, entry)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Domain < out[j].Domain })
	return out, nil
}

// GatewayServiceTokenOfflineGraceSeconds 实现全局服务令牌离线宽限来源。
func (s *Service) GatewayServiceTokenOfflineGraceSeconds(ctx context.Context) (int, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return 0, err
	}
	return cfg.Settings.ServiceTokenOfflineGraceSeconds, nil
}

// IsGatewayForDomain 判断 serverID 是否为该域名实际提供入口服务的网关节点。
func (s *Service) IsGatewayForDomain(ctx context.Context, serverID, domain string) (bool, error) {
	serverID = strings.TrimSpace(serverID)
	domain = strings.ToLower(strings.TrimSpace(domain))
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return false, err
	}
	if serverID == "" || domain == "" || !containsString(cfg.DeploymentServers, serverID) {
		return false, nil
	}
	for _, item := range cfg.Domains {
		if strings.ToLower(strings.TrimSpace(item.Domain)) == domain && facilityDomainServedBy(item, serverID) {
			return true, nil
		}
	}
	apps, err := s.gatewayAuthApplicationRoutes(ctx)
	if err != nil {
		return false, err
	}
	for _, app := range apps {
		for _, route := range app.Routes {
			if strings.ToLower(strings.TrimSpace(route.Domain)) == domain && applicationRouteServedBy(route, serverID) {
				return true, nil
			}
		}
	}
	return false, nil
}

// GatewayServerIDs 返回该域名实际 serve 的网关节点集合（origin + 按 AnyAccess
// 决定的 relay 网关）。
func (s *Service) GatewayServerIDs(ctx context.Context, domain string) ([]string, error) {
	domain = strings.ToLower(strings.TrimSpace(domain))
	if domain == "" {
		return []string{}, nil
	}
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return nil, err
	}
	gateways := uniqueSorted(cfg.DeploymentServers)
	for _, item := range cfg.Domains {
		if strings.ToLower(strings.TrimSpace(item.Domain)) != domain {
			continue
		}
		ids := make([]string, 0, len(gateways))
		for _, serverID := range gateways {
			if facilityDomainServedBy(item, serverID) {
				ids = append(ids, serverID)
			}
		}
		return uniqueSorted(ids), nil
	}
	apps, err := s.gatewayAuthApplicationRoutes(ctx)
	if err != nil {
		return nil, err
	}
	for _, app := range apps {
		for _, route := range app.Routes {
			if strings.ToLower(strings.TrimSpace(route.Domain)) != domain {
				continue
			}
			ids := make([]string, 0, len(gateways))
			for _, serverID := range gateways {
				if applicationRouteServedBy(route, serverID) {
					ids = append(ids, serverID)
				}
			}
			return uniqueSorted(ids), nil
		}
	}
	return []string{}, nil
}

// GatewayNodesForDomain 实现 gatewayauth.GatewayNodeSource：返回该域名实际
// serve 节点及名称/connected/capable 判定（traits agent.report.status 与
// agent.capabilities）。
func (s *Service) GatewayNodesForDomain(ctx context.Context, domain string) ([]gatewayauth.GatewayNode, error) {
	ids, err := s.GatewayServerIDs(ctx, domain)
	if err != nil {
		return nil, err
	}
	return s.gatewayNodesForIDs(ctx, ids)
}

// GatewayClusterNodes 实现 gatewayauth.GatewayClusterSource：返回全部网关
// 节点（代理平面 deploymentServers）的连通/能力状态，供密钥轮换等待在线
// 节点确认新公钥。
func (s *Service) GatewayClusterNodes(ctx context.Context) ([]gatewayauth.GatewayNode, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return nil, err
	}
	return s.gatewayNodesForIDs(ctx, cfg.DeploymentServers)
}

func (s *Service) gatewayNodesForIDs(ctx context.Context, ids []string) ([]gatewayauth.GatewayNode, error) {
	out := make([]gatewayauth.GatewayNode, 0, len(ids))
	if len(ids) == 0 {
		return out, nil
	}
	byID := map[string]server.Server{}
	if s.servers != nil {
		if list, listErr := s.servers.List(ctx); listErr == nil {
			for _, item := range list {
				byID[strings.TrimSpace(item.ID)] = item
			}
		}
	}
	for _, id := range ids {
		srv, ok := byID[id]
		if !ok && s.servers != nil {
			if fetched, getErr := s.servers.Get(ctx, id); getErr == nil {
				srv, ok = fetched, true
			}
		}
		name := strings.TrimSpace(srv.Name)
		if name == "" {
			name = id
		}
		out = append(out, gatewayauth.GatewayNode{
			ServerID:  id,
			Name:      name,
			Connected: ok && serverReportConnected(srv.Traits),
			Capable:   ok && serverSupportsGatewayAuth(srv.Traits),
		})
	}
	return out, nil
}

// InvalidateGatewayAuth 显式使该域名全部已签发凭证失效：递增 auth_ver 与
// 记录 version、updated_at，并触发受影响网关 reload；返回更新后的记录。
func (s *Service) InvalidateGatewayAuth(ctx context.Context, recordID string) (ConfigRecord, error) {
	recordID = strings.ToLower(strings.TrimSpace(recordID))
	if recordID == "" {
		return ConfigRecord{}, panelerr.Validation("facility_record_id_required", "recordId is required")
	}
	s.editCommitMu.Lock()
	defer s.editCommitMu.Unlock()
	row, err := s.loadRouteRow(ctx, recordID)
	if err != nil {
		return ConfigRecord{}, err
	}
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return ConfigRecord{}, err
	}
	affected := anyAccessRouteServerIDs(mustAnyAccess(row), row.OriginServerIDs, cfg.DeploymentServers)
	now := formatTime(time.Now().UTC())
	nextVer := nextGatewayAuthVer(row.AuthVer)
	res, err := s.db.ExecContext(ctx, `UPDATE reverse_proxy_routes SET auth_ver=?,version=version+1,updated_at=? WHERE domain=? AND version=?`, nextVer, now, recordID, row.Version)
	if err != nil {
		return ConfigRecord{}, err
	}
	if n, _ := res.RowsAffected(); n != 1 {
		return ConfigRecord{}, panelerr.Conflict("resource_version_conflict", "facility config record changed")
	}
	if err := s.triggerConfigReload(ctx, recordID, affected); err != nil {
		_ = s.setLastError(ctx, err.Error())
	}
	return s.GetConfigRecord(ctx, recordID)
}

// GatewayAuthStatus 返回配置记录的认证状态与各网关节点同步状态。
func (s *Service) GatewayAuthStatus(ctx context.Context, recordID string) (GatewayAuthStatus, error) {
	record, err := s.GetConfigRecord(ctx, recordID)
	if err != nil {
		return GatewayAuthStatus{}, err
	}
	domain := record.Domain
	status := GatewayAuthStatus{
		Domain:        domain.Domain,
		AuthEnabled:   domain.AuthEnabled,
		AuthVer:       normalizedAuthVer(domain.AuthVer),
		StrictOffline: domain.AuthStrictOffline,
		Nodes:         []GatewayAuthNodeStatus{},
	}
	if s.gatewayAuthStatus != nil {
		statuses, err := s.gatewayAuthStatus.NodeStatuses(ctx, domain.Domain)
		if err != nil {
			return GatewayAuthStatus{}, err
		}
		for _, item := range statuses {
			status.Nodes = append(status.Nodes, GatewayAuthNodeStatus{
				ServerID:       item.ServerID,
				ServerName:     item.ServerName,
				Status:         item.Status,
				Detail:         item.Detail,
				AppliedAuthVer: item.AppliedAuthVer,
			})
		}
	} else {
		nodes, err := s.GatewayNodesForDomain(ctx, domain.Domain)
		if err != nil {
			return GatewayAuthStatus{}, err
		}
		for _, node := range nodes {
			nodeStatus := GatewayAuthNodeStatus{ServerID: node.ServerID, ServerName: node.Name, Status: "syncing"}
			switch {
			case !node.Capable:
				nodeStatus.Status = "incompatible"
				nodeStatus.Detail = "gateway-auth capability missing"
			case !node.Connected:
				nodeStatus.Status = "offline"
				nodeStatus.Detail = "agent report stream disconnected"
			}
			status.Nodes = append(status.Nodes, nodeStatus)
		}
	}
	return status, nil
}

// compile-time interface checks
var (
	_ gatewayauth.GatewayMembership = (*Service)(nil)
	_ gatewayauth.GatewayNodeSource = (*Service)(nil)
)
