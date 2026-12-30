package applications

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"reflect"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/applications/runtime"
	"panel/internal/modules/applications/spec"
	"panel/internal/modules/runtimeevents"
	"panel/internal/modules/servers"
	"panel/internal/modules/tasks"
	controlplane "panel/internal/orchestrator"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/events"
	"panel/internal/platform/filestorage"
	httpx "panel/internal/platform/http"
	id "panel/internal/platform/identity"
	"panel/internal/platform/logging"
	"panel/internal/platform/maintenance"
	"panel/internal/platform/templating"

	"go.uber.org/zap"
)

type Config struct {
	Namespace      string
	Region         string
	Datacenter     string
	SaveSessionDir string
	// DataRoot holds the panel data directory. Application file bodies are
	// stored under {DataRoot}/applications/files/. When empty it is derived
	// from SaveSessionDir ({DataRoot}/tmp/application-save-sessions).
	DataRoot string
}

type AgentRuntimeClient interface {
	RuntimeWriteFiles(ctx context.Context, baseURL string, req agentcontract.RuntimeWriteFilesRequest) error
	RuntimeReload(ctx context.Context, baseURL string, req agentcontract.RuntimeReloadRequest) (agentcontract.RuntimeReloadResponse, error)
	RuntimeCreateContainer(ctx context.Context, baseURL string, req agentcontract.RuntimeCreateContainerRequest) (agentcontract.RuntimeCreateContainerResponse, error)
	RuntimeStop(ctx context.Context, baseURL string, req agentcontract.RuntimeStopRequest) (agentcontract.RuntimeInstanceResponse, error)
	RuntimeStatus(ctx context.Context, baseURL, instanceID, containerName string) (agentcontract.RuntimeStatusResponse, error)
	RuntimeLogs(ctx context.Context, baseURL, instanceID, containerName string, tail int) (agentcontract.RuntimeLogsResponse, error)
	RuntimePersistentArchive(ctx context.Context, baseURL, applicationID string) (agentcontract.RuntimePersistentArchiveResponse, error)
	RuntimePersistentRestore(ctx context.Context, baseURL, applicationID string, content []byte) (agentcontract.RuntimePersistentRestoreResponse, error)
	DockerImagePull(ctx context.Context, baseURL, reference string) error
	DockerContainerDelete(ctx context.Context, baseURL, id string) error
	DockerContainerAction(ctx context.Context, baseURL, id, action string) error
}

type ServerProvider interface {
	List(ctx context.Context) ([]server.Server, error)
	Get(ctx context.Context, id string) (server.Server, error)
}

type AgentErrorHandler interface {
	HandleAgentError(ctx context.Context, srv server.Server, cause error) bool
}

type Service struct {
	db                    *sql.DB
	runtimeClient         AgentRuntimeClient
	servers               ServerProvider
	agentErrors           AgentErrorHandler
	tasks                 *tasks.Service
	eventsDB              *sql.DB
	config                Config
	configProvider        func() Config
	renderer              templatex.Renderer
	builtinResolver       BuiltinVariableResolver
	applicationReferences BuiltinVariableResolver
	internalFiles         InternalFileProvider
	proxyReconciler       ReverseProxyReconciler
	proxyPolicy           ReverseProxyPolicyProvider
	dnsSyncTrigger        func(context.Context, []string) error
	reconcileTrigger      ApplicationReconcileTrigger
	imageResolver         ImageDigestResolver
	operationQueue        ContainerOperationQueue
	facilityRuntime       FacilityRuntimeProvider
	storageResolver       StorageShareResolver
	events                runtimeevents.EventWriter
	orchestrator          *controlplane.Controller
	planningLocks         [64]sync.Mutex
	evidenceLocks         [64]sync.Mutex
	editCleanupOnce       sync.Once
	editCleanupStopOnce   sync.Once
	editCleanupStop       chan struct{}
	editCleanupDone       chan struct{}
	editMaintenance       maintenance.Gate
	maintenanceWasRunning bool
	// HTTP 映射隧道临时凭据状态（http_mapping.go 使用）。
	httpMappingCleanupOnce sync.Once
	httpMappingCleanupStop chan struct{}
	httpMappingCleanupDone chan struct{}
	httpMappingMu          sync.Mutex
	httpMappings           map[string]*httpMapping
	httpAccessValidator    func(ctx context.Context, userID string, generation int64) bool
}

type ApplicationRuntime = Runtime

type LogInput struct {
	InstanceID string `json:"instanceId"`
	Type       string `json:"type"`
	Tail       int    `json:"tail"`
}

type LogResult struct {
	InstanceID    string `json:"instanceId"`
	ContainerName string `json:"containerName"`
	Type          string `json:"type"`
	Logs          string `json:"logs"`
}

type PackageResult struct {
	Filename string
	Content  []byte
}

type ReverseProxyReconciler interface {
	ReconcileReverseProxy(ctx context.Context) error
	// ReconcileReverseProxyServers updates only the listed gateway nodes.
	// Empty serverIDs means every configured gateway.
	ReconcileReverseProxyServers(ctx context.Context, serverIDs []string) error
}

type ReverseProxyPolicyProvider interface {
	ResolveApplicationOrigins(ctx context.Context, applicationID, deploymentMode string, deploymentServers []string) ([]string, error)
	ValidateApplicationReverseProxy(ctx context.Context, applicationID, deploymentMode string, deploymentServers []string, rules []ReverseProxyRule) error
}

type ApplicationReconcileTrigger interface {
	TriggerApplicationReconcile(ctx context.Context, trigger tasks.PeriodicTrigger) (tasks.Task, bool, error)
}

type ImageDigestResolver interface {
	Resolve(ctx context.Context, image string) (ImageDigestResult, error)
}

type ContainerOperationQueue interface {
	Execute(ctx context.Context, serverID string, run func(context.Context) error) error
}

type FacilityRuntimeProvider interface {
	RuntimeSpecForServer(ctx context.Context, app Application, srv server.Server) (appruntime.Spec, bool, error)
	PlanRuntimeUpdate(ctx context.Context, app Application, srv server.Server, current, desired appruntime.Spec) appruntime.UpdatePlan
}

func NewService(db *sql.DB, runtimeClient AgentRuntimeClient, taskSvc *tasks.Service, cfg Config) *Service {
	if cfg.Namespace == "" {
		cfg.Namespace = "default"
	}
	if cfg.Region == "" {
		cfg.Region = "global"
	}
	if cfg.Datacenter == "" {
		cfg.Datacenter = "dc1"
	}
	if cfg.SaveSessionDir == "" {
		cfg.SaveSessionDir = filepath.Join("tmp", "application-save-sessions")
	}
	s := &Service{
		db:                    db,
		runtimeClient:         runtimeClient,
		tasks:                 taskSvc,
		config:                cfg,
		renderer:              templatex.NewGoRenderer(),
		builtinResolver:       NewApplicationVariableRegistry(),
		applicationReferences: applicationReferenceResolver{source: applicationReferenceVariableSource{db: db}},
		imageResolver:         NewRegistryImageResolver(),
	}
	controlStore := controlplane.NewStore(db)
	s.orchestrator = controlplane.NewController(controlStore, &serviceRuntimeReconciler{service: s}, controlplane.ControllerConfig{
		Owner:       "application-orchestrator",
		OnSucceeded: s.onOrchestratorJobSucceeded,
		OnFailed:    s.onOrchestratorJobFailed,
	})
	s.startEditSessionCleanup()
	return s
}

type Option func(*Service)

func WithServerProvider(provider ServerProvider) Option {
	return func(s *Service) {
		s.servers = provider
		if handler, ok := provider.(AgentErrorHandler); ok {
			s.agentErrors = handler
		}
	}
}

func WithBuiltinVariableResolver(resolver BuiltinVariableResolver) Option {
	return func(s *Service) { s.builtinResolver = resolver }
}

func WithInternalFileProvider(provider InternalFileProvider) Option {
	return func(s *Service) { s.internalFiles = provider }
}

func WithContainerOperationQueue(queue ContainerOperationQueue) Option {
	return func(s *Service) { s.operationQueue = queue }
}

func WithApplicationReconcileTrigger(trigger ApplicationReconcileTrigger) Option {
	return func(s *Service) { s.reconcileTrigger = trigger }
}

func WithRuntimeEvents(events runtimeevents.EventWriter) Option {
	return func(s *Service) { s.events = events }
}

// WithImageDigestResolver replaces the default registry-backed image digest
// resolver. A nil resolver keeps the default so optional wiring cannot disable
// image resolution by accident.
func WithImageDigestResolver(resolver ImageDigestResolver) Option {
	return func(s *Service) {
		if resolver != nil {
			s.imageResolver = resolver
		}
	}
}

// WithEventsDB configures the LogDB connection backing the process events table.
func WithEventsDB(db *sql.DB) Option {
	return func(s *Service) {
		if db != nil {
			s.eventsDB = db
		}
	}
}

func (s *Service) eventsStoreDB() *sql.DB {
	if s != nil && s.eventsDB != nil {
		return s.eventsDB
	}
	if s == nil {
		return nil
	}
	return s.db
}

func (s *Service) SetReverseProxyReconciler(reconciler ReverseProxyReconciler) {
	s.proxyReconciler = reconciler
}

func (s *Service) SetReverseProxyPolicyProvider(provider ReverseProxyPolicyProvider) {
	s.proxyPolicy = provider
}

// SetDNSSyncTrigger wires reverse-proxy DNS sync for application route changes.
func (s *Service) SetDNSSyncTrigger(trigger func(context.Context, []string) error) {
	s.dnsSyncTrigger = trigger
}

func reverseProxyDNSDomainNames(rules []ReverseProxyRule) []string {
	names := map[string]struct{}{}
	for _, rule := range rules {
		name := strings.ToLower(strings.TrimSuffix(strings.TrimSpace(rule.Domain), "."))
		if name != "" {
			names[name] = struct{}{}
		}
	}
	out := make([]string, 0, len(names))
	for name := range names {
		out = append(out, name)
	}
	sort.Strings(out)
	return out
}

func (s *Service) notifyProxyDNSSync(ctx context.Context, previous, next []ReverseProxyRule) {
	if s == nil || s.dnsSyncTrigger == nil {
		return
	}
	names := map[string]struct{}{}
	for _, name := range reverseProxyDNSDomainNames(previous) {
		names[name] = struct{}{}
	}
	for _, name := range reverseProxyDNSDomainNames(next) {
		names[name] = struct{}{}
	}
	if len(names) == 0 {
		return
	}
	domains := make([]string, 0, len(names))
	for name := range names {
		domains = append(domains, name)
	}
	sort.Strings(domains)
	_ = s.dnsSyncTrigger(ctx, domains)
}

func (s *Service) SetApplicationReconcileTrigger(trigger ApplicationReconcileTrigger) {
	s.reconcileTrigger = trigger
}

func (s *Service) SetFacilityRuntimeProvider(provider FacilityRuntimeProvider) {
	s.facilityRuntime = provider
}

// BindRunEngineWorker attaches the jobs Controller to the unified RunEngine
// worker so deploy due/wake scanning is owned there, and wires JobRunner so
// claim/Execute goes Manager.Run → Execute → RunJob (ENG-RUN-001 / GAP-030).
// Call before StartOrchestrator. Integration harnesses that only start the
// orchestrator keep the Controller's internal scanLoop and direct RunJob.
func (s *Service) BindRunEngineWorker(worker *tasks.Worker) {
	if s == nil || worker == nil || s.orchestrator == nil {
		return
	}
	s.bindDeployExecute(worker.Service())
	worker.AttachDeploy(s.orchestrator)
	s.orchestrator.SetJobRunner(func(ctx context.Context, jobID string) error {
		return worker.RunDeployJob(ctx, jobID)
	})
}

func (s *Service) lockExecutionEvidence(executionID string) func() {
	if s == nil {
		return func() {}
	}
	key := sha256.Sum256([]byte(strings.TrimSpace(executionID)))
	lock := &s.evidenceLocks[int(key[0])%len(s.evidenceLocks)]
	lock.Lock()
	return lock.Unlock
}

// StartOrchestrator starts the durable AppDB job controller. Runtime
// mutations planned by application triggers are executed by this controller.
func (s *Service) StartOrchestrator(ctx context.Context) error {
	if s == nil || s.orchestrator == nil {
		return controlplane.ErrStoreUnavailable
	}
	return s.orchestrator.Start(ctx)
}

func (s *Service) StopOrchestrator() error {
	if s != nil {
		s.stopEditSessionCleanup()
	}
	if s == nil || s.orchestrator == nil {
		return nil
	}
	return s.orchestrator.Stop()
}

// onOrchestratorJobSucceeded finalizes the AppDB projection after a purge.
// A successful remote purge removes the current instance row; an application
// marked for deletion is then removed once no instance rows remain.
func (s *Service) onOrchestratorJobSucceeded(ctx context.Context, job controlplane.Job, _ controlplane.ReconcileResponse) {
	if s == nil || s.db == nil || job.Action != controlplane.ActionPurge {
		return
	}
	cleanupCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 15*time.Second)
	defer cancel()
	if _, err := orm.RawExec(cleanupCtx, s.db, `DELETE FROM application_instances WHERE id=? AND desired_state='purged'`, job.InstanceID); err != nil {
		logging.From(logging.With(cleanupCtx, logging.Context{Module: "applications"})).Warn("application purge projection cleanup failed", zap.String("app_id", job.ApplicationID), zap.String("instance_id", job.InstanceID), zap.Error(err))
		return
	}
	if _, err := orm.RawExec(cleanupCtx, s.db, `DELETE FROM application_reconcile_states WHERE instance_id=?`, job.InstanceID); err != nil {
		logging.From(logging.With(cleanupCtx, logging.Context{Module: "applications"})).Warn("application reconcile state cleanup failed", zap.String("app_id", job.ApplicationID), zap.String("instance_id", job.InstanceID), zap.Error(err))
	}
	if err := s.deleteApplicationIfRuntimeGone(cleanupCtx, job.ApplicationID); err != nil && !isNotFound(err) {
		logging.From(logging.With(cleanupCtx, logging.Context{Module: "applications"})).Warn("application purge finalization failed", zap.String("app_id", job.ApplicationID), zap.Error(err))
	}
}

// onOrchestratorJobFailed records every Job failure (retryable and terminal)
// against the application reconcile failure counter. Consecutive failures grow
// the exponential backoff (capped at 10m). Config/application failures trip
// reconcile_stopped after ReconcileStopAfterFailures so automatic retries stop;
// node/SSH/Agent unreachable failures keep backing off instead so recovery
// resumes automatically once the node is reachable again.
func (s *Service) onOrchestratorJobFailed(ctx context.Context, job controlplane.Job, response controlplane.ReconcileResponse) {
	if s == nil || s.db == nil || strings.TrimSpace(job.ApplicationID) == "" {
		return
	}
	if err := s.recordApplicationReconcileFailure(ctx, job.ApplicationID, response); err != nil {
		logging.From(logging.With(ctx, logging.Context{Module: "applications"})).Warn("application reconcile failure recording failed", zap.String("app_id", job.ApplicationID), zap.Error(err))
	}
}

func (s *Service) revisionDB() *sql.DB {
	return s.db
}

func NewServiceWithOptions(db *sql.DB, runtimeClient AgentRuntimeClient, taskSvc *tasks.Service, cfg Config, opts ...Option) *Service {
	s := NewService(db, runtimeClient, taskSvc, cfg)
	for _, opt := range opts {
		opt(s)
	}
	return s
}

func (s *Service) currentConfig() Config {
	cfg := s.config
	if s.configProvider != nil {
		next := s.configProvider()
		if next.Namespace != "" {
			cfg.Namespace = next.Namespace
		}
		if next.Region != "" {
			cfg.Region = next.Region
		}
		if next.Datacenter != "" {
			cfg.Datacenter = next.Datacenter
		}
		if next.SaveSessionDir != "" {
			cfg.SaveSessionDir = next.SaveSessionDir
		}
		if next.DataRoot != "" {
			cfg.DataRoot = next.DataRoot
		}
	}
	if cfg.Namespace == "" {
		cfg.Namespace = "default"
	}
	if cfg.Region == "" {
		cfg.Region = "global"
	}
	if cfg.Datacenter == "" {
		cfg.Datacenter = "dc1"
	}
	return cfg
}

func (s *Service) TemplateCatalog(ctx context.Context) (TemplateCatalog, error) {
	catalog := TemplateCatalog{Variables: []TemplateVariableDefinition{
		{Key: "app.id", Category: "application", SpecExpression: "{{ .app.id }}", TemplateExpression: "{{ .app.id }}"},
		{Key: "app.name", Category: "application", SpecExpression: "{{ .app.name }}", TemplateExpression: "{{ .app.name }}"},
		{Key: "app.namespace", Category: "application", SpecExpression: "{{ .app.namespace }}", TemplateExpression: "{{ .app.namespace }}"},
		{Key: "app.generation", Category: "application", SpecExpression: "{{ .app.generation }}", TemplateExpression: "{{ .app.generation }}"},
		{Key: "server.id", Category: "server", SpecExpression: "${node.meta.panel_server_id}", TemplateExpression: `{{ env "PANEL_SERVER_ID" }}`},
		{Key: "server.name", Category: "server", SpecExpression: "${node.meta.panel_server_name}", TemplateExpression: `{{ env "PANEL_SERVER_NAME" }}`},
		{Key: "server.host", Category: "server", SpecExpression: "${node.meta.panel_ssh_host}", TemplateExpression: `{{ .server.host }}`},
		{Key: "server.ssh_host", Category: "server", SpecExpression: "${node.meta.panel_ssh_host}", TemplateExpression: `{{ env "PANEL_SERVER_SSH_HOST" }}`},
		{Key: "server.ssh_port", Category: "server", SpecExpression: "${node.meta.panel_ssh_port}", TemplateExpression: `{{ env "PANEL_SERVER_SSH_PORT" }}`},
		{Key: "server.ssh_username", Category: "server", SpecExpression: "${node.meta.panel_ssh_username}", TemplateExpression: `{{ env "PANEL_SERVER_SSH_USERNAME" }}`},
		{Key: "server.variables.<key>", Category: "server", SpecExpression: "", TemplateExpression: `{{ index .server.variables "<key>" }}`},
	}}
	applicationReferences, err := applicationReferenceDefinitions(ctx, s.db)
	if err != nil {
		return TemplateCatalog{}, err
	}
	catalog.Variables = append(catalog.Variables, applicationReferences...)
	if s.internalFiles != nil {
		files, err := s.internalFiles.InternalFileCatalog(ctx)
		if err != nil {
			return TemplateCatalog{}, err
		}
		catalog.PanelFiles = files
	}
	return catalog, nil
}

func (s *Service) List(ctx context.Context) ([]Application, error) {
	var rows []models.Application
	if err := orm.New(s.db).From("applications").Where("kind<>?", ApplicationKindFacility).And("deletion_requested=0").OrderBy("name ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	routesByApp, err := s.loadReverseProxyRoutesByApp(ctx)
	if err != nil {
		return nil, err
	}
	apps := make([]Application, 0, len(rows))
	for _, m := range rows {
		app := toDomainApplication(m)
		if routes := routesByApp[app.ID]; len(routes) > 0 {
			app.ReverseProxy = routes
		}
		apps = append(apps, app)
	}
	for i := range apps {
		app, err := s.withImageUpdateStatus(ctx, apps[i])
		if err != nil {
			return nil, err
		}
		apps[i] = app
	}
	return apps, nil
}

// ListSummaries is the list-specific read path. It intentionally avoids the
// application detail scanner and enriches runtime state with a fixed number of
// local queries.
func (s *Service) ListSummaries(ctx context.Context, page, pageSize int, query string) (httpx.ListPage[ApplicationSummary], error) {
	base := orm.New(s.db).From("applications").Where("kind<>?", ApplicationKindFacility).And("deletion_requested=0")
	if query != "" {
		term := orm.LikeEscaped(query)
		base.WhereGroup(func(c *orm.Condition) {
			c.Or("name LIKE ? ESCAPE '\\'", term)
			c.Or("image_reference LIKE ? ESCAPE '\\'", term)
			c.Or("namespace LIKE ? ESCAPE '\\'", term)
		})
	}
	total64, err := base.Count(ctx)
	if err != nil {
		return httpx.ListPage[ApplicationSummary]{}, err
	}
	total := int(total64)
	var rows []models.Application
	err = base.Select("id", "name", "enabled", "auto_update_enabled", "reconcile_stopped", "image_reference", "image_update_available", "job_id", "namespace", "last_error", "planning_error_json", "updated_at").
		OrderBy("name ASC", "id ASC").Limit(pageSize).Offset((page-1)*pageSize).All(ctx, &rows)
	if err != nil {
		return httpx.ListPage[ApplicationSummary]{}, err
	}

	summaries := []ApplicationSummary{}
	byID := map[string]int{}
	for _, m := range rows {
		summary := ApplicationSummary{
			ID:                   m.ID,
			Name:                 m.Name,
			Enabled:              m.Enabled,
			AutoUpdateEnabled:    m.AutoUpdateEnabled,
			BackupEnabled:        m.BackupEnabled,
			ReconcileStopped:     m.ReconcileStopped,
			ImageReference:       m.ImageReference,
			ImageUpdateAvailable: m.ImageUpdateAvailable,
			JobID:                m.JobID,
			Namespace:            m.Namespace,
			LastError:            m.LastError,
			PlanningError:        decodePlanningError(m.PlanningErrorJSON),
			UpdatedAt:            m.UpdatedAt,
		}
		byID[summary.ID] = len(summaries)
		summaries = append(summaries, summary)
	}
	if len(summaries) == 0 {
		return httpx.ListPage[ApplicationSummary]{Items: summaries, Total: total, Page: page, PageSize: pageSize}, nil
	}

	pageIDs := make([]any, 0, len(summaries))
	for _, summary := range summaries {
		pageIDs = append(pageIDs, summary.ID)
	}
	statuses := make(map[string][]appruntime.InstanceStatus, len(summaries))
	instanceCounts := make(map[string]int, len(summaries))
	bucketCounts := make(map[string]*InstanceBucketCounts, len(summaries))
	activeServers := make(map[string]map[string]struct{}, len(summaries))
	var instanceRows []models.ApplicationInstance
	if err := orm.New(s.db).From("application_instances").
		Select("application_id", "server_id", "desired_state", "desired_generation", "desired_spec_hash", "status", "observed_state", "observed_source", "observed_generation", "observed_spec_hash").
		AndIn("application_id", pageIDs).All(ctx, &instanceRows); err != nil {
		return httpx.ListPage[ApplicationSummary]{}, err
	}

	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(pageIDs)), ",")
	jobRows, err := s.db.QueryContext(ctx, `SELECT application_id, server_id FROM event_runs
		WHERE type='application_deploy' AND application_id IN (`+placeholders+`) AND status IN ('queued','running','failed_retryable')`, pageIDs...)
	if err != nil {
		return httpx.ListPage[ApplicationSummary]{}, err
	}
	defer jobRows.Close()
	for jobRows.Next() {
		var appID, serverID string
		if err := jobRows.Scan(&appID, &serverID); err != nil {
			return httpx.ListPage[ApplicationSummary]{}, err
		}
		if _, ok := byID[appID]; !ok {
			continue
		}
		if activeServers[appID] == nil {
			activeServers[appID] = map[string]struct{}{}
		}
		activeServers[appID][strings.TrimSpace(serverID)] = struct{}{}
	}
	if err := jobRows.Err(); err != nil {
		return httpx.ListPage[ApplicationSummary]{}, err
	}

	for _, m := range instanceRows {
		status := m.Status
		if strings.TrimSpace(m.ObservedSource) != "" && strings.TrimSpace(m.ObservedState) != "" {
			status = m.ObservedState
		}
		statuses[m.ApplicationID] = append(statuses[m.ApplicationID], appruntime.InstanceStatus{Status: status})
		instanceCounts[m.ApplicationID]++
		if bucketCounts[m.ApplicationID] == nil {
			bucketCounts[m.ApplicationID] = &InstanceBucketCounts{}
		}
		_, hasJob := activeServers[m.ApplicationID][strings.TrimSpace(m.ServerID)]
		appEnabled := false
		if idx, ok := byID[m.ApplicationID]; ok {
			appEnabled = summaries[idx].Enabled
		}
		accumulateBucket(bucketCounts[m.ApplicationID], classifyInstanceBucket(instanceClassifyInput{
			DesiredState:       m.DesiredState,
			ObservedStatus:     status,
			DesiredGeneration:  m.DesiredGeneration,
			ObservedGeneration: m.ObservedGeneration,
			DesiredSpecHash:    m.DesiredSpecHash,
			ObservedSpecHash:   m.ObservedSpecHash,
			HasActiveJob:       hasJob,
			ApplicationEnabled: appEnabled,
		}))
	}

	for i := range summaries {
		// runtimeStatus remains an observed-only compatibility rollup; UI ignores it for the primary badge.
		summaries[i].RuntimeStatus = aggregateRuntimeStatus(summaries[i].Enabled, statuses[summaries[i].ID])
		summaries[i].InstanceCount = instanceCounts[summaries[i].ID]
		if counts := bucketCounts[summaries[i].ID]; counts != nil {
			summaries[i].HealthyInstanceCount = counts.Healthy
			summaries[i].AbnormalInstanceCount = counts.Abnormal
			summaries[i].DeployingInstanceCount = counts.Deploying
		}
	}
	return httpx.ListPage[ApplicationSummary]{Items: summaries, Total: total, Page: page, PageSize: pageSize}, nil
}

func (s *Service) ListWithRuntime(ctx context.Context) ([]Application, error) {
	apps, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	for i := range apps {
		app, err := s.withRuntimeSummary(ctx, apps[i])
		if err != nil {
			return nil, err
		}
		apps[i] = app
	}
	return apps, nil
}

func (s *Service) ListForReconcile(ctx context.Context) ([]Application, error) {
	// Include deletion_requested apps so periodic reconcile can finish purge
	// finalizers after a failed or interrupted delete trigger (APP-LIFE-006).
	// Ordinary List/ListPage keep hiding them from operators.
	var rows []models.Application
	if err := orm.New(s.db).From("applications").OrderBy("kind ASC", "name ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	routesByApp, err := s.loadReverseProxyRoutesByApp(ctx)
	if err != nil {
		return nil, err
	}
	apps := make([]Application, 0, len(rows))
	for _, m := range rows {
		app := toDomainApplication(m)
		if app.Kind != ApplicationKindFacility {
			// 设施应用的 reverse_proxy_routes 行是设施域名路由（target_port 恒
			// 为 0），不属于应用反向代理规则，协调巡检只读取状态字段。
			if routes := routesByApp[app.ID]; len(routes) > 0 {
				app.ReverseProxy = routes
			}
		}
		apps = append(apps, app)
	}
	return apps, nil
}

func (s *Service) Get(ctx context.Context, appID string) (Application, error) {
	app, err := s.getApplication(ctx, appID)
	if err != nil {
		return Application{}, err
	}
	return s.withImageUpdateStatus(ctx, app)
}

func (s *Service) getApplication(ctx context.Context, appID string) (Application, error) {
	var m models.Application
	err := orm.New(s.db).From("applications").Where("id=?", appID).First(ctx, &m)
	if err == sql.ErrNoRows {
		return Application{}, panelerr.NotFound("application")
	}
	if err != nil {
		return Application{}, err
	}
	app := toDomainApplication(m)
	persistentServers, err := s.persistentLocationServerIDs(ctx, appID)
	if err != nil {
		return Application{}, err
	}
	app.PersistentServers = persistentServers
	app.HasPersistentData = len(persistentServers) > 0 || strings.TrimSpace(app.PersistentPath) != ""
	if app.Kind != ApplicationKindFacility {
		// 设施应用（如 facility-reverse-proxy）的 reverse_proxy_routes 行是
		// 设施域名路由，由设施模块管理（target_port 恒为 0，不使用应用目标
		// 端口语义），不得作为应用反向代理规则加载，否则部署规划会在
		// normalizeReverseProxyRules 处把它们当作非法端口拒绝。
		routes, err := s.loadReverseProxyRoutes(ctx, appID)
		if err != nil {
			return Application{}, err
		}
		app.ReverseProxy = routes
	}
	return app, nil
}

func (s *Service) Create(ctx context.Context, in SaveInput) (Application, error) {
	app, _, err := s.createWithFiles(ctx, in, nil, false)
	return app, err
}

func (s *Service) createWithFiles(ctx context.Context, in SaveInput, files []ApplicationFile, deferApply bool) (Application, ApplyHint, error) {
	return s.createWithFilesID(ctx, id.New("app"), in, files, deferApply)
}

func (s *Service) createWithFilesID(ctx context.Context, appID string, in SaveInput, files []ApplicationFile, deferApply bool) (Application, ApplyHint, error) {
	in = stripDeprecatedApplicationConfig(in)
	files = normalizeApplicationFilesForSave(appID, files, time.Now().UTC())
	prepared, err := s.prepareForSave(ctx, in, 1, appID, files)
	if err != nil {
		return Application{}, ApplyHint{}, err
	}
	now := time.Now().UTC()
	enabled := in.Enabled
	if deploymentTargetsEmpty(prepared.deploymentMode, prepared.deploymentServers) {
		enabled = false
	}
	app := Application{
		ID:                appID,
		Kind:              ApplicationKindUser,
		Name:              in.Name,
		Enabled:           enabled,
		AutoUpdateEnabled: resolveAutoUpdateEnabled(in.AutoUpdateEnabled, true),
		BackupEnabled:     resolveAutoUpdateEnabled(in.BackupEnabled, false),
		SpecYAML:          in.SpecYAML,
		PersistentPath:    prepared.persistentPath,
		DeploymentMode:    prepared.deploymentMode,
		DeploymentServers: prepared.deploymentServers,
		ReverseProxy:      prepared.reverseProxy,
		Generation:        1,
		SpecHash:          prepared.hash,
		JobID:             prepared.job.ID,
		Namespace:         s.currentConfig().Namespace,
		CreatedAt:         now,
		UpdatedAt:         now,
	}
	if app.Name == "" {
		app.Name = prepared.spec.Name
	}
	applyPreparedImageReference(&app, "", prepared)
	if app.Enabled {
		job, err := s.finishPreparedRuntimeJob(ctx, app, prepared, files)
		if err != nil {
			return Application{}, ApplyHint{}, err
		}
		prepared.job = job
	}
	hint := ApplyHint{}
	if app.Enabled {
		hint = ApplyHint{Needed: true, Action: ApplyActionDeploy}
	} else if reverseProxyReconcileNeeded(Application{}, app) {
		hint = ApplyHint{Needed: true, Action: ApplyActionDeploy}
	}
	if files == nil {
		if err := s.insertApplicationWithRoutes(ctx, app); err != nil {
			return Application{}, ApplyHint{}, applicationSaveError(err)
		}
		s.insertRevisionBestEffort(ctx, app, prepared.job)
		s.notifyProxyDNSSync(ctx, nil, app.ReverseProxy)
		if !deferApply {
			if hint.Action == ApplyActionDeploy && app.Enabled {
				if err := s.triggerApplicationReconcile(ctx, app, prepared.job, "application_save", "Syncing application "+app.Name); err != nil {
					return Application{}, ApplyHint{}, err
				}
			}
			if err := s.reconcileReverseProxyIfNeeded(ctx, Application{}, app); err != nil {
				return Application{}, ApplyHint{}, err
			}
		}
		out, err := s.Get(ctx, app.ID)
		return out, hint, err
	}
	if err := s.commitApplicationState(ctx, app, files, prepared.job, true, true); err != nil {
		return Application{}, ApplyHint{}, applicationSaveError(err)
	}
	s.notifyProxyDNSSync(ctx, nil, app.ReverseProxy)
	if !deferApply {
		if hint.Action == ApplyActionDeploy && app.Enabled {
			if err := s.triggerApplicationReconcile(ctx, app, prepared.job, "application_save", "Syncing application "+app.Name); err != nil {
				return Application{}, ApplyHint{}, err
			}
		}
		if err := s.reconcileReverseProxyIfNeeded(ctx, Application{}, app); err != nil {
			return Application{}, ApplyHint{}, err
		}
	}
	out, err := s.Get(ctx, app.ID)
	return out, hint, err
}

func (s *Service) Update(ctx context.Context, appID string, in SaveInput) (Application, error) {
	app, _, err := s.updateWithFiles(ctx, appID, in, nil)
	return app, err
}

func (s *Service) updateWithFiles(ctx context.Context, appID string, in SaveInput, files []ApplicationFile) (Application, ApplyHint, error) {
	return s.updateWithFilesVersioned(ctx, appID, 0, false, in, files, false)
}

func (s *Service) updateWithFilesIfVersion(ctx context.Context, appID string, expectedVersion int, in SaveInput, files []ApplicationFile) (Application, ApplyHint, error) {
	return s.updateWithFilesVersioned(ctx, appID, expectedVersion, true, in, files, true)
}

func (s *Service) updateWithFilesVersioned(ctx context.Context, appID string, expectedVersion int, enforceVersion bool, in SaveInput, files []ApplicationFile, deferApply bool) (Application, ApplyHint, error) {
	in = stripDeprecatedApplicationConfig(in)
	current, err := s.getApplication(ctx, appID)
	if err != nil {
		return Application{}, ApplyHint{}, err
	}
	storedImageReference := current.ImageReference
	current, err = s.withImageUpdateStatus(ctx, current)
	if err != nil {
		return Application{}, ApplyHint{}, err
	}
	if enforceVersion && current.Version != expectedVersion {
		return Application{}, ApplyHint{}, resourceVersionConflict(expectedVersion, current.Version)
	}
	var currentFiles []ApplicationFile
	if files != nil {
		currentFiles, err = s.listFiles(ctx, appID, false)
		if err != nil {
			return Application{}, ApplyHint{}, err
		}
		files = normalizeApplicationFilesForSave(appID, files, time.Now().UTC())
	}
	generation := current.Generation
	prepared, err := s.prepareForSave(ctx, in, generation, appID, files)
	if err != nil {
		return Application{}, ApplyHint{}, err
	}
	if prepared.hash != current.SpecHash {
		generation++
		prepared, err = s.prepareForSave(ctx, in, generation, appID, files)
		if err != nil {
			return Application{}, ApplyHint{}, err
		}
	}
	app := current
	app.Name = in.Name
	if app.Name == "" {
		app.Name = prepared.spec.Name
	}
	enabled := in.Enabled
	if deploymentTargetsEmpty(prepared.deploymentMode, prepared.deploymentServers) {
		enabled = false
	}
	app.Enabled = enabled
	app.AutoUpdateEnabled = resolveAutoUpdateEnabled(in.AutoUpdateEnabled, current.AutoUpdateEnabled)
	app.BackupEnabled = resolveAutoUpdateEnabled(in.BackupEnabled, current.BackupEnabled)
	app.SpecYAML = in.SpecYAML
	app.PersistentPath = prepared.persistentPath
	app.DeploymentMode = prepared.deploymentMode
	app.DeploymentServers = prepared.deploymentServers
	app.ReverseProxy = prepared.reverseProxy
	app.Generation = generation
	app.SpecHash = prepared.hash
	app.JobID = prepared.job.ID
	app.Namespace = s.currentConfig().Namespace
	app.UpdatedAt = time.Now().UTC()
	applyPreparedImageReference(&app, storedImageReference, prepared)
	imageReferenceDirty := app.ImageReference != storedImageReference
	configurationChanged := !applicationUserConfigurationEqual(current, app)
	if files != nil && !applicationFileSetsMatch(currentFiles, files) {
		configurationChanged = true
	}
	targetsChanged := !deploymentTargetSetEqual(current.DeploymentMode, current.DeploymentServers, app.DeploymentMode, app.DeploymentServers)
	missingTargets, err := s.hasMissingSelectedDeploymentInstances(ctx, app)
	if err != nil {
		return Application{}, ApplyHint{}, err
	}
	// Deploy when the rendered hash changes, when selected targets expand/shrink
	// (including hash/JSON desync after server pruning), or when an enabled
	// selected app is missing instance rows for desired servers. Spec hash alone
	// is not enough: a no-op re-save must still request planning so newly
	// selected nodes cannot stay forever without application_instances.
	shouldDeploy := app.Enabled && (!current.Enabled || prepared.hash != current.SpecHash || targetsChanged || missingTargets)
	shouldStop := current.Enabled && !app.Enabled
	proxyNeeded := reverseProxyReconcileNeeded(current, app)
	hint := ApplyHint{}
	switch {
	case shouldStop:
		hint = ApplyHint{Needed: true, Action: ApplyActionStop}
	case shouldDeploy:
		hint = ApplyHint{Needed: true, Action: ApplyActionDeploy}
	case proxyNeeded:
		hint = ApplyHint{Needed: true, Action: ApplyActionDeploy}
	}
	if shouldDeploy {
		job, err := s.finishPreparedRuntimeJob(ctx, app, prepared, files)
		if err != nil {
			return Application{}, ApplyHint{}, err
		}
		prepared.job = job
	}
	if files == nil {
		if configurationChanged {
			var updateErr error
			if enforceVersion {
				updateErr = s.updateApplicationWithRoutesIfVersion(ctx, app, expectedVersion)
			} else {
				updateErr = s.updateApplicationWithRoutes(ctx, app)
			}
			if updateErr != nil {
				return Application{}, ApplyHint{}, applicationSaveError(updateErr)
			}
			s.notifyProxyDNSSync(ctx, current.ReverseProxy, app.ReverseProxy)
		} else if enforceVersion {
			// A derived-only save must still prove its base version inside the
			// write transaction. Checking it only before the write lets two
			// concurrent commits both pass and silently overwrite each other.
			if err := s.updateApplicationDerivedIfVersion(ctx, app, expectedVersion); err != nil {
				return Application{}, ApplyHint{}, applicationSaveError(err)
			}
		} else if err := s.updateApplicationDerived(ctx, app); err != nil {
			return Application{}, ApplyHint{}, err
		}
		if prepared.hash != current.SpecHash {
			s.insertRevisionBestEffort(ctx, app, prepared.job)
		}
		if !deferApply {
			if shouldDeploy || shouldStop {
				if err := s.triggerApplicationReconcile(ctx, app, prepared.job, "application_save", "Syncing application "+app.Name); err != nil {
					return Application{}, ApplyHint{}, err
				}
			}
			if err := s.reconcileReverseProxyIfNeeded(ctx, current, app); err != nil {
				return Application{}, ApplyHint{}, err
			}
		}
		s.refreshReferencesAfterRename(ctx, current, app)
		out, err := s.Get(ctx, app.ID)
		return out, hint, err
	}
	if err := s.commitApplicationStateVersioned(ctx, app, files, prepared.job, false, prepared.hash != current.SpecHash, expectedVersion, enforceVersion, configurationChanged); err != nil {
		return Application{}, ApplyHint{}, applicationSaveError(err)
	}
	if !configurationChanged && imageReferenceDirty {
		if err := s.updateApplicationDerived(ctx, app); err != nil {
			return Application{}, ApplyHint{}, err
		}
	}
	if configurationChanged {
		s.notifyProxyDNSSync(ctx, current.ReverseProxy, app.ReverseProxy)
	}
	if !deferApply {
		if shouldDeploy || shouldStop {
			if err := s.triggerApplicationReconcile(ctx, app, prepared.job, "application_save", "Syncing application "+app.Name); err != nil {
				return Application{}, ApplyHint{}, err
			}
		}
		if err := s.reconcileReverseProxyIfNeeded(ctx, current, app); err != nil {
			return Application{}, ApplyHint{}, err
		}
	}
	s.refreshReferencesAfterRename(ctx, current, app)
	out, err := s.Get(ctx, app.ID)
	return out, hint, err
}

// finishPreparedRuntimeJob attaches managed files and deployment targets onto
// the already-rendered prepare() job instead of re-running template decode.
func (s *Service) finishPreparedRuntimeJob(ctx context.Context, app Application, prepared preparedApplication, files []ApplicationFile) (appruntime.Spec, error) {
	var err error
	if files == nil {
		files, err = s.listFiles(ctx, app.ID, true)
		if err != nil {
			return appruntime.Spec{}, err
		}
	}
	data, err := s.templateData(ctx, app, files, nil)
	if err != nil {
		return appruntime.Spec{}, err
	}
	job, err := s.attachFiles(ctx, prepared.job, prepared.spec, files, data)
	if err != nil {
		return appruntime.Spec{}, err
	}
	job, err = applyDeploymentTargets(job, app)
	if err != nil {
		return appruntime.Spec{}, panelerr.Validation("application_deployment_targets_invalid", err.Error())
	}
	return job, nil
}

func (s *Service) refreshReferencesAfterRename(ctx context.Context, before, after Application) {
	if strings.TrimSpace(before.Name) == strings.TrimSpace(after.Name) {
		return
	}
	if _, err := s.RedeployChangedApplications(ctx); err != nil {
		// The source rename is already committed at this point. Keep the save
		// result truthful and leave dependency refresh retryable through the
		// regular application refresh path instead of reporting a rollback.
		logging.From(logging.With(ctx, logging.Context{Module: "applications"})).Warn("application reference refresh failed", zap.String("source_app_id", after.ID), zap.Error(err))
	}
}

func applicationUserConfigurationEqual(left, right Application) bool {
	leftRaw, err1 := json.Marshal(saveInputFromApplication(left))
	rightRaw, err2 := json.Marshal(saveInputFromApplication(right))
	return err1 == nil && err2 == nil && string(leftRaw) == string(rightRaw)
}

func resourceVersionConflict(expected, current int) error {
	return panelerr.WithDetails(panelerr.Conflict("resource_version_conflict", "application changed while editing"), map[string]any{
		"expectedVersion": strconv.Itoa(expected),
		"currentVersion":  strconv.Itoa(current),
	})
}

func (s *Service) Delete(ctx context.Context, appID string, confirmPersistentDataDeletion bool) error {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return err
	}
	persistentServers := append([]string(nil), app.PersistentServers...)
	if app.HasPersistentData && !confirmPersistentDataDeletion {
		return panelerr.Conflict("application_persistent_delete_confirmation_required", "Deleting this application requires confirmation because persistent data may exist")
	}
	for _, serverID := range persistentServers {
		if s.servers == nil {
			return panelerr.Validation("server_provider_unavailable", "Server provider is unavailable")
		}
		if _, err := s.servers.Get(ctx, serverID); err != nil {
			return err
		}
	}
	previousRoutes := append([]ReverseProxyRule(nil), app.ReverseProxy...)
	app.Enabled = false
	app.DeletionRequested = true
	app.UpdatedAt = time.Now().UTC()
	if err := s.updateApplicationLifecycleFlags(ctx, app.ID, false, true); err != nil {
		return err
	}
	s.notifyProxyDNSSync(ctx, previousRoutes, nil)
	if instances, err := s.runtimeInstances(ctx, app.ID); err != nil {
		return err
	} else if len(instances) == 0 && len(persistentServers) == 0 {
		if err := orm.New(s.db).From("applications").Where("id=?", app.ID).And("deletion_requested=1").Delete(ctx); err != nil {
			return err
		}
		s.removeApplicationFileBlobs(app.ID)
		return s.reconcileReverseProxy(ctx)
	}
	// Plan purge Jobs durably in this request (same pattern as Deploy/Restart).
	// Flags are not rolled back on failure; ListForReconcile still surfaces the
	// app so a later periodic pass can finish the finalizer.
	if _, err := s.PlanApplicationDeployment(ctx, DeploymentPlanRequest{
		ApplicationID:       app.ID,
		Force:               true,
		Purge:               true,
		Manual:              true,
		TriggerType:         "application_delete",
		TriggerResourceType: "application",
		TriggerResourceID:   app.ID,
		Reason:              "application_delete",
	}); err != nil {
		return err
	}
	return s.reconcileReverseProxy(ctx)
}

func (s *Service) Validate(ctx context.Context, appID string) (ValidationResult, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return ValidationResult{}, err
	}
	_, issues, err := s.renderApplication(ctx, app)
	if err != nil || len(issues) > 0 {
		return validationResult(issues), err
	}
	return validationResult(issues), nil
}

func (s *Service) RunImageCheckTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	appID := firstNonEmpty(task.ResourceID, task.ServerID, task.NodeID)
	if appID == "" {
		return panelerr.Validation("application_task_resource_required", "Application task resource is required")
	}
	app, err := s.checkImageUpdate(ctx, appID)
	if err != nil {
		return err
	}
	if s.tasks == nil {
		return nil
	}
	return s.tasks.Complete(ctx, task.ID, "Checked image for "+app.Name)
}

// RefreshImageUpdates 为所有已部署的用户应用创建 application_image_check 任务并
// 异步派发，供自动更新协调任务在“刷新阶段”更新 ImageUpdateAvailable 后决定
// 哪些应用需要升级。入口代理设施镜像由 facilityapps 自己的检查任务处理，这里
// 跳过，避免同一镜像被两条链路重复检查。返回本次关联的任务 ID（含已存在的
// 并发去重任务），调用方用于有界等待。
func (s *Service) RefreshImageUpdates(ctx context.Context) ([]string, error) {
	if s == nil || s.tasks == nil {
		return nil, nil
	}
	apps, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	ids := make([]string, 0, len(apps))
	for _, app := range apps {
		if !app.Enabled || app.ID == FacilityProxyApplicationID {
			continue
		}
		if strings.TrimSpace(app.ImageReference) == "" {
			continue
		}
		task, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
			Type:         TaskTypeImageCheck,
			ResourceType: "application",
			ResourceID:   app.ID,
			TriggerType:  "scheduler",
			Summary:      "Checking image for " + app.Name,
		}, tasks.Trigger{Type: "scheduler", Periodic: true})
		if err != nil {
			logging.From(ctx).Warn("application image check could not be created",
				zap.String("app_id", app.ID), zap.Error(err))
			continue
		}
		ids = append(ids, task.ID)
		if !created {
			continue
		}
		go func(t tasks.Task) {
			defer s.tasks.FinishExecution(t.ID)
			if err := tasks.NewManager(s.tasks).Run(context.Background(), t); err != nil {
				logging.From(logging.Background("applications")).Warn("application image check failed to run",
					zap.String("task_id", t.ID), zap.Error(err))
			}
		}(task)
	}
	return ids, nil
}

func (s *Service) checkImageUpdate(ctx context.Context, appID string) (Application, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return Application{}, err
	}
	app, err = s.refreshApplicationSnapshot(ctx, app)
	if err != nil {
		return Application{}, err
	}
	result, checkedAt, resolveErr := s.resolveApplicationImage(ctx, app)
	app.ImageCheckedAt = &checkedAt
	if result.Reference != "" {
		if app.ImageReference != "" && app.ImageReference != result.Reference {
			app.ImageDigest = ""
		}
		app.ImageReference = result.Reference
	}
	if resolveErr != nil {
		app.ImageLastError = resolveErr.Error()
		app.UpdatedAt = time.Now().UTC()
		if err := s.updateApplicationDerived(ctx, app); err != nil {
			return Application{}, err
		}
		return s.Get(ctx, app.ID)
	}
	app.ImageLatestDigest = result.Digest
	if app.ImageDigest == "" {
		app.ImageDigest = result.Digest
	}
	app.ImageUpdateAvailable = app.ImageDigest != "" && result.Digest != "" && app.ImageDigest != result.Digest
	app.ImageLastError = ""
	app.UpdatedAt = time.Now().UTC()
	if err := s.updateApplicationDerived(ctx, app); err != nil {
		return Application{}, err
	}
	return s.Get(ctx, app.ID)
}

func (s *Service) UpdateImage(ctx context.Context, appID string) (OperationResult, error) {
	app, job, err := s.prepareImageUpdate(ctx, appID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.triggerApplicationReconcile(ctx, app, job, "application_image_update", "Updating image for "+app.Name); err != nil {
		return OperationResult{}, err
	}
	if err := s.markApplicationImageTargetsCurrent(ctx, app); err != nil {
		return OperationResult{}, err
	}
	if err := s.reconcileReverseProxy(ctx); err != nil {
		return OperationResult{}, err
	}
	app, _ = s.withImageUpdateStatus(ctx, app)
	return OperationResult{EvalID: app.LastEvalID, Application: app}, nil
}

func (s *Service) RunImageUpdateTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	appID := firstNonEmpty(task.ResourceID, task.ServerID, task.NodeID)
	if appID == "" {
		return panelerr.Validation("application_task_resource_required", "Application task resource is required")
	}
	if s.tasks != nil && task.ID != "" {
		if err := s.tasks.Start(ctx, task.ID); err != nil {
			return err
		}
	}
	app, job, err := s.prepareImageUpdate(ctx, appID)
	if err != nil {
		return err
	}
	if err := s.triggerApplicationReconcile(ctx, app, job, "application_image_update", "Updating image for "+app.Name); err != nil {
		return err
	}
	if err := s.markApplicationImageTargetsCurrent(ctx, app); err != nil {
		return err
	}
	if err := s.reconcileReverseProxy(ctx); err != nil {
		return err
	}
	if s.tasks != nil && task.ID != "" {
		return s.tasks.Complete(ctx, task.ID, "Application image update planned")
	}
	return nil
}

func (s *Service) prepareImageUpdate(ctx context.Context, appID string) (Application, appruntime.Spec, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) && app.Enabled {
		if disableErr := s.forceDisableApplication(ctx, app, "zero_deployment_servers"); disableErr != nil {
			return Application{}, appruntime.Spec{}, disableErr
		}
		app.Enabled = false
	}
	if !app.Enabled {
		return Application{}, appruntime.Spec{}, panelerr.Conflict("application_disabled", "enable the application before updating its image")
	}
	app, err = s.refreshApplicationSnapshot(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	result, checkedAt, err := s.resolveApplicationImage(ctx, app)
	if err != nil {
		app.ImageCheckedAt = &checkedAt
		app.ImageLastError = err.Error()
		app.UpdatedAt = time.Now().UTC()
		_ = s.updateApplicationDerived(ctx, app)
		return Application{}, appruntime.Spec{}, err
	}
	app.Generation++
	app.ImageReference = result.Reference
	app.ImageDigest = result.Digest
	app.ImageLatestDigest = result.Digest
	app.ImageCheckedAt = &checkedAt
	app.ImageUpdateAvailable = false
	app.ImageLastError = ""
	app.UpdatedAt = time.Now().UTC()
	job, issues, err := s.renderApplication(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if len(issues) > 0 {
		return Application{}, appruntime.Spec{}, applicationValidationError(issues)
	}
	targets, err := s.deploymentTargets(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if len(targets) == 0 {
		return Application{}, appruntime.Spec{}, panelerr.Validation("application_no_runtime_targets", "No agent runtime targets are available")
	}
	if err := s.updateApplicationDerived(ctx, app); err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	s.insertRevisionBestEffort(ctx, app, job)
	return app, job, nil
}

func (s *Service) markApplicationImageTargetsCurrent(ctx context.Context, app Application) error {
	if strings.TrimSpace(app.ImageDigest) == "" {
		return nil
	}
	instances, err := s.runtimeInstances(ctx, app.ID)
	if err != nil {
		return err
	}
	checkedAt := time.Now().UTC()
	if app.ImageCheckedAt != nil && !app.ImageCheckedAt.IsZero() {
		checkedAt = *app.ImageCheckedAt
	}
	for _, instance := range instances {
		references := imageReferenceCandidates(instance.RuntimeSpec.Image, app.ImageReference)
		if len(references) == 0 {
			continue
		}
		for _, reference := range references {
			if _, err := orm.RawExec(ctx, s.db, `INSERT INTO image_updates(server_id,reference,local_digest,latest_digest,update_available,last_error,checked_at)
			VALUES(?,?,?,?,0,'',?)
			ON CONFLICT(server_id,reference) DO UPDATE SET
				local_digest=excluded.local_digest,
				latest_digest=excluded.latest_digest,
				update_available=0,
				last_error='',
				checked_at=excluded.checked_at`,
				instance.ServerID, reference, app.ImageDigest, app.ImageDigest, formatTime(checkedAt)); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Service) Deploy(ctx context.Context, appID string) (OperationResult, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return OperationResult{}, err
	}
	if deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) {
		if app.Enabled {
			_ = s.forceDisableApplication(ctx, app, "zero_deployment_servers")
		}
		return OperationResult{}, panelerr.Validation("application_deployment_servers_required", "select at least one deployment server")
	}
	app, err = s.enableApplicationForDeploy(ctx, app)
	if err != nil {
		return OperationResult{}, err
	}
	plan, err := s.PlanApplicationDeployment(ctx, DeploymentPlanRequest{
		ApplicationID:       app.ID,
		Manual:              true,
		TriggerType:         "application_sync",
		TriggerResourceType: "application",
		TriggerResourceID:   app.ID,
		Reason:              "application_sync",
	})
	if err != nil {
		return OperationResult{}, err
	}
	if len(app.ReverseProxy) > 0 {
		if err := s.reconcileReverseProxyIfNeeded(ctx, Application{}, app); err != nil {
			return OperationResult{}, err
		}
	}
	app, err = s.Get(ctx, appID)
	if err != nil {
		return OperationResult{}, err
	}
	// The response is the planning receipt only. Reading runtime state here would
	// fan out one synchronous Agent RuntimeStatus call per instance inside the
	// HTTP request; callers read /runtime (AppDB observed snapshot) separately.
	return OperationResult{DeploymentID: firstString(plan.JobIDs), NoChange: len(plan.JobIDs) == 0, Application: app}, nil
}

// RunDeploymentProjectionTask keeps old target-task rows readable without
// allowing them to own runtime execution in a production process. New code
// persists an AppDB Job and the orchestrator performs the only RuntimeReconcile
// call. The legacy executor remains available when a service is constructed by
// migration/compatibility tests before the controller is started.

func (s *Service) prepareDeploy(ctx context.Context, appID string) (Application, appruntime.Spec, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	app, err = s.refreshApplicationSnapshot(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	job, issues, err := s.renderApplication(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if len(issues) > 0 {
		return Application{}, appruntime.Spec{}, applicationValidationError(issues)
	}
	targets, err := s.deploymentTargets(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if len(targets) == 0 {
		return Application{}, appruntime.Spec{}, panelerr.Validation("application_no_runtime_targets", "No agent runtime targets are available")
	}
	return app, job, nil
}

func (s *Service) enableApplicationForDeploy(ctx context.Context, app Application) (Application, error) {
	if deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) {
		if app.Enabled {
			_ = s.forceDisableApplication(ctx, app, "zero_deployment_servers")
		}
		return app, panelerr.Validation("application_deployment_servers_required", "select at least one deployment server")
	}
	if app.Enabled {
		return app, nil
	}
	if app.DeletionRequested {
		return app, panelerr.Conflict("application_deletion_requested", "Application deletion is already requested")
	}
	app.Enabled = true
	app.UpdatedAt = time.Now().UTC()
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return app, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := s.updateApplicationWithExecIfVersion(ctx, tx, app, app.Version); err != nil {
		return app, err
	}
	if err := tx.Commit(); err != nil {
		return app, err
	}
	app.Version++
	return app, nil
}

func (s *Service) RedeployChangedApplications(ctx context.Context) (int, error) {
	apps, err := s.List(ctx)
	if err != nil {
		return 0, err
	}
	redeployed := 0
	for _, app := range apps {
		changed, refreshed, spec, err := s.prepareChangedApplicationRefresh(ctx, app)
		if err != nil {
			return redeployed, err
		}
		if !changed {
			continue
		}
		if err := s.triggerApplicationReconcile(ctx, refreshed, spec, "application_refresh", "Refreshing application "+refreshed.Name); err != nil {
			return redeployed, err
		}
		redeployed++
	}
	if redeployed > 0 {
		if err := s.reconcileReverseProxy(ctx); err != nil {
			return redeployed, err
		}
	}
	return redeployed, nil
}

func (s *Service) RunRefreshTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	appID := firstNonEmpty(task.ResourceID, task.ServerID, task.NodeID)
	if appID == "" {
		return panelerr.Validation("application_task_resource_required", "Application task resource is required")
	}
	if s.tasks != nil && task.ID != "" {
		if err := s.tasks.Start(ctx, task.ID); err != nil {
			return err
		}
	}
	app, err := s.Get(ctx, appID)
	if err != nil {
		return err
	}
	changed, refreshed, spec, err := s.prepareChangedApplicationRefresh(ctx, app)
	if err != nil {
		return err
	}
	if !changed {
		if s.tasks == nil {
			return nil
		}
		return s.tasks.Complete(ctx, task.ID, "Application refresh not needed")
	}
	if err := s.triggerApplicationReconcile(ctx, refreshed, spec, "application_refresh", "Refreshing application "+refreshed.Name); err != nil {
		return err
	}
	if err := s.reconcileReverseProxy(ctx); err != nil {
		return err
	}
	if s.tasks != nil && task.ID != "" {
		return s.tasks.Complete(ctx, task.ID, "Application refresh planned")
	}
	return nil
}

func (s *Service) prepareChangedApplicationRefresh(ctx context.Context, app Application) (bool, Application, appruntime.Spec, error) {
	if !app.Enabled {
		return false, app, appruntime.Spec{}, nil
	}
	beforeHash := app.SpecHash
	refreshed, err := s.refreshApplicationSnapshot(ctx, app)
	if err != nil {
		return false, Application{}, appruntime.Spec{}, err
	}
	if refreshed.SpecHash == beforeHash {
		return false, refreshed, appruntime.Spec{}, nil
	}
	spec, issues, err := s.renderApplication(ctx, refreshed)
	if err != nil {
		return false, Application{}, appruntime.Spec{}, err
	}
	if len(issues) > 0 {
		return false, Application{}, appruntime.Spec{}, applicationValidationError(issues)
	}
	targets, err := s.deploymentTargets(ctx, refreshed)
	if err != nil {
		return false, Application{}, appruntime.Spec{}, err
	}
	if len(targets) == 0 {
		return false, Application{}, appruntime.Spec{}, panelerr.Validation("application_no_runtime_targets", "No agent runtime targets are available")
	}
	refreshed.UpdatedAt = time.Now().UTC()
	if err := s.updateApplicationDerived(ctx, refreshed); err != nil {
		return false, Application{}, appruntime.Spec{}, err
	}
	return true, refreshed, spec, nil
}

func (s *Service) RedeployEnabledApplications(ctx context.Context) (int, error) {
	apps, err := s.List(ctx)
	if err != nil {
		return 0, err
	}
	redeployed := 0
	for _, app := range apps {
		if !app.Enabled {
			continue
		}
		refreshed, _, err := s.prepareEnabledApplicationRedeploy(ctx, app)
		if err != nil {
			return redeployed, err
		}
		if err := s.triggerApplicationReconcileWithPayload(ctx, refreshed.ID, "application_redeploy", map[string]any{
			"applicationIds": []string{refreshed.ID},
			"force":          true,
			"reason":         "application_redeploy",
		}); err != nil {
			return redeployed, err
		}
		redeployed++
	}
	return redeployed, nil
}

func (s *Service) prepareEnabledApplicationRedeploy(ctx context.Context, app Application) (Application, appruntime.Spec, error) {
	refreshed, err := s.refreshApplicationSnapshot(ctx, app)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	spec, issues, err := s.renderApplication(ctx, refreshed)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if len(issues) > 0 {
		return Application{}, appruntime.Spec{}, applicationValidationError(issues)
	}
	targets, err := s.deploymentTargets(ctx, refreshed)
	if err != nil {
		return Application{}, appruntime.Spec{}, err
	}
	if len(targets) == 0 {
		return Application{}, appruntime.Spec{}, panelerr.Validation("application_no_runtime_targets", "No agent runtime targets are available")
	}
	return refreshed, spec, nil
}

func (s *Service) Stop(ctx context.Context, appID string, purge bool) (OperationResult, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return OperationResult{}, err
	}
	app.Enabled = false
	app.UpdatedAt = time.Now().UTC()
	if err := s.updateApplicationLifecycleFlags(ctx, app.ID, false, false); err != nil {
		return OperationResult{}, err
	}
	// Plan stop/purge Jobs in this request (same pattern as Deploy/Restart/Delete).
	// enabled=false is not rolled back on planning failure; periodic drift still
	// sees desired=running instances on disabled apps and reconverges.
	plan, err := s.PlanApplicationDeployment(ctx, DeploymentPlanRequest{
		ApplicationID:       app.ID,
		Force:               true,
		Purge:               purge,
		Manual:              true,
		TriggerType:         "application_stop",
		TriggerResourceType: "application",
		TriggerResourceID:   app.ID,
		Reason:              "application_stop",
	})
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.reconcileReverseProxyIfNeeded(ctx, Application{Enabled: true, ReverseProxy: app.ReverseProxy, DeploymentServers: app.DeploymentServers, Name: app.Name, DeploymentMode: app.DeploymentMode, SpecHash: app.SpecHash}, app); err != nil {
		return OperationResult{}, err
	}
	return OperationResult{DeploymentID: firstString(plan.JobIDs), Application: app}, nil
}

func (s *Service) RunStopTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	appID := firstNonEmpty(task.ResourceID, task.ServerID, task.NodeID)
	if appID == "" {
		return panelerr.Validation("application_task_resource_required", "Application task resource is required")
	}
	if s.tasks != nil && task.ID != "" {
		if err := s.tasks.Start(ctx, task.ID); err != nil {
			return err
		}
	}
	opts, err := stopTaskOptions(task)
	if err != nil {
		return err
	}
	result, err := s.Stop(ctx, appID, opts.purge)
	if err != nil {
		return err
	}
	if s.tasks != nil && task.ID != "" {
		return s.tasks.Complete(ctx, task.ID, firstNonEmpty(result.DeploymentID, "Application stop planned"))
	}
	return nil
}

func (s *Service) Restart(ctx context.Context, appID string) (OperationResult, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return OperationResult{}, err
	}
	if deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) {
		if app.Enabled {
			_ = s.forceDisableApplication(ctx, app, "zero_deployment_servers")
		}
		return OperationResult{}, panelerr.Validation("application_deployment_servers_required", "select at least one deployment server")
	}
	plan, err := s.PlanApplicationDeployment(ctx, DeploymentPlanRequest{
		ApplicationID: app.ID,
		Force:         true,
		Manual:        true,
		TriggerType:   "application_restart",
		Reason:        "application_restart",
	})
	if err != nil {
		return OperationResult{}, err
	}
	// Planning receipt only; runtime state is read from /runtime.
	return OperationResult{DeploymentID: firstString(plan.JobIDs), Application: app}, nil
}

func (s *Service) RunRestartTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	appID := firstNonEmpty(task.ResourceID, task.ServerID, task.NodeID)
	if appID == "" {
		return panelerr.Validation("application_task_resource_required", "Application task resource is required")
	}
	result, err := s.Restart(ctx, appID)
	if err != nil {
		return err
	}
	if s.tasks != nil && task.ID != "" {
		return s.tasks.Complete(ctx, task.ID, firstNonEmpty(result.DeploymentID, "Application restart planned"))
	}
	return nil
}

func (s *Service) Runtime(ctx context.Context, appID string) (ApplicationRuntime, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return ApplicationRuntime{}, err
	}
	out := ApplicationRuntime{
		ApplicationID: app.ID,
		PlanningError: app.PlanningError,
		RuntimeID:     app.JobID,
		Status:        appruntime.StatusStopped,
		ObservedAt:    time.Now().UTC(),
	}
	var rows []models.ApplicationInstance
	if err := orm.New(s.db).From("application_instances").Where("application_id=?", app.ID).OrderBy("server_id ASC").All(ctx, &rows); err != nil {
		return ApplicationRuntime{}, err
	}
	instances := make([]appruntime.Instance, 0, len(rows))
	for _, m := range rows {
		instances = append(instances, toRuntimeInstance(m))
	}
	statuses := s.refreshInstanceStatuses(ctx, instances)
	opsByServer, err := s.instanceOperationsByServer(ctx, app.ID)
	if err != nil {
		return ApplicationRuntime{}, err
	}
	counts := InstanceBucketCounts{}
	out.Instances = make([]RuntimeInstance, 0, len(rows))
	observedOnly := make([]appruntime.InstanceStatus, 0, len(rows))
	for i, m := range rows {
		status := statuses[i]
		op := opsByServer[strings.TrimSpace(m.ServerID)]
		out.Instances = append(out.Instances, RuntimeInstance{InstanceStatus: status, Operation: op})
		observedOnly = append(observedOnly, status)
		accumulateBucket(&counts, classifyInstanceBucket(instanceClassifyInput{
			DesiredState:       m.DesiredState,
			ObservedStatus:     status.Status,
			DesiredGeneration:  m.DesiredGeneration,
			ObservedGeneration: m.ObservedGeneration,
			DesiredSpecHash:    m.DesiredSpecHash,
			ObservedSpecHash:   m.ObservedSpecHash,
			HasActiveJob:       op != nil && isActiveDeployJobStatus(op.Status),
			ApplicationEnabled: app.Enabled,
		}))
	}
	out.HealthyInstanceCount = counts.Healthy
	out.AbnormalInstanceCount = counts.Abnormal
	out.DeployingInstanceCount = counts.Deploying
	out.Status = aggregateRuntimeStatus(app.Enabled, observedOnly)
	// Deprecated app-level operation: worst/current active node echo for compatibility.
	out.Operation = firstActiveOrFailedOperation(out.Instances)
	return out, nil
}

func (s *Service) withRuntimeSummary(ctx context.Context, app Application) (Application, error) {
	runtime, err := s.Runtime(ctx, app.ID)
	if err != nil {
		return Application{}, err
	}
	app.RuntimeStatus = runtime.Status
	app.PlanningError = runtime.PlanningError
	return app, nil
}

func firstActiveOrFailedOperation(instances []RuntimeInstance) *LifecycleOperation {
	var failed *LifecycleOperation
	for i := range instances {
		op := instances[i].Operation
		if op == nil {
			continue
		}
		if isActiveDeployJobStatus(op.Status) {
			return op
		}
		if deployStatusToJobState(op.Status) == controlplane.JobFailed && failed == nil {
			failed = op
		}
	}
	return failed
}

func lifecycleOperationFromTask(appID string, row models.Task) LifecycleOperation {
	updatedAt := row.CreatedAt
	if row.UpdatedAt != nil {
		updatedAt = row.UpdatedAt.UTC()
	}
	op := LifecycleOperation{
		ID:            row.ID,
		OperationID:   row.IntentID,
		ExecutionID:   row.ExecutionID,
		ApplicationID: appID,
		Type:          row.Action,
		Status:        deployStatusToJobState(row.Status),
		Generation:    row.DesiredGeneration,
		SpecHash:      row.DesiredSpecHash,
		Trigger:       row.TriggerType,
		Stage:         row.LastStage,
		Attempt:       row.Attempts,
		NextRunAt:     row.NextRunAt,
		Error:         row.ErrorMessage,
		ErrorCode:     row.ErrorCode,
		ErrorClass:    row.ErrorClass,
		ErrorDetail:   row.ErrorDetail,
		CreatedAt:     row.CreatedAt,
		UpdatedAt:     updatedAt,
	}
	if strings.TrimSpace(row.ErrorClass) == "uncertainty" {
		op.MonitorReasonCode = monitorReasonCodeFromMessage(row.ErrorMessage)
		base := updatedAt
		if !base.IsZero() {
			ev := base.Add(30 * time.Minute)
			op.EvidenceDeadlineAt = &ev
			gr := base.Add(2 * time.Minute)
			op.GraceDeadlineAt = &gr
		}
	}
	return op
}

func monitorReasonCodeFromMessage(msg string) string {
	msg = strings.ToLower(strings.TrimSpace(msg))
	switch {
	case strings.Contains(msg, "dispatch") || strings.Contains(msg, "awaiting agent progress"):
		return "dispatch_wait"
	case strings.Contains(msg, "lease expired"):
		return "lease_expired"
	case strings.Contains(msg, "verify_running"):
		return "awaiting_verify_running"
	default:
		if msg == "" {
			return ""
		}
		return "transport_unconfirmed"
	}
}

// instanceOperationsByServer loads the active deploy job per server, falling
// back to that server's latest terminal failed job when none are active.
func (s *Service) instanceOperationsByServer(ctx context.Context, appID string) (map[string]*LifecycleOperation, error) {
	out := map[string]*LifecycleOperation{}
	if s == nil || s.db == nil {
		return out, nil
	}
	var active []models.Task
	if err := orm.New(s.db).From("event_runs").
		Where("type=?", "application_deploy").And("application_id=?", appID).
		And("status IN (?,?,?)", "queued", controlplane.JobRunning, controlplane.JobFailedRetryable).
		OrderBy("updated_at DESC", "id ASC").All(ctx, &active); err != nil {
		return nil, err
	}
	for _, row := range active {
		serverID := strings.TrimSpace(row.ServerID)
		if serverID == "" {
			continue
		}
		if _, exists := out[serverID]; exists {
			continue
		}
		op := lifecycleOperationFromTask(appID, row)
		out[serverID] = &op
	}
	var failed []models.Task
	if err := orm.New(s.db).From("event_runs").
		Where("type=?", "application_deploy").And("application_id=?", appID).
		And("status=?", controlplane.JobFailed).
		OrderBy("updated_at DESC", "id ASC").All(ctx, &failed); err != nil {
		return nil, err
	}
	for _, row := range failed {
		serverID := strings.TrimSpace(row.ServerID)
		if serverID == "" {
			continue
		}
		if _, exists := out[serverID]; exists {
			continue
		}
		op := lifecycleOperationFromTask(appID, row)
		out[serverID] = &op
	}
	return out, nil
}

func parseApplicationTime(value string) time.Time {
	if strings.TrimSpace(value) == "" {
		return time.Time{}
	}
	parsed, err := time.Parse(time.RFC3339Nano, value)
	if err != nil {
		return time.Time{}
	}
	return parsed.UTC()
}

func (s *Service) withImageUpdateStatus(ctx context.Context, app Application) (Application, error) {
	instances, err := s.runtimeInstances(ctx, app.ID)
	if err != nil {
		return Application{}, err
	}
	if len(instances) == 0 {
		return app, nil
	}
	targets := make([]ImageUpdateTarget, 0, len(instances))
	updateAvailable := false
	var latestCheckedAt *time.Time
	var firstLatestDigest string
	var firstLocalDigest string
	for _, instance := range instances {
		reference := strings.TrimSpace(instance.RuntimeSpec.Image)
		if reference == "" {
			reference = app.ImageReference
		}
		target := ImageUpdateTarget{
			ServerID:   instance.ServerID,
			ServerName: serverNameForImageTarget(ctx, s.servers, instance.ServerID),
			Reference:  reference,
		}
		if reference != "" {
			cached, ok, err := s.cachedImageUpdate(ctx, instance.ServerID, imageReferenceCandidates(reference, app.ImageReference))
			if err != nil {
				return Application{}, err
			}
			if ok {
				target.LocalDigest = cached.LocalDigest
				target.LatestDigest = cached.LatestDigest
				target.UpdateAvailable = cached.UpdateAvailable
				target.CheckedAt = cached.CheckedAt
				target.LastError = cached.LastError
				if firstLocalDigest == "" {
					firstLocalDigest = cached.LocalDigest
				}
				if firstLatestDigest == "" {
					firstLatestDigest = cached.LatestDigest
				}
				if cached.CheckedAt != nil && (latestCheckedAt == nil || cached.CheckedAt.After(*latestCheckedAt)) {
					checked := *cached.CheckedAt
					latestCheckedAt = &checked
				}
			}
		}
		if target.UpdateAvailable {
			updateAvailable = true
		}
		targets = append(targets, target)
	}
	app.ImageUpdateTargets = targets
	app.ImageUpdateAvailable = updateAvailable
	if strings.TrimSpace(app.ImageReference) == "" {
		for _, target := range targets {
			if ref := strings.TrimSpace(target.Reference); ref != "" {
				app.ImageReference = ref
				break
			}
		}
	}
	if firstLocalDigest != "" && app.ImageDigest == "" {
		app.ImageDigest = firstLocalDigest
	}
	if firstLatestDigest != "" {
		app.ImageLatestDigest = firstLatestDigest
	}
	if latestCheckedAt != nil {
		app.ImageCheckedAt = latestCheckedAt
	}
	return app, nil
}

// preparedImageReference prefers the rendered runtime image, then the AppSpec image.
func preparedImageReference(prepared preparedApplication) string {
	if ref := strings.TrimSpace(prepared.job.Image); ref != "" {
		return ref
	}
	return strings.TrimSpace(prepared.spec.Image)
}

// applyPreparedImageReference keeps applications.image_reference aligned with the
// saved AppSpec so list summaries can expose the mirror without parsing YAML.
func applyPreparedImageReference(app *Application, previous string, prepared preparedApplication) {
	next := preparedImageReference(prepared)
	if strings.TrimSpace(previous) != "" && next != "" && previous != next {
		app.ImageDigest = ""
	}
	app.ImageReference = next
}

func (s *Service) Logs(ctx context.Context, appID string, in LogInput) (LogResult, error) {
	if _, err := s.Get(ctx, appID); err != nil {
		return LogResult{}, err
	}
	in.Tail = normalizeLogTail(in.Tail)
	instance, err := s.runtimeInstance(ctx, appID, in.InstanceID)
	if err != nil {
		return LogResult{}, err
	}
	srv, err := s.servers.Get(ctx, instance.ServerID)
	if err != nil {
		return LogResult{}, err
	}
	if err := ensureAgentRuntimeReady(srv); err != nil {
		return LogResult{}, err
	}
	baseURL, _ := agentURLFromServer(srv)
	logs, err := s.runtimeClient.RuntimeLogs(ctx, baseURL, instance.ID, instance.ContainerName, in.Tail)
	if err != nil {
		_ = s.handleAgentError(ctx, srv, err)
		return LogResult{}, runtimeOperationError(err)
	}
	return LogResult{InstanceID: instance.ID, ContainerName: instance.ContainerName, Type: "combined", Logs: logs.Logs}, nil
}

func (s *Service) PersistentData(ctx context.Context, appID, requestedServerID string) (PackageResult, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return PackageResult{}, err
	}
	if len(app.PersistentServers) == 0 {
		return PackageResult{}, panelerr.Validation("application_persistent_data_unavailable", "Application does not use persistent storage")
	}
	serverID := strings.TrimSpace(requestedServerID)
	if serverID == "" {
		if len(app.PersistentServers) != 1 {
			return PackageResult{}, panelerr.Validation("application_persistent_server_required", "Select a node to download persistent data")
		}
		serverID = app.PersistentServers[0]
	}
	if !stringBoolSet(app.PersistentServers)[serverID] {
		return PackageResult{}, panelerr.Validation("application_persistent_server_invalid", "Selected node is not a recorded persistent data location")
	}
	srv, err := s.servers.Get(ctx, serverID)
	if err != nil {
		return PackageResult{}, err
	}
	if err := ensureAgentRuntimeReady(srv); err != nil {
		return PackageResult{}, err
	}
	baseURL, _ := agentURLFromServer(srv)
	archive, err := s.runtimeClient.RuntimePersistentArchive(ctx, baseURL, app.ID)
	if err != nil {
		_ = s.handleAgentError(ctx, srv, err)
		return PackageResult{}, runtimeOperationError(err)
	}
	content, err := base64.StdEncoding.DecodeString(strings.TrimSpace(archive.ContentBase64))
	if err != nil {
		return PackageResult{}, panelerr.BadGateway("application_persistent_archive_invalid", "Persistent data archive from agent is invalid")
	}
	filename := strings.TrimSpace(archive.Filename)
	if filename == "" {
		filename = app.Name + "-persistent.zip"
	}
	return PackageResult{Filename: filename, Content: content}, nil
}

func (s *Service) RestorePersistentData(ctx context.Context, appID string, content []byte) (OperationResult, error) {
	app, err := s.Get(ctx, appID)
	if err != nil {
		return OperationResult{}, err
	}
	if strings.TrimSpace(app.PersistentPath) == "" {
		return OperationResult{}, panelerr.Validation("application_persistent_data_unavailable", "Application does not use persistent storage")
	}
	if len(content) == 0 {
		return OperationResult{}, panelerr.Validation("application_persistent_archive_required", "Persistent data archive is required")
	}
	instance, err := s.primaryRuntimeInstance(ctx, app.ID)
	shouldRestart := true
	serverID := instance.ServerID
	if err != nil {
		if !isPanelNotFound(err) {
			return OperationResult{}, err
		}
		serverID, err = persistentRestoreTargetServer(app)
		if err != nil {
			return OperationResult{}, err
		}
		shouldRestart = false
	}
	if err := s.ensurePersistentLocation(ctx, app.ID, serverID); err != nil {
		return OperationResult{}, err
	}
	srv, err := s.servers.Get(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := ensureAgentRuntimeReady(srv); err != nil {
		return OperationResult{}, err
	}
	baseURL, _ := agentURLFromServer(srv)
	if _, err := s.runtimeClient.RuntimePersistentRestore(ctx, baseURL, app.ID, content); err != nil {
		_ = s.handleAgentError(ctx, srv, err)
		return OperationResult{}, runtimeOperationError(err)
	}
	if !shouldRestart {
		return OperationResult{Application: app}, nil
	}
	plan, err := s.PlanApplicationDeployment(ctx, DeploymentPlanRequest{
		ApplicationID: app.ID,
		ServerIDs:     []string{serverID},
		Force:         true,
		Manual:        true,
		TriggerType:   "application_persistent_restore",
		Reason:        "application_persistent_restore",
	})
	if err != nil {
		return OperationResult{}, err
	}
	// Planning receipt only; runtime state is read from /runtime, never by a
	// synchronous Agent status fan-out inside this request.
	return OperationResult{DeploymentID: firstString(plan.JobIDs), Application: app}, nil
}

type preparedApplication struct {
	spec              appspec.Spec
	persistentPath    string
	deploymentMode    string
	deploymentServers []string
	reverseProxy      []ReverseProxyRule
	hash              string
	job               appruntime.Spec
}

func (s *Service) prepare(ctx context.Context, in SaveInput, generation int, appID string) (preparedApplication, error) {
	var files []ApplicationFile
	if appID != "" {
		var err error
		files, err = s.listFiles(ctx, appID, true)
		if err != nil {
			return preparedApplication{}, err
		}
	}
	return s.prepareWithFiles(ctx, in, generation, appID, files)
}

// prepareForSave uses caller-provided files when present so edit-session commit
// does not re-list application_files and run a discarded prepare() pass first.
func (s *Service) prepareForSave(ctx context.Context, in SaveInput, generation int, appID string, files []ApplicationFile) (preparedApplication, error) {
	if files != nil {
		return s.prepareWithFiles(ctx, in, generation, appID, files)
	}
	return s.prepare(ctx, in, generation, appID)
}

func (s *Service) prepareWithFiles(ctx context.Context, in SaveInput, generation int, appID string, files []ApplicationFile) (preparedApplication, error) {
	appContext := Application{
		ID:                appID,
		Name:              in.Name,
		Generation:        generation,
		Namespace:         s.currentConfig().Namespace,
		DeploymentMode:    in.DeploymentMode,
		DeploymentServers: append([]string(nil), in.DeploymentServers...),
		ReverseProxy:      append([]ReverseProxyRule(nil), in.ReverseProxy...),
		SpecYAML:          in.SpecYAML,
	}
	data, err := s.templateData(ctx, appContext, files, nil)
	if err != nil {
		return preparedApplication{}, err
	}
	renderedYAML, err := s.renderTemplate(ctx, in.SpecYAML, data)
	if err != nil {
		return preparedApplication{}, err
	}
	spec, specIssues := appspec.DecodeYAML(renderedYAML)
	if len(specIssues) > 0 {
		return preparedApplication{}, applicationSpecIssueError(specIssues[0])
	}
	persistentPath := ""
	if specUsesPersistentMount(spec) {
		persistentPath = applicationPersistentDir(appID)
	}
	deploymentMode, deploymentServers, err := normalizeDeploymentTargets(in.DeploymentMode, in.DeploymentServers, persistentPath)
	if err != nil {
		return preparedApplication{}, err
	}
	reverseProxy, err := normalizeReverseProxyRules(in.ReverseProxy)
	if err != nil {
		return preparedApplication{}, err
	}
	if s.proxyPolicy != nil {
		origins, err := s.proxyPolicy.ResolveApplicationOrigins(ctx, appID, deploymentMode, deploymentServers)
		if err != nil {
			return preparedApplication{}, err
		}
		for i := range reverseProxy {
			if strings.TrimSpace(reverseProxy[i].Domain) == "" {
				continue
			}
			if len(origins) == 0 {
				return preparedApplication{}, panelerr.Validation("reverse_proxy_origin_servers_required", "Reverse proxy route requires at least one origin server")
			}
			reverseProxy[i].OriginServerIDs = append([]string(nil), origins...)
			anyAccess, err := NormalizeAnyAccessConfig(reverseProxy[i].AnyAccess, origins)
			if err != nil {
				return preparedApplication{}, err
			}
			reverseProxy[i].AnyAccess = anyAccess
		}
	}
	resolvedReverseProxy, err := s.renderReverseProxyRules(ctx, reverseProxy, data)
	if err != nil {
		return preparedApplication{}, err
	}
	if s.proxyPolicy != nil {
		if err := s.proxyPolicy.ValidateApplicationReverseProxy(ctx, appID, deploymentMode, deploymentServers, resolvedReverseProxy); err != nil {
			return preparedApplication{}, err
		}
	}
	hash, err := applicationHash(spec, deploymentMode, deploymentServers, resolvedReverseProxy, files, data)
	if err != nil {
		return preparedApplication{}, err
	}
	cfg := s.currentConfig()
	job, renderIssues := appspec.Render(appspec.RenderInput{
		AppID:      appID,
		Generation: generation,
		SpecHash:   hash,
		Namespace:  cfg.Namespace,
		Region:     cfg.Region,
		Datacenter: cfg.Datacenter,
		Spec:       spec,
	})
	if len(renderIssues) > 0 {
		return preparedApplication{}, applicationValidationError(validationIssuesFromSpecIssues(renderIssues))
	}
	return preparedApplication{spec: spec, persistentPath: persistentPath, deploymentMode: deploymentMode, deploymentServers: deploymentServers, reverseProxy: reverseProxy, hash: hash, job: job}, nil
}

func (s *Service) renderApplication(ctx context.Context, app Application) (appruntime.Spec, []ValidationIssue, error) {
	return s.renderApplicationWithFiles(ctx, app, nil)
}

func (s *Service) renderApplicationWithFiles(ctx context.Context, app Application, files []ApplicationFile) (appruntime.Spec, []ValidationIssue, error) {
	var err error
	if files == nil {
		files, err = s.listFiles(ctx, app.ID, true)
		if err != nil {
			return appruntime.Spec{}, nil, err
		}
	}
	data, err := s.templateData(ctx, app, files, nil)
	if err != nil {
		return appruntime.Spec{}, nil, err
	}
	renderedYAML, err := s.renderTemplate(ctx, app.SpecYAML, data)
	if err != nil {
		return appruntime.Spec{}, nil, err
	}
	spec, specIssues := appspec.DecodeYAML(renderedYAML)
	issues := make([]ValidationIssue, 0, len(specIssues))
	for _, issue := range specIssues {
		issues = append(issues, ValidationIssue{Field: issue.Field, Message: issue.Message})
	}
	if len(issues) > 0 {
		return appruntime.Spec{}, issues, nil
	}
	cfg := s.currentConfig()
	job, renderIssues := appspec.Render(appspec.RenderInput{
		AppID:      app.ID,
		Generation: app.Generation,
		SpecHash:   app.SpecHash,
		Namespace:  cfg.Namespace,
		Region:     cfg.Region,
		Datacenter: cfg.Datacenter,
		Spec:       spec,
	})
	for _, issue := range renderIssues {
		issues = append(issues, ValidationIssue{Field: issue.Field, Message: issue.Message})
	}
	if len(issues) == 0 {
		job, err = s.attachFiles(ctx, job, spec, files, data)
		if err != nil {
			return appruntime.Spec{}, nil, err
		}
	}
	if len(issues) == 0 {
		job, err = applyDeploymentTargets(job, app)
		if err != nil {
			return appruntime.Spec{}, []ValidationIssue{{Field: "deploymentServers", Message: err.Error()}}, nil
		}
	}
	return job, issues, nil
}

func (s *Service) resolveApplicationImage(ctx context.Context, app Application) (ImageDigestResult, time.Time, error) {
	checkedAt := time.Now().UTC()
	if s.imageResolver == nil {
		return ImageDigestResult{}, checkedAt, panelerr.BadGateway("image_registry_unavailable", "image registry resolver is not configured")
	}
	files, err := s.listFiles(ctx, app.ID, true)
	if err != nil {
		return ImageDigestResult{}, checkedAt, err
	}
	data, err := s.templateData(ctx, app, files, nil)
	if err != nil {
		return ImageDigestResult{}, checkedAt, err
	}
	renderedYAML, err := s.renderTemplate(ctx, app.SpecYAML, data)
	if err != nil {
		return ImageDigestResult{}, checkedAt, err
	}
	spec, issues := appspec.DecodeYAML(renderedYAML)
	if len(issues) > 0 {
		return ImageDigestResult{}, checkedAt, applicationValidationError(validationIssuesFromSpecIssues(issues))
	}
	result, err := s.imageResolver.Resolve(ctx, spec.Image)
	if result.Reference == "" {
		result.Reference = strings.TrimSpace(spec.Image)
	}
	return result, checkedAt, err
}

func (s *Service) renderTemplate(ctx context.Context, source string, data map[string]any) (string, error) {
	if s.renderer == nil {
		return source, nil
	}
	return s.renderer.Render(ctx, source, data)
}

func (s *Service) templateData(ctx context.Context, app Application, files []ApplicationFile, target *server.Server) (map[string]any, error) {
	data := map[string]any{}
	data["files"] = fileVariables(files)
	renderContext := ApplicationVariableContext{
		Application:              app,
		Config:                   s.currentConfig(),
		Server:                   target,
		ReferencedApplicationIDs: referencedApplicationIDs(app, files),
	}
	if s.applicationReferences != nil {
		references, err := s.applicationReferences.BuiltinVariables(ctx, renderContext)
		if err != nil {
			return nil, err
		}
		for key, value := range references {
			data[key] = value
		}
	}
	if s.builtinResolver != nil {
		builtins, err := s.builtinResolver.BuiltinVariables(ctx, renderContext)
		if err != nil {
			return nil, err
		}
		for key, value := range builtins {
			data[key] = value
		}
	}
	return data, nil
}

func (s *Service) loadReverseProxyRoutes(ctx context.Context, appID string) ([]ReverseProxyRule, error) {
	var rows []models.ReverseProxyRoute
	if err := orm.New(s.db).From("reverse_proxy_routes").Where("app_id=?", appID).OrderBy("domain ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := make([]ReverseProxyRule, 0, len(rows))
	for _, row := range rows {
		out = append(out, reverseProxyRouteFromModel(row))
	}
	return out, nil
}

func (s *Service) loadReverseProxyRoutesByApp(ctx context.Context) (map[string][]ReverseProxyRule, error) {
	var rows []models.ReverseProxyRoute
	if err := orm.New(s.db).From("reverse_proxy_routes").OrderBy("domain ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := map[string][]ReverseProxyRule{}
	for _, row := range rows {
		out[row.AppID] = append(out[row.AppID], reverseProxyRouteFromModel(row))
	}
	return out, nil
}

func replaceApplicationReverseProxyRoutes(ctx context.Context, exec orm.Executor, appID string, rules []ReverseProxyRule) error {
	// Application reverse-proxy rows are independent configuration records
	// (each domain owns its version). A whole-application save must keep the
	// record version monotonic instead of resetting it to the zero value.
	var existing []models.ReverseProxyRoute
	if err := orm.New(exec).From("reverse_proxy_routes").Select("domain", "version", "auth_ver").Where("app_id=?", appID).All(ctx, &existing); err != nil {
		return err
	}
	versions := make(map[string]int, len(existing))
	authVers := make(map[string]int, len(existing))
	for _, row := range existing {
		domain := strings.ToLower(strings.TrimSpace(row.Domain))
		versions[domain] = row.Version
		authVers[domain] = NormalizedReverseProxyAuthVer(row.AuthVer)
	}
	if err := orm.New(exec).From("reverse_proxy_routes").Where("app_id=?", appID).Delete(ctx); err != nil {
		return err
	}
	if len(rules) == 0 {
		return nil
	}
	items := make([]*models.ReverseProxyRoute, 0, len(rules))
	for _, rule := range rules {
		route := reverseProxyRuleToModel(appID, rule)
		route.Version = versions[route.Domain] + 1
		// 整应用 delete+insert 保留旧域名的 auth_ver；只有设施显式失效端点
		// 才能递增凭证版本，新域名固定从服务端初始值 1 开始。
		route.AuthVer = 1
		if previous, ok := authVers[route.Domain]; ok {
			route.AuthVer = previous
		}
		items = append(items, &route)
	}
	return orm.New(exec).From("reverse_proxy_routes").InsertBatch(ctx, items)
}

func reverseProxyRuleToModel(appID string, rule ReverseProxyRule) models.ReverseProxyRoute {
	rule = resolveReverseProxyRule(rule)
	anyAccessRaw, _ := json.Marshal(rule.AnyAccess)
	var anyAccess map[string]any
	_ = json.Unmarshal(anyAccessRaw, &anyAccess)
	pathsRaw, _ := json.Marshal(rule.Paths)
	var paths []map[string]any
	_ = json.Unmarshal(pathsRaw, &paths)
	now := time.Now().UTC()
	return models.ReverseProxyRoute{
		Domain:          strings.ToLower(strings.TrimSpace(rule.Domain)),
		AppID:           appID,
		OriginServerIDs: append([]string(nil), rule.OriginServerIDs...),
		AnyAccessJSON:   anyAccess,
		TargetPort:      rule.TargetPort,
		PathsJSON:       paths,
		CreatedAt:       now,
		UpdatedAt:       now,
		// 整应用保存是 delete+insert：四个新列必须显式写入，依赖 DB 默认值会
		// 把用户配置的三开关与自定义指令静默清成默认。
		HTTPSEnabled:           *rule.HTTPSEnabled,
		HTTP2Enabled:           *rule.HTTP2Enabled,
		HTTP3Enabled:           *rule.HTTP3Enabled,
		CustomServerDirectives: normalizeReverseProxyServerDirectives(rule.CustomServerDirectives),
		HTTPPortMode:           derefReverseProxyHTTPPortMode(rule.HTTPPortMode),
		HSTSEnabled:            storedReverseProxyHSTS(rule.HSTSEnabled),
		ClientMaxBodySize:      derefReverseProxyClientMaxBodySize(rule.ClientMaxBodySize),
		SecurityJSON:           SecurityPolicyToMap(rule.Security),
		AuthEnabled:            rule.AuthEnabled,
		AuthVer:                NormalizedReverseProxyAuthVer(rule.AuthVer),
		AuthStrictOffline:      rule.AuthStrictOffline,
	}
}

func reverseProxyRouteFromModel(m models.ReverseProxyRoute) ReverseProxyRule {
	anyAccessRaw, _ := json.Marshal(m.AnyAccessJSON)
	var anyAccess AnyAccessConfig
	_ = json.Unmarshal(anyAccessRaw, &anyAccess)
	pathsRaw, _ := json.Marshal(m.PathsJSON)
	var paths []ReverseProxyPath
	_ = json.Unmarshal(pathsRaw, &paths)
	// 响应回填已解析值：读取路径一律返回显式指针，保存往返不会因 nil/默认值
	// 差异触发无意义的配置变更。
	https, http2, http3 := m.HTTPSEnabled, m.HTTP2Enabled, m.HTTP3Enabled
	return ReverseProxyRule{
		Domain:                 m.Domain,
		TargetPort:             m.TargetPort,
		OriginServerIDs:        append([]string(nil), m.OriginServerIDs...),
		AnyAccess:              anyAccess,
		Paths:                  paths,
		HTTPSEnabled:           boolPtr(https),
		HTTP2Enabled:           boolPtr(http2),
		HTTP3Enabled:           boolPtr(http3),
		CustomServerDirectives: normalizeReverseProxyServerDirectives(m.CustomServerDirectives),
		HTTPPortMode:           reverseProxyHTTPPortModePtr(strings.ToLower(strings.TrimSpace(m.HTTPPortMode))),
		HSTSEnabled:            reverseProxyHSTSOverridePtr(m.HSTSEnabled),
		ClientMaxBodySize:      reverseProxyClientMaxBodySizePtr(m.ClientMaxBodySize),
		Security:               SecurityPolicyFromMap(m.SecurityJSON),
		AuthEnabled:            m.AuthEnabled,
		AuthVer:                NormalizedReverseProxyAuthVer(m.AuthVer),
		AuthStrictOffline:      m.AuthStrictOffline,
	}
}
func (s *Service) insertApplicationWithRoutes(ctx context.Context, app Application) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := s.insertApplicationWithExec(ctx, tx, app); err != nil {
		return err
	}
	if err := ensurePersistentLocations(ctx, tx, app); err != nil {
		return err
	}
	if err := replaceApplicationReverseProxyRoutes(ctx, tx, app.ID, app.ReverseProxy); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) updateApplicationWithRoutes(ctx context.Context, app Application) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := s.updateApplicationWithExec(ctx, tx, app); err != nil {
		return err
	}
	if err := ensurePersistentLocations(ctx, tx, app); err != nil {
		return err
	}
	if err := replaceApplicationReverseProxyRoutes(ctx, tx, app.ID, app.ReverseProxy); err != nil {
		return err
	}
	return tx.Commit()
}

// updateApplicationWithRoutesIfVersion is the version-guarded variant of
// updateApplicationWithRoutes used by edit-session commits that carry no file
// changes. The version predicate lives in the UPDATE itself so a concurrent
// commit cannot pass the pre-check and then overwrite it.
func (s *Service) updateApplicationWithRoutesIfVersion(ctx context.Context, app Application, expectedVersion int) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := s.updateApplicationWithExecIfVersion(ctx, tx, app, expectedVersion); err != nil {
		return err
	}
	if err := ensurePersistentLocations(ctx, tx, app); err != nil {
		return err
	}
	if err := replaceApplicationReverseProxyRoutes(ctx, tx, app.ID, app.ReverseProxy); err != nil {
		return err
	}
	return tx.Commit()
}
func (s *Service) insertApplication(ctx context.Context, app Application) error {
	m := fromDomainApplication(app)
	m.Version = 1
	return orm.New(s.db).From("applications").Insert(ctx, m)
}

func (s *Service) updateApplication(ctx context.Context, app Application) error {
	deploymentServers, err := json.Marshal(app.DeploymentServers)
	if err != nil {
		return err
	}

	_, err = orm.RawExec(ctx, s.db, `UPDATE applications SET version=version+1,kind=?,name=?,enabled=?,auto_update_enabled=?,backup_enabled=?,deletion_requested=?,spec_yaml=?,deployment_mode=?,deployment_server_ids_json=?,generation=?,spec_hash=?,image_reference=?,image_digest=?,image_latest_digest=?,image_checked_at=?,image_update_available=?,image_last_error=?,job_id=?,namespace=?,last_eval_id=?,last_deployment_id=?,last_error=?,updated_at=? WHERE id=?`,
		applicationKind(app.Kind), app.Name, boolInt(app.Enabled), boolInt(app.AutoUpdateEnabled), boolInt(app.BackupEnabled), boolInt(app.DeletionRequested), app.SpecYAML, app.DeploymentMode, string(deploymentServers), app.Generation, app.SpecHash, app.ImageReference, app.ImageDigest, app.ImageLatestDigest, nullableTime(app.ImageCheckedAt), boolInt(app.ImageUpdateAvailable), app.ImageLastError, app.JobID, app.Namespace, app.LastEvalID, app.LastDeploymentID, app.LastError, formatTime(app.UpdatedAt), app.ID)
	return err
}

// updateApplicationLifecycleFlags 只更新 Stop/Delete 这类生命周期入口需要的列，
// 避免用旧快照整行覆盖并发编辑产生的用户字段；version 递增让进行中的编辑会话在提交时自然冲突。
func (s *Service) updateApplicationLifecycleFlags(ctx context.Context, appID string, enabled, deletionRequested bool) error {
	now := formatTime(time.Now().UTC())
	_, err := orm.RawExec(ctx, s.db, `UPDATE applications SET enabled=?,deletion_requested=?,version=version+1,updated_at=? WHERE id=?`,
		boolInt(enabled), boolInt(deletionRequested), now, appID)
	return err
}

// updateApplicationDerived persists renderer, image-inspection, and runtime
// snapshot data without changing the user configuration resource version or
// its updated_at timestamp. It deliberately excludes user-owned fields so a
// background refresh cannot overwrite a concurrent edit.
func (s *Service) updateApplicationDerived(ctx context.Context, app Application) error {
	return updateApplicationDerivedWithExec(ctx, s.db, app)
}

// updateApplicationDerivedIfVersion persists derived columns only when the user
// configuration version still matches. The derived UPDATE takes the write lock
// first, so the version read afterwards cannot be raced by another commit; a
// mismatch rolls the derived columns back instead of accepting a stale edit.
func (s *Service) updateApplicationDerivedIfVersion(ctx context.Context, app Application, expectedVersion int) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if err := updateApplicationDerivedWithExec(ctx, tx, app); err != nil {
		return err
	}
	var currentVersion int
	if err := orm.New(tx).From("applications").Select("version").Where("id=?", app.ID).ScanValue(ctx, &currentVersion); err != nil {
		return err
	}
	if currentVersion != expectedVersion {
		return resourceVersionConflict(expectedVersion, currentVersion)
	}
	return tx.Commit()
}

func updateApplicationDerivedWithExec(ctx context.Context, exec orm.Executor, app Application) error {
	return orm.New(exec).From("applications").Where("id=?", app.ID).UpdateColumns(ctx, map[string]any{
		"generation":             app.Generation,
		"spec_hash":              app.SpecHash,
		"image_reference":        app.ImageReference,
		"image_digest":           app.ImageDigest,
		"image_latest_digest":    app.ImageLatestDigest,
		"image_checked_at":       nullableTime(app.ImageCheckedAt),
		"image_update_available": boolInt(app.ImageUpdateAvailable),
		"image_last_error":       app.ImageLastError,
		"job_id":                 app.JobID,
		"namespace":              app.Namespace,
		"last_eval_id":           app.LastEvalID,
		"last_deployment_id":     app.LastDeploymentID,
		"last_error":             app.LastError,
	})
}

func (s *Service) commitApplicationState(ctx context.Context, app Application, files []ApplicationFile, job appruntime.Spec, insertApp bool, insertRevision bool) error {
	return s.commitApplicationStateVersioned(ctx, app, files, job, insertApp, insertRevision, 0, false, true)
}

func (s *Service) commitApplicationStateVersioned(ctx context.Context, app Application, files []ApplicationFile, job appruntime.Spec, insertApp bool, insertRevision bool, expectedVersion int, enforceVersion bool, configurationChanged bool) error {
	tx, err := s.db.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if insertApp {
		if err := s.insertApplicationWithExec(ctx, tx, app); err != nil {
			return err
		}
	} else if configurationChanged {
		if enforceVersion {
			if err := s.updateApplicationWithExecIfVersion(ctx, tx, app, expectedVersion); err != nil {
				return err
			}
		} else if err := s.updateApplicationWithExec(ctx, tx, app); err != nil {
			return err
		}
	} else if enforceVersion {
		var currentVersion int
		if err := orm.New(tx).From("applications").Select("version").Where("id=?", app.ID).ScanValue(ctx, &currentVersion); err != nil {
			return err
		}
		if currentVersion != expectedVersion {
			return resourceVersionConflict(expectedVersion, currentVersion)
		}
	}
	if insertApp || configurationChanged {
		if err := ensurePersistentLocations(ctx, tx, app); err != nil {
			return err
		}
	}
	if !insertApp && !configurationChanged {
		if err := updateApplicationDerivedWithExec(ctx, tx, app); err != nil {
			return err
		}
	}
	var staleBlobPaths []string
	if configurationChanged {
		var replaceErr error
		staleBlobPaths, replaceErr = s.replaceApplicationFiles(ctx, tx, app.ID, files)
		if replaceErr != nil {
			return replaceErr
		}
	}
	if insertApp || configurationChanged {
		if err := replaceApplicationReverseProxyRoutes(ctx, tx, app.ID, app.ReverseProxy); err != nil {
			return err
		}
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	for _, path := range staleBlobPaths {
		filestorage.RemoveAllQuiet(path)
	}
	if insertRevision {
		s.insertRevisionBestEffort(ctx, app, job)
	}
	return nil
}

func (s *Service) updateApplicationWithExecIfVersion(ctx context.Context, exec *sql.Tx, app Application, expectedVersion int) error {
	deploymentServers, err := json.Marshal(app.DeploymentServers)
	if err != nil {
		return err
	}

	result, err := orm.RawExec(ctx, exec, `UPDATE applications SET version=version+1,kind=?,name=?,enabled=?,auto_update_enabled=?,backup_enabled=?,deletion_requested=?,spec_yaml=?,deployment_mode=?,deployment_server_ids_json=?,generation=?,spec_hash=?,image_reference=?,image_digest=?,image_latest_digest=?,image_checked_at=?,image_update_available=?,image_last_error=?,job_id=?,namespace=?,last_eval_id=?,last_deployment_id=?,last_error=?,updated_at=? WHERE id=? AND version=?`,
		applicationKind(app.Kind), app.Name, boolInt(app.Enabled), boolInt(app.AutoUpdateEnabled), boolInt(app.BackupEnabled), boolInt(app.DeletionRequested), app.SpecYAML, app.DeploymentMode, string(deploymentServers), app.Generation, app.SpecHash, app.ImageReference, app.ImageDigest, app.ImageLatestDigest, nullableTime(app.ImageCheckedAt), boolInt(app.ImageUpdateAvailable), app.ImageLastError, app.JobID, app.Namespace, app.LastEvalID, app.LastDeploymentID, app.LastError, formatTime(app.UpdatedAt), app.ID, expectedVersion)
	if err != nil {
		return err
	}
	affected, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if affected != 1 {
		var currentVersion int
		if scanErr := orm.New(exec).From("applications").Select("version").Where("id=?", app.ID).ScanValue(ctx, &currentVersion); scanErr != nil {
			currentVersion = expectedVersion + 1
		}
		return resourceVersionConflict(expectedVersion, currentVersion)
	}
	return nil
}

func (s *Service) insertApplicationWithExec(ctx context.Context, exec orm.Executor, app Application) error {
	m := fromDomainApplication(app)
	m.Version = 1
	return orm.New(exec).From("applications").Insert(ctx, m)
}

func (s *Service) updateApplicationWithExec(ctx context.Context, exec orm.Executor, app Application) error {
	deploymentServers, err := json.Marshal(app.DeploymentServers)
	if err != nil {
		return err
	}

	_, err = orm.RawExec(ctx, exec, `UPDATE applications SET version=version+1,kind=?,name=?,enabled=?,auto_update_enabled=?,backup_enabled=?,deletion_requested=?,spec_yaml=?,deployment_mode=?,deployment_server_ids_json=?,generation=?,spec_hash=?,image_reference=?,image_digest=?,image_latest_digest=?,image_checked_at=?,image_update_available=?,image_last_error=?,job_id=?,namespace=?,last_eval_id=?,last_deployment_id=?,last_error=?,updated_at=? WHERE id=?`,
		applicationKind(app.Kind), app.Name, boolInt(app.Enabled), boolInt(app.AutoUpdateEnabled), boolInt(app.BackupEnabled), boolInt(app.DeletionRequested), app.SpecYAML, app.DeploymentMode, string(deploymentServers), app.Generation, app.SpecHash, app.ImageReference, app.ImageDigest, app.ImageLatestDigest, nullableTime(app.ImageCheckedAt), boolInt(app.ImageUpdateAvailable), app.ImageLastError, app.JobID, app.Namespace, app.LastEvalID, app.LastDeploymentID, app.LastError, formatTime(app.UpdatedAt), app.ID)
	return err
}

func (s *Service) insertRevision(ctx context.Context, app Application, job appruntime.Spec) error {
	return insertRevisionWithExec(ctx, s.revisionDB(), app, job)
}

func (s *Service) insertRevisionBestEffort(ctx context.Context, app Application, job appruntime.Spec) {
	if err := s.insertRevision(ctx, app, job); err != nil {
		logging.From(logging.With(ctx, logging.Context{Module: "applications"})).Warn("application revision record failed", zap.String("app_id", app.ID), zap.Int("generation", app.Generation), zap.Error(err))
	}
}
func insertRevisionWithExec(ctx context.Context, exec orm.Executor, app Application, job appruntime.Spec) error {
	raw, err := json.Marshal(job)
	if err != nil {
		return err
	}
	_, err = orm.RawExec(ctx, exec, `INSERT OR IGNORE INTO application_revisions(id,application_id,generation,spec_hash,rendered_runtime_spec,managed_file_manifest,image_reference,resolved_image_digest,spec_yaml,job_json,created_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
		id.New("arev"), app.ID, app.Generation, app.SpecHash, string(raw), "[]", app.ImageReference, app.ImageDigest, app.SpecYAML, "{}", formatTime(time.Now().UTC()))
	return err
}

func applicationSaveError(err error) error {
	if isApplicationNameConflict(err) {
		return panelerr.Validation("application_name_duplicate", "application name must be unique")
	}
	return err
}

func runtimeOperationError(err error) error {
	if err == nil {
		return nil
	}
	var appErr *panelerr.Error
	if errors.As(err, &appErr) {
		return err
	}
	return panelerr.BadGateway("application_runtime_operation_failed", "Application runtime operation failed: "+err.Error())
}

func applicationSpecIssueError(issue appspec.Issue) error {
	issues := validationIssuesFromSpecIssues([]appspec.Issue{issue})
	switch issue.Field {
	case "command":
		return panelerr.WithDetails(panelerr.Validation("application_command_invalid", issue.Message), map[string]any{"issues": issues})
	case "specYaml":
		return panelerr.WithDetails(panelerr.Validation("application_spec_yaml_invalid", issue.Message), map[string]any{"issues": issues})
	default:
		return applicationValidationError(issues)
	}
}

func isApplicationNameConflict(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique constraint failed: applications.name") || strings.Contains(msg, "constraint failed: applications.name")
}

func (s *Service) recordRunningTaskObjectWithParams(ctx context.Context, taskType, appID, summary, paramsJSON string) (tasks.Task, bool, error) {
	if s.tasks == nil {
		return tasks.Task{}, false, nil
	}
	task, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		Type:         taskType,
		ResourceType: "application",
		ResourceID:   appID,
		Status:       tasks.StatusRunning,
		ParamsJSON:   paramsJSON,
		Summary:      summary,
	}, tasks.Trigger{Type: "system"})
	if err != nil {
		return tasks.Task{}, false, err
	}
	return task, created, nil
}

func (s *Service) PlanApplicationDeployment(ctx context.Context, req DeploymentPlanRequest) (DeploymentPlanResult, error) {
	if s == nil || s.orchestrator == nil {
		return DeploymentPlanResult{}, controlplane.ErrStoreUnavailable
	}
	// Serialize planning outcomes for one application; a late failure must not
	// overwrite a newer successful plan for the same configuration.
	key := sha256.Sum256([]byte(req.ApplicationID))
	lock := &s.planningLocks[int(key[0])%len(s.planningLocks)]
	lock.Lock()
	defer lock.Unlock()
	app, err := s.Get(ctx, req.ApplicationID)
	if err != nil {
		return DeploymentPlanResult{}, err
	}
	result, err := s.planApplicationDeploymentV3(ctx, req)
	recordCtx, cancel := context.WithTimeout(context.WithoutCancel(ctx), 5*time.Second)
	defer cancel()
	if err != nil {
		if recordErr := s.recordPlanningOutcome(recordCtx, app, req, err); recordErr != nil {
			logging.From(logging.With(recordCtx, logging.Context{Module: "applications"})).Warn("application planning failure could not be recorded", zap.String("app_id", app.ID))
		}
		// Earlier planning batches may already have persisted Jobs. Wake the
		// controller for those jobs and surface their IDs to the caller.
		if len(result.JobIDs) > 0 || len(result.CreatedJobIDs) > 0 {
			s.enqueueDeploymentPlanResult(result)
		}
		return result, err
	}
	if result.planningValidated || len(result.JobIDs) > 0 {
		if recordErr := s.recordPlanningOutcome(recordCtx, app, req, nil); recordErr != nil {
			logging.From(logging.With(recordCtx, logging.Context{Module: "applications"})).Warn("application planning recovery could not be recorded", zap.String("app_id", app.ID))
		}
	}
	s.enqueueDeploymentPlanResult(result)
	return result, nil
}

// planApplicationDeploymentV3 is the durable control-plane entry point. It
// writes desired Instance state and the single active Job for each
// application/server conflict domain; it never creates a task anchor or
// performs a remote mutation.
func (s *Service) planApplicationDeploymentV3(ctx context.Context, req DeploymentPlanRequest) (DeploymentPlanResult, error) {
	if s == nil || s.orchestrator == nil {
		return DeploymentPlanResult{}, controlplane.ErrStoreUnavailable
	}
	app, err := s.Get(ctx, req.ApplicationID)
	if err != nil {
		return DeploymentPlanResult{}, err
	}
	autoDrift := req.ObservedRuntimeDrift && !req.Manual && !req.Force
	if autoDrift && app.ReconcileStopped {
		return DeploymentPlanResult{}, nil
	}
	if autoDrift && len(req.ServerIDs) > 0 {
		filtered := make([]string, 0, len(req.ServerIDs))
		for _, sid := range req.ServerIDs {
			if !maintenance.IsReconcileSuppressed(app.ID, sid) {
				filtered = append(filtered, sid)
			}
		}
		if len(filtered) == 0 {
			return DeploymentPlanResult{}, nil
		}
		req.ServerIDs = filtered
	}
	if app.ReconcileStopped {
		if err := s.resetApplicationReconcileStopped(ctx, app.ID); err != nil {
			return DeploymentPlanResult{}, err
		}
	}
	triggerType := firstNonEmpty(req.TriggerType, "system")
	targetIDs := uniqueStringItems(req.ServerIDs)
	stopRequestIDs := uniqueStringItems(append(append([]string{}, req.StopServers...), req.ServerIDs...))

	if !app.DeletionRequested && app.Enabled && app.Kind != ApplicationKindFacility && deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) {
		if err := s.forceDisableApplication(ctx, app, "zero_deployment_servers"); err != nil {
			return DeploymentPlanResult{}, err
		}
		app.Enabled = false
	}
	if app.DeletionRequested || !app.Enabled {
		stopTargets, err := s.reconcileStopTargets(ctx, app, stopRequestIDs)
		if err != nil {
			return DeploymentPlanResult{}, err
		}
		action, desired := controlplane.ActionStop, controlplane.DesiredStopped
		if app.DeletionRequested || req.Purge {
			action, desired = controlplane.ActionPurge, controlplane.DesiredPurged
		}
		return s.planOrchestratorTargets(ctx, app, stopTargets, action, desired, controlplane.Revision{}, appruntime.Spec{}, nil, req, triggerType)
	}
	if app.Kind == ApplicationKindFacility && app.DeploymentMode == DeploymentModeSelected && len(app.DeploymentServers) == 0 {
		stopTargets, err := s.reconcileStopTargets(ctx, app, stopRequestIDs)
		if err != nil {
			return DeploymentPlanResult{}, err
		}
		action, desired := controlplane.ActionStop, controlplane.DesiredStopped
		if req.Purge {
			action, desired = controlplane.ActionPurge, controlplane.DesiredPurged
		}
		return s.planOrchestratorTargets(ctx, app, stopTargets, action, desired, controlplane.Revision{}, appruntime.Spec{}, nil, req, triggerType)
	}

	result := DeploymentPlanResult{}
	if len(req.StopServers) == 0 || len(targetIDs) > 0 {
		app, baseSpec, err := s.prepareDeploy(ctx, app.ID)
		if err != nil {
			return DeploymentPlanResult{}, err
		}
		files, err := s.listFiles(ctx, app.ID, true)
		if err != nil {
			return DeploymentPlanResult{}, err
		}
		targets, err := s.deploymentTargets(ctx, app)
		if err != nil {
			return DeploymentPlanResult{}, err
		}
		targets = filterDeploymentTargets(targets, targetIDs)
		validated := len(targets) > 0
		if !req.Force && !req.ObservedRuntimeDrift {
			targets, err = s.filterUnsatisfiedDeploymentTargets(ctx, app, baseSpec, targets)
			if err != nil {
				return DeploymentPlanResult{}, err
			}
		}
		result, err = s.planOrchestratorTargets(ctx, app, serverIDsFromTargets(targets), controlplane.ActionApply, controlplane.DesiredRunning, controlplane.Revision{}, baseSpec, files, req, triggerType)
		if err != nil {
			return result, err
		}
		result.planningValidated = validated
	}

	removedTargets, err := s.reconcileRemovedTargets(ctx, app)
	if err != nil {
		return result, err
	}
	removedResult, err := s.planOrchestratorTargets(ctx, app, removedTargets, controlplane.ActionPurge, controlplane.DesiredPurged, controlplane.Revision{}, appruntime.Spec{}, nil, req, triggerType)
	result = mergeDeploymentPlanResults(result, removedResult)
	if err != nil {
		return result, err
	}
	if len(req.StopServers) > 0 {
		action, desired := controlplane.ActionStop, controlplane.DesiredStopped
		if req.Purge {
			action, desired = controlplane.ActionPurge, controlplane.DesiredPurged
		}
		stopResult, err := s.planOrchestratorTargets(ctx, app, uniqueStringItems(req.StopServers), action, desired, controlplane.Revision{}, appruntime.Spec{}, nil, req, triggerType)
		result = mergeDeploymentPlanResults(result, stopResult)
		if err != nil {
			return result, err
		}
	}
	return result, nil
}

func (s *Service) planOrchestratorTargets(ctx context.Context, app Application, serverIDs []string, action, desired string, revision controlplane.Revision, baseSpec appruntime.Spec, files []ApplicationFile, req DeploymentPlanRequest, triggerType string) (DeploymentPlanResult, error) {
	result := DeploymentPlanResult{}
	serverIDs = uniqueStringItems(serverIDs)
	if len(serverIDs) == 0 {
		return result, nil
	}
	intentID := id.New("intent")
	forceNonce := int64(0)
	if req.Force {
		forceNonce = time.Now().UnixNano()
	}
	type builtTarget struct {
		input controlplane.PlanInput
		err   error
	}
	built := make([]builtTarget, len(serverIDs))
	workers := len(serverIDs)
	if workers > 8 {
		workers = 8
	}
	if action != controlplane.ActionApply {
		workers = 1
	}
	jobs := make(chan int, len(serverIDs))
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				serverID := serverIDs[idx]
				if action == controlplane.ActionApply && strings.TrimSpace(app.PersistentPath) != "" {
					if err := s.ensurePersistentLocation(ctx, app.ID, serverID); err != nil {
						built[idx].err = err
						continue
					}
				}
				instanceID := runtimeInstanceID(app.ID, serverID)
				containerName := runtimeContainerName(app)
				desiredSpec := []byte(`{}`)
				desiredHash := app.SpecHash
				if action == controlplane.ActionApply {
					if s.servers == nil {
						built[idx].err = panelerr.Validation("server_provider_unavailable", "Server provider is unavailable")
						continue
					}
					srv, err := s.servers.Get(ctx, serverID)
					if err != nil {
						built[idx].err = err
						continue
					}
					targetSpec, err := s.runtimeSpecForServer(ctx, app, baseSpec, srv, files)
					if err != nil {
						built[idx].err = err
						continue
					}
					containerName = targetSpec.ContainerName
					if strings.TrimSpace(targetSpec.SpecHash) != "" {
						desiredHash = targetSpec.SpecHash
					}
					desiredSpec, err = json.Marshal(targetSpec)
					if err != nil {
						built[idx].err = err
						continue
					}
				}
				built[idx].input = controlplane.PlanInput{
					Automatic:           !req.Manual,
					ApplicationID:       app.ID,
					ServerID:            serverID,
					InstanceID:          instanceID,
					Action:              action,
					DesiredState:        desired,
					DesiredGeneration:   app.Generation,
					DesiredSpecHash:     desiredHash,
					DesiredRevisionID:   revision.ID,
					DesiredSpecJSON:     desiredSpec,
					ContainerName:       containerName,
					RemoveData:          app.DeletionRequested && action == controlplane.ActionPurge,
					ForceNonce:          forceNonce,
					Priority:            orchestratorPriority(action),
					IntentID:            intentID,
					TriggerType:         triggerType,
					TriggerResourceType: req.TriggerResourceType,
					TriggerResourceID:   req.TriggerResourceID,
					Reason:              req.Reason,
				}
			}
		}()
	}
	for i := range serverIDs {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	inputs := make([]controlplane.PlanInput, 0, len(serverIDs))
	for _, item := range built {
		if item.err != nil {
			return result, item.err
		}
		inputs = append(inputs, item.input)
	}
	var planResults []controlplane.PlanResult
	var err error
	if action == controlplane.ActionApply && revision.ID == "" {
		raw, marshalErr := json.Marshal(baseSpec)
		if marshalErr != nil {
			return result, marshalErr
		}
		_, planResults, err = s.orchestrator.Planner().EnsureRevisionAndPlanBatch(ctx, controlplane.RevisionInput{
			ApplicationID:       app.ID,
			Generation:          app.Generation,
			SpecHash:            app.SpecHash,
			RenderedRuntimeSpec: raw,
			ManagedFileManifest: runtimeManagedFileManifest(baseSpec),
			ImageReference:      app.ImageReference,
			ResolvedImageDigest: app.ImageDigest,
			SpecYAML:            app.SpecYAML,
		}, inputs)
	} else {
		planResults, err = s.orchestrator.Planner().PlanBatch(ctx, inputs)
	}
	if err != nil {
		return result, err
	}
	for _, item := range planResults {
		result.JobIDs = append(result.JobIDs, item.Job.ID)
		if item.Created {
			result.CreatedJobIDs = append(result.CreatedJobIDs, item.Job.ID)
		}
	}
	s.orchestrator.Wake()
	return result, nil
}

func orchestratorPriority(action string) int {
	switch action {
	case controlplane.ActionPurge:
		return 30
	case controlplane.ActionStop:
		return 20
	default:
		return 10
	}
}

func runtimeManagedFileManifest(spec appruntime.Spec) []map[string]any {
	manifest := make([]map[string]any, 0, len(spec.Files))
	for _, file := range spec.Files {
		sum := sha256.Sum256(file.Content)
		item := map[string]any{
			"path":   file.Path,
			"mode":   file.Mode,
			"sha256": hex.EncodeToString(sum[:]),
		}
		if file.UID != nil {
			item["uid"] = *file.UID
		}
		if file.GID != nil {
			item["gid"] = *file.GID
		}
		manifest = append(manifest, item)
	}
	return manifest
}

func (s *Service) enqueueDeploymentPlanResult(result DeploymentPlanResult) {
	// The durable AppDB jobs were already written by the planner. The wake
	// signal is only a latency optimization; a lost wake is repaired by the
	// controller's DB due scan.
	if s != nil && s.orchestrator != nil {
		s.orchestrator.Wake()
	}
}

func mergeDeploymentPlanResults(items ...DeploymentPlanResult) DeploymentPlanResult {
	out := DeploymentPlanResult{}
	for _, item := range items {
		out.JobIDs = append(out.JobIDs, item.JobIDs...)
		out.CreatedJobIDs = append(out.CreatedJobIDs, item.CreatedJobIDs...)
		out.planningValidated = out.planningValidated || item.planningValidated
	}
	return out
}

func (s *Service) reconcileStopTargets(ctx context.Context, app Application, targetIDs []string) ([]string, error) {
	instances, err := s.runtimeInstances(ctx, app.ID)
	if err != nil {
		return nil, err
	}
	wanted := stringBoolSet(targetIDs)
	out := []string{}
	for _, instance := range instances {
		if len(wanted) > 0 && !wanted[instance.ServerID] {
			continue
		}
		out = append(out, instance.ServerID)
	}
	if app.DeletionRequested {
		persistentServers, err := s.persistentLocationServerIDs(ctx, app.ID)
		if err != nil {
			return nil, err
		}
		for _, serverID := range persistentServers {
			if len(wanted) == 0 || wanted[serverID] {
				out = append(out, serverID)
			}
		}
	}
	if app.Kind == ApplicationKindFacility {
		for _, serverID := range targetIDs {
			out = append(out, serverID)
		}
	}
	return uniqueStringItems(out), nil
}

func (s *Service) reconcileRemovedTargets(ctx context.Context, app Application) ([]string, error) {
	instances, err := s.runtimeInstances(ctx, app.ID)
	if err != nil {
		return nil, err
	}
	desired := stringBoolSet(app.DeploymentServers)
	if app.DeploymentMode == DeploymentModeAll || strings.TrimSpace(app.DeploymentMode) == "" {
		targets, err := s.deploymentTargets(ctx, app)
		if err != nil {
			return nil, err
		}
		desired = map[string]bool{}
		for _, target := range targets {
			desired[target.ID] = true
		}
	}
	out := []string{}
	for _, instance := range instances {
		if !desired[instance.ServerID] {
			out = append(out, instance.ServerID)
		}
	}
	return uniqueStringItems(out), nil
}

func (s *Service) filterUnsatisfiedDeploymentTargets(ctx context.Context, app Application, spec appruntime.Spec, targets []server.Server) ([]server.Server, error) {
	out := make([]server.Server, 0, len(targets))
	for _, target := range targets {
		desired, err := s.runtimeSpecForServer(ctx, app, spec, target, nil)
		if err != nil {
			return nil, err
		}
		instance, err := s.runtimeInstanceForServer(ctx, app.ID, target.ID)
		if err != nil {
			if isNotFound(err) {
				out = append(out, target)
				continue
			}
			return nil, err
		}
		if !runtimeInstanceSatisfiesDesired(instance, desired) {
			out = append(out, target)
		}
	}
	return out, nil
}

func runtimeInstanceSatisfiesDesired(instance appruntime.Instance, desired appruntime.Spec) bool {
	if instance.DesiredState != appruntime.DesiredRunning || instance.Status != appruntime.StatusRunning {
		return false
	}
	// Content hash wins over generation: facility (and any other) global
	// generation bumps must not force redeploy when this node's rendered
	// desired spec is unchanged.
	if strings.TrimSpace(desired.SpecHash) != "" && strings.TrimSpace(instance.RuntimeSpec.SpecHash) != "" {
		return instance.RuntimeSpec.SpecHash == desired.SpecHash
	}
	if instance.LastDeployedGeneration != desired.Generation {
		return false
	}
	return strings.TrimSpace(desired.SpecHash) == ""
}

func (s *Service) triggerApplicationReconcile(ctx context.Context, app Application, spec appruntime.Spec, triggerType, fallbackSummary string) error {
	return s.triggerApplicationReconcileWithPayload(ctx, app.ID, triggerType, map[string]any{
		"applicationIds": []string{app.ID},
		"force":          false,
		"reason":         firstNonEmpty(triggerType, "application_change"),
	})
}

func (s *Service) triggerApplicationReconcileWithPayload(ctx context.Context, appID, triggerType string, payload map[string]any) error {
	_, err := s.triggerApplicationReconcileTask(ctx, appID, triggerType, payload)
	return err
}

func (s *Service) triggerApplicationReconcileTask(ctx context.Context, appID, triggerType string, payload map[string]any) (tasks.Task, error) {
	if s.reconcileTrigger == nil {
		return tasks.Task{}, panelerr.Validation("application_reconciler_unavailable", "Application reconciler is unavailable")
	}
	if payload == nil {
		payload = map[string]any{}
	}
	if _, ok := payload["applicationIds"]; !ok {
		payload["applicationIds"] = []string{appID}
	}
	task, _, err := s.reconcileTrigger.TriggerApplicationReconcile(ctx, tasks.PeriodicTrigger{
		Type:                firstNonEmpty(triggerType, "application_change"),
		TriggerResourceType: "application",
		TriggerResourceID:   appID,
		Payload:             payload,
	})
	return task, err
}

func filterDeploymentTargets(targets []server.Server, targetIDs []string) []server.Server {
	if len(targetIDs) == 0 {
		return targets
	}
	wanted := stringBoolSet(targetIDs)
	if len(wanted) == 0 {
		return targets
	}
	out := make([]server.Server, 0, len(targets))
	for _, target := range targets {
		if wanted[target.ID] {
			out = append(out, target)
		}
	}
	return out
}

func serverIDsFromTargets(targets []server.Server) []string {
	out := make([]string, 0, len(targets))
	for _, target := range targets {
		out = append(out, target.ID)
	}
	return uniqueStringItems(out)
}

func stringBoolSet(values []string) map[string]bool {
	out := map[string]bool{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" {
			out[value] = true
		}
	}
	return out
}

func uniqueStringItems(values []string) []string {
	seen := map[string]bool{}
	out := make([]string, 0, len(values))
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" || seen[value] {
			continue
		}
		seen[value] = true
		out = append(out, value)
	}
	return out
}

func firstString(values []string) string {
	if len(values) == 0 {
		return ""
	}
	return values[0]
}

type stopTaskRunOptions struct {
	purge     bool
	targetIDs []string
}

func stopTaskOptions(task tasks.Task) (stopTaskRunOptions, error) {
	out := stopTaskRunOptions{}
	if strings.TrimSpace(task.ParamsJSON) != "" && strings.TrimSpace(task.ParamsJSON) != "{}" {
		var params struct {
			Purge    bool   `json:"purge"`
			ServerID string `json:"serverId"`
		}
		if err := json.Unmarshal([]byte(task.ParamsJSON), &params); err != nil {
			return stopTaskRunOptions{}, err
		}
		out.purge = params.Purge
		if strings.TrimSpace(params.ServerID) != "" {
			out.targetIDs = []string{strings.TrimSpace(params.ServerID)}
		}
	}
	if len(out.targetIDs) == 0 && strings.TrimSpace(task.ServerID) != "" && strings.TrimSpace(task.ResourceID) != "" {
		out.targetIDs = []string{strings.TrimSpace(task.ServerID)}
	}
	return out, nil
}

func applyDeploymentTargets(job appruntime.Spec, app Application) (appruntime.Spec, error) {
	if _, _, err := normalizeDeploymentTargets(app.DeploymentMode, app.DeploymentServers, app.PersistentPath); err != nil {
		return appruntime.Spec{}, err
	}
	if app.Enabled && deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) {
		return appruntime.Spec{}, panelerr.Validation("application_deployment_servers_required", "select at least one deployment server")
	}
	return job, nil
}

func (s *Service) deploymentTargets(ctx context.Context, app Application) ([]server.Server, error) {
	if s.servers == nil {
		return nil, panelerr.Validation("server_provider_unavailable", "Server provider is unavailable")
	}
	mode, selected, err := normalizeDeploymentTargets(app.DeploymentMode, app.DeploymentServers, app.PersistentPath)
	if err != nil {
		return nil, err
	}
	if mode == DeploymentModeSelected {
		out := make([]server.Server, 0, len(selected))
		for _, serverID := range selected {
			srv, err := s.servers.Get(ctx, serverID)
			if err != nil {
				return nil, err
			}
			out = append(out, srv)
		}
		return out, nil
	}
	servers, err := s.servers.List(ctx)
	if err != nil {
		return nil, err
	}
	out := make([]server.Server, 0, len(servers))
	for _, srv := range servers {
		if ensureAgentRuntimeReady(srv) == nil {
			out = append(out, srv)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].ID < out[j].ID })
	return out, nil
}

func ensureAgentRuntimeReady(srv server.Server) error {
	baseURL, ok := agentURLFromServer(srv)
	if !ok || strings.TrimSpace(baseURL) == "" {
		return panelerr.Validation("agent_required", "Agent is required for application runtime")
	}
	if srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
		return panelerr.Validation("agent_incompatible", "Agent is not compatible with application runtime")
	}
	return nil
}

func (s *Service) runtimeSpecForServer(ctx context.Context, app Application, spec appruntime.Spec, srv server.Server, files []ApplicationFile) (appruntime.Spec, error) {
	if s.facilityRuntime != nil {
		if facilitySpec, ok, err := s.facilityRuntime.RuntimeSpecForServer(ctx, app, srv); err != nil || ok {
			return facilitySpec, err
		}
	}
	out := spec
	out.ApplicationID = app.ID
	out.InstanceID = runtimeInstanceID(app.ID, srv.ID)
	out.ContainerName = runtimeContainerName(app)
	if s.storageResolver != nil {
		mountsBefore := out.Mounts
		resolved, err := s.storageResolver.ResolveStorageShareMounts(ctx, app, srv, out.Mounts)
		if err != nil {
			return appruntime.Spec{}, err
		}
		out.Mounts = resolved
		// 设施配置（存储服务器/根目录）变化会改变解析后的挂载，进而改变
		// 实例期望 spec hash，触发巡检重建，避免容器继续挂旧路径。
		if !reflect.DeepEqual(mountsBefore, resolved) {
			out.SpecHash = runtimeSpecHashWithMounts(app.SpecHash, resolved)
		}
	}
	if out.Env == nil {
		out.Env = map[string]string{}
	} else {
		out.Env = cloneStringMap(out.Env)
	}
	for key, value := range map[string]string{
		"PANEL_SERVER_ID":           srv.ID,
		"PANEL_SERVER_NAME":         srv.Name,
		"PANEL_SERVER_SSH_HOST":     srv.Host,
		"PANEL_SERVER_SSH_PORT":     strconv.Itoa(srv.Port),
		"PANEL_SERVER_SSH_USERNAME": srv.SSHUsername,
	} {
		if _, exists := out.Env[key]; !exists {
			out.Env[key] = value
		}
	}
	renderedFiles, err := s.renderManagedFilesForServer(ctx, app, srv, out.Files, files)
	if err != nil {
		return appruntime.Spec{}, err
	}
	out.Files = renderedFiles
	return out, nil
}

func runtimeSpecHashWithMounts(base string, mounts []appruntime.Mount) string {
	raw, _ := json.Marshal(mounts)
	sum := sha256.Sum256([]byte(base + "\n" + string(raw)))
	return hex.EncodeToString(sum[:])
}

func (s *Service) renderManagedFilesForServer(ctx context.Context, app Application, srv server.Server, managed []appruntime.ManagedFile, files []ApplicationFile) ([]appruntime.ManagedFile, error) {
	if len(managed) == 0 || len(files) == 0 {
		return managed, nil
	}
	filesByAllocation := map[string]ApplicationFile{}
	for _, file := range files {
		filesByAllocation[applicationFileAllocationName(file.ID)] = file
	}
	data, err := s.templateData(ctx, app, files, &srv)
	if err != nil {
		return nil, err
	}
	out := append([]appruntime.ManagedFile(nil), managed...)
	for i, item := range out {
		file, ok := filesByAllocation[item.Path]
		if !ok || file.Kind != ApplicationFileKindTemplate {
			continue
		}
		text := string(file.Content)
		if s.renderer != nil {
			text, err = s.renderer.Render(ctx, text, data)
			if err != nil {
				return nil, err
			}
		}
		out[i].Content = []byte(text)
	}
	return out, nil
}

func runtimeInstanceID(appID, serverID string) string {
	return strings.TrimSpace(appID) + "-" + strings.TrimSpace(serverID)
}

func runtimeContainerName(app Application) string {
	name := strings.TrimSpace(app.Name)
	if name == "" {
		name = app.ID
	}
	return "panel-" + sanitizeRuntimeName(name)
}

func sanitizeRuntimeName(value string) string {
	value = strings.ToLower(strings.TrimSpace(value))
	var b strings.Builder
	for _, r := range value {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') || r == '-' || r == '_' || r == '.' {
			b.WriteRune(r)
			continue
		}
		b.WriteByte('-')
	}
	out := strings.Trim(b.String(), "-_.")
	if out == "" {
		return "runtime"
	}
	return out
}

func (s *Service) upsertRuntimeInstance(ctx context.Context, appID, serverID string, spec appruntime.Spec, desired, status, containerID, lastErr string) error {
	return s.upsertRuntimeInstanceWithContainerNamePolicy(ctx, appID, serverID, spec, desired, status, containerID, lastErr, false)
}

func (s *Service) upsertRuntimeInstancePreservingContainerName(ctx context.Context, appID, serverID string, spec appruntime.Spec, desired, status, containerID, lastErr string) error {
	return s.upsertRuntimeInstanceWithContainerNamePolicy(ctx, appID, serverID, spec, desired, status, containerID, lastErr, true)
}

func (s *Service) upsertRuntimeInstanceWithContainerNamePolicy(ctx context.Context, appID, serverID string, spec appruntime.Spec, desired, status, containerID, lastErr string, preserveContainerName bool) error {
	raw, err := json.Marshal(spec)
	if err != nil {
		return err
	}
	now := formatTime(time.Now().UTC())
	containerNameExpr := "excluded.container_name"
	if preserveContainerName {
		containerNameExpr = "COALESCE(NULLIF(application_instances.container_name, ''), excluded.container_name)"
	}
	_, err = orm.RawExec(ctx, s.db, fmt.Sprintf(`INSERT INTO application_instances(id,application_id,server_id,container_name,container_id,desired_state,status,runtime_spec_json,last_deployed_generation,last_error,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(application_id,server_id) DO UPDATE SET
			id=excluded.id,
			container_name=%s,
			container_id=excluded.container_id,
			desired_state=excluded.desired_state,
			status=excluded.status,
			runtime_spec_json=excluded.runtime_spec_json,
			last_deployed_generation=excluded.last_deployed_generation,
			last_error=excluded.last_error,
			updated_at=excluded.updated_at`, containerNameExpr),
		spec.InstanceID, appID, serverID, spec.ContainerName, containerID, desired, status, string(raw), spec.Generation, lastErr, now, now)
	return err
}

func (s *Service) markRuntimeInstance(ctx context.Context, instanceID, desired, status, containerID, lastErr string) error {
	now := formatTime(time.Now().UTC())
	_, err := orm.RawExec(ctx, s.db, `UPDATE application_instances SET desired_state=?,status=?,container_id=COALESCE(NULLIF(?, ''), container_id),last_error=?,updated_at=? WHERE id=?`,
		desired, status, containerID, lastErr, now, instanceID)
	return err
}

func (s *Service) deleteRuntimeInstanceForServer(ctx context.Context, appID, serverID string) error {
	instance, err := s.runtimeInstanceForServer(ctx, appID, serverID)
	if err != nil {
		if isNotFound(err) {
			return nil
		}
		return err
	}
	if err := orm.New(s.db).From("application_instances").Where("application_id=?", appID).And("server_id=?", serverID).Delete(ctx); err != nil {
		return err
	}
	return orm.New(s.db).From("application_reconcile_states").Where("instance_id=?", instance.ID).Delete(ctx)
}

func (s *Service) deleteApplicationIfRuntimeGone(ctx context.Context, appID string) error {
	var deletionRequested int
	if err := orm.RawRow(ctx, s.db, `SELECT deletion_requested FROM applications WHERE id=?`, appID).Scan(&deletionRequested); err != nil {
		if err == sql.ErrNoRows {
			return nil
		}
		return err
	}
	if deletionRequested == 0 {
		return nil
	}
	instances, err := s.runtimeInstances(ctx, appID)
	if err != nil {
		return err
	}
	if len(instances) > 0 {
		return nil
	}
	// 终态部署行不再引用应用。活跃行仍占冲突域，此时不物理删除应用。
	if _, err := orm.RawExec(ctx, s.db, `DELETE FROM event_runs WHERE type='application_deploy' AND application_id=? AND status IN ('completed','failed','cancelled')`, appID); err != nil {
		return err
	}
	var active int
	if err := s.db.QueryRowContext(ctx, `SELECT COUNT(*) FROM event_runs WHERE type='application_deploy' AND application_id=? AND status IN ('queued','running','failed_retryable')`, appID).Scan(&active); err != nil {
		return err
	}
	if active > 0 {
		return nil
	}
	res, err := orm.RawExec(ctx, s.db, `DELETE FROM applications WHERE id=? AND deletion_requested=1`, appID)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil {
		return err
	}
	if affected == 0 {
		return nil
	}
	s.removeApplicationFileBlobs(appID)
	return orm.New(s.db).From("reverse_proxy_routes").Where("app_id=?", appID).Delete(ctx)
}

func (s *Service) recordApplicationReconcileFailure(ctx context.Context, appID string, response controlplane.ReconcileResponse) error {
	if err := s.ensureApplicationReconcileStateRows(ctx, appID); err != nil {
		return err
	}
	var failures sql.NullInt64
	if err := orm.RawRow(ctx, s.db, `SELECT MAX(reconcile_failures) FROM application_reconcile_states WHERE application_id=?`, appID).Scan(&failures); err != nil {
		return err
	}
	nextFailures := 1
	if failures.Valid && failures.Int64 > 0 {
		nextFailures = int(failures.Int64) + 1
	}
	nextRun := time.Now().UTC().Add(applicationReconcileFailureBackoff(nextFailures))
	// 节点不可达、SSH/host key 异常或 Agent 暂不可用属于基础设施故障：保持最长 10 分钟
	// 指数退避等待节点恢复后自动继续协调，不进入需人工解除的永久 reconcile_stopped。
	if nextFailures >= ReconcileStopAfterFailures && !isNodeUnreachableReconcileError(response) {
		if err := s.markApplicationReconcileStopped(ctx, appID); err != nil {
			return err
		}
	}
	return orm.New(s.db).From("application_reconcile_states").Where("application_id=?", appID).UpdateColumns(ctx, map[string]any{
		"reconcile_failures":       nextFailures,
		"reconcile_next_run_at":    nextRun.Format(time.RFC3339Nano),
		"reconcile_success_streak": 0,
	})
}

func isNodeUnreachableReconcileError(response controlplane.ReconcileResponse) bool {
	code := strings.ToLower(strings.TrimSpace(response.ErrorCode))
	class := strings.ToLower(strings.TrimSpace(response.ErrorClass))
	if class == "retry_exhausted" || code == "max_attempts_exceeded" {
		if lastCode, lastClass := extractLastErrorCodeClass(response.ErrorDetail); lastCode != "" || lastClass != "" {
			code = lastCode
			class = lastClass
		}
	}
	// Agent 版本缺少必需能力属于持续配置/版本不匹配，仍应熔断等待升级。
	if code == "agent_capability_missing" {
		return false
	}
	switch class {
	case "agent_unavailable", "node_unreachable", "server_unreachable", "network", "transport", "ssh_unavailable":
		return true
	}
	switch code {
	case "ssh_host_key_mismatch",
		"ssh_host_key_verification_failed",
		"ssh_connection_failed",
		"server_proxy_dial_failed",
		"server_unavailable",
		"agent_not_ready",
		"agent_required",
		"agent_health_failed",
		"runtime_unavailable",
		"firewall_channel_preflight_failed",
		"execution_evidence_unreachable":
		return true
	default:
		return false
	}
}

// extractLastErrorCodeClass parses the root error appended by orchestrator's
// max_attempts_exceeded wrapper:
// "retry limit reached after N attempts; last error code=<c> class=<k>: ..."
func extractLastErrorCodeClass(detail string) (code string, class string) {
	lower := strings.ToLower(detail)
	if idx := strings.Index(lower, "code="); idx >= 0 {
		rest := lower[idx+len("code="):]
		if end := strings.IndexAny(rest, " :;\t\r\n"); end >= 0 {
			code = rest[:end]
		} else {
			code = rest
		}
	}
	if idx := strings.Index(lower, "class="); idx >= 0 {
		rest := lower[idx+len("class="):]
		if end := strings.IndexAny(rest, " :;\t\r\n"); end >= 0 {
			class = rest[:end]
		} else {
			class = rest
		}
	}
	return strings.TrimSpace(code), strings.TrimSpace(class)
}

func (s *Service) markApplicationReconcileStopped(ctx context.Context, appID string) error {
	// 协调停止是派生状态，不写 applications.updated_at，避免协调动作污染配置更新时间。
	return orm.New(s.db).From("applications").Where("id=?", appID).UpdateColumns(ctx, map[string]any{
		"reconcile_stopped": 1,
	})
}

func (s *Service) resetApplicationReconcileStopped(ctx context.Context, appID string) error {
	if err := s.resetApplicationReconcileFailures(ctx, appID); err != nil {
		return err
	}
	return orm.New(s.db).From("applications").Where("id=?", appID).UpdateColumns(ctx, map[string]any{
		"reconcile_stopped": 0,
	})
}

func (s *Service) resetApplicationReconcileFailures(ctx context.Context, appID string) error {
	return orm.New(s.db).From("application_reconcile_states").Where("application_id=?", appID).UpdateColumns(ctx, map[string]any{
		"reconcile_failures":       0,
		"reconcile_next_run_at":    "",
		"reconcile_success_streak": 0,
	})
}

func (s *Service) ensureApplicationReconcileStateRows(ctx context.Context, appID string) error {
	instances, err := s.runtimeInstances(ctx, appID)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, instance := range instances {
		if _, err := orm.RawExec(ctx, s.db, `INSERT INTO application_reconcile_states(instance_id,application_id,server_id,observed_at)
			VALUES(?,?,?,?) ON CONFLICT(instance_id) DO UPDATE SET application_id=excluded.application_id,server_id=excluded.server_id,observed_at=excluded.observed_at`,
			instance.ID, instance.ApplicationID, instance.ServerID, now); err != nil {
			return err
		}
	}
	return nil
}

func isRuntimeAlreadyRequestedState(err error) bool {
	if err == nil {
		return false
	}
	return strings.Contains(strings.ToLower(err.Error()), "already has requested state")
}

func applicationReconcileFailureBackoff(failures int) time.Duration {
	if failures <= 0 {
		return 0
	}
	delay := 30 * time.Second
	for i := 1; i < failures; i++ {
		delay *= 2
		if delay >= 10*time.Minute {
			return 10 * time.Minute
		}
	}
	return delay
}

func (s *Service) runtimeInstances(ctx context.Context, appID string) ([]appruntime.Instance, error) {
	var rows []models.ApplicationInstance
	if err := orm.New(s.db).From("application_instances").Where("application_id=?", appID).OrderBy("server_id ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := make([]appruntime.Instance, 0, len(rows))
	for _, m := range rows {
		out = append(out, toRuntimeInstance(m))
	}
	return out, nil
}

func (s *Service) runtimeInstance(ctx context.Context, appID, instanceID string) (appruntime.Instance, error) {
	if strings.TrimSpace(instanceID) == "" {
		return appruntime.Instance{}, panelerr.Validation("runtime_instance_required", "Runtime instance is required")
	}
	var m models.ApplicationInstance
	if err := orm.New(s.db).From("application_instances").Where("application_id=?", appID).And("id=?", instanceID).First(ctx, &m); err != nil {
		if err == sql.ErrNoRows {
			return appruntime.Instance{}, panelerr.NotFound("application_instance")
		}
		return appruntime.Instance{}, err
	}
	return toRuntimeInstance(m), nil
}

func (s *Service) primaryRuntimeInstance(ctx context.Context, appID string) (appruntime.Instance, error) {
	instances, err := s.runtimeInstances(ctx, appID)
	if err != nil {
		return appruntime.Instance{}, err
	}
	if len(instances) == 0 {
		return appruntime.Instance{}, panelerr.NotFound("application_instance")
	}
	return instances[0], nil
}

func persistentRestoreTargetServer(app Application) (string, error) {
	mode, servers, err := normalizeDeploymentTargets(app.DeploymentMode, app.DeploymentServers, app.PersistentPath)
	if err != nil {
		return "", err
	}
	if mode != DeploymentModeSelected || len(servers) != 1 {
		return "", panelerr.Validation("application_persistent_single_target_required", "persistent applications must target exactly one server")
	}
	return servers[0], nil
}

func isPanelNotFound(err error) bool {
	var panelError *panelerr.Error
	return errors.As(err, &panelError) && panelError.Code == "not_found"
}

func (s *Service) runtimeInstanceForServer(ctx context.Context, appID, serverID string) (appruntime.Instance, error) {
	var m models.ApplicationInstance
	if err := orm.New(s.db).From("application_instances").Where("application_id=?", appID).And("server_id=?", serverID).First(ctx, &m); err != nil {
		if err == sql.ErrNoRows {
			return appruntime.Instance{}, panelerr.NotFound("application_instance")
		}
		return appruntime.Instance{}, err
	}
	return toRuntimeInstance(m), nil
}

type cachedImageUpdate struct {
	LocalDigest     string
	LatestDigest    string
	UpdateAvailable bool
	CheckedAt       *time.Time
	LastError       string
}

func (s *Service) cachedImageUpdate(ctx context.Context, serverID string, references []string) (cachedImageUpdate, bool, error) {
	for _, reference := range references {
		var m models.ImageUpdate
		if err := orm.New(s.db).From("image_updates").Where("server_id=?", serverID).And("reference=?", reference).First(ctx, &m); err != nil {
			if err == sql.ErrNoRows {
				continue
			}
			return cachedImageUpdate{}, false, err
		}
		item := cachedImageUpdate{
			LocalDigest:     m.LocalDigest,
			LatestDigest:    m.LatestDigest,
			UpdateAvailable: m.UpdateAvailable,
			LastError:       m.LastError,
		}
		checked := m.CheckedAt
		item.CheckedAt = &checked
		return item, true, nil
	}
	return cachedImageUpdate{}, false, nil
}

// refreshInstanceStatuses projects the AppDB observation snapshot. It must not
// call the Agent: request handlers (runtime GET, deploy/restart receipts) are not
// allowed to fan out RuntimeStatus RPCs. Freshness comes from Agent reports, the
// cycle drift collector and orchestrator observations, all written through
// ObservationWriter.
func (s *Service) refreshInstanceStatuses(ctx context.Context, instances []appruntime.Instance) []appruntime.InstanceStatus {
	return s.cachedInstanceStatuses(ctx, instances)
}

func (s *Service) cachedInstanceStatuses(ctx context.Context, instances []appruntime.Instance) []appruntime.InstanceStatus {
	out := make([]appruntime.InstanceStatus, 0, len(instances))
	for _, instance := range instances {
		observedAt := instance.UpdatedAt
		if observedAt.IsZero() {
			observedAt = time.Now().UTC()
		}
		status := appruntime.InstanceStatus{
			InstanceID:    instance.ID,
			ServerID:      instance.ServerID,
			ContainerName: instance.ContainerName,
			ContainerID:   instance.ContainerID,
			Status:        instance.Status,
			DesiredState:  instance.DesiredState,
			LastError:     instance.LastError,
			ObservedAt:    observedAt,
		}
		if s.servers != nil {
			if srv, err := s.servers.Get(ctx, instance.ServerID); err == nil {
				status.ServerName = strings.TrimSpace(firstNonEmpty(srv.Name, srv.ID))
			}
		}
		out = append(out, status)
	}
	return out
}

func (s *Service) handleAgentError(ctx context.Context, srv server.Server, err error) bool {
	if s.agentErrors == nil {
		return false
	}
	return s.agentErrors.HandleAgentError(ctx, srv, err)
}

func aggregateRuntimeStatus(enabled bool, instances []appruntime.InstanceStatus) string {
	if !enabled {
		return appruntime.StatusStopped
	}
	if len(instances) == 0 {
		return appruntime.StatusPending
	}
	allRunning := true
	anyMissing := false
	for _, instance := range instances {
		switch instance.Status {
		case appruntime.StatusFailed:
			return appruntime.StatusFailed
		case appruntime.StatusMissing:
			anyMissing = true
			allRunning = false
		case appruntime.StatusRunning:
		default:
			allRunning = false
		}
	}
	if allRunning {
		return appruntime.StatusRunning
	}
	if anyMissing {
		return appruntime.StatusMissing
	}
	return appruntime.StatusPending
}

func agentURLFromServer(srv server.Server) (string, bool) {
	if srv.Traits == nil || strings.TrimSpace(srv.Traits[agentcontract.TraitEnabled]) != "true" {
		return "", false
	}
	u := strings.TrimSpace(srv.Traits[agentcontract.TraitURL])
	return u, u != ""
}

func cloneStringMap(in map[string]string) map[string]string {
	if len(in) == 0 {
		return map[string]string{}
	}
	out := make(map[string]string, len(in))
	for key, value := range in {
		out[key] = value
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return strings.TrimSpace(value)
		}
	}
	return ""
}

func serverNameForImageTarget(ctx context.Context, provider ServerProvider, serverID string) string {
	if provider == nil {
		return ""
	}
	srv, err := provider.Get(ctx, serverID)
	if err != nil {
		return ""
	}
	return strings.TrimSpace(firstNonEmpty(srv.Name, srv.ID))
}

func imageReferenceCandidates(values ...string) []string {
	seen := map[string]struct{}{}
	out := []string{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value == "" {
			continue
		}
		for _, candidate := range []string{value, imageReferenceWithLatest(value)} {
			if candidate == "" {
				continue
			}
			if _, ok := seen[candidate]; ok {
				continue
			}
			seen[candidate] = struct{}{}
			out = append(out, candidate)
		}
	}
	return out
}

func imageReferenceWithLatest(reference string) string {
	if reference == "" || strings.Contains(reference, "@") {
		return ""
	}
	lastSlash := strings.LastIndex(reference, "/")
	lastColon := strings.LastIndex(reference, ":")
	if lastColon > lastSlash {
		return ""
	}
	return reference + ":latest"
}

func deploymentTargetsEmpty(mode string, servers []string) bool {
	return normalizeDeploymentMode(mode) == DeploymentModeSelected && len(uniqueSortedDeploymentServers(servers)) == 0
}

func normalizeDeploymentTargets(mode string, servers []string, persistentPath string) (string, []string, error) {
	mode = strings.TrimSpace(mode)
	if mode == "" {
		mode = DeploymentModeAll
	}
	if mode != DeploymentModeAll && mode != DeploymentModeSelected {
		return "", nil, panelerr.Validation("application_deployment_mode_invalid", "deployment mode must be all or selected")
	}
	out := uniqueSortedDeploymentServers(servers)
	if mode == DeploymentModeAll {
		out = nil
	}
	if strings.TrimSpace(persistentPath) != "" && (mode != DeploymentModeSelected || len(out) > 1) {
		return "", nil, panelerr.Validation("application_persistent_single_target_required", "persistent applications must target exactly one server")
	}
	return mode, out, nil
}

// forceDisableApplication atomically disables an enabled application when it has
// zero selected deployment targets and emits a system process event.
func (s *Service) forceDisableApplication(ctx context.Context, app Application, reason string) error {
	if s == nil || s.db == nil || !app.Enabled {
		return nil
	}
	now := formatTime(time.Now().UTC())
	res, err := orm.RawExec(ctx, s.db, `UPDATE applications SET enabled=0,version=version+1,updated_at=? WHERE id=? AND enabled=1`, now, app.ID)
	if err != nil {
		return err
	}
	affected, err := res.RowsAffected()
	if err != nil || affected == 0 {
		return err
	}
	_ = logging.EmitProcess(ctx, logging.ProcessSpec{
		EventKey:  "application_disabled",
		Module:    "applications",
		Origin:    events.OriginSystem,
		Title:     fmt.Sprintf("Disabled %s", firstNonEmpty(app.Name, app.ID)),
		Summary:   "Application disabled because selected deployment servers is empty",
		State:     logging.ProcessSucceeded,
		Level:     "warn",
		Finished:  true,
		EventType: "application.disabled",
		Resources: []logging.Resource{
			logging.ResourceRef("application", app.ID, app.Name, "target"),
		},
		Fields: []zap.Field{
			zap.String("action", "disable"),
			zap.String("trigger", reason),
			zap.String("reason", reason),
			zap.String("applicationId", app.ID),
			zap.String("deploymentMode", normalizeDeploymentMode(app.DeploymentMode)),
			zap.String("applicationName", app.Name),
		},
	})
	return nil
}

// EnforceZeroSelectedNodesDisabled disables any enabled user application in
// selected mode whose deployment server list is empty (e.g. legacy or restored DBs).
func (s *Service) EnforceZeroSelectedNodesDisabled(ctx context.Context) (int, error) {
	if s == nil || s.db == nil {
		return 0, nil
	}
	var rows []models.Application
	if err := orm.New(s.db).From("applications").
		Select("id", "name", "enabled", "deployment_mode", "deployment_server_ids_json").
		Where("kind<>?", ApplicationKindFacility).
		And("deletion_requested=0").
		And("enabled=1").
		And("deployment_mode=?", DeploymentModeSelected).
		All(ctx, &rows); err != nil {
		return 0, err
	}
	disabled := 0
	for _, row := range rows {
		app := toDomainApplication(row)
		if !deploymentTargetsEmpty(app.DeploymentMode, app.DeploymentServers) {
			continue
		}
		if err := s.forceDisableApplication(ctx, app, "zero_deployment_servers"); err != nil {
			return disabled, err
		}
		disabled++
	}
	return disabled, nil
}

func uniqueSortedDeploymentServers(servers []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(servers))
	for _, serverID := range servers {
		serverID = strings.TrimSpace(serverID)
		if serverID == "" {
			continue
		}
		if _, ok := seen[serverID]; ok {
			continue
		}
		seen[serverID] = struct{}{}
		out = append(out, serverID)
	}
	sort.Strings(out)
	return out
}

func normalizeDeploymentMode(mode string) string {
	mode = strings.TrimSpace(mode)
	if mode == "" {
		return DeploymentModeAll
	}
	return mode
}

func deploymentTargetSetEqual(leftMode string, leftServers []string, rightMode string, rightServers []string) bool {
	leftMode = normalizeDeploymentMode(leftMode)
	rightMode = normalizeDeploymentMode(rightMode)
	if leftMode != rightMode {
		return false
	}
	if leftMode == DeploymentModeAll {
		return true
	}
	return reflect.DeepEqual(uniqueSortedDeploymentServers(leftServers), uniqueSortedDeploymentServers(rightServers))
}

// hasMissingSelectedDeploymentInstances reports whether an enabled selected-mode
// application still lacks a non-purged instance row for one or more desired
// servers. Callers use this to force reconcile on save even when SpecHash is
// unchanged (for example after a prior plan never created the new target).
func (s *Service) hasMissingSelectedDeploymentInstances(ctx context.Context, app Application) (bool, error) {
	if !app.Enabled || app.DeletionRequested {
		return false, nil
	}
	mode := normalizeDeploymentMode(app.DeploymentMode)
	if mode != DeploymentModeSelected {
		return false, nil
	}
	selected := uniqueSortedDeploymentServers(app.DeploymentServers)
	if len(selected) == 0 {
		return false, nil
	}
	instances, err := s.runtimeInstances(ctx, app.ID)
	if err != nil {
		return false, err
	}
	have := map[string]struct{}{}
	for _, instance := range instances {
		serverID := strings.TrimSpace(instance.ServerID)
		if serverID == "" || strings.TrimSpace(instance.DesiredState) == controlplane.DesiredPurged {
			continue
		}
		have[serverID] = struct{}{}
	}
	for _, serverID := range selected {
		if _, ok := have[serverID]; !ok {
			return true, nil
		}
	}
	return false, nil
}

func normalizeReverseProxyRules(rules []ReverseProxyRule) ([]ReverseProxyRule, error) {
	out := make([]ReverseProxyRule, 0, len(rules))
	for _, rule := range rules {
		domain := strings.ToLower(strings.TrimSpace(rule.Domain))
		if domain == "" {
			continue
		}
		if !validReverseProxyDomain(domain) {
			return nil, panelerr.Validation("application_reverse_proxy_domain_invalid", "reverse proxy domain is invalid")
		}
		if rule.TargetPort <= 0 || rule.TargetPort > 65535 {
			return nil, panelerr.Validation("application_reverse_proxy_target_port_invalid", "reverse proxy target port must be between 1 and 65535")
		}
		httpPortMode, modeOK := normalizeReverseProxyHTTPPortMode(rule.HTTPPortMode)
		if !modeOK {
			return nil, panelerr.Validation("application_reverse_proxy_http_port_mode_invalid", "reverse proxy HTTP port mode must be serve or redirect")
		}
		clientMaxBodySize, sizeOK := normalizedReverseProxyClientMaxBodySize(rule.ClientMaxBodySize)
		if !sizeOK {
			return nil, panelerr.Validation("application_reverse_proxy_client_max_body_size_invalid", "reverse proxy client max body size must be an nginx size between 1k and 1024m")
		}
		securityPolicy, err := NormalizeSecurityPolicy(rule.Security, "application_reverse_proxy")
		if err != nil {
			return nil, err
		}
		// Origin membership and the primary origin are resolved by the facility
		// reverse-proxy policy from the global gateway nodes and the deployment
		// targets; any client-provided values are ignored.
		anyAccess := rule.AnyAccess
		anyAccess.PrimaryOriginServerID = ""
		paths := make([]ReverseProxyPath, 0, len(rule.Paths))
		pathKeys := map[string]struct{}{}
		for _, item := range rule.Paths {
			proxyPath := strings.TrimSpace(item.Path)
			if proxyPath == "" {
				proxyPath = "/"
			}
			if !validNginxPath(proxyPath) {
				return nil, panelerr.Validation("application_reverse_proxy_path_invalid", "reverse proxy path is invalid")
			}
			if err := validateReverseProxyPathReserved(proxyPath); err != nil {
				return nil, err
			}
			if _, ok := pathKeys[proxyPath]; ok {
				return nil, panelerr.Validation("application_reverse_proxy_path_duplicate", "reverse proxy path is duplicated")
			}
			pathKeys[proxyPath] = struct{}{}
			options, err := NormalizeHTTPRouteOptions(item.Options, true, true, HTTPRouteModeOff)
			if err != nil {
				return nil, err
			}
			paths = append(paths, ReverseProxyPath{Path: proxyPath, Options: options})
		}
		if len(paths) == 0 {
			options, _ := NormalizeHTTPRouteOptions(HTTPRouteOptions{}, true, true, HTTPRouteModeOff)
			paths = append(paths, ReverseProxyPath{Path: "/", Options: options})
		}
		out = append(out, resolveReverseProxyRule(ReverseProxyRule{
			Domain:                 domain,
			TargetPort:             rule.TargetPort,
			AuthEnabled:            rule.AuthEnabled,
			AuthVer:                rule.AuthVer,
			AuthStrictOffline:      rule.AuthStrictOffline,
			OriginServerIDs:        nil,
			AnyAccess:              anyAccess,
			Paths:                  paths,
			HTTPSEnabled:           rule.HTTPSEnabled,
			HTTP2Enabled:           rule.HTTP2Enabled,
			HTTP3Enabled:           rule.HTTP3Enabled,
			CustomServerDirectives: rule.CustomServerDirectives,
			HTTPPortMode:           reverseProxyHTTPPortModePtr(httpPortMode),
			HSTSEnabled:            cloneReverseProxyHSTS(rule.HSTSEnabled),
			ClientMaxBodySize:      reverseProxyClientMaxBodySizePtr(clientMaxBodySize),
			Security:               securityPolicy,
		}))
	}
	return out, nil
}

func (s *Service) renderReverseProxyRules(ctx context.Context, rules []ReverseProxyRule, data map[string]any) ([]ReverseProxyRule, error) {
	out := make([]ReverseProxyRule, 0, len(rules))
	for _, rule := range rules {
		domain, err := s.renderTemplate(ctx, strings.TrimSpace(rule.Domain), data)
		if err != nil {
			return nil, err
		}
		domain = strings.ToLower(strings.TrimSpace(domain))
		if domain == "" {
			continue
		}
		if !validReverseProxyDomain(domain) {
			return nil, panelerr.Validation("application_reverse_proxy_domain_invalid", "reverse proxy domain is invalid")
		}
		httpPortMode, modeOK := normalizeReverseProxyHTTPPortMode(rule.HTTPPortMode)
		if !modeOK {
			return nil, panelerr.Validation("application_reverse_proxy_http_port_mode_invalid", "reverse proxy HTTP port mode must be serve or redirect")
		}
		clientMaxBodySize, sizeOK := normalizedReverseProxyClientMaxBodySize(rule.ClientMaxBodySize)
		if !sizeOK {
			return nil, panelerr.Validation("application_reverse_proxy_client_max_body_size_invalid", "reverse proxy client max body size must be an nginx size between 1k and 1024m")
		}
		securityPolicy, err := NormalizeSecurityPolicy(rule.Security, "application_reverse_proxy")
		if err != nil {
			return nil, err
		}
		originServerIDs := uniqueSortedStrings(rule.OriginServerIDs)
		anyAccess, err := NormalizeAnyAccessConfig(rule.AnyAccess, originServerIDs)
		if err != nil {
			return nil, err
		}
		paths := make([]ReverseProxyPath, 0, len(rule.Paths))
		pathKeys := map[string]struct{}{}
		for _, item := range rule.Paths {
			proxyPath, err := s.renderTemplate(ctx, strings.TrimSpace(item.Path), data)
			if err != nil {
				return nil, err
			}
			proxyPath = strings.TrimSpace(proxyPath)
			if proxyPath == "" {
				proxyPath = "/"
			}
			if !validNginxPath(proxyPath) {
				return nil, panelerr.Validation("application_reverse_proxy_path_invalid", "reverse proxy path is invalid")
			}
			if err := validateReverseProxyPathReserved(proxyPath); err != nil {
				return nil, err
			}
			if _, ok := pathKeys[proxyPath]; ok {
				return nil, panelerr.Validation("application_reverse_proxy_path_duplicate", "reverse proxy path is duplicated")
			}
			pathKeys[proxyPath] = struct{}{}
			options, err := NormalizeHTTPRouteOptions(item.Options, true, true, HTTPRouteModeOff)
			if err != nil {
				return nil, err
			}
			paths = append(paths, ReverseProxyPath{Path: proxyPath, Options: options})
		}
		if len(paths) == 0 {
			options, _ := NormalizeHTTPRouteOptions(HTTPRouteOptions{}, true, true, HTTPRouteModeOff)
			paths = append(paths, ReverseProxyPath{Path: "/", Options: options})
		}
		out = append(out, resolveReverseProxyRule(ReverseProxyRule{
			Domain:                 domain,
			TargetPort:             rule.TargetPort,
			AuthEnabled:            rule.AuthEnabled,
			AuthVer:                rule.AuthVer,
			AuthStrictOffline:      rule.AuthStrictOffline,
			OriginServerIDs:        originServerIDs,
			AnyAccess:              anyAccess,
			Paths:                  paths,
			HTTPSEnabled:           rule.HTTPSEnabled,
			HTTP2Enabled:           rule.HTTP2Enabled,
			HTTP3Enabled:           rule.HTTP3Enabled,
			CustomServerDirectives: rule.CustomServerDirectives,
			HTTPPortMode:           reverseProxyHTTPPortModePtr(httpPortMode),
			HSTSEnabled:            cloneReverseProxyHSTS(rule.HSTSEnabled),
			ClientMaxBodySize:      reverseProxyClientMaxBodySizePtr(clientMaxBodySize),
			Security:               securityPolicy,
		}))
	}
	return out, nil
}

func (s *Service) renderReverseProxyConfig(ctx context.Context, app Application, files []ApplicationFile) (string, string, error) {
	if len(app.ReverseProxy) == 0 {
		return "", "", nil
	}
	data, err := s.templateData(ctx, app, files, nil)
	if err != nil {
		return "", "", err
	}
	rules, err := s.renderReverseProxyRules(ctx, app.ReverseProxy, data)
	if err != nil {
		return "", "", err
	}
	if len(rules) == 0 {
		return "", "", nil
	}
	var b strings.Builder
	b.WriteString("# Managed by Panel. Application: ")
	b.WriteString(app.Name)
	b.WriteString(" (")
	b.WriteString(app.ID)
	b.WriteString(")\n")
	for _, rule := range rules {
		b.WriteString("\nserver {\n")
		b.WriteString("    listen 443 ssl;\n")
		b.WriteString("    server_name ")
		b.WriteString(rule.Domain)
		b.WriteString(";\n\n")
		for _, proxyPath := range rule.Paths {
			b.WriteString("    location ")
			b.WriteString(proxyPath.Path)
			b.WriteString(" {\n")
			b.WriteString("        proxy_pass ")
			b.WriteString(reverseProxyUpstream(runtimeContainerName(app), rule.TargetPort))
			b.WriteString(";\n")
			b.WriteString("        proxy_set_header Host $host;\n")
			b.WriteString("        proxy_set_header X-Real-IP $remote_addr;\n")
			b.WriteString("        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;\n")
			b.WriteString("        proxy_set_header X-Forwarded-Proto $scheme;\n")
			WriteNginxHTTPRouteOptions(&b, proxyPath.Options, "        ", true)
			WriteNginxWebSocketOptions(&b, proxyPath.Options.WebSocketMode, "        ")
			b.WriteString("    }\n")
		}
		b.WriteString("}\n")
	}
	return reverseProxyConfigName(app), b.String(), nil
}

func reverseProxyUpstream(containerName string, targetPort int) string {
	return "http://" + strings.TrimSpace(containerName) + ":" + strconv.Itoa(targetPort)
}

func (s *Service) ApplicationReverseProxyConfigs(ctx context.Context) ([]ApplicationReverseProxyConfig, error) {
	apps, err := s.List(ctx)
	if err != nil {
		return nil, err
	}
	candidates := make([]Application, 0, len(apps))
	for _, app := range apps {
		if app.Enabled && len(app.ReverseProxy) > 0 {
			candidates = append(candidates, app)
		}
	}
	if len(candidates) == 0 {
		return []ApplicationReverseProxyConfig{}, nil
	}
	type result struct {
		cfg ApplicationReverseProxyConfig
		err error
	}
	results := make([]result, len(candidates))
	workers := len(candidates)
	if workers > 8 {
		workers = 8
	}
	jobs := make(chan int, len(candidates))
	var wg sync.WaitGroup
	for w := 0; w < workers; w++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for idx := range jobs {
				app := candidates[idx]
				files, err := s.listFiles(ctx, app.ID, true)
				if err != nil {
					results[idx].err = err
					continue
				}
				data, err := s.templateData(ctx, app, files, nil)
				if err != nil {
					results[idx].err = err
					continue
				}
				rules, err := s.renderReverseProxyRules(ctx, app.ReverseProxy, data)
				if err != nil {
					results[idx].err = err
					continue
				}
				routes := make([]ReverseProxyRoute, 0, len(rules))
				for _, rule := range rules {
					routes = append(routes, reverseProxyRouteFromRule(rule, runtimeContainerName(app)))
				}
				results[idx].cfg = ApplicationReverseProxyConfig{
					ApplicationID:     app.ID,
					ApplicationName:   app.Name,
					DeploymentMode:    app.DeploymentMode,
					DeploymentServers: append([]string(nil), app.DeploymentServers...),
					Routes:            routes,
				}
			}
		}()
	}
	for i := range candidates {
		jobs <- i
	}
	close(jobs)
	wg.Wait()
	out := make([]ApplicationReverseProxyConfig, 0, len(candidates))
	for _, item := range results {
		if item.err != nil {
			return nil, item.err
		}
		out = append(out, item.cfg)
	}
	return out, nil
}

func reverseProxyConfigName(app Application) string {
	name := strings.TrimSpace(app.Name)
	if name == "" {
		name = app.ID
	}
	name = strings.Map(func(r rune) rune {
		if r >= 'a' && r <= 'z' || r >= 'A' && r <= 'Z' || r >= '0' && r <= '9' || r == '-' {
			return r
		}
		return '-'
	}, name)
	name = strings.Trim(name, "-")
	if name == "" {
		name = app.ID
	}
	return "panel-" + name + ".conf"
}

func validNginxToken(value string) bool {
	if value == "" {
		return false
	}
	return !strings.ContainsAny(value, " \t\r\n;{}")
}

// validReverseProxyDomain 按 DNS hostname 规则校验反向代理域名，支持单个 *. 通配前缀。
func validReverseProxyDomain(value string) bool {
	value = strings.ToLower(strings.TrimSpace(value))
	if value == "" {
		return false
	}
	if strings.HasPrefix(value, "*.") {
		value = strings.TrimPrefix(value, "*.")
		if value == "" {
			return false
		}
	}
	if len(value) > 253 {
		return false
	}
	for _, label := range strings.Split(value, ".") {
		if len(label) == 0 || len(label) > 63 || label[0] == '-' || label[len(label)-1] == '-' {
			return false
		}
		for _, r := range label {
			if !(r >= 'a' && r <= 'z' || r >= '0' && r <= '9' || r == '-') {
				return false
			}
		}
	}
	return true
}

func validNginxPath(value string) bool {
	// 排除空白、nginx 配置分隔符以及 # ? \ 等 URI/配置特殊字符。
	return value != "" && strings.HasPrefix(value, "/") && !strings.ContainsAny(value, " \t\r\n;{}#?\\'\"")
}

func (s *Service) redeployIfEnabled(ctx context.Context, app Application) error {
	current, err := s.Get(ctx, app.ID)
	if err != nil {
		return err
	}
	if !current.Enabled {
		return nil
	}
	current, err = s.refreshApplicationSnapshot(ctx, current)
	if err != nil {
		return err
	}
	job, issues, err := s.renderApplication(ctx, current)
	if err != nil {
		return err
	}
	if len(issues) > 0 {
		return applicationValidationError(issues)
	}
	current.UpdatedAt = time.Now().UTC()
	if err := s.updateApplicationDerived(ctx, current); err != nil {
		return err
	}
	if err := s.triggerApplicationReconcile(ctx, current, job, "application_change", "Syncing application "+current.Name); err != nil {
		return err
	}
	return s.reconcileReverseProxy(ctx)
}

func (s *Service) ReconcileReverseProxy(ctx context.Context) error {
	return s.reconcileReverseProxy(ctx)
}

func (s *Service) reconcileReverseProxy(ctx context.Context) error {
	if s.proxyReconciler == nil {
		return nil
	}
	return runtimeOperationError(s.proxyReconciler.ReconcileReverseProxy(ctx))
}

// reconcileReverseProxyIfNeeded skips reverse-proxy work when this application's
// contribution to gateway config cannot have changed. When it runs, only the
// gateways that host this application's origins/relays (before or after) are
// replanned — other nginx nodes are left alone.
func (s *Service) reconcileReverseProxyIfNeeded(ctx context.Context, before, after Application) error {
	if !reverseProxyReconcileNeeded(before, after) {
		return nil
	}
	affected := applicationProxyAffectedGateways(before, after)
	if affected == nil {
		return s.reconcileReverseProxy(ctx)
	}
	if len(affected) == 0 {
		return nil
	}
	return s.reconcileReverseProxyServers(ctx, affected)
}

func (s *Service) reconcileReverseProxyServers(ctx context.Context, serverIDs []string) error {
	if s.proxyReconciler == nil {
		return nil
	}
	return runtimeOperationError(s.proxyReconciler.ReconcileReverseProxyServers(ctx, serverIDs))
}

// applicationProxyAffectedGateways returns gateway nodes whose nginx may change
// because of this application's reverse-proxy rules (union of before/after).
// An empty result means "unknown / all gateways" — callers should full-sync.
func applicationProxyAffectedGateways(before, after Application) []string {
	var out []string
	for _, rules := range [][]ReverseProxyRule{before.ReverseProxy, after.ReverseProxy} {
		for _, rule := range rules {
			if strings.TrimSpace(rule.Domain) == "" {
				continue
			}
			origins := uniqueSortedDeploymentServers(rule.OriginServerIDs)
			out = append(out, origins...)
			if !rule.AnyAccess.Enabled {
				continue
			}
			// Empty relay list means every non-origin facility gateway; without
			// the facility gateway roster we cannot safely narrow the set.
			if len(rule.AnyAccess.RelayServerIDs) == 0 {
				return nil
			}
			out = append(out, rule.AnyAccess.RelayServerIDs...)
		}
	}
	return uniqueSortedDeploymentServers(out)
}

func reverseProxyReconcileNeeded(before, after Application) bool {
	if len(before.ReverseProxy) == 0 && len(after.ReverseProxy) == 0 {
		return false
	}
	if before.Enabled != after.Enabled {
		return true
	}
	if strings.TrimSpace(before.Name) != strings.TrimSpace(after.Name) {
		return true
	}
	if before.DeploymentMode != after.DeploymentMode {
		return true
	}
	if !deploymentServersEqual(before.DeploymentServers, after.DeploymentServers) {
		return true
	}
	beforeProxy, err1 := json.Marshal(before.ReverseProxy)
	afterProxy, err2 := json.Marshal(after.ReverseProxy)
	if err1 != nil || err2 != nil || string(beforeProxy) != string(afterProxy) {
		return true
	}
	// Domains/paths are template-rendered from SpecYAML/files.
	return before.SpecHash != after.SpecHash
}

func deploymentServersEqual(left, right []string) bool {
	if len(left) != len(right) {
		return false
	}
	for i := range left {
		if left[i] != right[i] {
			return false
		}
	}
	return true
}

func (s *Service) refreshApplicationSnapshot(ctx context.Context, current Application) (Application, error) {
	// 设施应用（如入口代理 facility-reverse-proxy）的 generation/spec_hash
	// 由设施模块独占维护（facilityapps.ensureReverseProxyApplication，
	// hash 为 facilityConfigHash）。这里不得用应用级 applicationHash 覆盖
	// SpecHash 或据此递增 generation：两个写入方交替改写同一行会造成每次
	// 协调触发都 bump 代次，容器 applied-state 标签永远落后于应用行代次，
	// 5 秒漂移巡检把入口代理当作"全部漂移"无限全量重部署，generation 持续
	// 增长且协调记录被刷屏。
	if current.Kind == ApplicationKindFacility {
		return current, nil
	}
	in := SaveInput{
		Name:              current.Name,
		Enabled:           current.Enabled,
		SpecYAML:          current.SpecYAML,
		DeploymentMode:    current.DeploymentMode,
		DeploymentServers: current.DeploymentServers,
		ReverseProxy:      current.ReverseProxy,
	}
	generation := current.Generation
	prepared, err := s.prepare(ctx, in, generation, current.ID)
	if err != nil {
		return Application{}, err
	}
	changed := prepared.hash != current.SpecHash
	if changed {
		generation++
		prepared, err = s.prepare(ctx, in, generation, current.ID)
		if err != nil {
			return Application{}, err
		}
	}
	app := current
	app.PersistentPath = prepared.persistentPath
	app.DeploymentMode = prepared.deploymentMode
	app.DeploymentServers = prepared.deploymentServers
	app.ReverseProxy = prepared.reverseProxy
	app.Generation = generation
	app.SpecHash = prepared.hash
	app.JobID = prepared.job.ID
	app.Namespace = s.currentConfig().Namespace
	app.UpdatedAt = time.Now().UTC()
	if err := s.updateApplicationDerived(ctx, app); err != nil {
		return Application{}, err
	}
	if changed {
		revisionJob, issues, err := s.renderApplication(ctx, app)
		if err != nil {
			return Application{}, err
		}
		if len(issues) > 0 {
			revisionJob = prepared.job
		}
		s.insertRevisionBestEffort(ctx, app, revisionJob)
	}
	return app, nil
}

func fileVariables(files []ApplicationFile) map[string]any {
	items := make([]map[string]any, 0, len(files))
	byName := map[string]any{}
	for _, file := range files {
		content := string(file.Content)
		item := map[string]any{
			"name":        file.Name,
			"kind":        file.Kind,
			"contentType": file.ContentType,
			"size":        file.Size,
			"sha256":      file.SHA256,
			"content":     content,
			"base64":      base64.StdEncoding.EncodeToString(file.Content),
		}
		items = append(items, item)
		byName[file.Name] = item
	}
	return map[string]any{"items": items, "byName": byName}
}

func applicationHash(spec appspec.Spec, deploymentMode string, deploymentServers []string, reverseProxy []ReverseProxyRule, files []ApplicationFile, resolved map[string]any) (string, error) {
	fileRefs := make([]map[string]any, 0, len(files))
	for _, file := range files {
		fileRefs = append(fileRefs, map[string]any{
			"name":   file.Name,
			"kind":   file.Kind,
			"sha256": file.SHA256,
			"size":   file.Size,
		})
	}
	payload := map[string]any{
		"spec":     appspec.Normalize(spec),
		"resolved": stableResolvedVariables(resolved),
		"deployment": map[string]any{
			"mode":    deploymentMode,
			"servers": deploymentServers,
		},
		"reverseProxy": reverseProxy,
		"files":        fileRefs,
	}
	raw, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:]), nil
}

func stableResolvedVariables(resolved map[string]any) map[string]any {
	raw, _ := json.Marshal(resolved)
	out := map[string]any{}
	_ = json.Unmarshal(raw, &out)
	if appValue, ok := out["app"].(map[string]any); ok {
		delete(appValue, "generation")
	}
	return out
}

func normalizeApplicationFileName(value string) (string, error) {
	name := strings.TrimSpace(value)
	if name == "" {
		return "", panelerr.Validation("application_file_name_invalid", "application file name is invalid")
	}
	// 拒绝路径分隔符、目录穿越和控制字符，避免 zip-slip 与“能保存无法下载”的死数据；同时限制长度。
	if len(name) > 255 {
		return "", panelerr.Validation("application_file_name_invalid", "application file name is too long")
	}
	if strings.ContainsAny(name, "/\\") || strings.Contains(name, "..") {
		return "", panelerr.Validation("application_file_name_invalid", "application file name is invalid")
	}
	for _, r := range name {
		if r < 0x20 || r == 0x7f {
			return "", panelerr.Validation("application_file_name_invalid", "application file name is invalid")
		}
	}
	return name, nil
}

func applicationPersistentDir(appID string) string {
	if strings.TrimSpace(appID) == "" {
		return "__panel_persistent__"
	}
	return "/opt/panel/apps/" + appID + "/persistent"
}

func specUsesPersistentMount(spec appspec.Spec) bool {
	for _, mount := range spec.Mounts {
		if strings.TrimSpace(mount.Type) == "persistent" {
			return true
		}
	}
	return false
}

func normalizeLogTail(tail int) int {
	if tail <= 0 {
		return 200
	}
	if tail > 10000 {
		return 10000
	}
	return tail
}

func runtimeSpecUsesExternalMounts(spec appruntime.Spec) bool {
	for _, mount := range spec.Mounts {
		switch strings.TrimSpace(mount.Type) {
		case "volume", "bind", "persistent":
			return true
		}
	}
	return false
}

func isNotFound(err error) bool {
	var pe *panelerr.Error
	return errors.As(err, &pe) && pe.Code == "not_found"
}

func applicationFileMounts(mounts []appspec.Mount) []appspec.Mount {
	out := make([]appspec.Mount, 0, len(mounts))
	for _, mount := range mounts {
		if mountType := strings.TrimSpace(mount.Type); mountType == "file" || mountType == "panel_file" {
			out = append(out, mount)
		}
	}
	return out
}

func panelFileAllocationName(source string) string {
	sum := sha256.Sum256([]byte(source))
	return "managed/" + hex.EncodeToString(sum[:8]) + ".pem"
}

func panelFilePerms(source string) string {
	if strings.HasSuffix(source, ":private_key") || strings.HasSuffix(source, ":ca_private_key") {
		return "0600"
	}
	return "0644"
}

func validationResult(issues []ValidationIssue) ValidationResult {
	return ValidationResult{Valid: len(issues) == 0, Issues: issues}
}

func applicationValidationError(issues []ValidationIssue) error {
	if len(issues) == 0 {
		return panelerr.Validation("application_invalid", "application definition is invalid")
	}
	message := issues[0].Message
	if field := strings.TrimSpace(issues[0].Field); field != "" {
		message = field + ": " + message
	}
	return panelerr.WithDetails(panelerr.Validation("application_invalid", message), map[string]any{
		"issues": issues,
	})
}

func validationIssuesFromSpecIssues(specIssues []appspec.Issue) []ValidationIssue {
	issues := make([]ValidationIssue, 0, len(specIssues))
	for _, issue := range specIssues {
		issues = append(issues, ValidationIssue{Field: issue.Field, Message: issue.Message})
	}
	return issues
}

func persistentPathForSpecYAML(appID, specYAML string) string {
	spec, issues := appspec.DecodeYAML(specYAML)
	if len(issues) > 0 || !specUsesPersistentMount(spec) {
		return ""
	}
	return applicationPersistentDir(appID)
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

func applicationKind(value string) string {
	switch strings.TrimSpace(value) {
	case ApplicationKindFacility:
		return ApplicationKindFacility
	default:
		return ApplicationKindUser
	}
}

func formatTime(value time.Time) string {
	return value.UTC().Format(time.RFC3339Nano)
}

func nullableTime(value *time.Time) any {
	if value == nil || value.IsZero() {
		return nil
	}
	return formatTime(*value)
}
