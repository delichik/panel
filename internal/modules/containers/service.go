package containerization

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strconv"
	"strings"
	"sync"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/applications"
	"panel/internal/modules/servers"
	"panel/internal/modules/tasks"
	controlplane "panel/internal/orchestrator"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/logging"
	"panel/internal/platform/maintenance"
	"panel/internal/platform/reconciletrace"

	"go.uber.org/zap"
)

const (
	TaskImageRefresh         = "image_refresh"
	TaskImageUnusedCleanup   = "image_unused_cleanup"
	TaskImageUpgradeMany     = "application_image_upgrade_selected"
	TaskImageUpgradeAll      = "application_image_upgrade_all"
	TaskVolumeRefresh        = "volume_refresh"
	TaskNetworkRefresh       = "network_refresh"
	TaskApplicationReconcile = "application_reconcile"
)

// unusedImageRetention is the minimum age of currently-unused images removed by
// the daily image_unused_cleanup scheduler. Manual delete-unused keeps minAge=0.
const unusedImageRetention = 7 * 24 * time.Hour

const (
	applicationReconcileMaxBackoff           = 10 * time.Minute
	applicationReconcileHealthyChecksToReset = 5
)

type AgentClient interface {
	DockerContainers(context.Context, string) ([]agentcontract.DockerContainer, error)
	DockerContainerLogs(context.Context, string, string, int) (agentcontract.DockerContainerLogsResponse, error)
	DockerContainerAction(context.Context, string, string, string) error
	DockerContainerDelete(context.Context, string, string) error
	DockerImages(context.Context, string) ([]agentcontract.DockerImage, error)
	DockerImagePull(context.Context, string, string) error
	DockerImageDelete(context.Context, string, string) error
	DockerNetworks(context.Context, string) ([]agentcontract.DockerNetwork, error)
	DockerVolumes(context.Context, string) ([]agentcontract.DockerVolume, error)
	DockerVolumeDelete(context.Context, string, string) error
}

type ServerProvider interface {
	Get(context.Context, string) (server.Server, error)
	List(context.Context) ([]server.Server, error)
}

type AgentErrorHandler interface {
	HandleAgentError(context.Context, server.Server, error) bool
}

type ApplicationUpdater interface {
	List(context.Context) ([]applications.Application, error)
	UpdateImage(context.Context, string) (applications.OperationResult, error)
	Deploy(context.Context, string) (applications.OperationResult, error)
	PlanApplicationDeployment(context.Context, applications.DeploymentPlanRequest) (applications.DeploymentPlanResult, error)
}

type ApplicationReconcileLister interface {
	ListForReconcile(context.Context) ([]applications.Application, error)
}

type ContainerSummary struct {
	ID            string                     `json:"id"`
	Names         []string                   `json:"names"`
	Image         string                     `json:"image"`
	State         string                     `json:"state"`
	Status        string                     `json:"status"`
	Ports         []agentcontract.DockerPort `json:"ports"`
	Managed       bool                       `json:"managed"`
	ApplicationID string                     `json:"applicationId,omitempty"`
	InstanceID    string                     `json:"instanceId,omitempty"`
}

type ContainerLogs struct {
	ContainerID string `json:"containerId"`
	Logs        string `json:"logs"`
}

type Image struct {
	agentcontract.DockerImage
	Reference       string     `json:"reference"`
	LocalDigest     string     `json:"localDigest,omitempty"`
	LatestDigest    string     `json:"latestDigest,omitempty"`
	Checkable       bool       `json:"checkable"`
	UpdateAvailable bool       `json:"updateAvailable"`
	CheckedAt       *time.Time `json:"checkedAt,omitempty"`
	LastError       string     `json:"lastError,omitempty"`
	InUse           bool       `json:"inUse"`
	ApplicationIDs  []string   `json:"applicationIds"`
	Upgradeable     bool       `json:"upgradeable"`
}

type SnapshotList[T any] struct {
	Items            []T        `json:"items"`
	ObservedAt       *time.Time `json:"observedAt,omitempty"`
	Stale            bool       `json:"stale"`
	Refreshing       bool       `json:"refreshing"`
	RefreshTaskID    string     `json:"refreshTaskId,omitempty"`
	LastRefreshError string     `json:"lastRefreshError,omitempty"`
}

type ImageList = SnapshotList[Image]

type OperationResult struct {
	RefreshTaskID string `json:"refreshTaskId,omitempty"`
}

type queueJob struct {
	run    func(context.Context) error
	result chan error
}

type serverQueue struct {
	jobs chan queueJob
}

type Service struct {
	db           *sql.DB
	servers      ServerProvider
	agentErrors  AgentErrorHandler
	agent        AgentClient
	tasks        *tasks.Service
	apps         ApplicationUpdater
	resolver     applications.ImageDigestResolver
	queueMu      sync.Mutex
	queues       map[string]*serverQueue
	refreshMu    sync.Mutex
	refreshing   map[string]bool
	observations *controlplane.ObservationWriter
	// orphanWarnMu/orphanWarned 节流"托管容器引用未知应用"告警，避免残留容器
	// 每份上报都刷一条日志。
	orphanWarnMu sync.Mutex
	orphanWarned map[string]time.Time
}

type Option func(*Service)

func WithApplicationUpdater(updater ApplicationUpdater) Option {
	return func(s *Service) { s.apps = updater }
}

// WithImageDigestResolver replaces the default registry-backed image digest
// resolver. A nil resolver keeps the default so optional wiring cannot disable
// image update checks by accident.
func WithImageDigestResolver(resolver applications.ImageDigestResolver) Option {
	return func(s *Service) {
		if resolver != nil {
			s.resolver = resolver
		}
	}
}

func NewService(db *sql.DB, servers ServerProvider, agentClient AgentClient, taskSvc *tasks.Service, opts ...Option) *Service {
	s := &Service{
		db: db, servers: servers, agent: agentClient, tasks: taskSvc,
		resolver: applications.NewRegistryImageResolver(),
		queues:   map[string]*serverQueue{}, refreshing: map[string]bool{},
		orphanWarned: map[string]time.Time{},
	}
	s.observations = controlplane.NewObservationWriter(db)
	if handler, ok := servers.(AgentErrorHandler); ok {
		s.agentErrors = handler
	}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

// containerObservationRow 是 container_observations 表的本地行映射：container_json /
// summary_json / sample_at 必须按原始文本解析（写入端可能产生任意 JSON 文本，且旧
// 代码对 sample_at 的解析失败是静默容错的），因此不能直接使用 models.ContainerObservation
// 的 map[string]any / time.Time 语义。
type containerObservationRow struct {
	ServerID      string
	ContainerID   string
	SampleAt      string
	ContainerJSON string
	SummaryJSON   string
	Managed       bool
	ApplicationID string
	InstanceID    string
	UpdatedAt     string
}

func (s *Service) Containers(ctx context.Context, serverID string) (SnapshotList[ContainerSummary], error) {
	// RES-SNAP-001: GET reads only the local AppDB snapshot. Agent readiness is
	// enforced on refresh/mutation paths, not on list reads.
	items, observedAt, err := s.reportedContainerSummaries(ctx, serverID)
	if err != nil {
		return SnapshotList[ContainerSummary]{}, err
	}
	return SnapshotList[ContainerSummary]{Items: items, ObservedAt: observedAt, Stale: observedAt == nil}, nil
}

func (s *Service) SaveReportedContainers(ctx context.Context, serverID string, sampleAt time.Time, items []agentcontract.DockerContainer) error {
	serverID = strings.TrimSpace(serverID)
	if serverID == "" {
		return panelerr.Validation("server_required", "Server is required")
	}
	if items == nil {
		// 上报未携带容器快照（nil）时保留既有观察，绝不把“没有快照”当成“没有容器”清空集合。
		return nil
	}
	if sampleAt.IsZero() {
		sampleAt = time.Now().UTC()
	}
	sampleAt = sampleAt.UTC().Truncate(time.Second)
	now := time.Now().UTC()
	// 托管容器标签的 application_id 必须存在于 applications 表，否则
	// application_reconcile_states.application_id 外键会让整笔观测事务失败，
	// 该服务器的全部容器观测（包括正常应用）都无法落库，协调巡检只能按过期
	// 观测判断漂移，导致容器被反复删除重建。因此对未知应用的托管容器只跳过
	// 协调状态登记，观测本身照常保存；残留的孤儿状态行由下方"已消失实例"
	// 清理顺带删除。
	knownApps, err := s.knownApplicationIDs(ctx)
	if err != nil {
		return err
	}
	type unknownManagedContainer struct {
		appID      string
		instanceID string
	}
	type reconcileRegistration struct {
		instanceID string
		appID      string
	}
	observations := make([]models.ContainerObservation, 0, len(items))
	reconcileItems := make([]reconcileRegistration, 0, len(items))
	currentManaged := make(map[string]struct{}, len(items))
	var unknownManaged []unknownManagedContainer
	for _, item := range items {
		if strings.TrimSpace(item.ID) == "" {
			continue
		}
		appID, instanceID, managed := managedLabels(item.Labels)
		raw, err := json.Marshal(item)
		if err != nil {
			return err
		}
		summaryRaw, err := json.Marshal(ContainerSummary{ID: item.ID, Names: item.Names, Image: item.Image, State: item.State, Status: item.Status, Ports: item.Ports, Managed: managed, ApplicationID: appID, InstanceID: instanceID})
		if err != nil {
			return err
		}
		var containerJSON, summaryJSON map[string]any
		if err := json.Unmarshal(raw, &containerJSON); err != nil {
			return err
		}
		if err := json.Unmarshal(summaryRaw, &summaryJSON); err != nil {
			return err
		}
		observations = append(observations, models.ContainerObservation{
			ServerID:      serverID,
			ContainerID:   item.ID,
			SampleAt:      sampleAt,
			ContainerJSON: containerJSON,
			SummaryJSON:   summaryJSON,
			Managed:       managed,
			ApplicationID: appID,
			InstanceID:    instanceID,
			UpdatedAt:     now,
		})
		if !managed {
			continue
		}
		if _, ok := knownApps[appID]; !ok {
			// 未知应用的托管容器（如应用已删除但容器残留）不登记协调状态：
			// 外键约束失败会回滚整笔事务；不加入 currentManaged 会让下方清理
			// 删除它可能残留的旧状态行。告警延后到事务外执行，避免日志触库自死锁。
			unknownManaged = append(unknownManaged, unknownManagedContainer{appID: appID, instanceID: instanceID})
			continue
		}
		currentManaged[instanceID] = struct{}{}
		reconcileItems = append(reconcileItems, reconcileRegistration{instanceID: instanceID, appID: appID})
	}
	sampleAtText := sampleAt.Format(time.RFC3339Nano)
	if err := orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		if err := orm.New(tx).From("container_observations").Where("server_id = ?", serverID).Delete(ctx); err != nil {
			return err
		}
		if len(observations) > 0 {
			if err := orm.New(tx).InsertBatch(ctx, observations); err != nil {
				return err
			}
		}
		for _, reg := range reconcileItems {
			if _, err := orm.RawExec(ctx, tx, `INSERT INTO application_reconcile_states(instance_id,application_id,server_id,observed_at)
				VALUES(?,?,?,?) ON CONFLICT(instance_id) DO UPDATE SET application_id=excluded.application_id,server_id=excluded.server_id,observed_at=excluded.observed_at`,
				reg.instanceID, reg.appID, serverID, sampleAtText); err != nil {
				return err
			}
		}
		// 清理已消失实例的 reconcile 状态行，与 applications 侧删除实例时的行为一致。
		previous, err := orm.Raw(ctx, tx, "SELECT instance_id FROM application_reconcile_states WHERE server_id=?", serverID)
		if err != nil {
			return err
		}
		var goneInstances []string
		for previous.Next() {
			var instanceID string
			if err := previous.Scan(&instanceID); err != nil {
				_ = previous.Close()
				return err
			}
			if _, ok := currentManaged[instanceID]; !ok {
				goneInstances = append(goneInstances, instanceID)
			}
		}
		if err := previous.Err(); err != nil {
			return err
		}
		if err := previous.Close(); err != nil {
			return err
		}
		for _, instanceID := range goneInstances {
			if err := orm.New(tx).From("application_reconcile_states").Where("instance_id = ?", instanceID).Delete(ctx); err != nil {
				return err
			}
		}
		return nil
	}); err != nil {
		return err
	}
	for _, u := range unknownManaged {
		s.warnUnknownManagedContainer(serverID, u.appID, u.instanceID)
	}
	return s.writeInstanceObservations(ctx, serverID, sampleAt, items, knownApps, "agent_report")
}

func (s *Service) writeInstanceObservations(ctx context.Context, serverID string, sampleAt time.Time, items []agentcontract.DockerContainer, knownApps map[string]struct{}, source string) error {
	if s == nil || s.observations == nil {
		return nil
	}
	seen := map[string]struct{}{}
	for _, item := range items {
		appID, instanceID, managed := managedLabels(item.Labels)
		if !managed || instanceID == "" {
			continue
		}
		if _, ok := knownApps[appID]; !ok {
			continue
		}
		seen[instanceID] = struct{}{}
		state := controlplane.ObservedStopped
		if strings.EqualFold(strings.TrimSpace(item.State), "running") {
			state = controlplane.ObservedRunning
		}
		generation, _ := strconv.Atoi(strings.TrimSpace(item.Labels["panel.application.generation"]))
		containerName := ""
		if len(item.Names) > 0 {
			containerName = strings.TrimPrefix(item.Names[0], "/")
		}
		if _, err := s.observations.Write(ctx, controlplane.Observation{
			InstanceID: instanceID, Source: source, ObservedAt: sampleAt,
			ObservedState: state, ContainerName: containerName, ContainerID: item.ID,
			ObservedGeneration: generation, ObservedSpecHash: item.Labels["panel.application.spec.hash"],
		}); err != nil {
			return err
		}
	}
	rows, err := s.db.QueryContext(ctx, `SELECT id FROM application_instances WHERE server_id=?`, serverID)
	if err != nil {
		return err
	}
	var missingIDs []string
	for rows.Next() {
		var instanceID string
		if err := rows.Scan(&instanceID); err != nil {
			_ = rows.Close()
			return err
		}
		if _, ok := seen[instanceID]; ok {
			continue
		}
		missingIDs = append(missingIDs, instanceID)
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, instanceID := range missingIDs {
		if _, err := s.observations.Write(ctx, controlplane.Observation{
			InstanceID: instanceID, Source: source, ObservedAt: sampleAt, ObservedState: controlplane.ObservedMissing,
		}); err != nil {
			return err
		}
	}
	return nil
}

// applicationIDRow 是 knownApplicationIDs 的扫描行；ORM 元数据解析要求具名
// struct（匿名 struct 的 Type.Name() 为空，无法推导表名）。
type applicationIDRow struct {
	ID string
}

// knownApplicationIDs 返回 applications 表的全部应用 ID。保存上报容器观测时
// 用它校验托管容器标签里的 application_id，未知应用只跳过协调状态登记，
// 避免 application_reconcile_states 外键失败回滚整笔观测事务。
func (s *Service) knownApplicationIDs(ctx context.Context) (map[string]struct{}, error) {
	rows := []applicationIDRow{}
	if err := orm.New(s.db).From("applications").Select("id").All(ctx, &rows); err != nil {
		return nil, err
	}
	out := make(map[string]struct{}, len(rows))
	for _, row := range rows {
		out[row.ID] = struct{}{}
	}
	return out, nil
}

// warnUnknownManagedContainer 记录"托管容器引用了不存在的应用"告警；同一
// 服务器+应用每 15 分钟最多记一次，避免残留容器每份上报都刷一条日志。
func (s *Service) warnUnknownManagedContainer(serverID, appID, instanceID string) {
	key := serverID + "\x00" + appID
	now := time.Now()
	s.orphanWarnMu.Lock()
	if last, ok := s.orphanWarned[key]; ok && now.Sub(last) < 15*time.Minute {
		s.orphanWarnMu.Unlock()
		return
	}
	s.orphanWarned[key] = now
	if len(s.orphanWarned) > 128 {
		for k, v := range s.orphanWarned {
			if now.Sub(v) >= 15*time.Minute {
				delete(s.orphanWarned, k)
			}
		}
	}
	s.orphanWarnMu.Unlock()
	logging.From(logging.Background("containers")).Warn("managed container references unknown application; reconcile state registration skipped",
		zap.String("server_id", serverID),
		zap.String("application_id", appID),
		zap.String("instance_id", instanceID))
}

func (s *Service) reportedContainerSummaries(ctx context.Context, serverID string) ([]ContainerSummary, *time.Time, error) {
	rows := []containerObservationRow{}
	if err := orm.New(s.db).From("container_observations").
		Select("summary_json", "container_json", "sample_at").
		Where("server_id = ?", serverID).OrderBy("container_id").
		All(ctx, &rows); err != nil {
		return nil, nil, err
	}
	items := make([]ContainerSummary, 0, len(rows))
	var latest time.Time
	for _, row := range rows {
		raw, legacyRaw, sampleRaw := row.SummaryJSON, row.ContainerJSON, row.SampleAt
		if raw == "" || raw == "{}" {
			raw = legacyRaw
		}
		var item ContainerSummary
		if err := json.Unmarshal([]byte(raw), &item); err != nil {
			return nil, nil, err
		}
		if sampleAt, err := time.Parse(time.RFC3339Nano, sampleRaw); err == nil && sampleAt.After(latest) {
			latest = sampleAt
		}
		items = append(items, item)
	}
	if latest.IsZero() {
		return items, nil, nil
	}
	return items, &latest, nil
}

func (s *Service) reportedContainers(ctx context.Context, serverID string) ([]agentcontract.DockerContainer, *time.Time, error) {
	rows := []containerObservationRow{}
	if err := orm.New(s.db).From("container_observations").
		Select("container_json", "sample_at").
		Where("server_id = ?", serverID).OrderBy("container_id").
		All(ctx, &rows); err != nil {
		return nil, nil, err
	}
	items := make([]agentcontract.DockerContainer, 0, len(rows))
	var latest time.Time
	for _, row := range rows {
		raw, sampleRaw := row.ContainerJSON, row.SampleAt
		var item agentcontract.DockerContainer
		if err := json.Unmarshal([]byte(raw), &item); err != nil {
			return nil, nil, err
		}
		if sampleAt, err := time.Parse(time.RFC3339Nano, sampleRaw); err == nil && sampleAt.After(latest) {
			latest = sampleAt
		}
		items = append(items, item)
	}
	if latest.IsZero() {
		return items, nil, nil
	}
	return items, &latest, nil
}

func (s *Service) ContainerLogs(ctx context.Context, serverID, containerID string, tail int) (ContainerLogs, error) {
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return ContainerLogs{}, err
	}
	logs, err := s.agent.DockerContainerLogs(ctx, baseURL, containerID, normalizeLogTail(tail))
	if err != nil {
		_ = s.handleAgentError(ctx, srv, err)
		return ContainerLogs{}, err
	}
	return ContainerLogs{ContainerID: logs.ContainerID, Logs: logs.Logs}, nil
}

func (s *Service) ContainerAction(ctx context.Context, serverID, containerID, action string) (OperationResult, error) {
	if _, ok := map[string]struct{}{"start": {}, "stop": {}, "restart": {}}[action]; !ok {
		return OperationResult{}, panelerr.Validation("container_action_invalid", "Unsupported container action")
	}
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.Execute(ctx, serverID, func(runCtx context.Context) error {
		err := s.agent.DockerContainerAction(runCtx, baseURL, containerID, action)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
		}
		return err
	}); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "containers")
}

func (s *Service) DeleteContainer(ctx context.Context, serverID, containerID string) (OperationResult, error) {
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.Execute(ctx, serverID, func(runCtx context.Context) error {
		err := s.agent.DockerContainerDelete(runCtx, baseURL, containerID)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
		}
		return err
	}); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "containers")
}

func (s *Service) Images(ctx context.Context, serverID string) (ImageList, error) {
	var images []agentcontract.DockerImage
	observedAt, err := s.resourceSnapshot(ctx, serverID, "images", &images)
	if err != nil {
		return ImageList{}, err
	}
	containers, _, err := s.reportedContainers(ctx, serverID)
	if err != nil {
		return ImageList{}, err
	}
	imageApps := map[string]map[string]struct{}{}
	inUse := map[string]bool{}
	for _, container := range containers {
		inUse[container.ImageID] = true
		appID, _, managed := managedLabels(container.Labels)
		if !managed || appID == "" {
			continue
		}
		if imageApps[container.ImageID] == nil {
			imageApps[container.ImageID] = map[string]struct{}{}
		}
		imageApps[container.ImageID][appID] = struct{}{}
	}
	cache, refreshedAt, err := s.imageCache(ctx, serverID)
	if err != nil {
		return ImageList{}, err
	}
	out := make([]Image, 0, len(images))
	for _, raw := range images {
		reference := firstTaggedReference(raw.RepoTags)
		item := Image{
			DockerImage:    raw,
			Reference:      reference,
			LocalDigest:    firstDigest(raw.RepoDigests),
			Checkable:      reference != "",
			InUse:          inUse[raw.ID],
			ApplicationIDs: sortedKeys(imageApps[raw.ID]),
		}
		item.Upgradeable = len(item.ApplicationIDs) > 0
		if cached, ok := cache[reference]; ok {
			item.LocalDigest = firstNonEmpty(item.LocalDigest, cached.LocalDigest)
			item.LatestDigest = cached.LatestDigest
			item.UpdateAvailable = cached.UpdateAvailable
			item.CheckedAt = cached.CheckedAt
			item.LastError = cached.LastError
		}
		out = append(out, item)
	}
	if refreshedAt == nil {
		refreshedAt = observedAt
	}
	if refreshedAt == nil {
		refreshedAt = observedAt
	}
	refresh := s.resourceRefreshStatus(ctx, serverID, TaskImageRefresh)
	return ImageList{Items: out, ObservedAt: refreshedAt, Stale: refreshedAt == nil, Refreshing: s.isRefreshing(serverID) || refresh.Refreshing, RefreshTaskID: refresh.RefreshTaskID, LastRefreshError: refresh.LastRefreshError}, nil
}

func (s *Service) PullImage(ctx context.Context, serverID, reference string) (OperationResult, error) {
	reference = strings.TrimSpace(reference)
	if reference == "" {
		return OperationResult{}, panelerr.Validation("image_reference_required", "Image reference is required")
	}
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.Execute(ctx, serverID, func(runCtx context.Context) error {
		err := s.agent.DockerImagePull(runCtx, baseURL, reference)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
		}
		return err
	}); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "images")
}

func (s *Service) DeleteImage(ctx context.Context, serverID, imageID string) (OperationResult, error) {
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.Execute(ctx, serverID, func(runCtx context.Context) error {
		containers, err := s.agent.DockerContainers(runCtx, baseURL)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
			return err
		}
		for _, container := range containers {
			if container.ImageID == imageID {
				return panelerr.Conflict("image_in_use", "Image is in use")
			}
		}
		err = s.agent.DockerImageDelete(runCtx, baseURL, imageID)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
		}
		return err
	}); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "images")
}

func (s *Service) DeleteUnusedImages(ctx context.Context, serverID string) (OperationResult, error) {
	if err := s.deleteUnusedImages(ctx, serverID, 0); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "images")
}

// deleteUnusedImages removes images that are not referenced by any live container.
// When minAge > 0, only images with a known Created timestamp older than minAge
// are removed (Created<=0 is retained). minAge=0 matches the manual delete-unused API.
func (s *Service) deleteUnusedImages(ctx context.Context, serverID string, minAge time.Duration) error {
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return err
	}
	return s.Execute(ctx, serverID, func(runCtx context.Context) error {
		images, err := s.agent.DockerImages(runCtx, baseURL)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
			return err
		}
		containers, err := s.agent.DockerContainers(runCtx, baseURL)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
			return err
		}
		inUse := map[string]bool{}
		for _, container := range containers {
			inUse[container.ImageID] = true
		}
		cutoff := time.Time{}
		if minAge > 0 {
			cutoff = time.Now().Add(-minAge)
		}
		var failures []string
		for _, image := range images {
			if image.ID == "" {
				continue
			}
			if inUse[image.ID] {
				continue
			}
			if minAge > 0 && !imageCreatedBefore(image, cutoff) {
				continue
			}
			if err := s.agent.DockerImageDelete(runCtx, baseURL, image.ID); err != nil {
				failures = append(failures, imageReferenceLabel(image)+": "+err.Error())
				continue
			}
		}
		if len(failures) > 0 {
			return errors.New(strings.Join(failures, "; "))
		}
		return nil
	})
}

// imageCreatedBefore reports whether image.Created (unix seconds) is strictly before cutoff.
// Unknown or zero Created values are treated as not older, so age-based cleanup keeps them.
func imageCreatedBefore(image agentcontract.DockerImage, cutoff time.Time) bool {
	if image.Created <= 0 || cutoff.IsZero() {
		return false
	}
	return time.Unix(image.Created, 0).UTC().Before(cutoff.UTC())
}

// resourceRefreshStatus 从活跃刷新任务推导 refreshing/refreshTaskId，并从最新刷新任务推导 lastRefreshError。
func (s *Service) resourceRefreshStatus(ctx context.Context, serverID, taskType string) resourceRefreshStatus {
	if s.tasks == nil {
		return resourceRefreshStatus{}
	}
	var status resourceRefreshStatus
	if result, err := s.tasks.List(ctx, tasks.ListFilter{Type: taskType, ServerID: serverID, Statuses: []string{tasks.StatusQueued, tasks.StatusRunning}, Limit: 1}); err == nil && len(result.Items) > 0 {
		status.Refreshing = true
		status.RefreshTaskID = result.Items[0].ID
	}
	if result, err := s.tasks.List(ctx, tasks.ListFilter{Type: taskType, ServerID: serverID, Limit: 1}); err == nil && len(result.Items) > 0 {
		latest := result.Items[0]
		if latest.Status == tasks.StatusFailed || latest.Status == tasks.StatusFailedRetryable {
			status.LastRefreshError = latest.Error
		}
	}
	return status
}

type resourceRefreshStatus struct {
	Refreshing       bool
	RefreshTaskID    string
	LastRefreshError string
}

func (s *Service) Networks(ctx context.Context, serverID string) (SnapshotList[agentcontract.DockerNetwork], error) {
	items := []agentcontract.DockerNetwork{}
	observedAt, err := s.resourceSnapshot(ctx, serverID, "networks", &items)
	refresh := s.resourceRefreshStatus(ctx, serverID, TaskNetworkRefresh)
	return SnapshotList[agentcontract.DockerNetwork]{Items: items, ObservedAt: observedAt, Stale: observedAt == nil, Refreshing: refresh.Refreshing, RefreshTaskID: refresh.RefreshTaskID, LastRefreshError: refresh.LastRefreshError}, err
}

func (s *Service) Volumes(ctx context.Context, serverID string) (SnapshotList[agentcontract.DockerVolume], error) {
	items := []agentcontract.DockerVolume{}
	observedAt, err := s.resourceSnapshot(ctx, serverID, "volumes", &items)
	refresh := s.resourceRefreshStatus(ctx, serverID, TaskVolumeRefresh)
	return SnapshotList[agentcontract.DockerVolume]{Items: items, ObservedAt: observedAt, Stale: observedAt == nil, Refreshing: refresh.Refreshing, RefreshTaskID: refresh.RefreshTaskID, LastRefreshError: refresh.LastRefreshError}, err
}

func (s *Service) DeleteVolume(ctx context.Context, serverID, name string) (OperationResult, error) {
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.Execute(ctx, serverID, func(runCtx context.Context) error {
		volumes, err := s.agent.DockerVolumes(runCtx, baseURL)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
			return err
		}
		for _, volume := range volumes {
			if volume.Name == name && volume.InUse {
				return panelerr.Conflict("volume_in_use", "Volume is in use")
			}
		}
		err = s.agent.DockerVolumeDelete(runCtx, baseURL, name)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
		}
		return err
	}); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "volumes")
}

func (s *Service) DeleteUnusedVolumes(ctx context.Context, serverID string) (OperationResult, error) {
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		return OperationResult{}, err
	}
	if err := s.Execute(ctx, serverID, func(runCtx context.Context) error {
		volumes, err := s.agent.DockerVolumes(runCtx, baseURL)
		if err != nil {
			_ = s.handleAgentError(runCtx, srv, err)
			return err
		}
		var failures []string
		for _, volume := range volumes {
			if volume.Name == "" {
				continue
			}
			if volume.InUse {
				continue
			}
			if err := s.agent.DockerVolumeDelete(runCtx, baseURL, volume.Name); err != nil {
				failures = append(failures, volume.Name+": "+err.Error())
				continue
			}
		}
		if len(failures) > 0 {
			return errors.New(strings.Join(failures, "; "))
		}
		return nil
	}); err != nil {
		return OperationResult{}, err
	}
	return s.refreshOperationResult(ctx, serverID, "volumes")
}

func (s *Service) RefreshVolumes(ctx context.Context, serverID, triggerType, operationID string) (tasks.Task, error) {
	return s.startSimpleResourceRefresh(ctx, serverID, TaskVolumeRefresh, triggerType, operationID, "Refreshing volumes")
}

func (s *Service) RefreshNetworks(ctx context.Context, serverID, triggerType, operationID string) (tasks.Task, error) {
	return s.startSimpleResourceRefresh(ctx, serverID, TaskNetworkRefresh, triggerType, operationID, "Refreshing networks")
}

func (s *Service) RefreshImages(ctx context.Context, serverID, triggerType, operationID string) (tasks.Task, error) {
	if s.tasks == nil {
		return tasks.Task{}, panelerr.Validation("task_service_unavailable", "Task service is unavailable")
	}
	if !s.markRefreshing(serverID) {
		return tasks.Task{}, panelerr.Conflict("image_refresh_running", "Image refresh is already running")
	}
	task, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		OperationID: operationID, Type: TaskImageRefresh, ServerID: serverID,
		ResourceType: "server", ResourceID: serverID, TriggerType: triggerType,
		Summary: "Refreshing image updates",
	}, tasks.Trigger{Type: triggerType, Periodic: triggerType == "scheduler"})
	if err != nil {
		s.clearRefreshing(serverID)
		return tasks.Task{}, err
	}
	if !created {
		s.clearRefreshing(serverID)
		return task, nil
	}
	s.dispatchRegisteredTask(task)
	return task, nil
}

func (s *Service) dispatchRegisteredTask(task tasks.Task) {
	if s == nil || s.tasks == nil || strings.TrimSpace(task.ID) == "" {
		return
	}
	go func() {
		defer s.tasks.FinishExecution(task.ID)
		_ = tasks.NewManager(s.tasks).Run(context.Background(), task)
	}()
}

// SaveReportedImages persists image snapshots pushed by the agent after image
// events (pull/tag/delete), keeping the resources page near real-time without a
// Panel-triggered refresh.
func (s *Service) SaveReportedImages(ctx context.Context, serverID string, items []agentcontract.DockerImage) error {
	if s == nil {
		return nil
	}
	return s.replaceResourceSnapshot(ctx, serverID, "images", items)
}

// TriggerApplicationReconcile plans AppDB Jobs directly. It does not create
// application_reconcile or application_reconcile_batch event runs.
func (s *Service) TriggerApplicationReconcile(ctx context.Context, trigger tasks.PeriodicTrigger) (tasks.Task, bool, error) {
	if s == nil {
		return tasks.Task{}, false, panelerr.Validation("application_reconciler_unavailable", "Application reconciler is unavailable")
	}
	if trigger.Type == "" {
		trigger.Type = "manual"
	}
	if _, err := s.CollectApplicationReconcileTasks(ctx, "", trigger); err != nil {
		return tasks.Task{}, false, err
	}
	return tasks.Task{}, false, nil
}

func (s *Service) RunImageRefreshTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	serverID := firstNonEmpty(task.ServerID, task.ResourceID)
	if serverID == "" {
		return panelerr.Validation("server_required", "Server is required")
	}
	if !s.isRefreshing(serverID) && !s.markRefreshing(serverID) {
		return nil
	}
	s.runImageRefresh(ctx, task, serverID)
	return nil
}

// CollectApplicationReconcileTasks plans drifted or explicitly requested
// applications. The returned slice is always empty: planning is not an event run.
func (s *Service) CollectApplicationReconcileTasks(ctx context.Context, _ string, trigger tasks.PeriodicTrigger) ([]tasks.CreateInput, error) {
	ctx = logging.With(ctx, logging.Context{StreamID: logging.NewStreamID(), Module: "containers"})
	if s == nil || s.apps == nil {
		return nil, nil
	}
	explicit := applicationReconcileTriggerPayload(trigger)
	if explicit.requiresExplicitTasks() {
		return nil, s.planExplicitApplicationReconcile(ctx, trigger, explicit)
	}
	bypassBackoff := applicationReconcileBypassesBackoff(trigger, explicit)
	triggerType := firstNonEmpty(trigger.Type, "scheduler")
	wantedApps := stringSet(explicit.ApplicationIDs)
	wantedServers := stringSet(explicit.ServerIDs)
	servers, err := s.servers.List(ctx)
	if err != nil {
		return nil, err
	}
	apps, err := s.listApplicationsForReconcile(ctx)
	if err != nil {
		return nil, err
	}
	appByID := map[string]applications.Application{}
	for _, app := range apps {
		appByID[app.ID] = app
	}
	// Pending deletes are excluded from the operator list but must keep converging
	// even when no desired=running drift is observed (e.g. only persistent locations).
	for _, app := range apps {
		if !app.DeletionRequested {
			continue
		}
		if len(wantedApps) > 0 && !wantedApps[app.ID] {
			continue
		}
		reconciletrace.Trace(ctx, "plan_requested",
			zap.String("trigger", triggerType),
			zap.String("application_id", app.ID),
			zap.String("reason", "deletion_requested"))
		result, err := s.apps.PlanApplicationDeployment(ctx, applications.DeploymentPlanRequest{
			ApplicationID: app.ID,
			Purge:         true,
			TriggerType:   triggerType,
			Reason:        "deletion_requested",
		})
		if err != nil {
			reconciletrace.Trace(ctx, "plan_failed",
				zap.String("application_id", app.ID),
				zap.Error(err))
			logging.From(ctx).Warn("application deletion planning failed", zap.String("application_id", app.ID))
			continue
		}
		reconciletrace.Trace(ctx, "plan_result",
			zap.String("application_id", app.ID),
			zap.Strings("job_ids", result.JobIDs),
			zap.Strings("created_job_ids", result.CreatedJobIDs))
	}
	observations := map[string]reconcileObservation{}
	for _, srv := range servers {
		if len(wantedServers) > 0 && !wantedServers[srv.ID] {
			continue
		}
		if !srv.Reachable || srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
			continue
		}
		containers, _, err := s.reportedContainers(ctx, srv.ID)
		if err != nil {
			logging.From(ctx).Warn("failed to read reported containers for reconcile scan", zap.String("server_id", srv.ID), zap.Error(err))
			continue
		}
		observed := map[string]agentcontract.DockerContainer{}
		for _, container := range containers {
			_, instanceID, managed := managedLabels(container.Labels)
			if !managed {
				continue
			}
			observed[instanceID] = container
		}
		type expected struct {
			ID                string
			ApplicationID     string
			DesiredGeneration int
			DesiredSpecHash   string
		}
		var expectedItems []expected
		if err := orm.New(s.db).From("application_instances").Select("id", "application_id", "desired_generation", "desired_spec_hash").
			Where("server_id = ?", srv.ID).And("desired_state = 'running'").
			All(ctx, &expectedItems); err != nil {
			return nil, fmt.Errorf("query desired application instances for server %s: %w", srv.ID, err)
		}
		for _, item := range expectedItems {
			if len(wantedApps) > 0 && !wantedApps[item.ApplicationID] {
				continue
			}
			app, ok := appByID[item.ApplicationID]
			// Disabled apps must still reconverge when instances remain
			// desired=running (stop planning failed after enabled=false).
			if !ok || app.DeletionRequested || !applicationWantsServer(app, srv.ID) {
				continue
			}
			if maintenance.IsReconcileSuppressed(app.ID, srv.ID) {
				continue
			}
			container, found := observed[item.ID]
			expectedGeneration, expectedSpecHash := expectedInstanceRuntimeIdentity(app, item.DesiredGeneration, item.DesiredSpecHash)
			driftReason := ""
			switch {
			case !found:
				driftReason = "missing"
			case container.State != "running":
				driftReason = "stopped"
			case container.Labels["panel.application.generation"] != strconv.Itoa(expectedGeneration):
				driftReason = "generation"
			case container.Labels["panel.application.spec.hash"] != expectedSpecHash:
				driftReason = "spec_hash"
			case container.Labels["panel.application.managed_files.drift"] == "true":
				driftReason = "managed_files"
			}
			if driftReason != "" {
				reconciletrace.Trace(ctx, "drift",
					zap.String("trigger", triggerType),
					zap.String("application_id", app.ID),
					zap.String("server_id", srv.ID),
					zap.String("instance_id", item.ID),
					zap.String("reason", driftReason),
					zap.Int("expected_generation", expectedGeneration),
					zap.String("expected_spec_hash", expectedSpecHash))
			}
			observation := observations[app.ID]
			observation.app = app
			observation.seen = true
			if driftReason != "" {
				observation.driftedServerIDs = append(observation.driftedServerIDs, srv.ID)
			}
			observations[app.ID] = observation
		}
	}
	// Selected targets with no instance row never appear in the per-server
	// observed loop above. Surface them as drift so periodic reconcile can
	// create the missing application_instances / Jobs after a save that
	// expanded deploymentServers without a successful plan.
	if err := s.appendMissingSelectedDeploymentDrift(ctx, appByID, wantedApps, observations); err != nil {
		return nil, err
	}
	for appID, observation := range observations {
		if !observation.seen {
			continue
		}
		if len(observation.driftedServerIDs) == 0 {
			reconciletrace.Trace(ctx, "healthy", zap.String("application_id", appID))
			_ = s.recordApplicationReconcileHealthy(ctx, appID)
			continue
		}
		_ = s.resetApplicationReconcileHealthStreak(ctx, appID)
		nextRunAt, err := s.nextApplicationReconcileRunAt(ctx, appID)
		if err != nil {
			return nil, err
		}
		if !bypassBackoff && nextRunAt != nil && nextRunAt.After(time.Now().UTC()) {
			reconciletrace.Trace(ctx, "backoff",
				zap.String("application_id", appID),
				zap.Strings("server_ids", observation.driftedServerIDs),
				zap.String("next_run_at", nextRunAt.UTC().Format(time.RFC3339)))
			continue
		}
		reconciletrace.Trace(ctx, "plan_requested",
			zap.String("trigger", triggerType),
			zap.String("application_id", appID),
			zap.Strings("server_ids", observation.driftedServerIDs),
			zap.Bool("bypass_backoff", bypassBackoff))
		result, err := s.apps.PlanApplicationDeployment(ctx, applications.DeploymentPlanRequest{
			ApplicationID:        appID,
			ServerIDs:            observation.driftedServerIDs,
			ObservedRuntimeDrift: true,
			TriggerType:          triggerType,
		})
		if err != nil {
			reconciletrace.Trace(ctx, "plan_failed",
				zap.String("application_id", appID),
				zap.Error(err))
			// The application planner persists its own failure. One invalid
			// application must not prevent healthy applications from converging.
			logging.From(ctx).Warn("application deployment planning failed", zap.String("application_id", appID))
			continue
		}
		reconciletrace.Trace(ctx, "plan_result",
			zap.String("application_id", appID),
			zap.Strings("job_ids", result.JobIDs),
			zap.Strings("created_job_ids", result.CreatedJobIDs))
	}
	return nil, nil
}

func applicationWantsServer(app applications.Application, serverID string) bool {
	if app.DeploymentMode == applications.DeploymentModeAll || strings.TrimSpace(app.DeploymentMode) == "" {
		return true
	}
	if app.DeploymentMode != applications.DeploymentModeSelected {
		return false
	}
	for _, desiredServerID := range app.DeploymentServers {
		if strings.TrimSpace(desiredServerID) == serverID {
			return true
		}
	}
	return false
}

// expectedInstanceRuntimeIdentity computes the expected generation and spec hash
// for a running instance during drift detection.
func expectedInstanceRuntimeIdentity(app applications.Application, desiredGeneration int, desiredSpecHash string) (int, string) {
	desiredSpecHash = strings.TrimSpace(desiredSpecHash)
	// 设施应用（如入口代理）按节点维护独立的 desired_generation 与 desired_spec_hash：
	// 单节点配置变更抬升应用全局 generation 时，未受影响网关保持原节点 desired，
	// 巡检不得把节点级 hash 与应用级 spec_hash 或全局 generation 比对而误判漂移。
	if app.Kind == applications.ApplicationKindFacility {
		expectedGen := app.Generation
		if desiredGeneration > 0 {
			expectedGen = desiredGeneration
		}
		expectedHash := app.SpecHash
		if desiredSpecHash != "" {
			expectedHash = desiredSpecHash
		}
		return expectedGen, expectedHash
	}
	// 普通应用以应用级 generation 为基准（配置已提交但尚未规划的节点仍能被巡检发现）；
	// 节点已按当前 generation 规划出实例级 desired_spec_hash（如 storage_share 挂载）时，
	// 必须以实例级 hash 判漂移，避免与 app.SpecHash 永久失配。
	expectedHash := app.SpecHash
	if desiredSpecHash != "" && (desiredGeneration == app.Generation || app.Generation <= 0) {
		expectedHash = desiredSpecHash
	}
	return app.Generation, expectedHash
}

func (s *Service) appendMissingSelectedDeploymentDrift(ctx context.Context, appByID map[string]applications.Application, wantedApps map[string]bool, observations map[string]reconcileObservation) error {
	for appID, app := range appByID {
		if len(wantedApps) > 0 && !wantedApps[appID] {
			continue
		}
		if !app.Enabled || app.DeletionRequested {
			continue
		}
		if strings.TrimSpace(app.DeploymentMode) != applications.DeploymentModeSelected {
			continue
		}
		desired := uniqueTrimmedStrings(app.DeploymentServers)
		if len(desired) == 0 {
			continue
		}
		var rows []models.ApplicationInstance
		if err := orm.New(s.db).From("application_instances").
			Where("application_id = ?", appID).All(ctx, &rows); err != nil {
			return fmt.Errorf("query application instances for missing-target drift %s: %w", appID, err)
		}
		have := map[string]struct{}{}
		for _, row := range rows {
			serverID := strings.TrimSpace(row.ServerID)
			if serverID == "" || strings.TrimSpace(row.DesiredState) == controlplane.DesiredPurged {
				continue
			}
			have[serverID] = struct{}{}
		}
		missing := make([]string, 0, len(desired))
		for _, serverID := range desired {
			if _, ok := have[serverID]; ok {
				continue
			}
			missing = append(missing, serverID)
		}
		if len(missing) == 0 {
			continue
		}
		sort.Strings(missing)
		observation := observations[appID]
		observation.app = app
		observation.seen = true
		for _, serverID := range missing {
			observation.driftedServerIDs = append(observation.driftedServerIDs, serverID)
			reconciletrace.Trace(ctx, "drift",
				zap.String("application_id", appID),
				zap.String("server_id", serverID),
				zap.String("reason", "missing_instance"))
		}
		observations[appID] = observation
	}
	return nil
}

func uniqueTrimmedStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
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

func applicationReconcileBypassesBackoff(trigger tasks.PeriodicTrigger, payload ApplicationReconcileTrigger) bool {
	return trigger.Type == "agent_report" && strings.TrimSpace(payload.Reason) == "container_change"
}

func (s *Service) listApplicationsForReconcile(ctx context.Context) ([]applications.Application, error) {
	if lister, ok := s.apps.(ApplicationReconcileLister); ok {
		return lister.ListForReconcile(ctx)
	}
	return s.apps.List(ctx)
}

func (payload ApplicationReconcileTrigger) requiresExplicitTasks() bool {
	if payload.Force || payload.Purge || len(payload.StopServers) > 0 || len(payload.ApplicationIDs) > 0 {
		return true
	}
	return false
}

func (s *Service) planExplicitApplicationReconcile(ctx context.Context, trigger tasks.PeriodicTrigger, payload ApplicationReconcileTrigger) error {
	triggerType := firstNonEmpty(trigger.Type, "manual")
	appIDs := payload.ApplicationIDs
	if len(appIDs) == 0 {
		apps, err := s.apps.List(ctx)
		if err != nil {
			return err
		}
		for _, app := range apps {
			if app.Enabled {
				appIDs = append(appIDs, app.ID)
			}
		}
	}
	for _, appID := range appIDs {
		if !payload.Force && !trigger.Manual && triggerType != "user" {
			nextRunAt, err := s.nextApplicationReconcileRunAt(ctx, appID)
			if err != nil {
				return err
			}
			if nextRunAt != nil && nextRunAt.After(time.Now().UTC()) {
				continue
			}
		}
		_, err := s.apps.PlanApplicationDeployment(ctx, applications.DeploymentPlanRequest{
			ApplicationID:       appID,
			ServerIDs:           payload.ServerIDs,
			StopServers:         payload.StopServers,
			Purge:               payload.Purge,
			Force:               payload.Force,
			Manual:              trigger.Manual,
			TriggerType:         triggerType,
			TriggerResourceType: trigger.TriggerResourceType,
			TriggerResourceID:   trigger.TriggerResourceID,
			Reason:              payload.Reason,
		})
		if err != nil {
			return err
		}
	}
	return nil
}

type reconcileObservation struct {
	app              applications.Application
	seen             bool
	driftedServerIDs []string
}

func (s *Service) nextApplicationReconcileRunAt(ctx context.Context, appID string) (*time.Time, error) {
	state, err := s.applicationReconcileState(ctx, appID)
	if err != nil {
		return nil, err
	}
	failures := state.failures
	if failures <= 0 {
		return nil, nil
	}
	if state.nextRunAt != nil {
		return state.nextRunAt, nil
	}
	next := time.Now().UTC().Add(applicationReconcileBackoff(failures))
	_ = s.updateApplicationReconcileBackoff(ctx, appID, failures, next)
	return &next, nil
}

type applicationReconcileState struct {
	failures      int
	nextRunAt     *time.Time
	successStreak int
}

func (s *Service) applicationReconcileState(ctx context.Context, appID string) (applicationReconcileState, error) {
	var failures sql.NullInt64
	var nextRunAt sql.NullString
	var successStreak sql.NullInt64
	err := orm.RawRow(ctx, s.db, `SELECT MAX(reconcile_failures), MAX(NULLIF(reconcile_next_run_at,'')), MAX(reconcile_success_streak) FROM application_reconcile_states WHERE application_id=?`, appID).Scan(&failures, &nextRunAt, &successStreak)
	if err != nil {
		return applicationReconcileState{}, err
	}
	state := applicationReconcileState{}
	if failures.Valid && failures.Int64 > 0 {
		state.failures = int(failures.Int64)
	}
	if successStreak.Valid && successStreak.Int64 > 0 {
		state.successStreak = int(successStreak.Int64)
	}
	if nextRunAt.Valid && strings.TrimSpace(nextRunAt.String) != "" {
		if parsed, err := time.Parse(time.RFC3339Nano, nextRunAt.String); err == nil {
			state.nextRunAt = &parsed
		}
	}
	return state, nil
}

func (s *Service) updateApplicationReconcileBackoff(ctx context.Context, appID string, failures int, next time.Time) error {
	return orm.New(s.db).From("application_reconcile_states").
		Where("application_id = ?", appID).
		UpdateColumns(ctx, map[string]any{
			"reconcile_failures":       failures,
			"reconcile_next_run_at":    next.UTC().Format(time.RFC3339Nano),
			"reconcile_success_streak": 0,
		})
}

func (s *Service) recordApplicationReconcileHealthy(ctx context.Context, appID string) error {
	state, err := s.applicationReconcileState(ctx, appID)
	if err != nil || state.failures <= 0 {
		return err
	}
	streak := state.successStreak + 1
	if streak >= applicationReconcileHealthyChecksToReset {
		return orm.New(s.db).From("application_reconcile_states").
			Where("application_id = ?", appID).
			UpdateColumns(ctx, map[string]any{
				"reconcile_failures":       0,
				"reconcile_next_run_at":    "",
				"reconcile_success_streak": 0,
			})
	}
	return orm.New(s.db).From("application_reconcile_states").
		Where("application_id = ?", appID).
		UpdateColumns(ctx, map[string]any{"reconcile_success_streak": streak})
}

func (s *Service) resetApplicationReconcileHealthStreak(ctx context.Context, appID string) error {
	return orm.New(s.db).From("application_reconcile_states").
		Where("application_id = ?", appID).
		UpdateColumns(ctx, map[string]any{"reconcile_success_streak": 0})
}

func applicationReconcileBackoff(failures int) time.Duration {
	if failures <= 0 {
		return 0
	}
	delay := 30 * time.Second
	for i := 1; i < failures; i++ {
		delay *= 2
		if delay >= applicationReconcileMaxBackoff {
			return applicationReconcileMaxBackoff
		}
	}
	return delay
}

func (s *Service) UpgradeApplications(ctx context.Context, applicationIDs []string, all bool) (tasks.Task, error) {
	if s.apps == nil || s.tasks == nil {
		return tasks.Task{}, panelerr.Validation("application_updater_unavailable", "Application updater is unavailable")
	}
	taskType := TaskImageUpgradeMany
	if all {
		taskType = TaskImageUpgradeAll
		apps, err := s.apps.List(ctx)
		if err != nil {
			return tasks.Task{}, err
		}
		applicationIDs = applicationIDs[:0]
		for _, app := range apps {
			if app.Enabled && app.ImageUpdateAvailable {
				applicationIDs = append(applicationIDs, app.ID)
			}
		}
	}
	applicationIDs = uniqueStrings(applicationIDs)
	if len(applicationIDs) == 0 {
		return tasks.Task{}, panelerr.Validation("applications_required", "At least one application is required")
	}
	task, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		Type: taskType, ResourceType: "applications", ResourceID: strings.Join(applicationIDs, ","),
		TriggerType: "user", Summary: "Updating application images",
	}, tasks.Trigger{Type: "user", Manual: true})
	if err != nil {
		return tasks.Task{}, err
	}
	if created {
		s.dispatchRegisteredTask(task)
	}
	return task, nil
}

func (s *Service) Execute(ctx context.Context, serverID string, run func(context.Context) error) error {
	result := make(chan error, 1)
	select {
	case s.queue(serverID).jobs <- queueJob{run: func(context.Context) error {
		// Use the caller's context so lease/HTTP cancellation can abort the
		// agent RPC. The queue worker itself stays on Background.
		return run(ctx)
	}, result: result}:
	case <-ctx.Done():
		return ctx.Err()
	}
	// Once accepted, always wait for completion. Returning early on caller
	// cancel while the worker still runs `run` races any results captured
	// inside `run` (e.g. reconcile responses) and leaves Docker mutations
	// without a synchronized outcome.
	return <-result
}

func (s *Service) queue(serverID string) *serverQueue {
	s.queueMu.Lock()
	defer s.queueMu.Unlock()
	if q := s.queues[serverID]; q != nil {
		return q
	}
	q := &serverQueue{jobs: make(chan queueJob, 128)}
	s.queues[serverID] = q
	go s.runQueue(q)
	return q
}

func (s *Service) runQueue(q *serverQueue) {
	for job := range q.jobs {
		ctx := logging.Background("containers")
		err := s.runQueueJob(ctx, job)
		if job.result != nil {
			job.result <- err
		}
	}
}

// runQueueJob 单个 job 的 panic 不应带走整条队列：记录日志并将该
// job 以错误结束，后续 job 继续处理。
func (s *Service) runQueueJob(ctx context.Context, job queueJob) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			logging.From(ctx).Error("container queue job panicked", zap.Any("panic", recovered), zap.Stack("stack"))
			err = fmt.Errorf("container queue job panicked: %v", recovered)
		}
	}()
	return job.run(ctx)
}

func (s *Service) refreshOperationResult(ctx context.Context, serverID, resource string) (OperationResult, error) {
	refreshCtx := context.WithoutCancel(ctx)
	var (
		task tasks.Task
		err  error
	)
	switch resource {
	case "containers":
		return OperationResult{}, nil
	case "images":
		task, err = s.RefreshImages(refreshCtx, serverID, "user", "")
	case "volumes":
		task, err = s.RefreshVolumes(refreshCtx, serverID, "user", "")
	default:
		return OperationResult{}, nil
	}
	if err != nil {
		return OperationResult{}, err
	}
	return OperationResult{RefreshTaskID: task.ID}, nil
}

func (s *Service) startSimpleResourceRefresh(ctx context.Context, serverID, taskType, triggerType, operationID, summary string) (tasks.Task, error) {
	if s.tasks == nil {
		return tasks.Task{}, panelerr.Validation("task_service_unavailable", "Task service is unavailable")
	}
	task, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		OperationID: operationID, Type: taskType, ServerID: serverID,
		ResourceType: "server", ResourceID: serverID, TriggerType: triggerType,
		Summary: summary,
	}, tasks.Trigger{Type: triggerType, Periodic: triggerType == "scheduler"})
	if err != nil {
		return tasks.Task{}, err
	}
	if created {
		s.dispatchRegisteredTask(task)
	}
	return task, nil
}

func (s *Service) runSimpleResourceRefresh(ctx context.Context, task tasks.Task, serverID, completedSummary string, refresh func(context.Context, string) error) {
	defer s.tasks.FinishExecution(task.ID)
	if err := ctx.Err(); err != nil {
		return
	}
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		_ = s.tasks.Fail(ctx, task.ID, err)
		return
	}
	if err := refresh(ctx, baseURL); err != nil {
		_ = s.handleAgentError(ctx, srv, err)
		_ = s.tasks.Fail(ctx, task.ID, err)
		return
	}
	_ = s.tasks.Complete(ctx, task.ID, completedSummary)
}

func (s *Service) runImageRefresh(ctx context.Context, task tasks.Task, serverID string) {
	defer s.tasks.FinishExecution(task.ID)
	defer s.clearRefreshing(serverID)
	if err := ctx.Err(); err != nil {
		return
	}
	srv, baseURL, err := s.readyServer(ctx, serverID)
	if err != nil {
		_ = s.tasks.Fail(ctx, task.ID, err)
		return
	}
	images, err := s.agent.DockerImages(ctx, baseURL)
	if err != nil {
		_ = s.handleAgentError(ctx, srv, err)
		_ = s.tasks.Fail(ctx, task.ID, err)
		return
	}
	now := time.Now().UTC()
	type imageUpdate struct {
		reference       string
		localDigest     string
		latestDigest    string
		updateAvailable bool
		lastError       string
	}
	updates := make([]imageUpdate, 0, len(images))
	for _, image := range images {
		reference := firstTaggedReference(image.RepoTags)
		if reference == "" {
			continue
		}
		localDigest := firstDigest(image.RepoDigests)
		latestDigest, lastError := "", ""
		if result, resolveErr := s.resolver.Resolve(ctx, reference); resolveErr != nil {
			lastError = resolveErr.Error()
		} else {
			latestDigest = result.Digest
		}
		updates = append(updates, imageUpdate{
			reference:       reference,
			localDigest:     localDigest,
			latestDigest:    latestDigest,
			updateAvailable: localDigest != "" && latestDigest != "" && localDigest != latestDigest,
			lastError:       lastError,
		})
	}
	if err := orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		if err := orm.New(tx).From("image_updates").Where("server_id = ?", serverID).Delete(ctx); err != nil {
			return err
		}
		for _, update := range updates {
			if err := orm.New(tx).Insert(ctx, &models.ImageUpdate{
				ServerID:        serverID,
				Reference:       update.reference,
				LocalDigest:     update.localDigest,
				LatestDigest:    update.latestDigest,
				UpdateAvailable: update.updateAvailable,
				LastError:       update.lastError,
				CheckedAt:       now,
			}); err != nil {
				return err
			}
		}
		if _, err := orm.RawExec(ctx, tx, `INSERT INTO image_refreshes(server_id,refreshed_at) VALUES(?,?) ON CONFLICT(server_id) DO UPDATE SET refreshed_at=excluded.refreshed_at`, serverID, now.Format(time.RFC3339Nano)); err != nil {
			return err
		}
		return nil
	}); err != nil {
		_ = s.tasks.Fail(ctx, task.ID, err)
		return
	}
	if err = s.replaceResourceSnapshot(ctx, serverID, "images", images); err != nil {
		_ = s.tasks.Fail(ctx, task.ID, err)
		return
	}
	_ = s.tasks.Complete(ctx, task.ID, "Image updates refreshed")
}

func (s *Service) replaceResourceSnapshot(ctx context.Context, serverID, resourceType string, items any) error {
	raw, err := json.Marshal(items)
	if err != nil {
		return err
	}
	_, err = orm.RawExec(ctx, s.db, `INSERT INTO docker_resource_snapshots(server_id,resource_type,items_json,observed_at) VALUES(?,?,?,?)
		ON CONFLICT(server_id,resource_type) DO UPDATE SET items_json=excluded.items_json,observed_at=excluded.observed_at`,
		serverID, resourceType, string(raw), time.Now().UTC().Format(time.RFC3339Nano))
	return err
}

func (s *Service) resourceSnapshot(ctx context.Context, serverID, resourceType string, out any) (*time.Time, error) {
	// RES-SNAP-001: local snapshot GET must succeed even when Agent is offline.
	var row dockerResourceSnapshotRow
	err := orm.New(s.db).From("docker_resource_snapshots").Select("items_json", "observed_at").
		Where("server_id = ?", serverID).And("resource_type = ?", resourceType).
		First(ctx, &row)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	if err != nil {
		return nil, err
	}
	if err := json.Unmarshal([]byte(row.ItemsJSON), out); err != nil {
		return nil, err
	}
	observed, err := time.Parse(time.RFC3339Nano, row.ObservedAt)
	if err != nil {
		return nil, nil
	}
	return &observed, nil
}

// dockerResourceSnapshotRow 是 docker_resource_snapshots 的本地行映射：items_json /
// observed_at 按原始文本读取，保留旧代码对 observed_at 解析失败的静默容错。
type dockerResourceSnapshotRow struct {
	ItemsJSON  string
	ObservedAt string
}

func (s *Service) runApplicationUpdates(task tasks.Task, applicationIDs []string) {
	ctx := context.Background()
	defer s.tasks.FinishExecution(task.ID)
	var failures []string
	for _, appID := range applicationIDs {
		_ = s.tasks.AppendLog(ctx, task.ID, "system", "Updating application "+appID)
		if _, err := s.apps.UpdateImage(ctx, appID); err != nil {
			failures = append(failures, appID+": "+err.Error())
		}
	}
	if len(failures) > 0 {
		_ = s.tasks.Fail(ctx, task.ID, errors.New(strings.Join(failures, "; ")))
		return
	}
	_ = s.tasks.Complete(ctx, task.ID, "Application images updated")
}

func (s *Service) readyServer(ctx context.Context, serverID string) (server.Server, string, error) {
	srv, err := s.servers.Get(ctx, serverID)
	if err != nil {
		return server.Server{}, "", err
	}
	if !srv.Reachable {
		return server.Server{}, "", panelerr.Validation("server_not_reachable", "Server connectivity has not been confirmed")
	}
	baseURL := strings.TrimSpace(srv.Traits[agentcontract.TraitURL])
	if baseURL == "" {
		return server.Server{}, "", panelerr.Validation("agent_required", "Agent is required for Docker resources")
	}
	if srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
		return server.Server{}, "", panelerr.Validation("agent_incompatible", "Agent is not compatible with Docker resources")
	}
	return srv, baseURL, nil
}

func (s *Service) handleAgentError(ctx context.Context, srv server.Server, err error) bool {
	if s.agentErrors == nil {
		return false
	}
	return s.agentErrors.HandleAgentError(ctx, srv, err)
}

type cachedImage struct {
	LocalDigest     string
	LatestDigest    string
	UpdateAvailable bool
	CheckedAt       *time.Time
	LastError       string
}

// imageUpdateRow 是 image_updates 表的本地行映射：checked_at/update_available 需要
// 按旧代码的容错语义解析（时间解析失败时静默忽略），不能直接用 models.ImageUpdate
// 的 time.Time/bool 语义（解析失败会直接报错）。
type imageUpdateRow struct {
	Reference       string
	LocalDigest     string
	LatestDigest    string
	UpdateAvailable bool
	LastError       string
	CheckedAt       string
}

func (s *Service) imageCache(ctx context.Context, serverID string) (map[string]cachedImage, *time.Time, error) {
	var rows []imageUpdateRow
	if err := orm.New(s.db).From("image_updates").
		Select("reference", "local_digest", "latest_digest", "update_available", "last_error", "checked_at").
		Where("server_id = ?", serverID).
		All(ctx, &rows); err != nil {
		return nil, nil, err
	}
	out := map[string]cachedImage{}
	for _, row := range rows {
		item := cachedImage{
			LocalDigest:     row.LocalDigest,
			LatestDigest:    row.LatestDigest,
			UpdateAvailable: row.UpdateAvailable,
			LastError:       row.LastError,
		}
		if parsed, err := time.Parse(time.RFC3339Nano, row.CheckedAt); err == nil {
			item.CheckedAt = &parsed
		}
		out[row.Reference] = item
	}
	var raw sql.NullString
	_ = orm.RawRow(ctx, s.db, `SELECT refreshed_at FROM image_refreshes WHERE server_id=?`, serverID).Scan(&raw)
	var refreshedAt *time.Time
	if raw.Valid {
		if parsed, err := time.Parse(time.RFC3339Nano, raw.String); err == nil {
			refreshedAt = &parsed
		}
	}
	return out, refreshedAt, nil
}

func managedLabels(labels map[string]string) (string, string, bool) {
	if labels["panel.application.managed"] != "true" {
		return "", "", false
	}
	appID := strings.TrimSpace(labels["panel.application.id"])
	instanceID := strings.TrimSpace(labels["panel.application.instance.id"])
	return appID, instanceID, appID != "" && instanceID != ""
}

func firstTaggedReference(tags []string) string {
	candidates := make([]string, 0, len(tags))
	for _, tag := range tags {
		tag = strings.TrimSpace(tag)
		if tag != "" && tag != "<none>:<none>" {
			candidates = append(candidates, tag)
		}
	}
	// 多 tag 时先规范化排序再取，避免随机取到第一个。
	sort.Strings(candidates)
	if len(candidates) > 0 {
		return candidates[0]
	}
	return ""
}

func firstDigest(digests []string) string {
	for _, digest := range digests {
		if _, value, ok := strings.Cut(digest, "@"); ok {
			return value
		}
	}
	return ""
}

func imageReferenceLabel(image agentcontract.DockerImage) string {
	if reference := firstTaggedReference(image.RepoTags); reference != "" {
		return reference
	}
	if image.ID != "" {
		return image.ID
	}
	return "unknown image"
}

func sortedKeys(values map[string]struct{}) []string {
	out := make([]string, 0, len(values))
	for value := range values {
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

func uniqueStrings(values []string) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(values))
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
	return out
}

func stringSet(values []string) map[string]bool {
	out := map[string]bool{}
	for _, value := range values {
		value = strings.TrimSpace(value)
		if value != "" {
			out[value] = true
		}
	}
	return out
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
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

func (s *Service) markRefreshing(serverID string) bool {
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	if s.refreshing[serverID] {
		return false
	}
	s.refreshing[serverID] = true
	return true
}

func (s *Service) clearRefreshing(serverID string) {
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	delete(s.refreshing, serverID)
}

func (s *Service) isRefreshing(serverID string) bool {
	s.refreshMu.Lock()
	defer s.refreshMu.Unlock()
	return s.refreshing[serverID]
}
