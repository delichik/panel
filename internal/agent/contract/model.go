package contract

import (
	"context"
	"time"

	"panel/internal/modules/applications/runtime"
	"panel/internal/platform/buildinfo"
	"panel/internal/platform/linux"
	"panel/internal/platform/linux/remoteops"
)

const (
	TraitEnabled = "agent.enabled"
	TraitURL     = "agent.url"

	TraitStatus                = "agent.status"
	TraitVersion               = "agent.version"
	TraitLastChecked           = "agent.last_checked_at"
	TraitLastError             = "agent.last_error"
	TraitAutoDeployBlocked     = "agent.auto_deploy_blocked"
	TraitAutoDeployFailures    = "agent.auto_deploy_failures"
	TraitAutoDeployLastFailure = "agent.auto_deploy_last_failure_at"
	TraitHealthSuccessStreak   = "agent.health_success_streak"

	TraitCertificateFingerprint = "agent.certificate.fingerprint"
	TraitCertificateNotBefore   = "agent.certificate.not_before"
	TraitCertificateNotAfter    = "agent.certificate.not_after"

	TraitReportStatus            = "agent.report.status"
	TraitReportLastMessageAt     = "agent.report.last_message_at"
	TraitReportLastError         = "agent.report.last_error"
	TraitReportDisconnectEvents  = "agent.report.disconnect_events"
	TraitReportDisconnectCount1h = "agent.report.disconnect_count_1h"
	TraitReportStability         = "agent.report.stability"

	TraitSystemRebootRequired         = "sys.reboot_required"
	TraitSystemRebootRequiredPackages = "sys.reboot_required_packages"
	TraitSystemBootID                 = "sys.boot_id"

	StatusCompatible   = "compatible"
	StatusIncompatible = "incompatible"
	StatusUnavailable  = "unavailable"
	StatusUndeployable = "undeployable"

	ReportStatusConnected    = "connected"
	ReportStatusDisconnected = "disconnected"

	// Report stream stability over a rolling 1h window of disconnect transitions.
	ReportStabilityExcellent = "excellent"
	ReportStabilityGood      = "good"
	ReportStabilityFair      = "fair"
	ReportStabilityPoor      = "poor"
	ReportStabilityCritical  = "critical"

	DefaultDockerHost = "unix:///var/run/docker.sock"

	CapabilityPrepareRestart      = "prepare-restart"
	CapabilityExecutionEvents     = "execution-events-v1"
	CapabilityExecutionResolution = "execution-resolution-v1"
	// CapabilityNetworkProbe 表示 Agent 支持设施网络探测：接收 Panel 下发的
	// ping 目标并在 report stream 回报延迟/丢包。它是可选能力，旧 Agent 缺失
	// 只影响网络探测本身，不影响兼容性判定。
	CapabilityNetworkProbe = "network-probe"
	// CapabilitySshSessions 表示 Agent 支持上报 SSH 登录会话、wtmp 回填与
	// btmp 失败尝试。它与网络探测一样是可选能力：旧 Agent 缺失只影响 SSH
	// 访问记录，不影响兼容性判定与 RequiredCapabilities。
	CapabilitySshSessions = "ssh-sessions"
	// CapabilityPackageUpgradeSecurity 表示 Agent 支持通过临时 APT Pinning
	// 原生执行仅安全更新（PackageUpgradeRequest.SecurityOnly）。可选能力，
	// 不进入 RequiredCapabilities。
	CapabilityPackageUpgradeSecurity = "packages-upgrade-security"
	// CapabilityProxySecurity 表示 Agent 支持实时监控入口代理容器日志并按
	// 威胁分类聚合上报（AgentReport.proxy_security）。可选能力，不进入
	// RequiredCapabilities。
	CapabilityProxySecurity = "proxy-security"
	// CapabilityGatewayAuth 表示 Agent 支持网关统一认证：接收策略快照、本地
	// Unix Socket 验签与登录事务、经 report stream 向 Panel 请求事务/换码。
	// 可选能力，旧 Agent 缺失时 Panel 不得向其下发启用了平台认证的路由。
	CapabilityGatewayAuth = "gateway-auth"

	PrepareRestartStateHoldOn = "holdon"
	PrepareRestartStateReady  = "ready"
)

var (
	Version              = buildinfo.NormalizedVersion()
	RequiredCapabilities = []string{CapabilityExecutionEvents, CapabilityExecutionResolution, "health", "os-release", "system-traits", "metrics-snapshot", "packages-list", "packages-upgrade", "ufw-status", "ufw-write", "system-restart", "runtime-write-files", "runtime-reconcile", "runtime-reload", "runtime-create-container", "runtime-status", "runtime-logs", "runtime-persistent-archive", "runtime-stop", "runtime-restart", "runtime-container-name", "docker-containers", "docker-container-logs", "docker-images", "docker-networks", "docker-volumes"}
)

type Client interface {
	Health(ctx context.Context, url string) (HealthResponse, error)
	OSRelease(ctx context.Context, url string) (linux.OSRelease, error)
	SystemTraits(ctx context.Context, url string) (map[string]string, error)
	MetricsSnapshot(ctx context.Context, url string, serverID string) (linux.MetricsSnapshot, error)
	UFWStatus(ctx context.Context, url string) (remoteops.UFWStatus, error)
}

// RestartReadinessClient coordinates with a running agent before Panel stops or
// restarts it. PrepareRestart returns nil once the agent confirms it is safe to
// restart (state "ready"); it blocks while the agent reports "holdon" and
// returns when the stream ends or the context is cancelled.
type RestartReadinessClient interface {
	PrepareRestart(ctx context.Context, url string) error
}

// RestartReadinessProgressClient is the observable form of
// RestartReadinessClient. Implementations report each state received from the
// agent so callers can surface a long "holdon" wait without polling or
// duplicating the readiness stream.
type RestartReadinessProgressClient interface {
	PrepareRestartWithProgress(ctx context.Context, url string, onState func(string)) error
}

// MaintenanceClient is the panel's view of the agent maintenance RPCs. It is
// deliberately narrower than the protobuf surface: the agent still serves
// UFWInstall and UFWEnable (the generated bindings require them), but the panel
// stopped calling them when installing and enabling the firewall became an
// automatic part of agent deployment over SSH -- a first install has no agent to
// call yet.
type MaintenanceClient interface {
	PackageUpdates(ctx context.Context, url string) ([]linux.PackageUpdate, error)
	UpgradePackages(ctx context.Context, url string, req PackageUpgradeRequest) (CommandResponse, error)
	UFWAllow(ctx context.Context, url string, req UFWAllowRequest) (remoteops.UFWStatus, error)
	UFWDelete(ctx context.Context, url string, req UFWDeleteRequest) (remoteops.UFWStatus, error)
	UFWConfirmPending(ctx context.Context, url string) error
	RestartSystem(ctx context.Context, url string) error
}

type HealthResponse struct {
	Status       string           `json:"status"`
	Time         string           `json:"time"`
	Version      string           `json:"version"`
	Capabilities []string         `json:"capabilities"`
	ContractHash string           `json:"contractHash"`
	Docker       DockerHealth     `json:"docker"`
	Certificate  *CertificateInfo `json:"-"`
}

type CertificateInfo struct {
	Fingerprint string
	CommonName  string
	NotBefore   time.Time
	NotAfter    time.Time
}

type DockerHealth struct {
	Host   string `json:"host"`
	Status string `json:"status"`
	Error  string `json:"error,omitempty"`
}

type OSReleaseResponse struct {
	linux.OSRelease
}

type SystemTraitsResponse struct {
	Traits map[string]string `json:"traits"`
}

type MetricsSnapshotResponse struct {
	ServerID           string    `json:"serverId"`
	Time               time.Time `json:"time"`
	CPUUsagePercent    float64   `json:"cpuUsagePercent"`
	MemoryUsedBytes    int64     `json:"memoryUsedBytes"`
	MemoryTotalBytes   int64     `json:"memoryTotalBytes"`
	DiskUsedBytes      int64     `json:"diskUsedBytes"`
	DiskTotalBytes     int64     `json:"diskTotalBytes"`
	NetworkRxBytesRate float64   `json:"networkRxBytesRate"`
	NetworkTxBytesRate float64   `json:"networkTxBytesRate"`
	Status             struct {
		Hostname      string    `json:"hostname"`
		KernelVersion string    `json:"kernelVersion"`
		OSVersion     string    `json:"osVersion"`
		ServerTime    time.Time `json:"serverTime"`
		UptimeSeconds int64     `json:"uptimeSeconds"`
		LoadAverage   string    `json:"loadAverage"`
		Load1         float64   `json:"load1"`
		Load5         float64   `json:"load5"`
		Load15        float64   `json:"load15"`
	} `json:"status"`
}

type MetricsSnapshotRequest struct {
	ServerID string `json:"serverId"`
}

type UFWStatusResponse struct {
	Installed bool                      `json:"installed"`
	Active    bool                      `json:"active"`
	Status    string                    `json:"status"`
	Default   string                    `json:"default"`
	Rules     []remoteops.UFWRuleStatus `json:"rules"`
	Raw       string                    `json:"raw"`
}

type PackageUpdatesResponse struct {
	Items []linux.PackageUpdate `json:"items"`
}

type PackageUpgradeRequest struct {
	Names        []string `json:"names,omitempty"`
	All          bool     `json:"all"`
	SecurityOnly bool     `json:"securityOnly,omitempty"`
}

type CommandResponse struct {
	Output string `json:"output"`
}

type UFWInstallRequest struct {
	Rules []remoteops.UFWRule `json:"rules"`
}

type UFWEnableRequest struct {
	SSHPort   int `json:"sshPort"`
	AgentPort int `json:"agentPort"`
}

type UFWAllowRequest struct {
	Rule      remoteops.UFWRule `json:"rule"`
	SSHPort   int               `json:"sshPort"`
	AgentPort int               `json:"agentPort"`
}

type UFWDeleteRequest struct {
	Number    int `json:"number"`
	SSHPort   int `json:"sshPort"`
	AgentPort int `json:"agentPort"`
}

type RuntimeWriteFilesRequest struct {
	Spec appruntime.Spec `json:"spec"`
}

type RuntimeReconcileRequest struct {
	OperationID           string          `json:"operationId"`
	RunID                 string          `json:"runId"`
	JobID                 string          `json:"jobId"`
	ExecutionID           string          `json:"executionId"`
	ApplicationID         string          `json:"applicationId"`
	InstanceID            string          `json:"instanceId"`
	ServerID              string          `json:"serverId"`
	Action                string          `json:"action"`
	DesiredGeneration     int             `json:"desiredGeneration"`
	DesiredSpecHash       string          `json:"desiredSpecHash"`
	DesiredRevisionID     string          `json:"desiredRevisionId"`
	Spec                  appruntime.Spec `json:"spec"`
	RemoveData            bool            `json:"removeData"`
	PreviousContainerName string          `json:"previousContainerName,omitempty"`
	SSHPort               int             `json:"sshPort,omitempty"`
	AgentPort             int             `json:"agentPort,omitempty"`
	// ImagePreflightCommand 非空时，Agent 在拉取镜像后、停止旧容器前用同一
	// spec 的 mounts/network 创建一次性临时容器执行该命令；失败则中止并保留
	// 旧容器。为空时行为与旧版完全一致。
	ImagePreflightCommand []string `json:"imagePreflightCommand,omitempty"`
	// ImageVersionCommand 非空时，Agent 在预检成功后于一次性临时容器中执行，
	// 输出写入 RuntimeReconcileResponse.ImageVersion 供 Panel 做版本线校验。
	ImageVersionCommand []string `json:"imageVersionCommand,omitempty"`
	// ImagePullOptions 为单次 RPC 临时下发的镜像拉取/认证/TLS/镜像加速参数，
	// 使用 json:"-" 保证永不落盘或进入执行请求哈希。
	ImagePullOptions *ImagePullOptions `json:"-"`
}

type RuntimeReconcileStep struct {
	StepID     string     `json:"stepId"`
	StartedAt  *time.Time `json:"startedAt,omitempty"`
	FinishedAt *time.Time `json:"finishedAt,omitempty"`
	Name       string     `json:"name"`
	Status     string     `json:"status"`
	Detail     string     `json:"detail,omitempty"`
}

type RuntimeReconcileResponse struct {
	VerificationSource  string                 `json:"verificationSource,omitempty"`
	VerificationReason  string                 `json:"verificationReason,omitempty"`
	VerifiedBy          string                 `json:"verifiedBy,omitempty"`
	VerifiedByName      string                 `json:"verifiedByName,omitempty"`
	VerifiedAt          *time.Time             `json:"verifiedAt,omitempty"`
	ObservedState       string                 `json:"observedState"`
	ContainerName       string                 `json:"containerName"`
	ContainerID         string                 `json:"containerId,omitempty"`
	ObservedGeneration  int                    `json:"observedGeneration"`
	ObservedSpecHash    string                 `json:"observedSpecHash"`
	ObservedImageDigest string                 `json:"observedImageDigest,omitempty"`
	ObservedAt          time.Time              `json:"observedAt"`
	Steps               []RuntimeReconcileStep `json:"steps,omitempty"`
	ErrorCode           string                 `json:"errorCode,omitempty"`
	ErrorClass          string                 `json:"errorClass,omitempty"`
	ErrorMessage        string                 `json:"errorMessage,omitempty"`
	ErrorDetail         string                 `json:"errorDetail,omitempty"`
	Retryable           bool                   `json:"retryable"`
	RetryAfter          time.Duration          `json:"retryAfter"`
	// ImageVersion 是版本命令在一次性临时容器中的输出（已 trim/脱敏/限长）；
	// 未请求、未执行或执行失败时为空。
	ImageVersion string `json:"imageVersion,omitempty"`
	// PreflightOutput 是预检命令的输出（成功与失败都回传），已脱敏/限长。
	PreflightOutput string `json:"preflightOutput,omitempty"`
}

type RuntimeReloadRequest struct {
	Spec            appruntime.Spec `json:"spec"`
	ContainerName   string          `json:"containerName"`
	ValidateCommand []string        `json:"validateCommand"`
	ReloadCommand   []string        `json:"reloadCommand"`
}

type RuntimeReloadResponse struct {
	Reloaded bool   `json:"reloaded"`
	Phase    string `json:"phase"`
	ExitCode int    `json:"exitCode"`
	Output   string `json:"output,omitempty"`
	Error    string `json:"error,omitempty"`
}

type RuntimeCreateContainerRequest struct {
	ServerID string          `json:"serverId"`
	Spec     appruntime.Spec `json:"spec"`
}

type RuntimeCreateContainerResponse struct {
	ContainerID string `json:"containerId"`
}

type RuntimeStopRequest struct {
	ApplicationID         string `json:"applicationId,omitempty"`
	InstanceID            string `json:"instanceId"`
	ContainerName         string `json:"containerName,omitempty"`
	Purge                 bool   `json:"purge"`
	RemoveApplicationData bool   `json:"removeApplicationData,omitempty"`
}

type RuntimeRestartRequest struct {
	InstanceID    string `json:"instanceId"`
	ContainerName string `json:"containerName,omitempty"`
}

type RuntimeInstanceResponse struct {
	InstanceID    string    `json:"instanceId"`
	ContainerName string    `json:"containerName"`
	ContainerID   string    `json:"containerId,omitempty"`
	Status        string    `json:"status"`
	Error         string    `json:"error,omitempty"`
	ObservedAt    time.Time `json:"observedAt"`
}

type RuntimeStatusResponse struct {
	appruntime.InstanceStatus
	// ImageVersion 是 version_command 在运行容器内执行后的解析结果（如
	// 1.28.3）。未请求、容器未运行或执行失败时为空。
	ImageVersion string `json:"imageVersion,omitempty"`
}

type RuntimeLogsResponse struct {
	InstanceID string `json:"instanceId"`
	Logs       string `json:"logs"`
}

type RuntimePersistentArchiveResponse struct {
	ApplicationID string `json:"applicationId"`
	Filename      string `json:"filename"`
	ContentBase64 string `json:"contentBase64"`
}

type RuntimePersistentRestoreRequest struct {
	ApplicationID string `json:"applicationId"`
	ContentBase64 string `json:"contentBase64"`
}

type RuntimePersistentRestoreResponse struct {
	ApplicationID string `json:"applicationId"`
	Restored      bool   `json:"restored"`
}

type RuntimeContainerFileEntry struct {
	Name       string    `json:"name"`
	Path       string    `json:"path"`
	Type       string    `json:"type"`
	Size       int64     `json:"size"`
	Mode       string    `json:"mode"`
	ModTime    time.Time `json:"modTime"`
	LinkTarget string    `json:"linkTarget,omitempty"`
}

type RuntimeContainerListDirResponse struct {
	InstanceID    string                      `json:"instanceId"`
	ContainerName string                      `json:"containerName"`
	Path          string                      `json:"path"`
	Entries       []RuntimeContainerFileEntry `json:"entries"`
	Truncated     bool                        `json:"truncated"`
}

type RuntimeContainerFileMeta struct {
	Path      string    `json:"path"`
	Name      string    `json:"name"`
	Size      int64     `json:"size"`
	Mode      string    `json:"mode"`
	ModTime   time.Time `json:"modTime"`
	Truncated bool      `json:"truncated"`
}

type DockerContainer struct {
	ID      string            `json:"id"`
	Names   []string          `json:"names"`
	Image   string            `json:"image"`
	ImageID string            `json:"imageId"`
	Command string            `json:"command"`
	Created int64             `json:"created"`
	State   string            `json:"state"`
	Status  string            `json:"status"`
	Ports   []DockerPort      `json:"ports"`
	Labels  map[string]string `json:"labels"`
	Mounts  []DockerMount     `json:"mounts"`
}

type DockerPort struct {
	IP          string `json:"ip,omitempty"`
	PrivatePort int    `json:"privatePort"`
	PublicPort  int    `json:"publicPort,omitempty"`
	Type        string `json:"type"`
}

type DockerMount struct {
	Type        string `json:"type"`
	Name        string `json:"name,omitempty"`
	Source      string `json:"source"`
	Destination string `json:"destination"`
	Driver      string `json:"driver,omitempty"`
	Mode        string `json:"mode,omitempty"`
	RW          bool   `json:"rw"`
}

type DockerImage struct {
	ID          string   `json:"id"`
	ParentID    string   `json:"parentId,omitempty"`
	RepoTags    []string `json:"repoTags"`
	RepoDigests []string `json:"repoDigests"`
	Created     int64    `json:"created"`
	Size        int64    `json:"size"`
	Containers  int      `json:"containers"`
}

type DockerNetwork struct {
	ID       string            `json:"id"`
	Name     string            `json:"name"`
	Driver   string            `json:"driver"`
	Scope    string            `json:"scope"`
	Created  string            `json:"created,omitempty"`
	Internal bool              `json:"internal"`
	Labels   map[string]string `json:"labels"`
}

type DockerVolume struct {
	Name           string             `json:"name"`
	Driver         string             `json:"driver"`
	Mountpoint     string             `json:"mountpoint"`
	CreatedAt      string             `json:"createdAt,omitempty"`
	Labels         map[string]string  `json:"labels"`
	UsageData      *DockerVolumeUsage `json:"usageData,omitempty"`
	InUse          bool               `json:"inUse"`
	ContainerCount int                `json:"containerCount"`
}

type DockerVolumeUsage struct {
	Size     int64 `json:"size"`
	RefCount int64 `json:"refCount"`
}

type DockerContainersResponse struct {
	Items []DockerContainer `json:"items"`
}

type DockerContainerLogsResponse struct {
	ContainerID string `json:"containerId"`
	Logs        string `json:"logs"`
}

type DockerImagesResponse struct {
	Items []DockerImage `json:"items"`
}

type DockerNetworksResponse struct {
	Items []DockerNetwork `json:"items"`
}

type DockerVolumesResponse struct {
	Items []DockerVolume `json:"items"`
}

type ImagePullOptions struct {
	PullReference              string `json:"pullReference,omitempty"`
	Scheme                     string `json:"scheme,omitempty"`
	InsecureSkipVerify         bool   `json:"insecureSkipVerify,omitempty"`
	CACertPEM                  string `json:"caCertPem,omitempty"`
	AuthUsername               string `json:"authUsername,omitempty"`
	AuthPassword               string `json:"authPassword,omitempty"`
	AuthServerAddress          string `json:"authServerAddress,omitempty"`
	FallbackDirect             bool   `json:"fallbackDirect,omitempty"`
	FallbackScheme             string `json:"fallbackScheme,omitempty"`
	FallbackInsecureSkipVerify bool   `json:"fallbackInsecureSkipVerify,omitempty"`
	FallbackCACertPEM          string `json:"fallbackCaCertPem,omitempty"`
	FallbackAuthUsername       string `json:"fallbackAuthUsername,omitempty"`
	FallbackAuthPassword       string `json:"fallbackAuthPassword,omitempty"`
	FallbackAuthServerAddress  string `json:"fallbackAuthServerAddress,omitempty"`
}

type DockerImagePullRequest struct {
	Reference string            `json:"reference"`
	Options   *ImagePullOptions `json:"-"`
}

type RuntimeStatusRequest struct {
	InstanceID    string `json:"instanceId"`
	ContainerName string `json:"containerName,omitempty"`
	// VersionCommand 非空且容器 running 时，Agent 用 docker exec 在运行容器
	// 内执行该命令并把解析出的版本写入响应 ImageVersion；失败为空，不影响
	// 状态查询本身。
	VersionCommand []string `json:"versionCommand,omitempty"`
}

type RuntimeLogsRequest struct {
	InstanceID    string `json:"instanceId"`
	ContainerName string `json:"containerName,omitempty"`
	Tail          int    `json:"tail,omitempty"`
}

type RuntimePersistentArchiveRequest struct {
	ApplicationID string `json:"applicationId"`
}

type DockerContainerLogsRequest struct {
	ID   string `json:"id"`
	Tail int    `json:"tail,omitempty"`
}

type DockerContainerActionRequest struct {
	ID     string `json:"id"`
	Action string `json:"action"`
}

type DockerContainerDeleteRequest struct {
	ID string `json:"id"`
}

type DockerImageDeleteRequest struct {
	ID string `json:"id"`
}

type DockerVolumeDeleteRequest struct {
	Name string `json:"name"`
}

type OKResponse struct {
	OK bool `json:"ok"`
}

// CapabilityStorageShare 表示 Agent 支持存储共享设施（NFS 导出/挂载状态等）。
const CapabilityStorageShare = "agent.storage.share"

// StorageExportStatus 是一台存储服务器上 NFS 导出的生效状态。
type StorageExportStatus struct {
	ServerInstalled bool
	RootExists      bool
	ExportLive      bool
	Detail          string
}

// StorageMountStatus 是应用节点上一个 NFS 卷挂载的生效状态。
type StorageMountStatus struct {
	VolumeExists bool
	Mountpoint   string
	Mounted      bool
	Writable     bool
	Detail       string
}

// SSHSession 是一条当前在线登录会话（来自 utmp）。Kind 为 ssh/local。
type SSHSession struct {
	UserName      string    `json:"userName"`
	TTY           string    `json:"tty"`
	SourceHost    string    `json:"sourceHost,omitempty"`
	SourceAddress string    `json:"sourceAddress,omitempty"`
	LoginAt       time.Time `json:"loginAt"`
	PID           int       `json:"pid"`
	Kind          string    `json:"kind"`
}

// SSHSessionHistoryItem 是一条 wtmp 历史会话；LogoutAt 为零表示未配对。
type SSHSessionHistoryItem struct {
	SSHSession
	LogoutAt time.Time `json:"logoutAt,omitempty"`
}

// SSHFailure 是一条 btmp 失败登录尝试，逐条保留精确时间与来源。
type SSHFailure struct {
	UserName      string    `json:"userName"`
	SourceHost    string    `json:"sourceHost,omitempty"`
	SourceAddress string    `json:"sourceAddress,omitempty"`
	AttemptAt     time.Time `json:"attemptAt"`
	PID           int       `json:"pid"`
}

// SSHSnapshot 是一次 utmp 在线会话快照。
type SSHSnapshot struct {
	Items     []SSHSession `json:"items"`
	SampledAt time.Time    `json:"sampledAt"`
}

// SSHSessionHistory 是一次 wtmp 回填结果；Truncated 表示达到单批上限。
type SSHSessionHistory struct {
	Items     []SSHSessionHistoryItem `json:"items"`
	Since     time.Time               `json:"since"`
	Truncated bool                    `json:"truncated"`
}

// SSHFailures 是一次 btmp 回填结果；Truncated 表示达到单批上限。
type SSHFailures struct {
	Items     []SSHFailure `json:"items"`
	Since     time.Time    `json:"since"`
	Truncated bool         `json:"truncated"`
}

// RuntimeHTTPTunnelOpen identifies a managed container port that Panel wants to
// reach through an Agent-local tunnel for a temporary HTTP mapping.
type RuntimeHTTPTunnelOpen struct {
	ApplicationID string `json:"applicationId"`
	InstanceID    string `json:"instanceId"`
	ContainerName string `json:"containerName"`
	Port          int    `json:"port"`
}

// RuntimeHTTPTunnel is a bidirectional byte stream between Panel and a
// container port. Recv returns io.EOF after the Agent side closes.
type RuntimeHTTPTunnel interface {
	Send([]byte) error
	Recv() ([]byte, error)
	CloseSend() error
	Close() error
}
