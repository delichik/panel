package client

import (
	"context"
	"crypto/sha256"
	"encoding/base64"
	"fmt"
	"io"
	"net"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"time"

	agentcontract "panel/internal/agent/contract"
	agentpb "panel/internal/agent/pb"
	agentrpc "panel/internal/agent/rpc"
	agentsecurity "panel/internal/agent/security"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/linux"
	"panel/internal/platform/linux/remoteops"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/credentials"
	"google.golang.org/grpc/credentials/insecure"
	"google.golang.org/grpc/peer"
	"google.golang.org/grpc/status"
)

// DialFunc 是 agent 传输层拨号函数。生产环境由 server 服务注入，以便按目标
// agent 地址套用服务器连接代理（SSH 隧道 / SOCKS5）。
type DialFunc func(ctx context.Context, network, address string) (net.Conn, error)

// ImagePullOptionsResolver 在每次镜像拉取/应用协调 RPC 发出前按镜像引用解析
// 临时拉取配置（镜像加速、登录凭据、HTTP/跳过校验/自签 CA）。Agent 不持久化这些信息。
type ImagePullOptionsResolver func(ctx context.Context, image string) (*agentcontract.ImagePullOptions, error)

type GRPCClient struct {
	mu                       sync.RWMutex
	tlsAssets                *agentsecurity.TLSAssets
	timeout                  time.Duration
	dialFunc                 DialFunc
	imagePullOptionsResolver ImagePullOptionsResolver
}

const dockerImagePullTimeout = 15 * time.Minute
const maintenanceTimeout = 65 * time.Minute

// prepareRestartTimeout bounds how long PrepareRestart waits for the agent to
// become ready to restart. It is a var so tests can lower it; production
// behavior is fixed and not configurable.
var prepareRestartTimeout = 10 * time.Minute

// A conforming agent reports either "ready" immediately or "holdon" once per
// second. Treat a stream that produces no initial state as broken instead of
// leaving an Agent deployment parked until the full readiness deadline.
var prepareRestartInitialStateTimeout = 15 * time.Second

type ReportConfig struct {
	ServerID                  string
	MetricsIntervalSeconds    int
	ContainersIntervalSeconds int
	Probe                     ProbeReportConfig
	// SshSessionsSince 是 wtmp/btmp 回填起点（Unix 秒），来自安全库游标；
	// 0 表示不下发，由 Agent 回退到 now-7d。
	SshSessionsSince int64
	// ProxySecurity 是 Panel 下发给入口代理网关节点的实时日志威胁检测配置。
	ProxySecurity *ProxySecurityReportConfig
	// GatewayAuth 是 Panel 下发给网关节点的统一认证策略快照（路由、公钥、
	// 吊销集合、Panel 授权地址）。nil 表示不下发，Agent 将保持 fail-closed。
	GatewayAuth *GatewayAuthReportConfig
}

// GatewayAuthReportConfig mirrors AgentGatewayAuthConfig. PanelTimeUnix 由
// StreamReportsWithGatewayAuth 在真正发送时填入，不参与配置变更比较。
type GatewayAuthReportConfig struct {
	PolicyHash                      string
	Routes                          []GatewayAuthRouteConfig
	Keys                            []GatewayAuthKey
	RevokedJTIs                     []string
	PanelAuthorizeURL               string
	ServiceTokens                   []GatewayAuthServiceTokenConfig
	ServiceTokenOfflineGraceSeconds int64
}

// GatewayAuthRouteConfig mirrors AgentGatewayAuthRoute.
type GatewayAuthRouteConfig struct {
	Domain        string
	AuthVer       int
	StrictOffline bool
	CookieName    string
}

// GatewayAuthKey mirrors AgentGatewayAuthKey.
type GatewayAuthKey struct {
	KID          string
	PublicKeyPEM string
}

// GatewayAuthServiceTokenConfig mirrors AgentGatewayAuthServiceToken.
type GatewayAuthServiceTokenConfig struct {
	ID            string
	Domain        string
	TokenHash     string
	ExpiresAtUnix int64
}

// GatewayAuthRequest is an Agent-initiated login transaction or code redemption
// request delivered through the report stream.
type GatewayAuthRequest struct {
	RequestID     string
	Kind          string
	ServerID      string
	Domain        string
	OriginalURI   string
	State         string
	CodeChallenge string
	TxID          string
	Code          string
	CodeVerifier  string
}

// GatewayAuthResponse is the Panel's answer to a GatewayAuthRequest.
type GatewayAuthResponse struct {
	RequestID     string
	OK            bool
	Error         string
	TxID          string
	AccessToken   string
	ExpiresAtUnix int64
	AuthVer       int
	CookieName    string
	MaxAgeSeconds int
	RedirectURI   string
}

// GatewayAuthAppliedVersion is one domain/version acknowledged by the Agent.
type GatewayAuthAppliedVersion struct {
	Domain  string
	AuthVer int
}

// GatewayAuthAck reports which route versions the Agent applied.
type GatewayAuthAck struct {
	PolicyHash string
	Applied    []GatewayAuthAppliedVersion
	Error      string
}

// GatewayAuthReport carries Agent-initiated requests and/or the policy ACK.
type GatewayAuthReport struct {
	Requests []GatewayAuthRequest
	Ack      *GatewayAuthAck
}

// ProxySecurityRuleReportConfig mirrors AgentProxySecurityRuleConfig.
type ProxySecurityRuleReportConfig struct {
	Category           string
	Mode               string
	Threshold          int
	WindowSeconds      int
	BanDurationSeconds int
}

// ProxySecurityReportConfig mirrors AgentProxySecurityConfig.
type ProxySecurityReportConfig struct {
	Enabled        bool
	ContainerName  string
	Rules          []ProxySecurityRuleReportConfig
	IgnoredIPs     []string
	SkipPrivateIPs bool
}

// ProxySecurityEvent mirrors AgentProxySecurityEvent.
type ProxySecurityEvent struct {
	ClientIP         string
	Category         string
	Domain           string
	SamplePath       string
	LastStatus       int
	HitCount         int64
	FirstSeenUnix    int64
	LastSeenUnix     int64
	ThresholdReached bool
}

// ProbeReportConfig 是 Panel 下发给单个探测节点的网络探测任务。Enabled 为
// false 时 Agent 停止探测；Targets 已由 Panel 排除探测节点自身。
type ProbeReportConfig struct {
	Enabled         bool
	IntervalSeconds int
	Targets         []ProbeTarget
	// PingCount/PingTimeoutSeconds 是每次探测的发包数与单包等待秒数。旧 Agent
	// 忽略这两个字段并保持固定 3 包/2 秒行为。
	PingCount          int
	PingTimeoutSeconds int
}

type ProbeTarget struct {
	ServerID string
	Address  string
	Name     string
}

// ProbeResult 是 Agent 对一个目标执行 ping 后的测量结果。Error 非空表示本次
// 探测未能得到有效延迟/丢包（例如 ping 不可用或全部超时）。
type ProbeResult struct {
	TargetServerID    string
	TargetAddress     string
	LatencyMS         float64
	PacketLossPercent float64
	Sent              int
	Received          int
	Error             string
}

type AgentReport struct {
	SampleAt       time.Time
	Metrics        *linux.MetricsSnapshot
	Containers     []agentcontract.DockerContainer
	HasContainers  bool
	Reason         string
	PackageUpdates []linux.PackageUpdate
	Images         []agentcontract.DockerImage
	// MetricsDiskUsageSampled 只在 Agent 明确回报该标记时非 nil。nil 表示旧
	// Agent（每个样本都带磁盘值）；false 表示新 Agent 本样本未刷新磁盘使用率。
	MetricsDiskUsageSampled *bool
	// Probes 只在 HasProbes 为真时可信；旧 Agent 不上报探测结果。
	Probes    []ProbeResult
	HasProbes bool
	// ProxySecurityEvents 只在 HasProxySecurity 为真时可信；旧 Agent 不上报。
	ProxySecurityEvents []ProxySecurityEvent
	HasProxySecurity    bool
	// SSH 访问记录：nil 表示本次上报没有对应字段（旧 Agent），不能当成空集
	// 覆盖已有数据。
	SSHSessions *agentcontract.SSHSnapshot
	SSHHistory  *agentcontract.SSHSessionHistory
	SSHFailures *agentcontract.SSHFailures
	// Replayed 表示该指标样本来自 Agent 本地补报缓冲，Panel 跳过整点对齐校验。
	Replayed bool
	// GatewayAuth 只在 HasGatewayAuth 为真时可信；旧 Agent 不上报该字段。
	GatewayAuth    *GatewayAuthReport
	HasGatewayAuth bool
}

func NewGRPCClient(tlsAssets *agentsecurity.TLSAssets, timeout time.Duration) (*GRPCClient, error) {
	if timeout == 0 {
		timeout = 30 * time.Second
	}
	client := &GRPCClient{timeout: timeout}
	if err := client.ReloadTLSAssets(tlsAssets); err != nil {
		return nil, err
	}
	return client, nil
}

// SetDialFunc 注入 agent 连接拨号函数。必须在服务开始处理请求前调用一次；
// 之后只读，nil 表示直连。
func (c *GRPCClient) SetDialFunc(dial DialFunc) {
	c.mu.Lock()
	c.dialFunc = dial
	c.mu.Unlock()
}

// SetImagePullOptionsResolver 注入按镜像引用解析临时拉取参数的回调。
func (c *GRPCClient) SetImagePullOptionsResolver(resolver ImagePullOptionsResolver) {
	c.mu.Lock()
	c.imagePullOptionsResolver = resolver
	c.mu.Unlock()
}

func (c *GRPCClient) resolveImagePullOptions(ctx context.Context, image string) (*agentcontract.ImagePullOptions, error) {
	c.mu.RLock()
	resolver := c.imagePullOptionsResolver
	c.mu.RUnlock()
	if resolver == nil || strings.TrimSpace(image) == "" {
		return nil, nil
	}
	return resolver(ctx, image)
}

func (c *GRPCClient) ReloadTLSAssets(tlsAssets *agentsecurity.TLSAssets) error {
	if tlsAssets == nil {
		return fmt.Errorf("agent tls assets are not configured")
	}
	if _, err := tlsAssets.ClientTLSConfig(); err != nil {
		return err
	}
	c.mu.Lock()
	c.tlsAssets = tlsAssets
	c.mu.Unlock()
	return nil
}

func (c *GRPCClient) Health(ctx context.Context, endpoint string) (agentcontract.HealthResponse, error) {
	var pr peer.Peer
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.HealthResponse, error) {
		return client.Health(ctx, &agentpb.Empty{}, grpc.Peer(&pr))
	})
	if err != nil {
		return agentcontract.HealthResponse{}, err
	}
	health := agentrpc.ContractHealth(out)
	if tlsInfo, ok := pr.AuthInfo.(credentials.TLSInfo); ok && len(tlsInfo.State.PeerCertificates) > 0 {
		cert := tlsInfo.State.PeerCertificates[0]
		sum := sha256.Sum256(cert.Raw)
		health.Certificate = &agentcontract.CertificateInfo{
			Fingerprint: fmt.Sprintf("%X", sum[:]),
			CommonName:  cert.Subject.CommonName,
			NotBefore:   cert.NotBefore,
			NotAfter:    cert.NotAfter,
		}
	}
	return health, nil
}

func (c *GRPCClient) OSRelease(ctx context.Context, endpoint string) (linux.OSRelease, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OSReleaseResponse, error) {
		return client.OSRelease(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return linux.OSRelease{}, err
	}
	return agentrpc.GoOSRelease(out), nil
}

func (c *GRPCClient) SystemTraits(ctx context.Context, endpoint string) (map[string]string, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.SystemTraitsResponse, error) {
		return client.SystemTraits(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return nil, err
	}
	if out.Traits == nil {
		out.Traits = map[string]string{}
	}
	return out.Traits, nil
}

func (c *GRPCClient) MetricsSnapshot(ctx context.Context, endpoint string, serverID string) (linux.MetricsSnapshot, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.MetricsSnapshotResponse, error) {
		return client.MetricsSnapshot(ctx, &agentpb.MetricsSnapshotRequest{ServerId: serverID})
	})
	if err != nil {
		return linux.MetricsSnapshot{}, err
	}
	return agentrpc.GoSnapshot(out), nil
}

func (c *GRPCClient) UFWStatus(ctx context.Context, endpoint string) (remoteops.UFWStatus, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.UFWStatusResponse, error) {
		return client.UFWStatus(ctx, &agentpb.Empty{})
	})
	return agentrpc.GoUFWStatus(out), err
}

func (c *GRPCClient) PackageUpdates(ctx context.Context, endpoint string) ([]linux.PackageUpdate, error) {
	out, err := callRPC(c, ctx, endpoint, maintenanceTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.PackageUpdatesResponse, error) {
		return client.PackageUpdates(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return nil, err
	}
	return agentrpc.GoPackageUpdates(out.Items), nil
}

func (c *GRPCClient) UpgradePackages(ctx context.Context, endpoint string, req agentcontract.PackageUpgradeRequest) (agentcontract.CommandResponse, error) {
	out, err := callRPC(c, ctx, endpoint, maintenanceTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.CommandResponse, error) {
		return client.UpgradePackages(ctx, &agentpb.PackageUpgradeRequest{
			Names:        append([]string(nil), req.Names...),
			All:          req.All,
			SecurityOnly: req.SecurityOnly,
		})
	})
	if out == nil {
		out = &agentpb.CommandResponse{}
	}
	return agentcontract.CommandResponse{Output: out.Output}, err
}

// PrepareRestart opens the agent restart-readiness stream and blocks until the
// agent reports "ready" or the stream/context ends. Agents that do not support
// the RPC return an error so callers can fall back to proceeding directly.
func (c *GRPCClient) PrepareRestart(ctx context.Context, endpoint string) error {
	return c.PrepareRestartWithProgress(ctx, endpoint, nil)
}

// PrepareRestartWithProgress behaves like PrepareRestart and reports every
// state received from the readiness stream. The callback runs synchronously;
// callers that persist progress should throttle repeated "holdon" states.
func (c *GRPCClient) PrepareRestartWithProgress(ctx context.Context, endpoint string, onState func(string)) error {
	// The readiness stream is expected to end quickly after a package upgrade,
	// but a broken agent must not be able to hold a deployment open forever.
	// The deadline covers both connection establishment and the stream.
	waitCtx, cancel := context.WithTimeout(ctx, prepareRestartTimeout)
	defer cancel()
	conn, err := c.dial(waitCtx, endpoint)
	if err != nil {
		return err
	}
	defer conn.Close()
	stream, err := agentpb.NewAgentServiceClient(conn).PrepareRestart(waitCtx, &agentpb.Empty{})
	if err != nil {
		return wrapAgentError(err)
	}
	type receiveResult struct {
		msg *agentpb.PrepareRestartResponse
		err error
	}
	firstResult := make(chan receiveResult, 1)
	go func() {
		msg, recvErr := stream.Recv()
		firstResult <- receiveResult{msg: msg, err: recvErr}
	}()
	initialTimer := time.NewTimer(prepareRestartInitialStateTimeout)
	defer initialTimer.Stop()
	var first *agentpb.PrepareRestartResponse
	select {
	case result := <-firstResult:
		if result.err != nil {
			if ctxErr := waitCtx.Err(); ctxErr != nil {
				return ctxErr
			}
			return wrapAgentError(result.err)
		}
		first = result.msg
	case <-initialTimer.C:
		return fmt.Errorf("agent restart readiness stream reported no state within %s: %w", prepareRestartInitialStateTimeout, context.DeadlineExceeded)
	case <-waitCtx.Done():
		return waitCtx.Err()
	}
	state := first.GetState()
	if onState != nil {
		onState(state)
	}
	if state == agentcontract.PrepareRestartStateReady {
		return nil
	}
	for {
		msg, err := stream.Recv()
		if err != nil {
			if ctxErr := waitCtx.Err(); ctxErr != nil {
				return ctxErr
			}
			return wrapAgentError(err)
		}
		state := msg.GetState()
		if onState != nil {
			onState(state)
		}
		if state == agentcontract.PrepareRestartStateReady {
			return nil
		}
	}
}

func (c *GRPCClient) UFWAllow(ctx context.Context, endpoint string, req agentcontract.UFWAllowRequest) (remoteops.UFWStatus, error) {
	out, err := callRPC(c, ctx, endpoint, maintenanceTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.UFWStatusResponse, error) {
		return client.UFWAllow(ctx, agentrpc.PBUFWAllowRequest(req))
	})
	return agentrpc.GoUFWStatus(out), err
}

func (c *GRPCClient) UFWDelete(ctx context.Context, endpoint string, req agentcontract.UFWDeleteRequest) (remoteops.UFWStatus, error) {
	out, err := callRPC(c, ctx, endpoint, maintenanceTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.UFWStatusResponse, error) {
		return client.UFWDelete(ctx, agentrpc.PBUFWDeleteRequest(req))
	})
	return agentrpc.GoUFWStatus(out), err
}

func (c *GRPCClient) UFWConfirmPending(ctx context.Context, endpoint string) error {
	_, err := callRPC(c, ctx, endpoint, maintenanceTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.UFWConfirmPending(ctx, &agentpb.Empty{})
	})
	return err
}

func (c *GRPCClient) RestartSystem(ctx context.Context, endpoint string) error {
	_, err := callRPC(c, ctx, endpoint, maintenanceTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.RestartSystem(ctx, &agentpb.Empty{})
	})
	return err
}

func (c *GRPCClient) RuntimeWriteFiles(ctx context.Context, endpoint string, req agentcontract.RuntimeWriteFilesRequest) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.RuntimeWriteFiles(ctx, &agentpb.RuntimeWriteFilesRequest{Spec: agentrpc.PBSpec(req.Spec)})
	})
	return err
}

func (c *GRPCClient) RuntimeReconcile(ctx context.Context, endpoint string, req agentcontract.RuntimeReconcileRequest) (agentcontract.RuntimeReconcileResponse, error) {
	if err := c.requireExecutionEvents(ctx, endpoint); err != nil {
		return agentcontract.RuntimeReconcileResponse{}, err
	}
	if req.ImagePullOptions == nil && strings.TrimSpace(req.Spec.Image) != "" {
		opts, err := c.resolveImagePullOptions(ctx, req.Spec.Image)
		if err != nil {
			return agentcontract.RuntimeReconcileResponse{}, err
		}
		req.ImagePullOptions = opts
	}
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeReconcileResponse, error) {
		return client.RuntimeReconcile(ctx, agentrpc.PBRuntimeReconcileRequest(req))
	})
	return agentrpc.GoRuntimeReconcileResponse(out), err
}

func (c *GRPCClient) RuntimeReload(ctx context.Context, endpoint string, req agentcontract.RuntimeReloadRequest) (agentcontract.RuntimeReloadResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeReloadResponse, error) {
		return client.RuntimeReload(ctx, &agentpb.RuntimeReloadRequest{
			Spec:            agentrpc.PBSpec(req.Spec),
			ContainerName:   req.ContainerName,
			ValidateCommand: append([]string(nil), req.ValidateCommand...),
			ReloadCommand:   append([]string(nil), req.ReloadCommand...),
		})
	})
	if out == nil {
		out = &agentpb.RuntimeReloadResponse{}
	}
	return agentcontract.RuntimeReloadResponse{
		Reloaded: out.Reloaded,
		Phase:    out.Phase,
		ExitCode: int(out.ExitCode),
		Output:   out.Output,
		Error:    out.Error,
	}, err
}

func (c *GRPCClient) RuntimeCreateContainer(ctx context.Context, endpoint string, req agentcontract.RuntimeCreateContainerRequest) (agentcontract.RuntimeCreateContainerResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeCreateContainerResponse, error) {
		return client.RuntimeCreateContainer(ctx, &agentpb.RuntimeCreateContainerRequest{ServerId: req.ServerID, Spec: agentrpc.PBSpec(req.Spec)})
	})
	if out == nil {
		out = &agentpb.RuntimeCreateContainerResponse{}
	}
	return agentcontract.RuntimeCreateContainerResponse{ContainerID: out.ContainerId}, err
}

func (c *GRPCClient) RuntimeStop(ctx context.Context, endpoint string, req agentcontract.RuntimeStopRequest) (agentcontract.RuntimeInstanceResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeInstanceResponse, error) {
		return client.RuntimeStop(ctx, &agentpb.RuntimeStopRequest{ApplicationId: req.ApplicationID, InstanceId: req.InstanceID, ContainerName: req.ContainerName, Purge: req.Purge, RemoveApplicationData: req.RemoveApplicationData})
	})
	return agentrpc.GoRuntimeInstance(out), err
}

func (c *GRPCClient) RuntimeRestart(ctx context.Context, endpoint string, req agentcontract.RuntimeRestartRequest) (agentcontract.RuntimeInstanceResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeInstanceResponse, error) {
		return client.RuntimeRestart(ctx, &agentpb.RuntimeRestartRequest{InstanceId: req.InstanceID, ContainerName: req.ContainerName})
	})
	return agentrpc.GoRuntimeInstance(out), err
}

func (c *GRPCClient) RuntimeStatus(ctx context.Context, endpoint, instanceID, containerName string) (agentcontract.RuntimeStatusResponse, error) {
	return c.RuntimeStatusWithVersion(ctx, endpoint, instanceID, containerName, nil)
}

// RuntimeStatusWithVersion 在查询运行状态的同时请求 Agent 在容器内执行
// versionCommand（例如 `nginx -v`），并把解析出的实际版本回传。
func (c *GRPCClient) RuntimeStatusWithVersion(ctx context.Context, endpoint, instanceID, containerName string, versionCommand []string) (agentcontract.RuntimeStatusResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeStatusResponse, error) {
		return client.RuntimeStatus(ctx, &agentpb.RuntimeStatusRequest{InstanceId: instanceID, ContainerName: containerName, VersionCommand: append([]string(nil), versionCommand...)})
	})
	return agentrpc.GoRuntimeStatus(out), err
}

func (c *GRPCClient) RuntimeLogs(ctx context.Context, endpoint, instanceID, containerName string, tail int) (agentcontract.RuntimeLogsResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimeLogsResponse, error) {
		return client.RuntimeLogs(ctx, &agentpb.RuntimeLogsRequest{InstanceId: instanceID, ContainerName: containerName, Tail: int32(tail)})
	})
	if out == nil {
		out = &agentpb.RuntimeLogsResponse{}
	}
	return agentcontract.RuntimeLogsResponse{InstanceID: out.InstanceId, Logs: out.Logs}, err
}

const persistentTransferTimeout = 10 * time.Minute

func (c *GRPCClient) RuntimePersistentArchive(ctx context.Context, endpoint, applicationID string) (agentcontract.RuntimePersistentArchiveResponse, error) {
	out, err := callRPC(c, ctx, endpoint, persistentTransferTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimePersistentArchiveResponse, error) {
		return client.RuntimePersistentArchive(ctx, &agentpb.RuntimePersistentArchiveRequest{ApplicationId: applicationID})
	})
	if err != nil {
		return agentcontract.RuntimePersistentArchiveResponse{}, err
	}
	return agentcontract.RuntimePersistentArchiveResponse{
		ApplicationID: out.ApplicationId,
		Filename:      out.Filename,
		ContentBase64: base64.StdEncoding.EncodeToString(out.Content),
	}, nil
}

// RuntimePersistentArchiveStream streams the application's persistent zip archive
// directly to onChunk without buffering the entire archive or base64-encoding it.
// When talking to an older agent that does not implement the streaming RPC, it
// transparently falls back to the unary RuntimePersistentArchive RPC.
func (c *GRPCClient) RuntimePersistentArchiveStream(
	ctx context.Context,
	endpoint, applicationID string,
	onChunk func(filename string, chunk []byte) error,
) error {
	callCtx, cancel := context.WithTimeout(ctx, persistentTransferTimeout)
	defer cancel()
	conn, err := c.dial(callCtx, endpoint)
	if err != nil {
		return err
	}
	defer conn.Close()

	client := agentpb.NewAgentServiceClient(conn)
	stream, err := client.RuntimePersistentArchiveStream(callCtx, &agentpb.RuntimePersistentArchiveRequest{ApplicationId: applicationID})
	if err != nil {
		if status.Code(err) == codes.Unimplemented {
			return c.fallbackUnaryPersistentArchive(callCtx, client, applicationID, onChunk)
		}
		return wrapAgentError(err)
	}

	filename := ""
	receivedAny := false
	for {
		msg, recvErr := stream.Recv()
		if recvErr == io.EOF {
			return nil
		}
		if recvErr != nil {
			if !receivedAny && status.Code(recvErr) == codes.Unimplemented {
				return c.fallbackUnaryPersistentArchive(callCtx, client, applicationID, onChunk)
			}
			return wrapAgentError(recvErr)
		}
		receivedAny = true
		if f := strings.TrimSpace(msg.Filename); f != "" {
			filename = f
		}
		if err := onChunk(filename, msg.Chunk); err != nil {
			return err
		}
	}
}

func (c *GRPCClient) fallbackUnaryPersistentArchive(
	ctx context.Context,
	client agentpb.AgentServiceClient,
	applicationID string,
	onChunk func(filename string, chunk []byte) error,
) error {
	out, err := client.RuntimePersistentArchive(ctx, &agentpb.RuntimePersistentArchiveRequest{ApplicationId: applicationID})
	if err != nil {
		return wrapAgentError(err)
	}
	return onChunk(strings.TrimSpace(out.Filename), out.Content)
}

func (c *GRPCClient) RuntimePersistentRestore(ctx context.Context, endpoint, applicationID string, content []byte) (agentcontract.RuntimePersistentRestoreResponse, error) {
	out, err := callRPC(c, ctx, endpoint, persistentTransferTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.RuntimePersistentRestoreResponse, error) {
		return client.RuntimePersistentRestore(ctx, &agentpb.RuntimePersistentRestoreRequest{ApplicationId: applicationID, Content: append([]byte(nil), content...)})
	})
	if out == nil {
		out = &agentpb.RuntimePersistentRestoreResponse{}
	}
	return agentcontract.RuntimePersistentRestoreResponse{ApplicationID: out.ApplicationId, Restored: out.Restored}, err
}

func (c *GRPCClient) RuntimeContainerListDir(ctx context.Context, endpoint, instanceID, containerName, dirPath string) (agentcontract.RuntimeContainerListDirResponse, error) {
	callCtx, cancel := context.WithTimeout(ctx, c.timeout)
	defer cancel()
	conn, err := c.dial(callCtx, endpoint)
	if err != nil {
		return agentcontract.RuntimeContainerListDirResponse{}, err
	}
	defer conn.Close()

	out, err := agentpb.NewAgentServiceClient(conn).RuntimeContainerListDir(callCtx, &agentpb.RuntimeContainerListDirRequest{
		InstanceId:    instanceID,
		ContainerName: containerName,
		Path:          dirPath,
	})
	if err != nil {
		if status.Code(err) == codes.Unimplemented {
			return agentcontract.RuntimeContainerListDirResponse{}, panelerr.Validation("application_container_files_unsupported", "Agent version does not support browsing container files")
		}
		return agentcontract.RuntimeContainerListDirResponse{}, wrapAgentError(err)
	}
	entries := make([]agentcontract.RuntimeContainerFileEntry, 0, len(out.Entries))
	for _, entry := range out.Entries {
		item := agentcontract.RuntimeContainerFileEntry{
			Name:       entry.Name,
			Path:       entry.Path,
			Type:       entry.Type,
			Size:       entry.Size,
			Mode:       entry.Mode,
			LinkTarget: entry.LinkTarget,
		}
		if entry.ModTime != nil {
			item.ModTime = entry.ModTime.AsTime().UTC()
		}
		entries = append(entries, item)
	}
	return agentcontract.RuntimeContainerListDirResponse{
		InstanceID:    out.InstanceId,
		ContainerName: out.ContainerName,
		Path:          out.Path,
		Entries:       entries,
		Truncated:     out.Truncated,
	}, nil
}

func (c *GRPCClient) RuntimeContainerReadFileStream(
	ctx context.Context,
	endpoint, instanceID, containerName, filePath string,
	maxBytes int64,
	onMeta func(agentcontract.RuntimeContainerFileMeta) error,
	onChunk func([]byte) error,
) error {
	callCtx, cancel := context.WithTimeout(ctx, persistentTransferTimeout)
	defer cancel()
	conn, err := c.dial(callCtx, endpoint)
	if err != nil {
		return err
	}
	defer conn.Close()

	stream, err := agentpb.NewAgentServiceClient(conn).RuntimeContainerReadFileStream(callCtx, &agentpb.RuntimeContainerReadFileRequest{
		InstanceId:    instanceID,
		ContainerName: containerName,
		Path:          filePath,
		MaxBytes:      maxBytes,
	})
	if err != nil {
		if status.Code(err) == codes.Unimplemented {
			return panelerr.Validation("application_container_files_unsupported", "Agent version does not support browsing container files")
		}
		return wrapAgentError(err)
	}

	metaSent := false
	for {
		msg, recvErr := stream.Recv()
		if recvErr == io.EOF {
			return nil
		}
		if recvErr != nil {
			if !metaSent && status.Code(recvErr) == codes.Unimplemented {
				return panelerr.Validation("application_container_files_unsupported", "Agent version does not support browsing container files")
			}
			return wrapAgentError(recvErr)
		}
		if !metaSent {
			metaSent = true
			meta := agentcontract.RuntimeContainerFileMeta{
				Path:      msg.Path,
				Name:      msg.Name,
				Size:      msg.Size,
				Mode:      msg.Mode,
				Truncated: msg.Truncated,
			}
			if msg.ModTime != nil {
				meta.ModTime = msg.ModTime.AsTime().UTC()
			}
			if onMeta != nil {
				if err := onMeta(meta); err != nil {
					return err
				}
			}
		}
		if len(msg.Chunk) > 0 && onChunk != nil {
			if err := onChunk(msg.Chunk); err != nil {
				return err
			}
		}
	}
}

func (c *GRPCClient) DockerContainers(ctx context.Context, endpoint string) ([]agentcontract.DockerContainer, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.DockerContainersResponse, error) {
		return client.DockerContainers(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return nil, err
	}
	items := make([]agentcontract.DockerContainer, 0, len(out.Items))
	for _, item := range out.Items {
		items = append(items, agentrpc.GoDockerContainer(item))
	}
	return items, nil
}

func (c *GRPCClient) DockerContainerLogs(ctx context.Context, endpoint, id string, tail int) (agentcontract.DockerContainerLogsResponse, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.DockerContainerLogsResponse, error) {
		return client.DockerContainerLogs(ctx, &agentpb.DockerContainerLogsRequest{Id: id, Tail: int32(tail)})
	})
	if out == nil {
		out = &agentpb.DockerContainerLogsResponse{}
	}
	return agentcontract.DockerContainerLogsResponse{ContainerID: out.ContainerId, Logs: out.Logs}, err
}

func (c *GRPCClient) DockerContainerAction(ctx context.Context, endpoint, id, action string) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.DockerContainerAction(ctx, &agentpb.DockerContainerActionRequest{Id: id, Action: action})
	})
	return err
}

func (c *GRPCClient) DockerContainerDelete(ctx context.Context, endpoint, id string) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.DockerContainerDelete(ctx, &agentpb.DockerContainerDeleteRequest{Id: id})
	})
	return err
}

func (c *GRPCClient) DockerImages(ctx context.Context, endpoint string) ([]agentcontract.DockerImage, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.DockerImagesResponse, error) {
		return client.DockerImages(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return nil, err
	}
	items := make([]agentcontract.DockerImage, 0, len(out.Items))
	for _, item := range out.Items {
		items = append(items, agentrpc.GoDockerImage(item))
	}
	return items, nil
}

func (c *GRPCClient) DockerImagePull(ctx context.Context, endpoint, reference string) error {
	opts, err := c.resolveImagePullOptions(ctx, reference)
	if err != nil {
		return err
	}
	_, err = callRPC(c, ctx, endpoint, dockerImagePullTimeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.DockerImagePull(ctx, &agentpb.DockerImagePullRequest{
			Reference: reference,
			Options:   agentrpc.PBImagePullOptions(opts),
		})
	})
	return err
}

func (c *GRPCClient) DockerImageDelete(ctx context.Context, endpoint, id string) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.DockerImageDelete(ctx, &agentpb.DockerImageDeleteRequest{Id: id})
	})
	return err
}

func (c *GRPCClient) DockerNetworks(ctx context.Context, endpoint string) ([]agentcontract.DockerNetwork, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.DockerNetworksResponse, error) {
		return client.DockerNetworks(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return nil, err
	}
	items := make([]agentcontract.DockerNetwork, 0, len(out.Items))
	for _, item := range out.Items {
		items = append(items, agentrpc.GoDockerNetwork(item))
	}
	return items, nil
}

func (c *GRPCClient) DockerVolumes(ctx context.Context, endpoint string) ([]agentcontract.DockerVolume, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.DockerVolumesResponse, error) {
		return client.DockerVolumes(ctx, &agentpb.Empty{})
	})
	if err != nil {
		return nil, err
	}
	items := make([]agentcontract.DockerVolume, 0, len(out.Items))
	for _, item := range out.Items {
		items = append(items, agentrpc.GoDockerVolume(item))
	}
	return items, nil
}

func (c *GRPCClient) DockerVolumeDelete(ctx context.Context, endpoint, name string) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.DockerVolumeDelete(ctx, &agentpb.DockerVolumeDeleteRequest{Name: name})
	})
	return err
}

func (c *GRPCClient) StorageConfigureExport(ctx context.Context, endpoint, root string, allowedHosts []string, enabled bool) error {
	_, err := callRPC(c, ctx, endpoint, 20*time.Minute, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.StorageConfigureExport(ctx, &agentpb.StorageConfigureExportRequest{Root: root, AllowedHosts: allowedHosts, Enabled: enabled})
	})
	return err
}

func (c *GRPCClient) StorageArchiveDirectory(ctx context.Context, endpoint, pathValue string) ([]byte, string, error) {
	out, err := callRPC(c, ctx, endpoint, 10*time.Minute, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.StorageArchiveDirectoryResponse, error) {
		return client.StorageArchiveDirectory(ctx, &agentpb.StorageArchiveDirectoryRequest{Path: pathValue})
	})
	if err != nil {
		return nil, "", err
	}
	return out.Content, out.Filename, nil
}

func (c *GRPCClient) StorageDeleteDirectory(ctx context.Context, endpoint, pathValue string) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.StorageDeleteDirectory(ctx, &agentpb.StorageDeleteDirectoryRequest{Path: pathValue})
	})
	return err
}

func (c *GRPCClient) StorageEnsureDirectory(ctx context.Context, endpoint, pathValue string) error {
	_, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.OKResponse, error) {
		return client.StorageEnsureDirectory(ctx, &agentpb.StorageEnsureDirectoryRequest{Path: pathValue})
	})
	return err
}

func (c *GRPCClient) StorageStatus(ctx context.Context, endpoint, root string) (agentcontract.StorageExportStatus, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.StorageStatusResponse, error) {
		return client.StorageStatus(ctx, &agentpb.StorageStatusRequest{Root: root})
	})
	if err != nil {
		return agentcontract.StorageExportStatus{}, err
	}
	return agentcontract.StorageExportStatus{
		ServerInstalled: out.ServerInstalled,
		RootExists:      out.RootExists,
		ExportLive:      out.ExportLive,
		Detail:          out.Detail,
	}, nil
}

func (c *GRPCClient) StorageMountStatus(ctx context.Context, endpoint, source, target string) (agentcontract.StorageMountStatus, error) {
	out, err := callRPC(c, ctx, endpoint, c.timeout, func(ctx context.Context, client agentpb.AgentServiceClient) (*agentpb.StorageMountStatusResponse, error) {
		return client.StorageMountStatus(ctx, &agentpb.StorageMountStatusRequest{Source: source, Target: target})
	})
	if err != nil {
		return agentcontract.StorageMountStatus{}, err
	}
	return agentcontract.StorageMountStatus{
		VolumeExists: out.VolumeExists,
		Mountpoint:   out.Mountpoint,
		Mounted:      out.Mounted,
		Writable:     out.Writable,
		Detail:       out.Detail,
	}, nil
}

func (c *GRPCClient) StreamReports(ctx context.Context, endpoint string, config func() ReportConfig, handle func(context.Context, AgentReport) error) error {
	return c.StreamReportsWithGatewayAuth(ctx, endpoint, config, handle, nil)
}

// StreamReportsWithGatewayAuth 与 StreamReports 相同，但额外支持网关统一认证：
// 配置中携带 GatewayAuth 快照；Agent 通过 report stream 上报的
// AgentGatewayAuthRequest 交给 gatewayHandle 处理后，立即用同一条流串行回发
// AgentGatewayAuthResponse。gRPC stream 的 Send 不可并发，因此配置下发与应答
// 发送共用同一把互斥锁。gatewayHandle 为 nil 时旧 StreamReports 行为保持兼容，
// Agent 发来的请求会收到明确的失败应答而不是无限等待。
func (c *GRPCClient) StreamReportsWithGatewayAuth(
	ctx context.Context,
	endpoint string,
	config func() ReportConfig,
	handle func(context.Context, AgentReport) error,
	gatewayHandle func(context.Context, []GatewayAuthRequest) []GatewayAuthResponse,
) error {
	conn, err := c.dial(ctx, endpoint)
	if err != nil {
		return err
	}
	defer conn.Close()
	stream, err := agentpb.NewAgentReportServiceClient(conn).Report(ctx)
	if err != nil {
		return wrapAgentError(err)
	}
	streamCtx, cancelStream := context.WithCancel(ctx)
	defer cancelStream()

	var sendMu sync.Mutex
	sendResponses := func(responses []GatewayAuthResponse) error {
		if len(responses) == 0 {
			return nil
		}
		sendMu.Lock()
		defer sendMu.Unlock()
		for _, response := range responses {
			control := &agentpb.AgentReportControl{GatewayAuthResponse: gatewayAuthResponseToPB(response)}
			if err := stream.Send(control); err != nil {
				return err
			}
		}
		return nil
	}
	answerGatewayRequests := func(requests []*agentpb.AgentGatewayAuthRequest) error {
		pending := make([]GatewayAuthRequest, 0, len(requests))
		for _, item := range requests {
			if item == nil {
				continue
			}
			pending = append(pending, gatewayAuthRequestFromPB(item))
		}
		if len(pending) == 0 {
			return nil
		}
		var responses []GatewayAuthResponse
		if gatewayHandle == nil {
			responses = make([]GatewayAuthResponse, 0, len(pending))
			for _, request := range pending {
				responses = append(responses, GatewayAuthResponse{RequestID: request.RequestID, OK: false, Error: "gateway_auth_unavailable"})
			}
		} else {
			responses = gatewayHandle(ctx, pending)
		}
		byID := make(map[string]GatewayAuthResponse, len(responses))
		for _, response := range responses {
			byID[response.RequestID] = response
		}
		out := make([]GatewayAuthResponse, 0, len(pending))
		for _, request := range pending {
			response, ok := byID[request.RequestID]
			if !ok {
				response = GatewayAuthResponse{RequestID: request.RequestID, OK: false, Error: "gateway_auth_no_response"}
			}
			delete(byID, request.RequestID)
			out = append(out, response)
		}
		if err := sendResponses(out); err != nil {
			return err
		}
		return nil
	}

	errCh := make(chan error, 2)
	sendConfig := func(cfg ReportConfig) error {
		control := buildReportControl(cfg)
		sendMu.Lock()
		defer sendMu.Unlock()
		return stream.Send(control)
	}
	go func() {
		var last ReportConfig
		ticker := time.NewTicker(time.Second)
		defer ticker.Stop()
		for {
			next := config()
			if !reflect.DeepEqual(next, last) {
				if err := sendConfig(next); err != nil {
					errCh <- err
					return
				}
				last = next
			}
			select {
			case <-streamCtx.Done():
				return
			case <-ticker.C:
			}
		}
	}()
	for {
		select {
		case <-ctx.Done():
			return ctx.Err()
		case err := <-errCh:
			return wrapAgentError(err)
		default:
		}
		msg, err := stream.Recv()
		if err != nil {
			return wrapAgentError(err)
		}
		report := decodeAgentReport(msg)
		if msg.GatewayAuth != nil {
			if err := answerGatewayRequests(msg.GatewayAuth.Requests); err != nil {
				return wrapAgentError(err)
			}
		}
		if handle != nil {
			if err := handle(ctx, report); err != nil {
				return err
			}
		}
	}
}

func buildReportControl(cfg ReportConfig) *agentpb.AgentReportControl {
	probe := &agentpb.AgentProbeConfig{
		Enabled:            cfg.Probe.Enabled,
		IntervalSeconds:    int32(cfg.Probe.IntervalSeconds),
		PingCount:          int32(cfg.Probe.PingCount),
		PingTimeoutSeconds: int32(cfg.Probe.PingTimeoutSeconds),
	}
	for _, target := range cfg.Probe.Targets {
		probe.Targets = append(probe.Targets, &agentpb.AgentProbeTarget{ServerId: target.ServerID, Address: target.Address, Name: target.Name})
	}
	var proxySecurity *agentpb.AgentProxySecurityConfig
	if cfg.ProxySecurity != nil {
		proxySecurity = &agentpb.AgentProxySecurityConfig{
			Enabled:        cfg.ProxySecurity.Enabled,
			ContainerName:  cfg.ProxySecurity.ContainerName,
			IgnoredIps:     append([]string(nil), cfg.ProxySecurity.IgnoredIPs...),
			SkipPrivateIps: cfg.ProxySecurity.SkipPrivateIPs,
		}
		for _, rule := range cfg.ProxySecurity.Rules {
			proxySecurity.Rules = append(proxySecurity.Rules, &agentpb.AgentProxySecurityRuleConfig{
				Category:           rule.Category,
				Mode:               rule.Mode,
				Threshold:          int32(rule.Threshold),
				WindowSeconds:      int32(rule.WindowSeconds),
				BanDurationSeconds: int32(rule.BanDurationSeconds),
			})
		}
	}
	return &agentpb.AgentReportControl{
		ServerId: cfg.ServerID,
		Config: &agentpb.AgentReportConfig{
			MetricsIntervalSeconds:    int32(cfg.MetricsIntervalSeconds),
			ContainersIntervalSeconds: int32(cfg.ContainersIntervalSeconds),
		},
		Probe:                probe,
		SshSessionsSinceUnix: cfg.SshSessionsSince,
		ProxySecurity:        proxySecurity,
		GatewayAuth:          gatewayAuthConfigToPB(cfg.GatewayAuth, time.Now().Unix()),
	}
}

func decodeAgentReport(msg *agentpb.AgentReport) AgentReport {
	report := AgentReport{Reason: msg.Reason}
	if msg.SampleAt != nil {
		report.SampleAt = msg.SampleAt.AsTime().UTC().Truncate(time.Second)
	}
	if msg.Metrics != nil {
		snap := agentrpc.GoSnapshot(msg.Metrics)
		report.Metrics = &snap
	}
	if msg.Containers != nil {
		report.HasContainers = true
		report.Containers = make([]agentcontract.DockerContainer, 0, len(msg.Containers.Items))
		for _, item := range msg.Containers.Items {
			report.Containers = append(report.Containers, agentrpc.GoDockerContainer(item))
		}
	}
	if msg.PackageUpdates != nil {
		report.PackageUpdates = agentrpc.GoPackageUpdates(msg.PackageUpdates.Items)
	}
	if msg.Images != nil {
		report.Images = make([]agentcontract.DockerImage, 0, len(msg.Images.Items))
		for _, item := range msg.Images.Items {
			report.Images = append(report.Images, agentrpc.GoDockerImage(item))
		}
	}
	report.Replayed = msg.Replayed
	if msg.Metrics != nil && msg.Metrics.DiskUsageSampled != nil {
		sampled := msg.Metrics.DiskUsageSampled.Value
		report.MetricsDiskUsageSampled = &sampled
	}
	if msg.Probes != nil {
		report.HasProbes = true
		report.Probes = make([]ProbeResult, 0, len(msg.Probes.Items))
		for _, item := range msg.Probes.Items {
			if item == nil {
				continue
			}
			report.Probes = append(report.Probes, ProbeResult{
				TargetServerID:    item.TargetServerId,
				TargetAddress:     item.TargetAddress,
				LatencyMS:         item.LatencyMs,
				PacketLossPercent: item.PacketLossPercent,
				Sent:              int(item.Sent),
				Received:          int(item.Received),
				Error:             item.Error,
			})
		}
	}
	if msg.ProxySecurity != nil {
		report.HasProxySecurity = true
		report.ProxySecurityEvents = make([]ProxySecurityEvent, 0, len(msg.ProxySecurity.Events))
		for _, item := range msg.ProxySecurity.Events {
			if item == nil {
				continue
			}
			report.ProxySecurityEvents = append(report.ProxySecurityEvents, ProxySecurityEvent{
				ClientIP:         item.ClientIp,
				Category:         item.Category,
				Domain:           item.Domain,
				SamplePath:       item.SamplePath,
				LastStatus:       int(item.LastStatus),
				HitCount:         item.HitCount,
				FirstSeenUnix:    item.FirstSeenUnix,
				LastSeenUnix:     item.LastSeenUnix,
				ThresholdReached: item.ThresholdReached,
			})
		}
	}
	if msg.SshSessions != nil {
		snapshot := agentrpc.GoSSHSnapshot(msg.SshSessions)
		report.SSHSessions = &snapshot
	}
	if msg.SshSessionHistory != nil {
		history := agentrpc.GoSSHHistory(msg.SshSessionHistory)
		report.SSHHistory = &history
	}
	if msg.SshFailedAttempts != nil {
		failures := agentrpc.GoSSHFailures(msg.SshFailedAttempts)
		report.SSHFailures = &failures
	}
	if msg.GatewayAuth != nil {
		report.HasGatewayAuth = true
		decoded := &GatewayAuthReport{}
		for _, item := range msg.GatewayAuth.Requests {
			if item == nil {
				continue
			}
			decoded.Requests = append(decoded.Requests, gatewayAuthRequestFromPB(item))
		}
		if msg.GatewayAuth.Ack != nil {
			ack := &GatewayAuthAck{PolicyHash: msg.GatewayAuth.Ack.PolicyHash, Error: msg.GatewayAuth.Ack.Error}
			for _, applied := range msg.GatewayAuth.Ack.Applied {
				if applied == nil {
					continue
				}
				ack.Applied = append(ack.Applied, GatewayAuthAppliedVersion{Domain: applied.Domain, AuthVer: int(applied.AuthVer)})
			}
			decoded.Ack = ack
		}
		report.GatewayAuth = decoded
	}
	return report
}

func callRPC[T any](c *GRPCClient, ctx context.Context, endpoint string, timeout time.Duration, fn func(context.Context, agentpb.AgentServiceClient) (T, error)) (T, error) {
	var zero T
	callCtx := ctx
	cancel := func() {}
	if timeout > 0 {
		callCtx, cancel = context.WithTimeout(ctx, timeout)
	}
	defer cancel()
	conn, err := c.dial(callCtx, endpoint)
	if err != nil {
		return zero, err
	}
	defer conn.Close()
	out, err := fn(callCtx, agentpb.NewAgentServiceClient(conn))
	if err != nil {
		return zero, wrapAgentError(err)
	}
	return out, nil
}

// maxGRPCMessageBytes 允许存储归档等大消息（默认 gRPC 上限为 4MB）。
const maxGRPCMessageBytes = 64 << 20

func (c *GRPCClient) dial(ctx context.Context, endpoint string) (*grpc.ClientConn, error) {
	target, err := grpcTarget(endpoint)
	if err != nil {
		return nil, err
	}
	c.mu.RLock()
	tlsAssets := c.tlsAssets
	dialFunc := c.dialFunc
	c.mu.RUnlock()
	if dialFunc == nil {
		dialFunc = defaultGRPCDial
	}
	opts := []grpc.DialOption{
		// grpc.NewClient dials lazily on the first RPC; an explicit context
		// dialer makes connection establishment honor the call's deadline.
		grpc.WithContextDialer(func(dialCtx context.Context, addr string) (net.Conn, error) {
			return dialFunc(dialCtx, "tcp", addr)
		}),
		grpc.WithDefaultCallOptions(
			grpc.MaxCallRecvMsgSize(maxGRPCMessageBytes),
			grpc.MaxCallSendMsgSize(maxGRPCMessageBytes),
		),
	}
	if tlsAssets == nil {
		opts = append(opts, grpc.WithTransportCredentials(insecure.NewCredentials()))
	} else {
		tlsConfig, err := tlsAssets.ClientTLSConfig()
		if err != nil {
			return nil, err
		}
		opts = append(opts, grpc.WithTransportCredentials(credentials.NewTLS(tlsConfig)))
	}
	conn, err := grpc.NewClient(target, opts...)
	if err != nil {
		return nil, err
	}
	return conn, nil
}

func defaultGRPCDial(ctx context.Context, network, address string) (net.Conn, error) {
	var d net.Dialer
	return d.DialContext(ctx, network, address)
}

func grpcTarget(endpoint string) (string, error) {
	value := strings.TrimSpace(endpoint)
	if value == "" {
		return "", fmt.Errorf("agent endpoint is empty")
	}
	if strings.Contains(value, "://") {
		parsed, err := url.Parse(value)
		if err != nil {
			return "", err
		}
		value = parsed.Host
	}
	if value == "" {
		return "", fmt.Errorf("agent endpoint is empty")
	}
	if _, _, err := net.SplitHostPort(value); err != nil {
		return "", err
	}
	return value, nil
}

func wrapAgentError(err error) error {
	if err == nil {
		return nil
	}
	st, ok := status.FromError(err)
	message := err.Error()
	if ok && st.Message() != "" {
		message = st.Message()
	}
	if !ok {
		return panelerr.BadGateway("agent_request_failed", fmt.Sprintf("Agent request failed: %s", message))
	}
	// Preserve the gRPC code semantics so clearly invalid or denied requests
	// surface as client-side errors instead of always becoming a 502.
	switch st.Code() {
	case codes.InvalidArgument, codes.FailedPrecondition:
		return panelerr.Validation("agent_request_invalid", fmt.Sprintf("Agent request invalid: %s", message))
	case codes.NotFound:
		return panelerr.NotFound("agent resource")
	case codes.PermissionDenied:
		return panelerr.Forbidden("agent_request_forbidden", fmt.Sprintf("Agent request forbidden: %s", message))
	case codes.DeadlineExceeded:
		return panelerr.Timeout(message)
	default:
		return panelerr.BadGateway("agent_request_failed", fmt.Sprintf("Agent request failed: %s", message))
	}
}
