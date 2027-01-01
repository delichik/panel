package facilityapps

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"path/filepath"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/applications"
	appruntime "panel/internal/modules/applications/runtime"
	"panel/internal/modules/certificates/dns"
	"panel/internal/modules/certificates/proxycert"
	"panel/internal/modules/servers"
	"panel/internal/modules/tasks"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/logging"
	sshx "panel/internal/platform/ssh"

	"go.uber.org/zap"
)

const reverseProxyEnabledTrait = "agent.reverse_proxy.enabled"

const (
	proxyErrorPageContainerRoot = proxyContainerRoot + "/errors"
	proxyErrorPagePath          = proxyConfigRoot + "/errors/upstream-unavailable.html"
)

// facilityConfigRow 保持 facility_app_configs 各 JSON 列原始字节，
// 与 loadConfig 的存量 json.Unmarshal 行为逐字节一致。
type facilityConfigRow struct {
	Version                 int
	DeploymentServerIDsJSON string `orm:"column:deployment_server_ids_json"`
	DNSSyncJSON             string `orm:"column:dns_sync_json"`
	SettingsJSON            string `orm:"column:settings_json"`
	LastError               string
	UpdatedAt               string
}

// DNSProxySyncer is the DNS provider surface used by the reverse proxy sync
// task. It is implemented by the certificate DNS service.
type DNSProxySyncer interface {
	ListDomains(ctx context.Context) ([]dns.Domain, error)
	SyncProxyRecords(ctx context.Context, targets []dns.ProxyRecordTarget) ([]dns.ProxyZoneResult, error)
}

type AgentRuntimeClient interface {
	RuntimeWriteFiles(ctx context.Context, baseURL string, req agentcontract.RuntimeWriteFilesRequest) error
	RuntimeCreateContainer(ctx context.Context, baseURL string, req agentcontract.RuntimeCreateContainerRequest) (agentcontract.RuntimeCreateContainerResponse, error)
	RuntimeStop(ctx context.Context, baseURL string, req agentcontract.RuntimeStopRequest) (agentcontract.RuntimeInstanceResponse, error)
	DockerImagePull(ctx context.Context, baseURL, reference string) error
	DockerContainerAction(ctx context.Context, baseURL, id, action string) error
	// DockerContainers/DockerImages/RuntimeStatus 用于入口代理镜像状态检查、
	// 更新前实际 digest 采集与滚动更新后的运行态校验。
	DockerContainers(ctx context.Context, baseURL string) ([]agentcontract.DockerContainer, error)
	DockerImages(ctx context.Context, baseURL string) ([]agentcontract.DockerImage, error)
	RuntimeStatus(ctx context.Context, baseURL, instanceID, containerName string) (agentcontract.RuntimeStatusResponse, error)
	// RuntimeStatusWithVersion 在状态查询同时请求运行容器内执行版本命令
	// （例如 `nginx -v`），用于采集网关实际运行的 nginx 版本。
	RuntimeStatusWithVersion(ctx context.Context, baseURL, instanceID, containerName string, versionCommand []string) (agentcontract.RuntimeStatusResponse, error)
}

// ProxyImageResolver 解析受管镜像标签在 registry 上的权威 digest。
// 由 applications.NewRegistryImageResolver() 提供默认实现，测试可注入假实现。
type ProxyImageResolver interface {
	Resolve(ctx context.Context, image string) (applications.ImageDigestResult, error)
}

type ApplicationProvider interface {
	ApplicationReverseProxyConfigs(ctx context.Context) ([]applications.ApplicationReverseProxyConfig, error)
}

type ServerProvider interface {
	List(ctx context.Context) ([]server.Server, error)
	Get(ctx context.Context, id string) (server.Server, error)
}

type AgentErrorHandler interface {
	HandleAgentError(ctx context.Context, srv server.Server, cause error) bool
}

type ContainerOperationQueue interface {
	Execute(ctx context.Context, serverID string, run func(context.Context) error) error
}

type ApplicationReconcileTrigger interface {
	TriggerApplicationReconcile(ctx context.Context, trigger tasks.PeriodicTrigger) (tasks.Task, bool, error)
}

type CertificateProvider interface {
	ReverseProxyCertificates(ctx context.Context) ([]proxycert.Certificate, error)
}

type Service struct {
	db            *sql.DB
	securityDB    *sql.DB
	dataRoot      string
	agent         AgentRuntimeClient
	servers       ServerProvider
	apps          ApplicationProvider
	certificates  CertificateProvider
	agentErrors   AgentErrorHandler
	queue         ContainerOperationQueue
	reconciler    ApplicationReconcileTrigger
	dns           DNSProxySyncer
	tasks         *tasks.Service
	imageResolver ProxyImageResolver
	proxyImageMu  sync.Mutex
	// proxyImageLineMigrated records whether startup migrated legacy image-line
	// states; bootstrap consumes it once to schedule a gateway reconcile.
	proxyImageLineMigrated bool
	editCleanupOnce        sync.Once
	editSessionDir         string
	editCommitMu           sync.Mutex
	storageMu              sync.Mutex
	banReloadMu            sync.Mutex
	lastBanReload          time.Time
	ssh                    sshx.RemoteExecutor
	// updateIntervalSleeper 注入滚动更新相邻网关之间的等待实现；默认是
	// context-aware timer，测试可替换为即时记录实现。
	updateIntervalSleeper updateIntervalSleeper
	// beforeFacilityEditRevisionBump is a deterministic test synchronization point.
	beforeFacilityEditRevisionBump func()
	// gatewayAuthStatus 由 gatewayauth.Service 注入，用于状态端点的节点 ACK 汇总。
	gatewayAuthStatus GatewayAuthStatusProvider
}

type Option func(*Service)

// WithImageResolver 注入入口代理镜像 digest 解析器（默认 RegistryImageResolver）。
func WithImageResolver(resolver ProxyImageResolver) Option {
	return func(s *Service) { s.imageResolver = resolver }
}

func WithContainerOperationQueue(queue ContainerOperationQueue) Option {
	return func(s *Service) { s.queue = queue }
}

// executeOnServer serializes node-mutating agent work through the shared
// per-server Docker/resource queue when one is injected (same physical queue as
// containers.Service.Execute and application RuntimeReconcile).
func (s *Service) executeOnServer(ctx context.Context, serverID string, run func(context.Context) error) error {
	if s == nil || s.queue == nil || strings.TrimSpace(serverID) == "" {
		return run(ctx)
	}
	return s.queue.Execute(ctx, serverID, run)
}

func WithDataRoot(dataRoot string) Option {
	return func(s *Service) { s.dataRoot = dataRoot }
}

func WithCertificateProvider(provider CertificateProvider) Option {
	return func(s *Service) { s.certificates = provider }
}

func WithApplicationReconcileTrigger(trigger ApplicationReconcileTrigger) Option {
	return func(s *Service) { s.reconciler = trigger }
}

func WithDNSProvider(provider DNSProxySyncer) Option {
	return func(s *Service) { s.dns = provider }
}

// WithSSHExecutor 注入 SSH 执行器，仅用于在存储服务器上安装 nfs-kernel-server；
// 其余存储操作（导出配置、建目录、打包、删除、状态）全部走 Agent。
func WithSSHExecutor(executor sshx.RemoteExecutor) Option {
	return func(s *Service) { s.ssh = executor }
}

func WithTaskService(taskSvc *tasks.Service) Option {
	return func(s *Service) { s.tasks = taskSvc }
}

// WithImageUpdateIntervalSleeper 注入入口代理滚动更新的间隔等待实现（测试用）。
// 默认实现按 ctx 取消中断等待。
func WithImageUpdateIntervalSleeper(sleeper func(ctx context.Context, d time.Duration) error) Option {
	return func(s *Service) {
		if sleeper != nil {
			s.updateIntervalSleeper = updateIntervalSleeper(sleeper)
		}
	}
}

func NewService(db *sql.DB, agent AgentRuntimeClient, servers ServerProvider, apps ApplicationProvider, opts ...Option) *Service {
	s := &Service{db: db, agent: agent, servers: servers, apps: apps, updateIntervalSleeper: sleepUpdateInterval}
	if handler, ok := servers.(AgentErrorHandler); ok {
		s.agentErrors = handler
	}
	for _, opt := range opts {
		opt(s)
	}
	if s.imageResolver == nil {
		s.imageResolver = applications.NewRegistryImageResolver()
	}
	s.editSessionDir = filepath.Join(s.dataRoot, "tmp", "facility-reverse-proxy-edit-sessions")
	if s.tasks != nil {
		s.tasks.MustRegister(tasks.Definition{
			Type:              dnsSyncTaskType,
			Summary:           "Syncing reverse proxy DNS records",
			AllowRunNow:       true,
			AllowRetry:        true,
			ConcurrencyPolicy: tasks.ConcurrencyResourceQueue,
			Execute:           s.RunDNSSyncTask,
		})
		s.tasks.MustRegister(tasks.Definition{
			Type:        storageReconcileTaskType,
			Summary:     "Syncing storage share exports",
			Quiet:       true,
			AllowRunNow: true,
			AllowRetry:  true,
			Execute:     s.runStorageShareReconcileTask,
		})
		s.registerProxyImageTasks()
	}
	s.recoverFacilityEditSessions(context.Background())
	s.backfillFacilityAssetBlobs(context.Background())
	s.proxyImageLineMigrated = s.migrateLegacyProxyImageStates(logging.With(context.Background(), logging.Context{Module: "facilityapps"}))
	s.startFacilityEditSessionCleanup()
	go s.storageReconcileLoop()
	return s
}

// StartPeriodic starts the module-owned scheduler loops. The image check task is
// periodic (6h); the update task is only triggered manually or by the automatic
// update coordinator, so it has no scheduler loop here.
func (s *Service) StartPeriodic(ctx context.Context, taskSvc *tasks.Service) {
	if s == nil || taskSvc == nil {
		return
	}
	tasks.StartSchedulerLoop(ctx, taskSvc, proxyImageCheckTaskType, proxyImageCheckInterval, "facilityapps")
}

// ConsumeProxyImageLineMigration reports whether startup upgraded legacy image
// states and returns false thereafter so bootstrap schedules one reconcile.
func (s *Service) ConsumeProxyImageLineMigration() bool {
	if s == nil || !s.proxyImageLineMigrated {
		return false
	}
	s.proxyImageLineMigrated = false
	return true
}

func (s *Service) GetReverseProxy(ctx context.Context) (ReverseProxyConfig, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return ReverseProxyConfig{}, err
	}
	cfg.Settings = cfg.Settings.resolved()
	var warnings []string
	recordSubqueryError := func(component string, err error) {
		if err == nil {
			return
		}
		logging.From(logging.With(ctx, logging.Context{Module: "facilityapps"})).Warn("facility reverse proxy subquery failed", zap.String("component", component), zap.Error(err))
		warnings = append(warnings, component+": "+err.Error())
	}
	if image, imageErr := s.proxyImageStatus(ctx, cfg.DeploymentServers); imageErr == nil {
		cfg.Image = image
	} else {
		recordSubqueryError("image", imageErr)
	}
	// 一次取回全部 Application 反向代理配置，在 routeCount / routeSummaries /
	// cfg.ApplicationRoutes 三处复用，避免一次请求多次全表查询。
	appRoutes := []applications.ApplicationReverseProxyConfig{}
	if s.apps != nil {
		appRoutes, err = s.apps.ApplicationReverseProxyConfigs(ctx)
		recordSubqueryError("application_routes", err)
	}
	for _, domain := range cfg.Domains {
		cfg.Routes += len(domain.Paths)
	}
	cfg.Routes += routeCount(cfg.DeploymentServers, appRoutes)
	cfg.EnabledServers = append([]string(nil), cfg.DeploymentServers...)
	if assets, assetErr := s.listStaticAssets(ctx); assetErr == nil {
		cfg.StaticAssets = assets
	} else {
		recordSubqueryError("static_assets", assetErr)
	}
	if summaries, summaryErr := s.routeSummaries(ctx, cfg, appRoutes); summaryErr == nil {
		cfg.RouteSummaries = summaries
	} else {
		recordSubqueryError("route_summaries", summaryErr)
	}
	cfg.ApplicationRoutes = appRoutes
	cfg.ReconcileStopped = s.proxyReconcileStopped(ctx)
	if deployments, err := s.deploymentDiagnostics(ctx, cfg.DeploymentServers); err == nil {
		cfg.Deployments = deployments
		cfg.Operation = aggregateDeploymentOperation(deployments)
	} else {
		recordSubqueryError("deployments", err)
	}
	if len(warnings) > 0 {
		cfg.Warnings = warnings
		if strings.TrimSpace(cfg.LastError) == "" {
			cfg.LastError = "Some reverse proxy details failed to load: " + strings.Join(warnings, "; ")
		}
	}
	return cfg, nil
}

func (s *Service) proxyReconcileStopped(ctx context.Context) bool {
	if s == nil || s.db == nil {
		return false
	}
	var stopped int
	if err := s.db.QueryRowContext(ctx, `SELECT reconcile_stopped FROM applications WHERE id=?`, proxyApplicationID).Scan(&stopped); err != nil {
		return false
	}
	return stopped != 0
}

func (s *Service) SaveReverseProxy(ctx context.Context, in ReverseProxySaveInput) (ReverseProxyConfig, error) {
	s.editCommitMu.Lock()
	defer s.editCommitMu.Unlock()
	previous, err := s.loadConfig(ctx)
	if err != nil {
		return ReverseProxyConfig{}, err
	}
	if assets, assetErr := s.listStaticAssets(ctx); assetErr == nil {
		previous.StaticAssets = assets
	}
	next, err := normalizeInput(in)
	if err != nil {
		return ReverseProxyConfig{}, err
	}
	if err := s.validateRouteConflicts(ctx, next); err != nil {
		return ReverseProxyConfig{}, err
	}
	if err := s.validateGatewayAuthDomains(ctx, next.Domains, next.DeploymentServers); err != nil {
		return ReverseProxyConfig{}, err
	}
	// 网关集合变化同样影响既有应用反代路由的实际 serve 节点：启用认证的
	// 应用路由不允许落到缺少 gateway-auth 能力的旧 Agent 节点。
	if s.apps != nil {
		apps, err := s.apps.ApplicationReverseProxyConfigs(ctx)
		if err != nil {
			return ReverseProxyConfig{}, err
		}
		if err := s.validateGatewayAuthApplicationConfigs(ctx, apps, next.DeploymentServers); err != nil {
			return ReverseProxyConfig{}, err
		}
	}
	if err := s.saveConfig(ctx, next); err != nil {
		return ReverseProxyConfig{}, err
	}
	if err := s.syncReverseProxyTraits(ctx, previous.DeploymentServers, next.DeploymentServers); err != nil {
		return ReverseProxyConfig{}, err
	}
	saved, err := s.loadConfig(ctx)
	if err != nil {
		return ReverseProxyConfig{}, err
	}
	if assets, assetErr := s.listStaticAssets(ctx); assetErr == nil {
		saved.StaticAssets = assets
	}
	stopIDs := removedServers(previous.DeploymentServers, saved.DeploymentServers)
	applyIDs := facilityGatewaysAffectedByConfigChange(previous, saved)
	if err := s.triggerReverseProxyReconcile(ctx, "facility_app", stopIDs, applyIDs); err != nil {
		_ = s.setLastError(ctx, err.Error())
	}
	if prevWithRoutes, routeErr := s.attachApplicationRoutes(ctx, previous); routeErr != nil {
		_ = s.setLastError(ctx, routeErr.Error())
	} else if savedWithRoutes, routeErr := s.attachApplicationRoutes(ctx, saved); routeErr != nil {
		_ = s.setLastError(ctx, routeErr.Error())
	} else if affected := dnsSyncDomainsOnSave(prevWithRoutes, savedWithRoutes); len(affected) > 0 {
		if _, err := s.triggerDNSSync(ctx, affected, "facility_app", false); err != nil {
			_ = s.setLastError(ctx, err.Error())
		}
	}
	return s.GetReverseProxy(ctx)
}

func (s *Service) syncReverseProxyTraits(ctx context.Context, previous, next []string) error {
	ids := uniqueSorted(append(append([]string{}, previous...), next...))
	enabled := map[string]struct{}{}
	for _, id := range next {
		enabled[id] = struct{}{}
	}
	for _, serverID := range ids {
		var raw string
		if err := orm.New(s.db).From("servers").Select("traits").Where("id=?", serverID).ScanValue(ctx, &raw); err != nil {
			if err == sql.ErrNoRows {
				continue
			}
			return err
		}
		traits := map[string]string{}
		_ = json.Unmarshal([]byte(raw), &traits)
		if traits == nil {
			traits = map[string]string{}
		}
		if _, ok := enabled[serverID]; ok {
			traits[reverseProxyEnabledTrait] = "true"
		} else {
			delete(traits, reverseProxyEnabledTrait)
		}
		nextRaw, err := json.Marshal(traits)
		if err != nil {
			return err
		}
		if err := orm.New(s.db).From("servers").Where("id=?", serverID).UpdateColumns(ctx, map[string]any{"traits": string(nextRaw), "updated_at": time.Now().UTC().Format(time.RFC3339Nano)}); err != nil {
			return err
		}
	}
	return nil
}

func (s *Service) ReconcileReverseProxy(ctx context.Context) error {
	return s.triggerReverseProxyReconcile(ctx, "application_change", nil, nil)
}

// ReconcileReverseProxyServers rebuilds nginx only for the named gateways.
// Empty serverIDs means every configured gateway (full facility sync).
func (s *Service) ReconcileReverseProxyServers(ctx context.Context, serverIDs []string) error {
	return s.triggerReverseProxyReconcile(ctx, "application_change", nil, serverIDs)
}

// ReconcileAfterServerRemoved 在节点被删除后重新收敛入口代理与存储共享。
//
// 节点删除事务已经修剪了持久化的网关、源站、存储节点和分区记录，本方法负责
// 让运行态跟上：入口代理伪应用要按新的网关列表重新计算启用状态与部署目标，
// 入口代理的 nginx 配置要在剩余网关上重新渲染，存储共享要重新下发导出配置。
//
// 这里不传 stopServers：被删除的节点已经不存在，编排器无法再为它创建停止
// Job，硬传会让协调因为外键约束失败。
func (s *Service) ReconcileAfterServerRemoved(ctx context.Context, serverID string) error {
	var firstErr error
	if err := s.triggerReverseProxyReconcile(ctx, "server_removed", nil, nil); err != nil {
		firstErr = err
	}
	cfg, err := s.loadStorageConfig(ctx)
	if err != nil {
		if firstErr == nil {
			firstErr = err
		}
		return firstErr
	}
	if !cfg.Enabled {
		return firstErr
	}
	if _, err := s.ReconcileStorageShareNow(ctx); err != nil && firstErr == nil {
		firstErr = err
	}
	return firstErr
}

// ResolveApplicationOrigins returns the origin servers that may serve an
// application reverse-proxy route: every node that both deploys the
// application and belongs to the global gateway nodes. Application routes no
// longer accept origin server ids from the client; the backend is the only
// source of truth.
func (s *Service) ResolveApplicationOrigins(ctx context.Context, applicationID, deploymentMode string, deploymentServers []string) ([]string, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return nil, err
	}
	origins := append([]string(nil), cfg.DeploymentServers...)
	if strings.TrimSpace(deploymentMode) == applications.DeploymentModeSelected {
		origins = intersectStrings(cfg.DeploymentServers, deploymentServers)
	}
	return uniqueSorted(origins), nil
}

func (s *Service) ValidateApplicationReverseProxy(ctx context.Context, applicationID, deploymentMode string, deploymentServers []string, rules []applications.ReverseProxyRule) error {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return err
	}
	validOrigins := append([]string(nil), cfg.DeploymentServers...)
	if strings.TrimSpace(deploymentMode) == applications.DeploymentModeSelected {
		validOrigins = intersectStrings(cfg.DeploymentServers, deploymentServers)
	}
	validSet := stringSetValues(validOrigins)
	owners := map[string]string{}
	for _, domain := range cfg.Domains {
		owners[domain.Domain] = "facility route"
	}
	rows, err := orm.Raw(ctx, s.db, `SELECT r.domain, a.name FROM reverse_proxy_routes r JOIN applications a ON a.id = r.app_id WHERE r.app_id <> ? AND r.app_id <> ?`, proxyApplicationID, applicationID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var domain, appName string
		if err := rows.Scan(&domain, &appName); err != nil {
			return err
		}
		domain = strings.ToLower(strings.TrimSpace(domain))
		if domain != "" {
			owners[domain] = "application " + appName
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	seen := map[string]struct{}{}
	for _, rule := range rules {
		domain := strings.ToLower(strings.TrimSpace(rule.Domain))
		if owner, ok := owners[domain]; ok {
			return panelerr.Conflict("reverse_proxy_domain_owner_conflict", "Reverse proxy domain is already used by "+owner)
		}
		if _, ok := seen[domain]; ok {
			return panelerr.Validation("reverse_proxy_domain_duplicate", "Reverse proxy domain is duplicated")
		}
		seen[domain] = struct{}{}
		origins := uniqueSorted(rule.OriginServerIDs)
		if len(origins) == 0 {
			return panelerr.Validation("reverse_proxy_origin_servers_required", "Reverse proxy route requires at least one origin server")
		}
		for _, serverID := range origins {
			if _, ok := validSet[serverID]; !ok {
				return panelerr.Validation("reverse_proxy_origin_server_invalid", "Origin server must run the application and belong to the global gateway nodes")
			}
		}
		if _, err := applications.NormalizeAnyAccessConfig(rule.AnyAccess, origins); err != nil {
			return err
		}
		normalized, _ := applications.NormalizeAnyAccessConfig(rule.AnyAccess, origins)
		if err := validateAnyAccessRelay(normalized, stringSetValues(cfg.DeploymentServers), origins); err != nil {
			return err
		}
	}
	if err := s.validateGatewayAuthApplicationRules(ctx, rules, cfg.DeploymentServers); err != nil {
		return err
	}
	return nil
}

func validateAnyAccessRelay(anyAccess applications.AnyAccessConfig, gatewaySet map[string]struct{}, origins []string) error {
	if !anyAccess.Enabled || len(anyAccess.RelayServerIDs) == 0 {
		return nil
	}
	originSet := stringSetValues(origins)
	for _, serverID := range anyAccess.RelayServerIDs {
		if _, ok := gatewaySet[serverID]; !ok {
			return panelerr.Validation("reverse_proxy_any_access_relay_invalid", "AnyAccess relay server must be a global gateway node")
		}
		if _, ok := originSet[serverID]; ok {
			return panelerr.Validation("reverse_proxy_any_access_relay_invalid", "AnyAccess relay server cannot be an origin server")
		}
	}
	return nil
}

func anyAccessRouteServerIDs(anyAccess applications.AnyAccessConfig, origins, gateways []string) []string {
	if !anyAccess.Enabled {
		return uniqueSorted(origins)
	}
	relay := append([]string(nil), anyAccess.RelayServerIDs...)
	if len(relay) == 0 {
		originSet := stringSetValues(origins)
		for _, id := range gateways {
			if _, ok := originSet[id]; !ok {
				relay = append(relay, id)
			}
		}
	}
	return uniqueSorted(append(append([]string{}, origins...), relay...))
}

func (s *Service) ReconcileReverseProxyNow(ctx context.Context, in ReconcileReverseProxyInput) (ReconcileResult, error) {
	triggerType := "user"
	if in.Apply {
		triggerType = "facility_app"
	}
	if err := s.triggerReverseProxyReconcile(ctx, triggerType, in.StopServerIDs, in.ServerIDs); err != nil {
		_ = s.setLastError(ctx, err.Error())
		return ReconcileResult{}, err
	}
	// 触发（含同步规划）成功即清空持久化的 last_error：此前只有“保存设施”
	// 会清掉旧失败信息，手动协调成功后旧横幅会一直留在详情页。
	_ = s.setLastError(ctx, "")
	cfg, err := s.GetReverseProxy(ctx)
	if err != nil {
		return ReconcileResult{}, err
	}
	return ReconcileResult{Config: cfg}, nil
}

func (s *Service) RuntimeSpecForServer(ctx context.Context, app applications.Application, srv server.Server) (appruntime.Spec, bool, error) {
	if app.ID != proxyApplicationID {
		return appruntime.Spec{}, false, nil
	}
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return appruntime.Spec{}, true, err
	}
	routes, err := s.routesByServer(ctx, []string{srv.ID})
	if err != nil {
		return appruntime.Spec{}, true, err
	}
	certificates, err := s.reverseProxyCertificates(ctx)
	if err != nil {
		return appruntime.Spec{}, true, err
	}
	spec, err := s.proxySpec(ctx, srv.ID, cfg, routes[srv.ID], certificates)
	if err != nil {
		return appruntime.Spec{}, true, err
	}
	// Keep application generation for revision bookkeeping, but retain the
	// per-server content hash from proxySpec so unaffected gateways stay
	// satisfied when only another node's nginx actually changed.
	spec.Generation = app.Generation
	return spec, true, nil
}

// PlanRuntimeUpdate decides reload vs recreate for the facility reverse proxy.
// Identity fields (image reference/digest, command, ports, mount layout, env,
// restart) require recreate; pure nginx/managed-file content changes reload.
// FAC-RP-009: image or port layout changes must recreate the container.
func (s *Service) PlanRuntimeUpdate(ctx context.Context, app applications.Application, srv server.Server, current, desired appruntime.Spec) appruntime.UpdatePlan {
	if app.ID != proxyApplicationID {
		return appruntime.UpdatePlan{Mode: appruntime.UpdateModeRecreate, Reason: "facility does not support reload"}
	}
	for _, file := range desired.Files {
		if strings.TrimSpace(file.Kind) == appruntime.ManagedFileKindArchive {
			return appruntime.UpdatePlan{Mode: appruntime.UpdateModeRecreate, Reason: "managed archive requires recreation"}
		}
	}
	// Callers (including older planning paths) may pass an empty current spec;
	// fall back to the persisted runtime spec so a missing argument cannot turn
	// every reconcile into a recreate (or hide an identity change).
	if isEmptyRuntimeSpec(current) {
		current = s.persistedRuntimeSpec(ctx, app.ID, srv.ID)
	}
	if isEmptyRuntimeSpec(current) {
		return appruntime.UpdatePlan{Mode: appruntime.UpdateModeRecreate, Reason: "no current runtime spec; first deployment"}
	}
	if proxyIdentityHash(current) != proxyIdentityHash(desired) {
		return appruntime.UpdatePlan{Mode: appruntime.UpdateModeRecreate, Reason: "runtime identity changed (image/command/ports/mounts)"}
	}
	return appruntime.UpdatePlan{
		Mode:   appruntime.UpdateModeReload,
		Reason: "nginx configuration supports reload",
		Strategy: &appruntime.ReloadStrategy{
			ValidateCommand: []string{proxyNginxBinary, "-t", "-c", proxyContainerRoot + "/nginx.conf"},
			ReloadCommand:   []string{proxyNginxBinary, "-s", "reload", "-c", proxyContainerRoot + "/nginx.conf"},
		},
	}
}

func isEmptyRuntimeSpec(spec appruntime.Spec) bool {
	return strings.TrimSpace(spec.ID) == "" && strings.TrimSpace(spec.Image) == "" && len(spec.Command) == 0
}

// persistedRuntimeSpec loads the last observed runtime spec for a facility
// instance (application_instances.runtime_spec_json). A missing row/spec yields
// the zero spec, which PlanRuntimeUpdate treats as first deployment.
func (s *Service) persistedRuntimeSpec(ctx context.Context, applicationID, serverID string) appruntime.Spec {
	if s == nil || s.db == nil || strings.TrimSpace(serverID) == "" {
		return appruntime.Spec{}
	}
	var raw string
	if err := s.db.QueryRowContext(ctx, `SELECT COALESCE(runtime_spec_json,'') FROM application_instances WHERE application_id=? AND server_id=?`, applicationID, serverID).Scan(&raw); err != nil {
		return appruntime.Spec{}
	}
	raw = strings.TrimSpace(raw)
	if raw == "" || raw == "null" || raw == "{}" {
		return appruntime.Spec{}
	}
	var spec appruntime.Spec
	if err := json.Unmarshal([]byte(raw), &spec); err != nil {
		return appruntime.Spec{}
	}
	return spec
}

func (s *Service) triggerReverseProxyReconcile(ctx context.Context, triggerType string, stopServers, serverIDs []string) error {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return err
	}
	var appRoutes []applications.ApplicationReverseProxyConfig
	if s.apps != nil {
		appRoutes, err = s.apps.ApplicationReverseProxyConfigs(ctx)
		if err != nil {
			return err
		}
	}
	// One catalog load is reused for ensure + per-gateway nginx render.
	ctx = withCachedApplicationRoutes(ctx, appRoutes)
	if _, _, err := s.ensureReverseProxyApplicationWithRoutes(ctx, cfg, appRoutes); err != nil {
		return err
	}
	if s.reconciler == nil {
		return panelerr.Validation("application_reconciler_unavailable", "Application reconciler is unavailable")
	}
	force := triggerType == "user"
	_, _, err = s.reconciler.TriggerApplicationReconcile(ctx, tasks.PeriodicTrigger{
		Type:                firstNonEmpty(triggerType, "facility_app"),
		Manual:              triggerType == "user",
		TriggerResourceType: "application",
		TriggerResourceID:   proxyApplicationID,
		Payload:             reverseProxyReconcilePayload(stopServers, serverIDs, force),
	})
	return err
}

func reverseProxyReconcilePayload(stopServers, serverIDs []string, force bool) map[string]any {
	payload := map[string]any{
		"applicationIds": []string{proxyApplicationID},
		"force":          force,
		"reason":         "reverse_proxy_changed",
		"stopServers":    uniqueSorted(stopServers),
	}
	if len(serverIDs) > 0 {
		payload["serverIds"] = uniqueSorted(serverIDs)
	}
	return payload
}

type applicationRoutesContextKey struct{}

func withCachedApplicationRoutes(ctx context.Context, routes []applications.ApplicationReverseProxyConfig) context.Context {
	return context.WithValue(ctx, applicationRoutesContextKey{}, routes)
}

func cachedApplicationRoutes(ctx context.Context) ([]applications.ApplicationReverseProxyConfig, bool) {
	routes, ok := ctx.Value(applicationRoutesContextKey{}).([]applications.ApplicationReverseProxyConfig)
	return routes, ok
}

func routeCount(serverIDs []string, appRoutes []applications.ApplicationReverseProxyConfig) int {
	routes := routesByServerConfigs(appRoutes, serverIDs)
	count := 0
	for _, items := range routes {
		for _, app := range items {
			for _, route := range app.Routes {
				count += len(route.Paths)
			}
		}
	}
	return count
}

func (s *Service) routesByServer(ctx context.Context, serverIDs []string) (map[string][]applications.ApplicationReverseProxyConfig, error) {
	if apps, ok := cachedApplicationRoutes(ctx); ok {
		return routesByServerConfigs(apps, serverIDs), nil
	}
	if s.apps == nil {
		return routesByServerConfigs(nil, serverIDs), nil
	}
	apps, err := s.apps.ApplicationReverseProxyConfigs(ctx)
	if err != nil {
		return nil, err
	}
	return routesByServerConfigs(apps, serverIDs), nil
}

// routesByServerConfigs 纯函数版本：按服务器筛选反向代理路由，供已一次取回配置的调用者复用。
func routesByServerConfigs(apps []applications.ApplicationReverseProxyConfig, serverIDs []string) map[string][]applications.ApplicationReverseProxyConfig {
	out := map[string][]applications.ApplicationReverseProxyConfig{}
	for _, id := range serverIDs {
		out[id] = []applications.ApplicationReverseProxyConfig{}
	}
	for _, app := range apps {
		for _, serverID := range serverIDs {
			selected := app
			selected.Routes = nil
			for _, route := range app.Routes {
				if containsString(route.OriginServerIDs, serverID) ||
					(route.AnyAccess.Enabled && (len(route.AnyAccess.RelayServerIDs) == 0 || containsString(route.AnyAccess.RelayServerIDs, serverID))) {
					selected.Routes = append(selected.Routes, route)
				}
			}
			if len(selected.Routes) > 0 {
				out[serverID] = append(out[serverID], selected)
			}
		}
	}
	return out
}

func (s *Service) proxySpec(ctx context.Context, serverID string, cfg ReverseProxyConfig, routes []applications.ApplicationReverseProxyConfig, certificates []proxycert.Certificate) (appruntime.Spec, error) {
	nginx, mounts, files, err := s.renderNginxConfig(ctx, serverID, cfg, routes, certificates)
	if err != nil {
		return appruntime.Spec{}, err
	}
	image := s.proxySpecImage(ctx, serverID)
	hash := specHash(serverID, image.reference, image.digest, nginx, files)
	ports := []appruntime.Port{
		{Label: "http", ContainerPort: 80, HostPort: 80, Protocol: "tcp"},
		{Label: "https", ContainerPort: 443, HostPort: 443, Protocol: "tcp"},
		// HTTP/3 需要 UDP 443；端口布局变化属于 identity 变化，存量网关会在
		// 功能上线后的首次协调时重建一次（预期迁移，见 FAC-RP-017）。
		{Label: "https-quic", ContainerPort: 443, HostPort: 443, Protocol: "udp"},
	}
	if managedFilesContainPrefix(files, "certs/") {
		mounts = append(mounts, appruntime.Mount{Type: "managed_file", Source: "certs", Target: proxyTLSMountRoot, ReadOnly: true})
	}
	mounts = append(mounts, proxyHostCABundleMount())
	// Agent 在宿主 /run/panel-gateway-auth 下暴露认证 Unix Socket；网关容器
	// bind mount 同一路径目录，凭据校验/登录/回调均通过该 socket 完成。
	mounts = append(mounts, proxyHostGatewayAuthMount())
	mounts = append(mounts, appruntime.Mount{Type: "managed_file", Source: proxyConfigRoot, Target: proxyContainerRoot, ReadOnly: true})
	return appruntime.Spec{
		ID:            proxyApplicationID,
		ApplicationID: proxyApplicationID,
		InstanceID:    instanceID(serverID),
		ContainerName: proxyContainerName,
		Name:          "reverse-proxy",
		Image:         image.reference,
		ImageDigest:   image.digest,
		Command:       []string{proxyNginxBinary, "-c", proxyContainerRoot + "/nginx.conf", "-g", "daemon off;"},
		Ports:         ports,
		Mounts:        mounts,
		Files:         append([]appruntime.ManagedFile{{Path: proxyConfigPath, Content: []byte(nginx), Mode: "0644"}}, files...),
		Restart:       appruntime.Restart{Policy: "no"},
		Generation:    1,
		SpecHash:      hash,
	}, nil
}

type proxySpecImageIdentity struct {
	reference string
	digest    string
}

// proxySpecImage 返回该网关的目标镜像身份：标签引用 + 该节点 target digest。
// target digest 进入 spec hash，因此逐节点更新只影响该节点。
func (s *Service) proxySpecImage(ctx context.Context, serverID string) proxySpecImageIdentity {
	identity := proxySpecImageIdentity{reference: supportedProxyImage}
	state, err := s.loadProxyImageState(ctx, serverID)
	if err != nil {
		return identity
	}
	if reference := strings.TrimSpace(state.Reference); reference != "" {
		identity.reference = reference
	}
	identity.reference = managedProxyImageReference(identity.reference)
	identity.digest = strings.TrimSpace(state.TargetDigest)
	return identity
}

func managedFilesContainPrefix(files []appruntime.ManagedFile, prefix string) bool {
	for _, file := range files {
		if strings.HasPrefix(file.Path, prefix) {
			return true
		}
	}
	return false
}

func (s *Service) renderNginxConfig(ctx context.Context, serverID string, cfg ReverseProxyConfig, apps []applications.ApplicationReverseProxyConfig, certificates []proxycert.Certificate) (string, []appruntime.Mount, []appruntime.ManagedFile, error) {
	settings := cfg.Settings.resolved()
	activeBans := s.ActiveBanEntries(ctx)
	hasBans := len(activeBans) > 0
	mounts := []appruntime.Mount{}
	files := []appruntime.ManagedFile{}
	certFiles := map[string]struct{}{}
	hosts := map[string]*proxyHost{}
	for _, domain := range cfg.Domains {
		if !domain.AnyAccess.Enabled || containsString(domain.OriginServerIDs, serverID) {
			continue
		}
		if len(domain.AnyAccess.RelayServerIDs) > 0 && !containsString(domain.AnyAccess.RelayServerIDs, serverID) {
			continue
		}
		relay, err := s.buildProxyRelay(ctx, serverID, domain.Domain, domain.OriginServerIDs, domain.AnyAccess)
		if err != nil {
			return "", nil, nil, err
		}
		host := hostForDomain(hosts, domain.Domain)
		host.configure(domain.Transport(), domain.CustomServerDirectives, resolvedHTTPPortMode(storedHTTPPortMode(domain.HTTPPortMode), settings.HTTPPortMode), domain.HSTSEnabled, domain.ClientMaxBodySize, domain.Security, domain.AuthEnabled, normalizedAuthVer(domain.AuthVer), domain.AuthStrictOffline)
		host.Relay = relay
	}
	mountIndex := 0
	for _, domainConfig := range cfg.Domains {
		if !containsString(domainConfig.OriginServerIDs, serverID) {
			continue
		}
		domain := sanitizeNginxToken(domainConfig.Domain)
		if domain == "" {
			continue
		}
		host := hostForDomain(hosts, domain)
		host.configure(domainConfig.Transport(), domainConfig.CustomServerDirectives, resolvedHTTPPortMode(storedHTTPPortMode(domainConfig.HTTPPortMode), settings.HTTPPortMode), domainConfig.HSTSEnabled, domainConfig.ClientMaxBodySize, domainConfig.Security, domainConfig.AuthEnabled, normalizedAuthVer(domainConfig.AuthVer), domainConfig.AuthStrictOffline)
		for _, pathConfig := range domainConfig.Paths {
			pathValue := sanitizeNginxPath(firstNonEmpty(pathConfig.Path, "/"))
			route := proxyFacilityRoute{
				Path:            pathValue,
				RuleType:        normalizedStaticRuleType(pathConfig.RuleType),
				RedirectURL:     pathConfig.RedirectURL,
				RedirectCode:    normalizedRedirectCode(pathConfig.RedirectCode),
				ProxyURL:        pathConfig.ProxyURL,
				ProxySourceMode: normalizedProxySourceMode(pathConfig.ProxySourceMode),
				Options:         pathConfig.Options,
			}
			if route.RuleType == StaticRuleStatic {
				mountTarget := proxyStaticMountRoot + "/" + strconv.Itoa(mountIndex)
				mountIndex++
				asset, err := s.staticSiteMount(ctx, domainConfig.Domain, pathConfig, mountTarget, &mounts, &files)
				if err != nil {
					return "", nil, nil, err
				}
				if asset == nil {
					continue
				}
				route.MountTarget = mountTarget
				route.Asset = asset
			}
			host.Facility = append(host.Facility, route)
		}
	}
	for _, app := range apps {
		for _, route := range app.Routes {
			domain := sanitizeNginxToken(route.Domain)
			if domain == "" || route.TargetPort <= 0 {
				continue
			}
			host := hostForDomain(hosts, domain)
			host.configure(applicationRouteTransport(route), route.CustomServerDirectives, resolvedHTTPPortMode(route.HTTPPortMode, settings.HTTPPortMode), route.HSTSEnabled, clientMaxBodySizeOverridePtr(route.ClientMaxBodySize), route.Security, route.AuthEnabled, normalizedAuthVer(route.AuthVer), route.AuthStrictOffline)
			if containsString(route.OriginServerIDs, serverID) {
				host.Proxy = append(host.Proxy, route)
				continue
			}
			if route.AnyAccess.Enabled && (len(route.AnyAccess.RelayServerIDs) == 0 || containsString(route.AnyAccess.RelayServerIDs, serverID)) {
				relay, err := s.buildProxyRelay(ctx, serverID, route.Domain, route.OriginServerIDs, route.AnyAccess)
				if err != nil {
					return "", nil, nil, err
				}
				host.Relay = relay
			}
		}
	}
	domains := make([]string, 0, len(hosts))
	for domain := range hosts {
		domains = append(domains, domain)
	}
	sort.Strings(domains)
	customRateZones := collectCustomRateLimitZones(domains, hosts)
	mainConfig := renderMainNginxConfigWithZones(settings, customRateZones)
	if hasBans {
		appendManagedFile(&files, appruntime.ManagedFile{Path: proxySecurityBansPath, Content: []byte(renderSecurityBansConfig(activeBans)), Mode: "0644"})
	}
	for _, domain := range domains {
		host := hosts[domain]
		cert := bestCertificate(domain, certificates)
		transport := host.Transport
		effective := effectiveHTTPS(transport, cert != nil)
		if effective {
			appendCertificateFiles(cert, &files, certFiles)
			if host.Relay != nil {
				appendRelayTrustFiles(cert, &files, certFiles)
			}
		}
		var domainConfig strings.Builder
		if host.Relay != nil {
			writeRelayUpstream(&domainConfig, host.Relay, effective)
		}
		writeProxyServer(&domainConfig, domain, host, nil, cert, effective, settings, hasBans)
		if effective {
			writeProxyServer(&domainConfig, domain, host, cert, cert, effective, settings, hasBans)
		}
		appendManagedFile(&files, appruntime.ManagedFile{Path: nginxDomainConfigPath(domain), Content: []byte(domainConfig.String()), Mode: "0644"})
	}
	appendManagedFile(&files, appruntime.ManagedFile{Path: proxyErrorPagePath, Content: proxyUpstreamUnavailablePageContent(), Mode: "0644"})
	appendManagedFile(&files, appruntime.ManagedFile{Path: proxyNotFoundBodyFilterPath, Content: []byte(proxyNotFoundBodyFilterLua), Mode: "0644"})
	return mainConfig, mounts, files, nil
}

type customRateLimitZone struct {
	ReqZone  string
	ConnZone string
	RPS      int
	MaxConns int
}

func collectCustomRateLimitZones(domains []string, hosts map[string]*proxyHost) []customRateLimitZone {
	out := make([]customRateLimitZone, 0)
	for _, domain := range domains {
		host := hosts[domain]
		if host == nil || host.Security == nil || host.Security.RateLimit == nil {
			continue
		}
		override := host.Security.RateLimit
		if strings.ToLower(strings.TrimSpace(override.Mode)) != applications.SecurityModeCustom {
			continue
		}
		if override.RequestsPerSecond <= 0 && override.MaxConnections <= 0 {
			continue
		}
		zone := customRateLimitZone{
			RPS:      override.RequestsPerSecond,
			MaxConns: override.MaxConnections,
		}
		if override.RequestsPerSecond > 0 {
			zone.ReqZone = applications.RateLimitZoneName("panel_req", domain)
		}
		if override.MaxConnections > 0 {
			zone.ConnZone = applications.RateLimitZoneName("panel_conn", domain)
		}
		out = append(out, zone)
	}
	return out
}

// applicationRouteTransport 把应用反代规则上已解析的三开关转成渲染用的传输
// 结构。应用反代规则的字段由 applications 模块归一化（nil 默认开/开/关）。
func applicationRouteTransport(route applications.ReverseProxyRoute) proxyTransport {
	return proxyTransport{HTTPS: route.HTTPSEnabled, HTTP2: route.HTTP2Enabled, HTTP3: route.HTTP3Enabled}
}

// renderMainNginxConfig 生成主配置。http 块顶层指令结构化输出，以便
// customHttpDirectives 做"同名覆盖、其余追加"；http2/http3/quic_retry/
// ssl_early_data 不再全局写死，全部下沉到每域名 443 server。
func renderMainNginxConfig(settings FacilityProxySettings) string {
	return renderMainNginxConfigWithZones(settings, nil)
}

func renderMainNginxConfigWithZones(settings FacilityProxySettings, customZones []customRateLimitZone) string {
	settings = settings.resolved()
	directives := []nginxDirective{
		{Name: "server_tokens", Args: settings.ServerTokens},
		{Name: "access_log", Args: "/dev/stdout main"},
		{Name: "sendfile", Args: "on"},
		{Name: "tcp_nopush", Args: "on"},
		{Name: "tcp_nodelay", Args: "on"},
		{Name: "keepalive_timeout", Args: "65"},
		{Name: "types_hash_max_size", Args: "4096"},
		{Name: "client_max_body_size", Args: settings.ClientMaxBodySize},
		{Name: "client_header_buffer_size", Args: "32k"},
		{Name: "large_client_header_buffers", Args: "4 32k"},
		{Name: "resolver", Args: "127.0.0.11 valid=10s ipv6=off"},
		{Name: "include", Args: "/usr/local/openresty/nginx/conf/mime.types"},
		{Name: "default_type", Args: "application/octet-stream"},
		{Name: "ssl_session_cache", Args: "shared:SSL:50m"},
		{Name: "ssl_session_timeout", Args: "1h"},
		{Name: "ssl_ciphers", Args: "EECDH+CHACHA20:EECDH+CHACHA20-draft:EECDH+AES128:RSA+AES128:EECDH+AES256:RSA+AES256"},
		{Name: "ssl_protocols", Args: nginxTLSProtocols(settings.TLSMinVersion)},
		{Name: "ssl_prefer_server_ciphers", Args: "on"},
		{Name: "ssl_buffer_size", Args: "4k"},
	}
	custom, _ := parseCustomDirectives(directiveScopeHTTP, settings.CustomHTTPDirectives)
	directives = mergeNginxDirectives(directives, custom)

	var b strings.Builder
	b.WriteString(`user nobody;
worker_processes auto;
error_log /dev/stderr;
pid /run/nginx.pid;

events {
    worker_connections 1024;
}

http {
    log_format main '$remote_addr - $remote_user [$time_local] "$request" '
                    '$status $body_bytes_sent "$http_referer" '
                    '"$http_user_agent" "$http_x_forwarded_for" '
                    'req_id=$request_id host=$host pgw=$upstream_http_x_pgw_auth_result';

`)
	writeNginxDirectives(&b, "    ", directives)
	if settings.RealIP.Enabled && len(settings.RealIP.TrustedProxies) > 0 {
		b.WriteString("\n")
		for _, proxy := range settings.RealIP.TrustedProxies {
			b.WriteString("    set_real_ip_from " + proxy + ";\n")
		}
		b.WriteString("    real_ip_header " + settings.RealIP.Header + ";\n")
		b.WriteString("    real_ip_recursive " + onOff(settings.RealIP.Recursive) + ";\n")
	}
	hasReqZone := settings.RateLimit.Enabled && settings.RateLimit.RequestsPerSecond > 0
	hasConnZone := settings.RateLimit.Enabled && settings.RateLimit.MaxConnections > 0
	for _, z := range customZones {
		if z.ReqZone != "" {
			hasReqZone = true
		}
		if z.ConnZone != "" {
			hasConnZone = true
		}
	}
	if hasReqZone || hasConnZone {
		b.WriteString("\n")
		if settings.RateLimit.Enabled && settings.RateLimit.RequestsPerSecond > 0 {
			b.WriteString("    limit_req_zone $binary_remote_addr zone=" + applications.RateLimitZoneName("panel_req", "") + ":" + applications.DefaultRateLimitZoneMB + " rate=" + strconv.Itoa(settings.RateLimit.RequestsPerSecond) + "r/s;\n")
		}
		if settings.RateLimit.Enabled && settings.RateLimit.MaxConnections > 0 {
			b.WriteString("    limit_conn_zone $binary_remote_addr zone=" + applications.RateLimitZoneName("panel_conn", "") + ":" + applications.DefaultRateLimitZoneMB + ";\n")
		}
		for _, z := range customZones {
			if z.ReqZone != "" {
				b.WriteString("    limit_req_zone $binary_remote_addr zone=" + z.ReqZone + ":" + applications.DefaultRateLimitZoneMB + " rate=" + strconv.Itoa(z.RPS) + "r/s;\n")
			}
			if z.ConnZone != "" {
				b.WriteString("    limit_conn_zone $binary_remote_addr zone=" + z.ConnZone + ":" + applications.DefaultRateLimitZoneMB + ";\n")
			}
		}
		if hasReqZone {
			b.WriteString("    limit_req_status 429;\n")
		}
		if hasConnZone {
			b.WriteString("    limit_conn_status 429;\n")
		}
	}
	b.WriteString(`
    map $http_upgrade $connection_upgrade {
        default upgrade;
        '' "";
    }

    include /etc/panel-nginx/conf.d/*.conf;
}
`)
	return b.String()
}

func nginxDomainConfigPath(domain string) string {
	return proxyConfigDir + "/" + nginxDomainConfigName(domain) + ".conf"
}

func nginxDomainConfigName(domain string) string {
	domain = strings.ToLower(strings.TrimSpace(domain))
	var b strings.Builder
	for _, r := range domain {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '.' || r == '-' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('_')
	}
	name := strings.Trim(b.String(), ".-_")
	if name == "" {
		return "domain"
	}
	return name
}

type proxyHost struct {
	Facility []proxyFacilityRoute
	Proxy    []applications.ReverseProxyRoute
	Relay    *proxyRelay
	// Transport/CustomDirectives 来自该域名的设施记录或应用反代规则（后者由
	// applications 归一化），先到先得：设施域名与应用的同域名不会共存。
	Transport        proxyTransport
	CustomDirectives []nginxDirective
	// HTTPPortMode 是该域名继承解析后的 80 端口策略（serve|redirect），渲染时
	// 仍会按 effectiveHTTPS 决定 redirect 是否真正生效。
	HTTPPortMode string
	// HSTSEnabled/ClientMaxBodySize/Security 是该域名的原始覆盖值（nil=继承设施全局）。
	HSTSEnabled       *bool
	ClientMaxBodySize *string
	Security          *applications.ReverseProxySecurityPolicy
	// AuthEnabled/AuthVer/AuthStrictOffline 是该域名的平台访问认证策略；
	// AuthVer 由 gatewayauth 快照下发给 Agent，Nginx 只依据开关生成认证配置。
	AuthEnabled       bool
	AuthVer           int
	AuthStrictOffline bool
	configured        bool
}

func (h *proxyHost) configure(transport proxyTransport, directives []string, httpPortMode string, hstsEnabled *bool, clientMaxBodySize *string, security *applications.ReverseProxySecurityPolicy, authEnabled bool, authVer int, authStrictOffline bool) {
	if h == nil || h.configured {
		return
	}
	h.configured = true
	h.Transport = transport
	h.HTTPPortMode = resolvedHTTPPortMode(httpPortMode, HTTPPortModeServe)
	h.HSTSEnabled = hstsEnabled
	h.ClientMaxBodySize = clientMaxBodySize
	h.Security = applications.CloneSecurityPolicy(security)
	h.AuthEnabled = authEnabled
	h.AuthVer = authVer
	h.AuthStrictOffline = authStrictOffline
	h.CustomDirectives = canonicalCustomDirectiveLines(directives)
}

type proxyFacilityRoute struct {
	Path            string
	RuleType        string
	MountTarget     string
	Asset           *staticMountAsset
	RedirectURL     string
	RedirectCode    int
	ProxyURL        string
	ProxySourceMode string
	Options         applications.HTTPRouteOptions
}

type proxyRelay struct {
	Name                  string
	Strategy              string
	PrimaryOriginServerID string
	Servers               []proxyRelayServer
}

type proxyRelayServer struct {
	ID   string
	Host string
}

type staticMountAsset struct {
	Kind     string
	Filename string
}

func hostForDomain(hosts map[string]*proxyHost, domain string) *proxyHost {
	host := hosts[domain]
	if host == nil {
		host = &proxyHost{}
		hosts[domain] = host
	}
	return host
}

func (s *Service) staticSiteMount(ctx context.Context, recordID string, site FacilityRoutePath, mountTarget string, mounts *[]appruntime.Mount, files *[]appruntime.ManagedFile) (*staticMountAsset, error) {
	sourceType := normalizedStaticSourceType(site.SourceType)
	switch sourceType {
	case StaticSourceUploadedFile, StaticSourceUploadedBundle:
		assetName := strings.TrimSpace(site.AssetName)
		if assetName == "" {
			return nil, nil
		}
		asset, err := s.getStaticAssetByRecordName(ctx, recordID, assetName)
		if err != nil && isPanelNotFound(err) {
			asset, err = s.getStaticAssetByName(ctx, assetName)
		}
		if err != nil {
			return nil, err
		}
		if asset.Kind != sourceType {
			return nil, panelerr.Validation("facility_static_site_asset_kind_invalid", "Static site asset kind does not match its source")
		}
		assetFiles, err := s.staticAssetFiles(asset.ID)
		if err != nil {
			return nil, err
		}
		base := "static-assets/" + asset.ID
		for _, file := range assetFiles {
			appendManagedFile(files, appruntime.ManagedFile{Path: base + "/" + file.Path, Content: file.Content, Mode: "0644"})
		}
		*mounts = append(*mounts, appruntime.Mount{Type: "managed_file", Source: base, Target: mountTarget, ReadOnly: true})
		return &staticMountAsset{Kind: sourceType, Filename: asset.Filename}, nil
	default:
		return nil, panelerr.Validation("facility_static_site_source_invalid", "Static site source is invalid")
	}
}

func appendManagedFile(files *[]appruntime.ManagedFile, file appruntime.ManagedFile) {
	*files = append(*files, file)
}

func quoteNginxDouble(value string) string {
	value = strings.ReplaceAll(value, `\`, `\\`)
	value = strings.ReplaceAll(value, `"`, `\"`)
	return `"` + value + `"`
}

func writeProxyServer(b *strings.Builder, domain string, host *proxyHost, serverCert, relayCert *proxycert.Certificate, effectiveHTTPS bool, settings FacilityProxySettings, hasBans bool) {
	https := serverCert != nil
	transport := host.Transport
	if !host.configured {
		transport = defaultProxyTransport()
	}
	hstsEnabled := settings.HSTS.Enabled
	if host.HSTSEnabled != nil {
		hstsEnabled = *host.HSTSEnabled
	}
	var secHeadersOverride *applications.SecurityHeadersOverride
	var rateLimitOverride *applications.RateLimitOverride
	var ipAccessOverride *applications.IPAccessOverride
	if host.Security != nil {
		secHeadersOverride = host.Security.SecurityHeaders
		rateLimitOverride = host.Security.RateLimit
		ipAccessOverride = host.Security.IPAccess
	}
	effectiveSecHeaders := applications.ResolveEffectiveSecurityHeaders(secHeadersOverride, settings.SecurityHeaders)
	effectiveRateLimit, useDomainRateZone := applications.ResolveEffectiveRateLimit(rateLimitOverride, settings.RateLimit)
	effectiveIPAccess := applications.ResolveEffectiveIPAccess(ipAccessOverride, settings.IPAccess)

	serverAddHeaders := make([]applications.HTTPHeader, 0, 7)
	directives := []nginxDirective{}
	if https {
		directives = append(directives, nginxDirective{Name: "listen", Args: "443 ssl"})
		if transport.HTTP3 {
			directives = append(directives, nginxDirective{Name: "listen", Args: "443 quic"})
		}
		directives = append(directives,
			nginxDirective{Name: "server_name", Args: domain},
			nginxDirective{Name: "ssl_certificate", Args: certPath(serverCert.ID, "certificate")},
			nginxDirective{Name: "ssl_certificate_key", Args: certPath(serverCert.ID, "private-key")},
			nginxDirective{Name: "http2", Args: onOff(transport.HTTP2)},
		)
		if transport.HTTP3 {
			altSvcVal := `'h3=":443"; ma=86400'`
			directives = append(directives,
				nginxDirective{Name: "http3", Args: "on"},
				nginxDirective{Name: "quic_retry", Args: "on"},
				nginxDirective{Name: "add_header", Args: `Alt-Svc ` + altSvcVal + ` always`},
			)
			serverAddHeaders = append(serverAddHeaders, applications.HTTPHeader{Name: "Alt-Svc", Value: altSvcVal})
		}
		if hstsEnabled {
			hsts := "max-age=" + strconv.Itoa(settings.HSTS.MaxAgeSeconds)
			if settings.HSTS.IncludeSubDomains {
				hsts += "; includeSubDomains"
			}
			if settings.HSTS.Preload && settings.HSTS.IncludeSubDomains && settings.HSTS.MaxAgeSeconds >= defaultHSTSMaxAgeSeconds {
				hsts += "; preload"
			}
			hstsToken := `"` + hsts + `"`
			directives = append(directives, nginxDirective{Name: "add_header", Args: `Strict-Transport-Security ` + hstsToken + ` always`})
			serverAddHeaders = append(serverAddHeaders, applications.HTTPHeader{Name: "Strict-Transport-Security", Value: hstsToken})
		}
	} else {
		directives = append(directives,
			nginxDirective{Name: "listen", Args: "80"},
			nginxDirective{Name: "server_name", Args: domain},
		)
	}
	directives = append(directives, nginxDirective{Name: "client_max_body_size", Args: resolvedClientMaxBodySize(host.ClientMaxBodySize, settings.ClientMaxBodySize)})

	httpPortMode := HTTPPortModeServe
	if host.configured {
		httpPortMode = host.HTTPPortMode
	}
	redirectToHTTPS := !https && effectiveHTTPS && httpPortMode == HTTPPortModeRedirect
	if !redirectToHTTPS {
		for _, header := range effectiveSecHeaders.HeaderPairs() {
			token := quoteNginxDouble(header.Value)
			directives = append(directives, nginxDirective{Name: "add_header", Args: header.Name + " " + token + " always"})
			serverAddHeaders = append(serverAddHeaders, applications.HTTPHeader{Name: header.Name, Value: token})
		}
		directives = append(directives, nginxDirective{Name: "error_page", Args: "502 503 504 @panel_upstream_unavailable"})
		directives = append(directives, nginxDirective{Name: "error_page", Args: "404 @panel_upstream_unavailable"})
	}
	directives = mergeNginxDirectives(directives, host.CustomDirectives)
	authProtected := host.AuthEnabled
	if authProtected && !redirectToHTTPS {
		// 自定义 server directives 合并后仍必须保留 401 登录跳转与上游
		// 401/403 透传语义；认证/回调 location 由面板在下方强制生成。
		directives = forceGatewayAuthServerDirectives(directives)
	}

	b.WriteString("\n    server {\n")
	writeNginxDirectives(b, "        ", directives)
	if redirectToHTTPS {
		b.WriteString("        location / {\n")
		b.WriteString("            return 301 https://$host$request_uri;\n")
		b.WriteString("        }\n")
		b.WriteString("    }\n")
		return
	}
	if authProtected {
		// 保留回调路径/认证内部 location 先于业务 location 生成，业务
		// location 不得吞掉精确回调路径或覆盖面板生成项。
		writeGatewayAuthProxyLocation(b, serverAddHeaders)
	}
	if hasBans {
		b.WriteString("        include " + proxySecurityBansContainerPath + ";\n")
	}
	if effectiveIPAccess.Mode == applications.IPAccessModeAllowlist && len(effectiveIPAccess.Entries) > 0 {
		for _, entry := range effectiveIPAccess.Entries {
			b.WriteString("        allow " + entry + ";\n")
		}
		b.WriteString("        deny all;\n")
	} else if effectiveIPAccess.Mode == applications.IPAccessModeDenylist && len(effectiveIPAccess.Entries) > 0 {
		for _, entry := range effectiveIPAccess.Entries {
			b.WriteString("        deny " + entry + ";\n")
		}
		b.WriteString("        allow all;\n")
	}
	if effectiveRateLimit.Enabled {
		zoneDomain := ""
		if useDomainRateZone {
			zoneDomain = domain
		}
		if effectiveRateLimit.RequestsPerSecond > 0 {
			zone := applications.RateLimitZoneName("panel_req", zoneDomain)
			b.WriteString("        limit_req " + applications.FormatLimitReqDirective(zone, effectiveRateLimit.Burst) + ";\n")
		}
		if effectiveRateLimit.MaxConnections > 0 {
			zone := applications.RateLimitZoneName("panel_conn", zoneDomain)
			b.WriteString("        limit_conn " + zone + " " + strconv.Itoa(effectiveRateLimit.MaxConnections) + ";\n")
		}
	}
	if host.Relay != nil {
		writeRelayLocation(b, domain, host.Relay, effectiveHTTPS, relayCert, serverAddHeaders, authProtected)
		writeProxyErrorLocation(b, serverAddHeaders)
		b.WriteString("    }\n")
		return
	}
	facilityRoutes := append([]proxyFacilityRoute(nil), host.Facility...)
	sort.SliceStable(facilityRoutes, func(i, j int) bool {
		return len(facilityRoutes[i].Path) > len(facilityRoutes[j].Path)
	})
	for _, route := range facilityRoutes {
		writeFacilityLocation(b, route, https, serverAddHeaders, authProtected)
	}
	proxyRoutes := append([]applications.ReverseProxyRoute(nil), host.Proxy...)
	sort.SliceStable(proxyRoutes, func(i, j int) bool {
		return len(firstNonEmptyPath(proxyRoutes[i].Paths)) > len(firstNonEmptyPath(proxyRoutes[j].Paths))
	})
	for _, route := range proxyRoutes {
		writeProxyLocations(b, route, https, serverAddHeaders, authProtected)
	}
	writeProxyErrorLocation(b, serverAddHeaders)
	b.WriteString("    }\n")
}

func onOff(value bool) string {
	if value {
		return "on"
	}
	return "off"
}

func writeProxyErrorLocation(b *strings.Builder, inheritedAddHeaders []applications.HTTPHeader) {
	b.WriteString("    location @panel_upstream_unavailable {\n")
	b.WriteString("        root " + proxyErrorPageContainerRoot + ";\n")
	b.WriteString("        default_type text/html;\n")
	b.WriteString("        charset utf-8;\n")
	b.WriteString("        ssi on;\n")
	for _, header := range inheritedAddHeaders {
		lower := strings.ToLower(strings.TrimSpace(header.Name))
		if lower == "cache-control" || lower == "x-request-id" {
			continue
		}
		b.WriteString("        add_header " + header.Name + " " + header.Value + " always;\n")
	}
	b.WriteString("        add_header Cache-Control \"no-store\" always;\n")
	b.WriteString("        add_header X-Request-Id $request_id always;\n")
	b.WriteString("        try_files /upstream-unavailable.html =404;\n")
	b.WriteString("    }\n")
}

func firstNonEmptyPath(paths []applications.ReverseProxyPath) string {
	for _, path := range paths {
		if strings.TrimSpace(path.Path) != "" {
			return path.Path
		}
	}
	return "/"
}

func writeFacilityLocation(b *strings.Builder, route proxyFacilityRoute, https bool, inheritedAddHeaders []applications.HTTPHeader, protected bool) {
	switch route.RuleType {
	case StaticRuleRedirect:
		writeRedirectLocation(b, route.Path, route.RedirectURL, route.RedirectCode, route.Options, inheritedAddHeaders, protected)
	case StaticRuleProxyPass:
		writeFacilityProxyLocation(b, route.Path, route.ProxyURL, route.ProxySourceMode, https, route.Options, inheritedAddHeaders, protected)
	default:
		if route.Asset != nil {
			writeStaticLocation(b, route.Path, route.MountTarget, *route.Asset, route.Options, inheritedAddHeaders, protected)
		}
	}
}

func writeStaticLocation(b *strings.Builder, pathValue, mountTarget string, asset staticMountAsset, options applications.HTTPRouteOptions, inheritedAddHeaders []applications.HTTPHeader, protected bool) {
	pathValue = sanitizeNginxPath(pathValue)
	options, _ = applications.NormalizeHTTPRouteOptions(options, false, true, applications.HTTPRouteModeOff)
	if asset.Kind == StaticSourceUploadedFile {
		b.WriteString("        location = " + pathValue + " {\n")
		if protected {
			writeGatewayAuthLocationPreamble(b, "            ")
		}
		b.WriteString("            alias " + strings.TrimRight(mountTarget, "/") + "/" + sanitizeNginxPathSegment(asset.Filename) + ";\n")
		applications.WriteNginxHTTPRouteOptionsWithInherited(b, options, "            ", false, inheritedAddHeaders)
		b.WriteString("        }\n")
		return
	}
	target := strings.TrimRight(mountTarget, "/") + "/"
	if pathValue != "/" && !strings.HasSuffix(pathValue, "/") {
		b.WriteString("        location = " + pathValue + " {\n")
		if protected {
			writeGatewayAuthLocationPreamble(b, "            ")
		}
		b.WriteString("            return 301 " + pathValue + "/;\n")
		b.WriteString("        }\n")
		pathValue += "/"
	}
	b.WriteString("        location " + pathValue + " {\n")
	if protected {
		writeGatewayAuthLocationPreamble(b, "            ")
	}
	b.WriteString("            alias " + target + ";\n")
	b.WriteString("            index index.html;\n")
	applications.WriteNginxHTTPRouteOptionsWithInherited(b, options, "            ", false, inheritedAddHeaders)
	b.WriteString("        }\n")
}

func writeRedirectLocation(b *strings.Builder, pathValue, target string, code int, options applications.HTTPRouteOptions, inheritedAddHeaders []applications.HTTPHeader, protected bool) {
	pathValue = sanitizeNginxPath(pathValue)
	code = normalizedRedirectCode(code)
	options, _ = applications.NormalizeHTTPRouteOptions(options, false, false, applications.HTTPRouteModeOff)
	b.WriteString("        location " + pathValue + " {\n")
	if protected {
		writeGatewayAuthLocationPreamble(b, "            ")
	}
	applications.WriteNginxHTTPRouteOptionsWithInherited(b, options, "            ", false, inheritedAddHeaders)
	b.WriteString("            return " + strconv.Itoa(code) + " " + target + ";\n")
	b.WriteString("        }\n")
}

func writeFacilityProxyLocation(b *strings.Builder, pathValue, target, sourceMode string, https bool, options applications.HTTPRouteOptions, inheritedAddHeaders []applications.HTTPHeader, protected bool) {
	pathValue = sanitizeNginxPath(pathValue)
	options, _ = applications.NormalizeHTTPRouteOptions(options, true, true, applications.HTTPRouteWebSocketAuto)
	b.WriteString("        location " + pathValue + " {\n")
	if protected {
		writeGatewayAuthLocationPreamble(b, "            ")
	}
	b.WriteString("            proxy_pass " + target + ";\n")
	if normalizedProxySourceMode(sourceMode) == ProxySourceHide {
		b.WriteString("            proxy_set_header Host $proxy_host;\n")
		b.WriteString("            proxy_set_header X-Real-IP \"\";\n")
		b.WriteString("            proxy_set_header X-Forwarded-For \"\";\n")
		b.WriteString("            proxy_set_header X-Forwarded-Proto \"\";\n")
	} else {
		b.WriteString("            proxy_set_header Host $host;\n")
		b.WriteString("            proxy_set_header X-Real-IP $remote_addr;\n")
		b.WriteString("            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
		if https {
			b.WriteString("            proxy_set_header X-Forwarded-Proto https;\n")
		} else {
			b.WriteString("            proxy_set_header X-Forwarded-Proto $scheme;\n")
		}
	}
	applications.WriteNginxHTTPRouteOptionsWithInherited(b, options, "            ", true, inheritedAddHeaders)
	applications.WriteNginxWebSocketOptions(b, options.WebSocketMode, "            ")
	if protected {
		writeGatewayAuthCookieIsolation(b, "            ")
	} else {
		writeNotFoundHeaderFilter(b, "            ")
	}
	writeNotFoundBodyFilter(b, "            ")
	b.WriteString("        }\n")
}

func writeProxyLocations(b *strings.Builder, route applications.ReverseProxyRoute, https bool, inheritedAddHeaders []applications.HTTPHeader, protected bool) {
	for _, routePath := range route.Paths {
		pathValue := sanitizeNginxPath(firstNonEmpty(routePath.Path, "/"))
		options, _ := applications.NormalizeHTTPRouteOptions(routePath.Options, true, true, applications.HTTPRouteModeOff)
		b.WriteString("        location " + pathValue + " {\n")
		if protected {
			writeGatewayAuthLocationPreamble(b, "            ")
		}
		writeApplicationProxyPass(b, route)
		b.WriteString("            proxy_set_header Host $host;\n")
		b.WriteString("            proxy_set_header X-Real-IP $remote_addr;\n")
		b.WriteString("            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
		if https {
			b.WriteString("            proxy_set_header X-Forwarded-Proto https;\n")
		} else {
			b.WriteString("            proxy_set_header X-Forwarded-Proto $scheme;\n")
		}
		applications.WriteNginxHTTPRouteOptionsWithInherited(b, options, "            ", true, inheritedAddHeaders)
		applications.WriteNginxWebSocketOptions(b, options.WebSocketMode, "            ")
		if protected {
			writeGatewayAuthCookieIsolation(b, "            ")
		} else {
			writeNotFoundHeaderFilter(b, "            ")
		}
		writeNotFoundBodyFilter(b, "            ")
		b.WriteString("        }\n")
	}
}

func writeApplicationProxyPass(b *strings.Builder, route applications.ReverseProxyRoute) {
	container := strings.TrimSpace(route.TargetContainer)
	if container == "" || !validNginxValue(container) {
		return
	}
	// Resolve at request time so Nginx can start before the target container exists.
	b.WriteString("            set $panel_proxy_upstream " + container + ";\n")
	b.WriteString("            proxy_pass http://$panel_proxy_upstream:" + strconv.Itoa(route.TargetPort) + ";\n")
}

func writeRelayUpstream(b *strings.Builder, relay *proxyRelay, tls bool) {
	port := 80
	if tls {
		port = 443
	}
	b.WriteString("\n    upstream " + relay.Name + " {\n")
	if relay.Strategy == applications.AnyAccessStrategyIPHash {
		b.WriteString("        ip_hash;\n")
	}
	for _, item := range relay.Servers {
		backup := ""
		if relay.Strategy == applications.AnyAccessStrategyPrimaryBackup && item.ID != relay.PrimaryOriginServerID {
			backup = " backup"
		}
		b.WriteString("        server " + nginxUpstreamAddress(item.Host, port) + " max_fails=3 fail_timeout=30s" + backup + ";\n")
	}
	b.WriteString("    }\n")
}

func writeRelayLocation(b *strings.Builder, domain string, relay *proxyRelay, tls bool, cert *proxycert.Certificate, inheritedAddHeaders []applications.HTTPHeader, protected bool) {
	scheme := "http"
	if tls {
		scheme = "https"
	}
	b.WriteString("        location / {\n")
	if protected {
		// relay 的上游是同样开启认证的 origin 网关，不是业务容器：保留
		// __Host-PGW-* Cookie 供 origin 本地验签，且不在 relay 响应上过滤
		// Set-Cookie；origin 自己的业务 location 才会剔除凭证并过滤上游。
		writeGatewayAuthVerifyOnly(b, "            ")
	}
	b.WriteString("            proxy_pass " + scheme + "://" + relay.Name + ";\n")
	b.WriteString("            proxy_set_header Host $host;\n")
	b.WriteString("            proxy_set_header X-Real-IP $remote_addr;\n")
	b.WriteString("            proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
	b.WriteString("            proxy_set_header X-Forwarded-Proto $scheme;\n")
	b.WriteString("            proxy_redirect off;\n")
	options, _ := applications.NormalizeHTTPRouteOptions(applications.HTTPRouteOptions{}, true, true, applications.HTTPRouteWebSocketAuto)
	applications.WriteNginxHTTPRouteOptionsWithInherited(b, options, "            ", true, inheritedAddHeaders)
	applications.WriteNginxWebSocketOptions(b, options.WebSocketMode, "            ")
	if tls && cert != nil {
		b.WriteString("            proxy_ssl_server_name on;\n")
		b.WriteString("            proxy_ssl_name " + domain + ";\n")
		// Use a CA trust store — never the leaf used for ssl_certificate.
		b.WriteString("            proxy_ssl_trusted_certificate " + relayTrustedCertificatePath(cert) + ";\n")
		b.WriteString("            proxy_ssl_verify on;\n")
		b.WriteString("            proxy_ssl_verify_depth 4;\n")
	}
	b.WriteString("        }\n")
}

func nginxUpstreamAddress(host string, port int) string {
	host = strings.TrimSpace(host)
	if strings.Contains(host, ":") && !strings.HasPrefix(host, "[") {
		host = "[" + host + "]"
	}
	return host + ":" + strconv.Itoa(port)
}

func (s *Service) loadConfig(ctx context.Context) (ReverseProxyConfig, error) {
	cfg := ReverseProxyConfig{ID: ReverseProxyID, DeploymentServers: []string{}, Domains: []FacilityRouteDomain{}}
	cfg.Settings = defaultFacilityProxySettings()
	var row facilityConfigRow
	if err := orm.New(s.db).From("facility_app_configs").Select("version", "deployment_server_ids_json", "dns_sync_json", "settings_json", "last_error", "updated_at").Where("id=?", ReverseProxyID).First(ctx, &row); err != nil {
		if err == sql.ErrNoRows {
			return cfg, nil
		}
		return ReverseProxyConfig{}, err
	}
	cfg.Version = row.Version
	cfg.LastError = row.LastError
	cfg.Settings = parseFacilityProxySettings(row.SettingsJSON)
	cfg.Settings.Version = row.Version
	_ = json.Unmarshal([]byte(row.DeploymentServerIDsJSON), &cfg.DeploymentServers)
	domains, err := s.loadFacilityRouteDomains(ctx)
	if err != nil {
		return ReverseProxyConfig{}, err
	}
	cfg.Domains = domains
	_ = json.Unmarshal([]byte(row.DNSSyncJSON), &cfg.DNSSync)
	if cfg.DeploymentServers == nil {
		cfg.DeploymentServers = []string{}
	}
	if cfg.Domains == nil {
		cfg.Domains = []FacilityRouteDomain{}
	}
	if cfg.DNSSync == nil {
		cfg.DNSSync = map[string]DNSSyncState{}
	}
	for i := range cfg.Domains {
		cfg.Domains[i].Domain = strings.ToLower(strings.TrimSpace(cfg.Domains[i].Domain))
		cfg.Domains[i].OriginServerIDs = uniqueSorted(cfg.Domains[i].OriginServerIDs)
		if anyAccess, err := applications.NormalizeAnyAccessConfig(cfg.Domains[i].AnyAccess, cfg.Domains[i].OriginServerIDs); err == nil {
			cfg.Domains[i].AnyAccess = anyAccess
		}
		if cfg.Domains[i].Paths == nil {
			cfg.Domains[i].Paths = []FacilityRoutePath{}
		}
		for j := range cfg.Domains[i].Paths {
			path := &cfg.Domains[i].Paths[j]
			s.normalizeStoredRouteAsset(ctx, path)
			path.RuleType = normalizedStaticRuleType(path.RuleType)
			path.SourceType = normalizedStaticSourceType(path.SourceType)
			path.ProxySourceMode = normalizedProxySourceMode(path.ProxySourceMode)
			proxyRoute := path.RuleType == StaticRuleProxyPass
			gzipRoute := path.RuleType == StaticRuleStatic || proxyRoute
			defaultWebSocketMode := applications.HTTPRouteModeOff
			if proxyRoute {
				defaultWebSocketMode = applications.HTTPRouteWebSocketAuto
			}
			if options, err := applications.NormalizeHTTPRouteOptions(path.Options, proxyRoute, gzipRoute, defaultWebSocketMode); err == nil {
				path.Options = options
			}
		}
	}
	cfg.UpdatedAt, _ = time.Parse(time.RFC3339Nano, row.UpdatedAt)
	return cfg, nil
}

func (s *Service) normalizeStoredRouteAsset(ctx context.Context, path *FacilityRoutePath) {
	if path == nil {
		return
	}
	if strings.TrimSpace(path.AssetName) == "" && strings.TrimSpace(path.AssetID) != "" {
		if asset, err := s.getStaticAsset(ctx, strings.TrimSpace(path.AssetID)); err == nil {
			path.AssetName = asset.Name
		} else {
			path.AssetName = strings.TrimSpace(path.AssetID)
		}
	}
	path.AssetID = ""
}

func (s *Service) loadFacilityRouteDomains(ctx context.Context) ([]FacilityRouteDomain, error) {
	var rows []models.ReverseProxyRoute
	if err := orm.New(s.db).From("reverse_proxy_routes").Where("app_id=?", proxyApplicationID).OrderBy("domain ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := make([]FacilityRouteDomain, 0, len(rows))
	for _, row := range rows {
		var anyAccess applications.AnyAccessConfig
		anyAccessRaw, _ := json.Marshal(row.AnyAccessJSON)
		_ = json.Unmarshal(anyAccessRaw, &anyAccess)
		var paths []FacilityRoutePath
		pathsRaw, _ := json.Marshal(row.PathsJSON)
		_ = json.Unmarshal(pathsRaw, &paths)
		httpsEnabled, http2Enabled, http3Enabled := row.HTTPSEnabled, row.HTTP2Enabled, row.HTTP3Enabled
		out = append(out, FacilityRouteDomain{
			Domain:                 row.Domain,
			Version:                row.Version,
			AuthEnabled:            row.AuthEnabled,
			AuthVer:                normalizedAuthVer(row.AuthVer),
			AuthStrictOffline:      row.AuthStrictOffline,
			OriginServerIDs:        append([]string(nil), row.OriginServerIDs...),
			AnyAccess:              anyAccess,
			Paths:                  paths,
			HTTPSEnabled:           &httpsEnabled,
			HTTP2Enabled:           &http2Enabled,
			HTTP3Enabled:           &http3Enabled,
			HTTPPortMode:           httpPortModeOverridePtr(row.HTTPPortMode),
			HSTSEnabled:            hstsEnabledOverridePtr(row.HSTSEnabled),
			ClientMaxBodySize:      clientMaxBodySizeOverridePtr(row.ClientMaxBodySize),
			CustomServerDirectives: append([]string{}, row.CustomServerDirectives...),
			Security:               applications.SecurityPolicyFromMap(row.SecurityJSON),
		})
	}
	return out, nil
}

func replaceFacilityRouteDomains(ctx context.Context, exec orm.Executor, domains []FacilityRouteDomain) error {
	// 整站保存/提交是 delete+insert：先取旧行 auth_ver，保存后必须保留旧值，
	// 只有显式失效端点才递增 auth_ver。
	var existing []models.ReverseProxyRoute
	if err := orm.New(exec).From("reverse_proxy_routes").Select("domain", "auth_ver").Where("app_id=?", proxyApplicationID).All(ctx, &existing); err != nil {
		return err
	}
	authVers := make(map[string]int, len(existing))
	for _, row := range existing {
		authVers[strings.ToLower(strings.TrimSpace(row.Domain))] = normalizedAuthVer(row.AuthVer)
	}
	if err := orm.New(exec).From("reverse_proxy_routes").Where("app_id=?", proxyApplicationID).Delete(ctx); err != nil {
		return err
	}
	if len(domains) == 0 {
		return nil
	}
	now := time.Now().UTC()
	items := make([]*models.ReverseProxyRoute, 0, len(domains))
	for _, domain := range domains {
		anyAccessRaw, _ := json.Marshal(domain.AnyAccess)
		var anyAccess map[string]any
		_ = json.Unmarshal(anyAccessRaw, &anyAccess)
		pathsRaw, _ := json.Marshal(domain.Paths)
		var paths []map[string]any
		_ = json.Unmarshal(pathsRaw, &paths)
		route := models.ReverseProxyRoute{
			Domain:          strings.ToLower(strings.TrimSpace(domain.Domain)),
			AppID:           proxyApplicationID,
			OriginServerIDs: append([]string(nil), domain.OriginServerIDs...),
			AnyAccessJSON:   anyAccess,
			TargetPort:      0,
			PathsJSON:       paths,
			CreatedAt:       now,
			UpdatedAt:       now,
		}
		// auth_ver 由服务端维护：新域名从 1 开始，已有域名保留旧值。
		authVer := 1
		if previous, ok := authVers[route.Domain]; ok {
			authVer = previous
		}
		route.AuthEnabled = domain.AuthEnabled
		route.AuthVer = authVer
		route.AuthStrictOffline = domain.AuthStrictOffline
		transport := domain.Transport()
		route.HTTPSEnabled = transport.HTTPS
		route.HTTP2Enabled = transport.HTTP2
		route.HTTP3Enabled = transport.HTTP3
		route.HTTPPortMode = storedHTTPPortMode(domain.HTTPPortMode)
		route.HSTSEnabled = storedHSTSEnabled(domain.HSTSEnabled)
		route.ClientMaxBodySize = storedClientMaxBodySize(domain.ClientMaxBodySize)
		route.CustomServerDirectives = append([]string{}, domain.CustomServerDirectives...)
		route.SecurityJSON = applications.SecurityPolicyToMap(domain.Security)
		items = append(items, &route)
	}
	return orm.New(exec).From("reverse_proxy_routes").InsertBatch(ctx, items)
}
func (s *Service) saveConfig(ctx context.Context, cfg ReverseProxyConfig) error {
	serversRaw, err := json.Marshal(cfg.DeploymentServers)
	if err != nil {
		return err
	}
	dnsSyncRaw, err := json.Marshal(cfg.DNSSync)
	if err != nil {
		return err
	}
	if cfg.DNSSync == nil {
		dnsSyncRaw = []byte("{}")
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	settingsJSON, err := facilityProxySettingsJSON(cfg.Settings)
	if err != nil {
		return err
	}
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `INSERT INTO facility_app_configs(id,version,deployment_server_ids_json,dns_sync_json,settings_json,last_error,updated_at)
		VALUES(?,1,?,?,?,?,?)
		ON CONFLICT(id) DO UPDATE SET version=facility_app_configs.version+1,deployment_server_ids_json=excluded.deployment_server_ids_json,dns_sync_json=excluded.dns_sync_json,last_error=excluded.last_error,updated_at=excluded.updated_at`,
		ReverseProxyID, string(serversRaw), string(dnsSyncRaw), settingsJSON, cfg.LastError, now); err != nil {
		return err
	}
	if err := replaceFacilityRouteDomains(ctx, tx, cfg.Domains); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) setLastError(ctx context.Context, message string) error {
	return orm.New(s.db).From("facility_app_configs").Where("id=?", ReverseProxyID).UpdateColumns(ctx, map[string]any{"last_error": message, "updated_at": time.Now().UTC().Format(time.RFC3339Nano)})
}

func (s *Service) ensureReverseProxyApplication(ctx context.Context, cfg ReverseProxyConfig) (int, string, error) {
	var appRoutes []applications.ApplicationReverseProxyConfig
	if cached, ok := cachedApplicationRoutes(ctx); ok {
		appRoutes = cached
	} else if s.apps != nil {
		var err error
		appRoutes, err = s.apps.ApplicationReverseProxyConfigs(ctx)
		if err != nil {
			return 0, "", err
		}
	}
	return s.ensureReverseProxyApplicationWithRoutes(ctx, cfg, appRoutes)
}

func (s *Service) ensureReverseProxyApplicationWithRoutes(ctx context.Context, cfg ReverseProxyConfig, appRoutes []applications.ApplicationReverseProxyConfig) (int, string, error) {
	cfg.ApplicationRoutes = appRoutes
	cfgHash := facilityConfigHash(cfg)
	now := time.Now().UTC()
	var app models.Application
	err := orm.New(s.db).From("applications").Where("id=?", proxyApplicationID).First(ctx, &app)
	if err == sql.ErrNoRows {
		app = models.Application{
			ID:                      proxyApplicationID,
			Version:                 1,
			Kind:                    applications.ApplicationKindFacility,
			Name:                    "__panel_facility_reverse_proxy__",
			Enabled:                 len(cfg.DeploymentServers) > 0,
			SpecYAML:                facilitySpecYAML(cfg),
			DeploymentMode:          applications.DeploymentModeSelected,
			DeploymentServerIDsJSON: cfg.DeploymentServers,

			Generation:     1,
			SpecHash:       cfgHash,
			ImageReference: supportedProxyImage,
			JobID:          proxyApplicationID,
			Namespace:      "facility",
			LastError:      cfg.LastError,
			CreatedAt:      now,
			UpdatedAt:      now,
		}
		if err := orm.Insert(ctx, s.db, &app); err != nil {
			return 0, "", err
		}
		return 1, cfgHash, nil
	}
	if err != nil {
		return 0, "", err
	}
	generation := app.Generation
	if app.SpecHash != cfgHash {
		generation += 1
	}
	deploymentServers, _ := json.Marshal(cfg.DeploymentServers)
	if err := orm.New(s.db).From("applications").Where("id=?", proxyApplicationID).UpdateColumns(ctx, map[string]any{
		"kind":                       applications.ApplicationKindFacility,
		"enabled":                    boolInt(len(cfg.DeploymentServers) > 0),
		"deletion_requested":         0,
		"spec_yaml":                  facilitySpecYAML(cfg),
		"deployment_mode":            applications.DeploymentModeSelected,
		"deployment_server_ids_json": string(deploymentServers),
		"generation":                 generation,
		"spec_hash":                  cfgHash,
		"image_reference":            supportedProxyImage,
		"last_error":                 cfg.LastError,
		"updated_at":                 formatTime(now),
	}); err != nil {
		return 0, "", err
	}
	return generation, cfgHash, nil
}

func normalizeInput(in ReverseProxySaveInput) (ReverseProxyConfig, error) {
	servers := uniqueSorted(in.DeploymentServers)
	serverSet := map[string]struct{}{}
	for _, serverID := range servers {
		serverSet[serverID] = struct{}{}
	}
	domains := make([]FacilityRouteDomain, 0, len(in.Domains))
	seenDomains := map[string]struct{}{}
	for _, item := range in.Domains {
		domain := strings.ToLower(strings.TrimSpace(item.Domain))
		if domain == "" || !validNginxToken(domain) {
			return ReverseProxyConfig{}, panelerr.Validation("facility_domain_invalid", "Reverse proxy domain is invalid")
		}
		if _, exists := seenDomains[domain]; exists {
			return ReverseProxyConfig{}, panelerr.Validation("facility_domain_duplicate", "Reverse proxy domain is duplicated")
		}
		seenDomains[domain] = struct{}{}
		origins := uniqueSorted(item.OriginServerIDs)
		if len(origins) == 0 {
			return ReverseProxyConfig{}, panelerr.Validation("facility_domain_origin_servers_required", "Reverse proxy domain requires at least one origin server")
		}
		for _, serverID := range origins {
			if _, ok := serverSet[serverID]; !ok {
				return ReverseProxyConfig{}, panelerr.Validation("facility_domain_origin_server_invalid", "Origin server must be a global gateway node")
			}
		}
		anyAccess, err := applications.NormalizeAnyAccessConfig(item.AnyAccess, origins)
		if err != nil {
			return ReverseProxyConfig{}, err
		}
		if err := validateAnyAccessRelay(anyAccess, serverSet, origins); err != nil {
			return ReverseProxyConfig{}, err
		}
		if len(item.Paths) == 0 {
			return ReverseProxyConfig{}, panelerr.Validation("facility_domain_without_routes", "Reverse proxy domain requires at least one route")
		}
		transport := item.Transport()
		httpPortMode, err := normalizeHTTPPortModeOverride(domain, item.HTTPPortMode)
		if err != nil {
			return ReverseProxyConfig{}, err
		}
		clientMaxBodySize, err := normalizeClientMaxBodySizeOverride(domain, item.ClientMaxBodySize)
		if err != nil {
			return ReverseProxyConfig{}, err
		}
		directives, _, err := normalizeCustomDirectiveLines(directiveScopeServer, item.CustomServerDirectives)
		if err != nil {
			return ReverseProxyConfig{}, err
		}
		securityPolicy, err := applications.NormalizeSecurityPolicy(item.Security, "facility")
		if err != nil {
			return ReverseProxyConfig{}, err
		}
		paths := make([]FacilityRoutePath, 0, len(item.Paths))
		seenPaths := map[string]struct{}{}
		for _, pathInput := range item.Paths {
			path, err := normalizeFacilityRoutePath(pathInput)
			if err != nil {
				return ReverseProxyConfig{}, err
			}
			if isReservedGatewayAuthPath(path.Path) {
				return ReverseProxyConfig{}, panelerr.Validation("facility_route_path_reserved", "Route path "+gatewayAuthCallbackPath+" is reserved for platform authentication")
			}
			if _, exists := seenPaths[path.Path]; exists {
				return ReverseProxyConfig{}, panelerr.Validation("facility_static_site_path_duplicate", "Reverse proxy route path is duplicated for this domain")
			}
			seenPaths[path.Path] = struct{}{}
			paths = append(paths, path)
		}
		httpsEnabled, http2Enabled, http3Enabled := proxyTransportPointers(transport)
		domains = append(domains, FacilityRouteDomain{
			Domain:                 domain,
			AuthEnabled:            item.AuthEnabled,
			AuthVer:                normalizedAuthVer(item.AuthVer),
			AuthStrictOffline:      item.AuthStrictOffline,
			OriginServerIDs:        origins,
			AnyAccess:              anyAccess,
			Paths:                  paths,
			HTTPSEnabled:           httpsEnabled,
			HTTP2Enabled:           http2Enabled,
			HTTP3Enabled:           http3Enabled,
			HTTPPortMode:           httpPortMode,
			HSTSEnabled:            cloneHSTSEnabledOverride(item.HSTSEnabled),
			ClientMaxBodySize:      clientMaxBodySize,
			CustomServerDirectives: directives,
			Security:               securityPolicy,
		})
	}
	sort.Slice(domains, func(i, j int) bool { return domains[i].Domain < domains[j].Domain })
	return ReverseProxyConfig{ID: ReverseProxyID, DeploymentServers: servers, Domains: domains}, nil
}

func normalizeFacilityDomain(domain FacilityRouteDomain, gateways []string) (FacilityRouteDomain, error) {
	cfg, err := normalizeInput(ReverseProxySaveInput{DeploymentServers: gateways, Domains: []FacilityRouteDomain{domain}})
	if err != nil {
		return FacilityRouteDomain{}, err
	}
	if len(cfg.Domains) != 1 {
		return FacilityRouteDomain{}, panelerr.Validation("facility_domain_invalid", "Reverse proxy domain is invalid")
	}
	return cfg.Domains[0], nil
}

func normalizeFacilityRoutePath(site FacilityRoutePath) (FacilityRoutePath, error) {
	ruleType := normalizedStaticRuleType(site.RuleType)
	sourceType := normalizedStaticSourceType(site.SourceType)
	assetName := strings.TrimSpace(site.AssetName)
	if assetName == "" {
		assetName = strings.TrimSpace(site.AssetID)
	}
	redirectURL := strings.TrimSpace(site.RedirectURL)
	redirectCode := normalizedRedirectCode(site.RedirectCode)
	proxyURL := strings.TrimSpace(site.ProxyURL)
	proxySourceMode := normalizedProxySourceMode(site.ProxySourceMode)
	switch ruleType {
	case StaticRuleStatic:
		switch sourceType {
		case StaticSourceUploadedFile, StaticSourceUploadedBundle:
			if assetName == "" || strings.ContainsAny(assetName, `/\`) {
				return FacilityRoutePath{}, panelerr.Validation("facility_static_site_asset_required", "Static content asset is required")
			}
		default:
			return FacilityRoutePath{}, panelerr.Validation("facility_static_site_source_invalid", "Static content source is invalid")
		}
		redirectURL, proxyURL, proxySourceMode, redirectCode = "", "", "", 0
	case StaticRuleRedirect:
		if !validNginxValue(redirectURL) {
			return FacilityRoutePath{}, panelerr.Validation("facility_static_site_redirect_invalid", "Redirect target is invalid")
		}
		sourceType, assetName, proxyURL, proxySourceMode = "", "", "", ""
	case StaticRuleProxyPass:
		if !validNginxValue(proxyURL) || !validProxyURL(proxyURL) {
			return FacilityRoutePath{}, panelerr.Validation("facility_static_site_proxy_invalid", "Manual proxy target is invalid")
		}
		if proxySourceMode != ProxySourcePreserve && proxySourceMode != ProxySourceHide {
			return FacilityRoutePath{}, panelerr.Validation("facility_static_site_proxy_mode_invalid", "Proxy request information mode is invalid")
		}
		sourceType, assetName, redirectURL, redirectCode = "", "", "", 0
	default:
		return FacilityRoutePath{}, panelerr.Validation("facility_static_site_rule_invalid", "Reverse proxy route type is invalid")
	}
	pathValue := strings.TrimSpace(site.Path)
	if pathValue == "" {
		pathValue = "/"
	}
	if !strings.HasPrefix(pathValue, "/") || !validNginxPath(pathValue) {
		return FacilityRoutePath{}, panelerr.Validation("facility_static_site_path_invalid", "Route path must start with /")
	}
	proxyRoute := ruleType == StaticRuleProxyPass
	gzipRoute := ruleType == StaticRuleStatic || proxyRoute
	defaultWebSocketMode := applications.HTTPRouteModeOff
	if proxyRoute {
		defaultWebSocketMode = applications.HTTPRouteWebSocketAuto
	}
	options, err := applications.NormalizeHTTPRouteOptions(site.Options, proxyRoute, gzipRoute, defaultWebSocketMode)
	if err != nil {
		return FacilityRoutePath{}, err
	}
	return FacilityRoutePath{Path: pathValue, RuleType: ruleType, SourceType: sourceType, AssetName: assetName, RedirectURL: redirectURL, RedirectCode: redirectCode, ProxyURL: proxyURL, ProxySourceMode: proxySourceMode, Options: options}, nil
}

func (s *Service) buildProxyRelay(ctx context.Context, _ string, domain string, originServerIDs []string, anyAccess applications.AnyAccessConfig) (*proxyRelay, error) {
	if s.servers == nil {
		return nil, panelerr.Validation("facility_domain_server_invalid", "Reverse proxy server provider is unavailable")
	}
	relay := &proxyRelay{Name: "panel_domain_" + nginxDomainConfigName(domain), Strategy: anyAccess.Strategy, PrimaryOriginServerID: anyAccess.PrimaryOriginServerID}
	for _, serverID := range originServerIDs {
		srv, err := s.servers.Get(ctx, serverID)
		if err != nil {
			return nil, err
		}
		host := strings.TrimSpace(srv.Host)
		if host == "" {
			return nil, panelerr.Validation("facility_domain_server_host_invalid", "Upstream server host is invalid")
		}
		relay.Servers = append(relay.Servers, proxyRelayServer{ID: serverID, Host: host})
	}
	return relay, nil
}

func (s *Service) validateRouteConflicts(ctx context.Context, cfg ReverseProxyConfig) error {
	owners := map[string]string{}
	for _, domain := range cfg.Domains {
		owners[domain.Domain] = "facility route"
	}
	if s.apps == nil {
		return nil
	}
	apps, err := s.apps.ApplicationReverseProxyConfigs(ctx)
	if err != nil {
		return err
	}
	for _, app := range apps {
		validOrigins := append([]string(nil), cfg.DeploymentServers...)
		if strings.TrimSpace(app.DeploymentMode) == applications.DeploymentModeSelected {
			validOrigins = intersectStrings(cfg.DeploymentServers, app.DeploymentServers)
		}
		validSet := stringSetValues(validOrigins)
		for _, route := range app.Routes {
			domain := strings.ToLower(strings.TrimSpace(route.Domain))
			if owner, ok := owners[domain]; ok {
				return panelerr.Conflict("facility_domain_owner_conflict", "Application "+app.ApplicationName+" domain is already used by "+owner)
			}
			if len(route.OriginServerIDs) == 0 {
				return panelerr.Validation("reverse_proxy_origin_servers_required", "Application "+app.ApplicationName+" route requires at least one origin server")
			}
			for _, serverID := range route.OriginServerIDs {
				if _, ok := validSet[serverID]; !ok {
					return panelerr.Validation("reverse_proxy_origin_server_invalid", "Changing global gateway nodes would invalidate application "+app.ApplicationName+" origin server "+serverID)
				}
			}
			owners[domain] = "application " + app.ApplicationName
		}
	}
	return nil
}

func containsString(items []string, value string) bool {
	for _, item := range items {
		if item == value {
			return true
		}
	}
	return false
}

func normalizedStaticRuleType(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return StaticRuleStatic
	}
	return value
}

func normalizedStaticSourceType(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return StaticSourceUploadedFile
	}
	return value
}

func normalizedRedirectCode(value int) int {
	switch value {
	case 301, 302, 307, 308:
		return value
	default:
		return 302
	}
}

func normalizedProxySourceMode(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return ProxySourcePreserve
	}
	return value
}

func uniqueSorted(values []string) []string {
	seen := map[string]struct{}{}
	out := []string{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		if _, ok := seen[value]; ok {
			continue
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

func stringSetValues(values []string) map[string]struct{} {
	out := map[string]struct{}{}
	for _, value := range uniqueSorted(values) {
		out[value] = struct{}{}
	}
	return out
}

func intersectStrings(left, right []string) []string {
	rightSet := stringSetValues(right)
	out := []string{}
	for _, value := range uniqueSorted(left) {
		if _, ok := rightSet[value]; ok {
			out = append(out, value)
		}
	}
	return out
}

func removedServers(previous, next []string) []string {
	nextSet := map[string]struct{}{}
	for _, id := range next {
		nextSet[id] = struct{}{}
	}
	out := []string{}
	for _, id := range previous {
		if _, ok := nextSet[id]; !ok {
			out = append(out, id)
		}
	}
	return out
}

func addedServers(previous, next []string) []string {
	return removedServers(next, previous)
}

// facilityGatewaysAffectedByConfigChange returns gateway server IDs whose
// nginx desired state may change between two committed facility configs.
// Empty means "all current gateways" for callers that treat nil/empty as
// unscoped planning.
func facilityGatewaysAffectedByConfigChange(previous, next ReverseProxyConfig) []string {
	out := map[string]struct{}{}
	add := func(ids []string) {
		for _, id := range ids {
			id = strings.TrimSpace(id)
			if id == "" {
				continue
			}
			out[id] = struct{}{}
		}
	}
	add(addedServers(previous.DeploymentServers, next.DeploymentServers))

	prevByDomain := map[string]FacilityRouteDomain{}
	for _, domain := range previous.Domains {
		prevByDomain[strings.ToLower(strings.TrimSpace(domain.Domain))] = domain
	}
	nextByDomain := map[string]FacilityRouteDomain{}
	for _, domain := range next.Domains {
		nextByDomain[strings.ToLower(strings.TrimSpace(domain.Domain))] = domain
	}
	for name, prev := range prevByDomain {
		nextDomain, ok := nextByDomain[name]
		if !ok {
			add(anyAccessRouteServerIDs(prev.AnyAccess, prev.OriginServerIDs, previous.DeploymentServers))
			continue
		}
		if facilityDomainNginxSignature(prev) != facilityDomainNginxSignature(nextDomain) {
			add(anyAccessRouteServerIDs(prev.AnyAccess, prev.OriginServerIDs, previous.DeploymentServers))
			add(anyAccessRouteServerIDs(nextDomain.AnyAccess, nextDomain.OriginServerIDs, next.DeploymentServers))
		}
	}
	for name, nextDomain := range nextByDomain {
		if _, ok := prevByDomain[name]; !ok {
			add(anyAccessRouteServerIDs(nextDomain.AnyAccess, nextDomain.OriginServerIDs, next.DeploymentServers))
		}
	}

	prevGateways := uniqueSorted(previous.DeploymentServers)
	nextGateways := uniqueSorted(next.DeploymentServers)
	if strings.Join(prevGateways, ",") != strings.Join(nextGateways, ",") {
		for _, domain := range append(append([]FacilityRouteDomain{}, previous.Domains...), next.Domains...) {
			if domain.AnyAccess.Enabled && len(domain.AnyAccess.RelayServerIDs) == 0 {
				add(anyAccessRouteServerIDs(domain.AnyAccess, domain.OriginServerIDs, previous.DeploymentServers))
				add(anyAccessRouteServerIDs(domain.AnyAccess, domain.OriginServerIDs, next.DeploymentServers))
			}
		}
	}

	if facilityStaticAssetsSignature(previous.StaticAssets) != facilityStaticAssetsSignature(next.StaticAssets) {
		for _, domain := range append(append([]FacilityRouteDomain{}, previous.Domains...), next.Domains...) {
			if facilityDomainUsesStaticAsset(domain) {
				add(anyAccessRouteServerIDs(domain.AnyAccess, domain.OriginServerIDs, previous.DeploymentServers))
				add(anyAccessRouteServerIDs(domain.AnyAccess, domain.OriginServerIDs, next.DeploymentServers))
			}
		}
	}

	ids := make([]string, 0, len(out))
	for id := range out {
		ids = append(ids, id)
	}
	ids = uniqueSorted(ids)
	if len(ids) == 0 {
		return uniqueSorted(next.DeploymentServers)
	}
	// Prefer planning only gateways that remain (or were just added); removals
	// are handled via stopServerIds.
	nextSet := map[string]struct{}{}
	for _, id := range next.DeploymentServers {
		nextSet[id] = struct{}{}
	}
	scoped := make([]string, 0, len(ids))
	for _, id := range ids {
		if _, ok := nextSet[id]; ok {
			scoped = append(scoped, id)
		}
	}
	if len(scoped) == 0 {
		return uniqueSorted(next.DeploymentServers)
	}
	return scoped
}

func facilityDomainNginxSignature(domain FacilityRouteDomain) string {
	raw, _ := json.Marshal(domain)
	return string(raw)
}

func facilityStaticAssetsSignature(assets []StaticAsset) string {
	type item struct {
		Name   string `json:"name"`
		SHA256 string `json:"sha256"`
		Kind   string `json:"kind"`
	}
	rows := make([]item, 0, len(assets))
	for _, asset := range assets {
		rows = append(rows, item{Name: asset.Name, SHA256: asset.SHA256, Kind: asset.Kind})
	}
	sort.Slice(rows, func(i, j int) bool {
		if rows[i].Name == rows[j].Name {
			return rows[i].SHA256 < rows[j].SHA256
		}
		return rows[i].Name < rows[j].Name
	})
	raw, _ := json.Marshal(rows)
	return string(raw)
}

func facilityDomainUsesStaticAsset(domain FacilityRouteDomain) bool {
	for _, path := range domain.Paths {
		if path.RuleType == StaticRuleStatic || strings.TrimSpace(path.AssetName) != "" || strings.TrimSpace(path.AssetID) != "" {
			return true
		}
	}
	return false
}

func specHash(serverID, imageReference, imageDigest, nginx string, files []appruntime.ManagedFile) string {
	// ConfigContentHash: rendered nginx + managed file bytes for this node, plus
	// this node's target image identity (reference + digest). Never include the
	// whole ReverseProxyConfig (version/unrelated domains) or the node will look
	// unsatisfied on every unrelated record save.
	raw, _ := json.Marshal(map[string]any{
		"server":      serverID,
		"image":       imageReference,
		"imageDigest": imageDigest,
		"nginx":       nginx,
		"nginxFiles":  nginxConfigFileContents(files),
		"files":       managedFileFingerprint(files),
	})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func managedFileFingerprint(files []appruntime.ManagedFile) map[string]string {
	out := map[string]string{}
	for _, file := range files {
		sum := sha256.Sum256(file.Content)
		out[file.Path] = hex.EncodeToString(sum[:]) + "|" + file.Kind + "|" + file.Mode
	}
	return out
}

func proxyIdentityHash(spec appruntime.Spec) string {
	type mount struct {
		Type, Source, Target, Mode string
		ReadOnly                   bool
	}
	mounts := make([]mount, 0, len(spec.Mounts))
	for _, m := range spec.Mounts {
		mounts = append(mounts, mount{Type: m.Type, Source: m.Source, Target: m.Target, Mode: m.Mode, ReadOnly: m.ReadOnly})
	}
	raw, _ := json.Marshal(map[string]any{
		"image":       spec.Image,
		"imageDigest": spec.ImageDigest,
		"command":     spec.Command,
		"ports":       spec.Ports,
		"mounts":      mounts,
		"restart":     spec.Restart,
		"env":         spec.Env,
	})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func nginxConfigFileContents(files []appruntime.ManagedFile) map[string]string {
	out := map[string]string{}
	for _, file := range files {
		if strings.HasPrefix(file.Path, proxyConfigDir+"/") {
			out[file.Path] = string(file.Content)
		}
	}
	return out
}

func instanceID(serverID string) string {
	return proxyInstancePrefix + strings.TrimSpace(serverID)
}

func sanitizeNginxToken(value string) string {
	value = strings.TrimSpace(value)
	if !validNginxToken(value) {
		return ""
	}
	return value
}

func sanitizeNginxPath(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return "/"
	}
	if !strings.HasPrefix(value, "/") || !validNginxPath(value) {
		return "/"
	}
	return value
}

func sanitizeNginxPathSegment(value string) string {
	value = strings.TrimSpace(value)
	if value == "" || strings.ContainsAny(value, " \t\r\n;{}") || strings.Contains(value, "/") || strings.Contains(value, "\\") {
		return "asset"
	}
	return value
}

func validNginxToken(value string) bool {
	return value != "" && !strings.ContainsAny(value, " \t\r\n;{}")
}

func validNginxPath(value string) bool {
	return value != "" && !strings.ContainsAny(value, " \t\r\n;{}")
}

func validNginxValue(value string) bool {
	return value != "" && !strings.ContainsAny(value, " \t\x00\r\n;{}#\"'\\")
}

func validProxyURL(value string) bool {
	lower := strings.ToLower(strings.TrimSpace(value))
	return strings.HasPrefix(lower, "http://") || strings.HasPrefix(lower, "https://")
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func (s *Service) reverseProxyCertificates(ctx context.Context) ([]proxycert.Certificate, error) {
	if s.certificates == nil {
		return nil, nil
	}
	return s.certificates.ReverseProxyCertificates(ctx)
}

func bestCertificate(domain string, certificates []proxycert.Certificate) *proxycert.Certificate {
	var fallback *proxycert.Certificate
	for i := range certificates {
		if !certificateMatchesDomain(certificates[i], domain) {
			continue
		}
		if certificates[i].Source == HTTPSDomainCertificate {
			return &certificates[i]
		}
		if fallback == nil {
			fallback = &certificates[i]
		}
	}
	return fallback
}

func certificateMatchesDomain(cert proxycert.Certificate, domain string) bool {
	for _, pattern := range cert.Domains {
		if certificateDomainMatches(pattern, domain) {
			return true
		}
	}
	return false
}

func certificateDomainMatches(pattern, domain string) bool {
	pattern = strings.ToLower(strings.TrimSpace(pattern))
	domain = strings.ToLower(strings.TrimSpace(domain))
	if pattern == "" || domain == "" {
		return false
	}
	if pattern == domain {
		return true
	}
	if strings.HasPrefix(pattern, "*.") {
		base := strings.TrimPrefix(pattern, "*.")
		return strings.HasSuffix(domain, "."+base) && strings.Count(domain, ".") == strings.Count(base, ".")+1
	}
	return false
}

func appendCertificateFiles(cert *proxycert.Certificate, files *[]appruntime.ManagedFile, seen map[string]struct{}) {
	if cert == nil {
		return
	}
	if _, ok := seen[cert.ID]; ok {
		return
	}
	seen[cert.ID] = struct{}{}
	*files = append(*files,
		appruntime.ManagedFile{Path: certFileSource(cert.ID, "certificate"), Content: []byte(cert.CertificatePEM), Mode: "0644"},
		appruntime.ManagedFile{Path: certFileSource(cert.ID, "private-key"), Content: []byte(cert.PrivateKeyPEM), Mode: "0600"},
	)
}

func appendRelayTrustFiles(cert *proxycert.Certificate, files *[]appruntime.ManagedFile, seen map[string]struct{}) {
	if cert == nil {
		return
	}
	if !isSelfSignedProxyCertificate(cert) {
		// Public/ACME relay verify uses the host CA bind mount; do not vendor
		// or sync a CA package as a managed file.
		return
	}
	trustKey := cert.ID + ":trusted"
	if _, ok := seen[trustKey]; ok {
		return
	}
	seen[trustKey] = struct{}{}
	*files = append(*files, appruntime.ManagedFile{
		Path:    certFileSource(cert.ID, "trusted"),
		Content: relayTrustCertificatePEM(cert),
		Mode:    "0644",
	})
}

func certFileSource(certID, kind string) string {
	return "certs/" + sanitizeNginxPathSegment(certID) + "/" + kind + ".pem"
}

func certPath(certID, kind string) string {
	return proxyTLSMountRoot + "/" + sanitizeNginxPathSegment(certID) + "/" + kind + ".pem"
}

func (s *Service) routeSummaries(ctx context.Context, cfg ReverseProxyConfig, appRoutes []applications.ApplicationReverseProxyConfig) ([]RouteSummary, error) {
	certificates, err := s.reverseProxyCertificates(ctx)
	if err != nil {
		return nil, err
	}
	routes := routesByServerConfigs(appRoutes, cfg.DeploymentServers)
	settings := cfg.Settings.resolved()
	globalHTTPPortMode := settings.HTTPPortMode
	out := []RouteSummary{}
	seenRoutes := map[string]struct{}{}
	for _, routeDomain := range cfg.Domains {
		domain := strings.TrimSpace(routeDomain.Domain)
		if domain == "" {
			continue
		}
		serverIDs := anyAccessRouteServerIDs(routeDomain.AnyAccess, routeDomain.OriginServerIDs, cfg.DeploymentServers)
		transport := routeDomain.Transport()
		httpPortMode := resolvedHTTPPortMode(storedHTTPPortMode(routeDomain.HTTPPortMode), globalHTTPPortMode)
		hstsEnabled := resolvedHSTSEnabled(routeDomain.HSTSEnabled, settings.HSTS.Enabled)
		clientMaxBodySize := resolvedClientMaxBodySize(routeDomain.ClientMaxBodySize, settings.ClientMaxBodySize)
		for _, path := range routeDomain.Paths {
			out = append(out, routeSummary(domain, firstNonEmpty(path.Path, "/"), "facility", serverIDs, certificates, transport, httpPortMode, hstsEnabled, clientMaxBodySize))
		}
	}
	for _, apps := range routes {
		for _, app := range apps {
			for _, route := range app.Routes {
				transport := applicationRouteTransport(route)
				httpPortMode := resolvedHTTPPortMode(route.HTTPPortMode, globalHTTPPortMode)
				hstsEnabled := resolvedHSTSEnabled(route.HSTSEnabled, settings.HSTS.Enabled)
				clientMaxBodySize := resolvedClientMaxBodySizeValue(route.ClientMaxBodySize, settings.ClientMaxBodySize)
				for _, routePath := range route.Paths {
					serverIDs := anyAccessRouteServerIDs(route.AnyAccess, route.OriginServerIDs, cfg.DeploymentServers)
					summary := routeSummary(route.Domain, firstNonEmpty(routePath.Path, "/"), "application", serverIDs, certificates, transport, httpPortMode, hstsEnabled, clientMaxBodySize)
					summary.ApplicationID = app.ApplicationID
					summary.ApplicationName = app.ApplicationName
					key := summary.Source + "|" + summary.ApplicationID + "|" + summary.Domain + "|" + summary.Path + "|" + transport.signature() + "|" + httpPortMode + "|" + strconv.FormatBool(hstsEnabled) + "|" + clientMaxBodySize
					if _, seen := seenRoutes[key]; !seen {
						seenRoutes[key] = struct{}{}
						out = append(out, summary)
					}
				}
			}
		}
	}
	sort.Slice(out, func(i, j int) bool {
		if out[i].Domain == out[j].Domain {
			if out[i].Path == out[j].Path {
				return strings.Join(out[i].ServerIDs, ",") < strings.Join(out[j].ServerIDs, ",")
			}
			return out[i].Path < out[j].Path
		}
		return out[i].Domain < out[j].Domain
	})
	return out, nil
}

func routeSummary(domain, pathValue, source string, serverIDs []string, certificates []proxycert.Certificate, transport proxyTransport, httpPortMode string, hstsEnabled bool, clientMaxBodySize string) RouteSummary {
	serverIDs = uniqueSorted(serverIDs)
	summary := RouteSummary{
		Domain:            domain,
		Path:              pathValue,
		Source:            source,
		ServerIDs:         serverIDs,
		HTTPSStatus:       HTTPSDisabled,
		HTTPSEnabled:      transport.HTTPS,
		HTTP2Enabled:      transport.HTTP2,
		HTTP3Enabled:      transport.HTTP3,
		HSTSEnabled:       hstsEnabled,
		ClientMaxBodySize: clientMaxBodySize,
	}
	cert := bestCertificate(domain, certificates)
	if cert != nil {
		summary.CertificateID = cert.ID
		summary.CertificateName = firstNonEmpty(cert.Name, cert.ID)
		summary.MatchedDomains = append([]string(nil), cert.Domains...)
		summary.EffectiveHTTPS = effectiveHTTPS(transport, true)
		if summary.EffectiveHTTPS {
			summary.HTTPSStatus = cert.Source
		}
	}
	// 摘要报告实际生效的 80 策略：继承解析后再按 effectiveHTTPS 回退，与
	// nginx 渲染保持同一语义。
	summary.HTTPPortMode = effectiveHTTPPortMode(httpPortMode, HTTPPortModeServe, summary.EffectiveHTTPS)
	return summary
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func facilityConfigHash(cfg ReverseProxyConfig) string {
	raw, _ := json.Marshal(map[string]any{
		"deploymentServers": cfg.DeploymentServers,
		"domains":           cfg.Domains,
		"applicationRoutes": cfg.ApplicationRoutes,
		"settings":          cfg.Settings.resolved(),
	})
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func facilitySpecYAML(cfg ReverseProxyConfig) string {
	return strings.Join([]string{
		"kind: facility/reverse-proxy",
		"name: entrance-gateway",
		"image: " + supportedProxyImage,
		"",
	}, "\n")
}

func formatTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func parseTime(value string) time.Time {
	if strings.TrimSpace(value) == "" {
		return time.Time{}
	}
	parsed, _ := time.Parse(time.RFC3339Nano, value)
	return parsed
}

func isPanelNotFound(err error) bool {
	if pe, ok := err.(*panelerr.Error); ok {
		return pe.Code == "not_found"
	}
	return false
}

func (cfg ReverseProxyConfig) String() string {
	return fmt.Sprintf("%s servers=%d domains=%d", cfg.ID, len(cfg.DeploymentServers), len(cfg.Domains))
}
