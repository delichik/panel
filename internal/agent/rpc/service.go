package rpc

import (
	"context"
	"errors"
	"os"
	executionevents "panel/internal/agent/executionevents"
	"path/filepath"
	"sync"
	"time"

	agentcontract "panel/internal/agent/contract"
	agentdocker "panel/internal/agent/docker"
	agentfirewall "panel/internal/agent/firewall"
	agentgatewayauth "panel/internal/agent/gatewayauth"
	"panel/internal/agent/nfsvol"
	agentpb "panel/internal/agent/pb"
	agentstorage "panel/internal/agent/storage"
	agentsystem "panel/internal/agent/system"
	appruntime "panel/internal/modules/applications/runtime"
	"panel/internal/platform/linux/remoteops"

	"google.golang.org/grpc"
	"google.golang.org/grpc/codes"
	"google.golang.org/grpc/status"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type Handler struct {
	agentpb.UnimplementedAgentServiceServer
	agentpb.UnimplementedAgentReportServiceServer
	collector        agentsystem.LocalCollector
	runtime          *agentdocker.LocalRuntime
	runtimeReconcile func(context.Context, agentcontract.RuntimeReconcileRequest) (agentcontract.RuntimeReconcileResponse, error)
	firewall         runtimeFirewall
	reports          *reportHub
	gatewayAuth      *agentgatewayauth.Service
	upgrades         packageUpgradeTracker
	eventOnce        sync.Once
	eventStore       *executionevents.Store
	eventErr         error
	eventDir         string
	// dockerWriteMu serializes Docker-mutating RPCs on this agent so concurrent
	// Panel workers (UI queue + reconcile) cannot interleave engine mutations.
	dockerWriteMu sync.Mutex
}

func (h *Handler) withDockerWrite(fn func() error) error {
	h.dockerWriteMu.Lock()
	defer h.dockerWriteMu.Unlock()
	return fn()
}

type runtimeFirewall interface {
	EnsureApplicationRules(context.Context, string, int, int, []agentfirewall.Rule) ([]agentfirewall.Rule, error)
	CleanupApplicationRules(context.Context, string, int, int, []agentfirewall.Rule) error
}

type HandlerConfig struct {
	ExecutionEventsDir string
	DockerHost         string
	GatewayAuth        *agentgatewayauth.Service
}

func NewHandler(cfg ...HandlerConfig) *Handler {
	dockerHost := agentcontract.DefaultDockerHost
	if len(cfg) > 0 && cfg[0].DockerHost != "" {
		dockerHost = cfg[0].DockerHost
	}
	runtime, _ := agentdocker.NewLocalRuntime(dockerHost)
	collector := agentsystem.LocalCollector{}
	eventDir := "/opt/panel/agent/execution-events"
	if len(cfg) > 0 && cfg[0].ExecutionEventsDir != "" {
		eventDir = cfg[0].ExecutionEventsDir
	}
	gatewayAuth := agentgatewayauth.NewService()
	if len(cfg) > 0 && cfg[0].GatewayAuth != nil {
		gatewayAuth = cfg[0].GatewayAuth
	}
	return &Handler{collector: collector, runtime: runtime, runtimeReconcile: runtime.Reconcile, firewall: agentfirewall.New(), reports: newReportHub(collector, runtime), gatewayAuth: gatewayAuth, eventDir: eventDir}
}

// GatewayAuthService exposes the gateway auth state machine used by the report
// stream so bootstrap can serve it on the local Unix socket.
func (h *Handler) GatewayAuthService() *agentgatewayauth.Service {
	return h.gatewayAuth
}

func RegisterAgentService(server *grpc.Server, handler *Handler) {
	agentpb.RegisterAgentServiceServer(server, handler)
}

func RegisterAgentReportService(server *grpc.Server, handler *Handler) {
	agentpb.RegisterAgentReportServiceServer(server, handler)
}

func remoteError(err error) error {
	if err == nil {
		return nil
	}
	return status.Error(codes.Internal, err.Error())
}

func (h *Handler) requireRuntime() error {
	if h.runtime == nil {
		return status.Error(codes.FailedPrecondition, "runtime is not configured")
	}
	return nil
}

func (h *Handler) Health(ctx context.Context, _ *agentpb.Empty) (*agentpb.HealthResponse, error) {
	docker := agentcontract.DockerHealth{Host: agentcontract.DefaultDockerHost, Status: agentcontract.StatusUnavailable, Error: "runtime is not configured"}
	if h.runtime != nil {
		docker = h.runtime.DockerHealth(ctx)
	}
	capabilities := append(append([]string(nil), agentcontract.RequiredCapabilities...), agentcontract.CapabilityPrepareRestart, agentcontract.CapabilityStorageShare, agentcontract.CapabilityNetworkProbe, agentcontract.CapabilitySshSessions, agentcontract.CapabilityPackageUpgradeSecurity, agentcontract.CapabilityProxySecurity, agentcontract.CapabilityGatewayAuth)
	return pbHealth(agentcontract.HealthResponse{Status: "ok", Time: time.Now().UTC().Format(time.RFC3339Nano), Version: agentcontract.Version, Capabilities: capabilities, ContractHash: agentcontract.CurrentHash(), Docker: docker}), nil
}

func (h *Handler) OSRelease(ctx context.Context, _ *agentpb.Empty) (*agentpb.OSReleaseResponse, error) {
	info, err := h.collector.OSRelease(ctx)
	return pbOSRelease(info), remoteError(err)
}

func (h *Handler) SystemTraits(ctx context.Context, _ *agentpb.Empty) (*agentpb.SystemTraitsResponse, error) {
	traits, err := h.collector.SystemTraits(ctx)
	return &agentpb.SystemTraitsResponse{Traits: cloneMap(traits)}, remoteError(err)
}

func (h *Handler) MetricsSnapshot(ctx context.Context, req *agentpb.MetricsSnapshotRequest) (*agentpb.MetricsSnapshotResponse, error) {
	snap, err := h.collector.MetricsSnapshot(ctx, req.ServerId)
	return pbSnapshot(snap), remoteError(err)
}

func (h *Handler) PackageUpdates(ctx context.Context, _ *agentpb.Empty) (*agentpb.PackageUpdatesResponse, error) {
	items, err := h.collector.PackageUpdates(ctx)
	return &agentpb.PackageUpdatesResponse{Items: pbPackageUpdates(items)}, remoteError(err)
}

func (h *Handler) UpgradePackages(ctx context.Context, req *agentpb.PackageUpgradeRequest) (*agentpb.CommandResponse, error) {
	h.upgrades.begin()
	defer h.upgrades.end()
	// Hold the Docker write lock for the whole apt window so upgrading
	// docker-ce/containerd cannot interleave with RuntimeReconcile mutations
	// (PKG-API-007 / agent-local dockerWriteMu).
	var output string
	err := h.withDockerWrite(func() error {
		var upgradeErr error
		output, upgradeErr = h.collector.UpgradePackages(ctx, agentcontract.PackageUpgradeRequest{
			Names:        append([]string(nil), req.Names...),
			All:          req.All,
			SecurityOnly: req.SecurityOnly,
		})
		return upgradeErr
	})
	return &agentpb.CommandResponse{Output: output}, remoteError(err)
}

func (h *Handler) UFWStatus(ctx context.Context, _ *agentpb.Empty) (*agentpb.UFWStatusResponse, error) {
	status, err := h.collector.UFWStatus(ctx)
	return pbUFWStatus(status), remoteError(err)
}

func (h *Handler) UFWInstall(ctx context.Context, req *agentpb.UFWInstallRequest) (*agentpb.UFWStatusResponse, error) {
	rules := make([]remoteops.UFWRule, 0, len(req.Rules))
	for _, rule := range req.Rules {
		rules = append(rules, goUFWRule(rule))
	}
	status, err := h.collector.InstallUFW(ctx, agentcontract.UFWInstallRequest{Rules: rules})
	return pbUFWStatus(status), remoteError(err)
}

func (h *Handler) UFWEnable(ctx context.Context, req *agentpb.UFWEnableRequest) (*agentpb.UFWStatusResponse, error) {
	status, err := h.collector.EnableUFW(ctx, agentcontract.UFWEnableRequest{SSHPort: int(req.SshPort), AgentPort: int(req.AgentPort)})
	return pbUFWStatus(status), remoteError(err)
}

func (h *Handler) UFWAllow(ctx context.Context, req *agentpb.UFWAllowRequest) (*agentpb.UFWStatusResponse, error) {
	status, err := h.collector.AllowUFW(ctx, GoUFWAllowRequest(req))
	return pbUFWStatus(status), remoteError(err)
}

func (h *Handler) UFWDelete(ctx context.Context, req *agentpb.UFWDeleteRequest) (*agentpb.UFWStatusResponse, error) {
	status, err := h.collector.DeleteUFW(ctx, GoUFWDeleteRequest(req))
	return pbUFWStatus(status), remoteError(err)
}

func (h *Handler) UFWConfirmPending(_ context.Context, _ *agentpb.Empty) (*agentpb.OKResponse, error) {
	agentfirewall.ConfirmPending()
	return &agentpb.OKResponse{Ok: true}, nil
}

func (h *Handler) RestartSystem(ctx context.Context, _ *agentpb.Empty) (*agentpb.OKResponse, error) {
	err := h.collector.RestartSystem(ctx)
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) DockerContainers(ctx context.Context, _ *agentpb.Empty) (*agentpb.DockerContainersResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	items, err := h.runtime.Containers(ctx)
	out := make([]*agentpb.DockerContainer, 0, len(items))
	for _, item := range items {
		out = append(out, pbDockerContainer(item))
	}
	return &agentpb.DockerContainersResponse{Items: out}, remoteError(err)
}

func (h *Handler) DockerContainerLogs(ctx context.Context, req *agentpb.DockerContainerLogsRequest) (*agentpb.DockerContainerLogsResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	logs, err := h.runtime.ContainerLogs(ctx, req.Id, int(req.Tail))
	return &agentpb.DockerContainerLogsResponse{ContainerId: req.Id, Logs: logs}, remoteError(err)
}

func (h *Handler) DockerContainerAction(ctx context.Context, req *agentpb.DockerContainerActionRequest) (*agentpb.OKResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	switch req.Action {
	case "start", "stop", "restart":
		err = h.withDockerWrite(func() error {
			switch req.Action {
			case "start":
				return h.runtime.ContainerStart(ctx, req.Id)
			case "stop":
				return h.runtime.ContainerStop(ctx, req.Id)
			default:
				return h.runtime.ContainerRestart(ctx, req.Id)
			}
		})
	default:
		return nil, status.Error(codes.InvalidArgument, "unsupported container action")
	}
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) DockerContainerDelete(ctx context.Context, req *agentpb.DockerContainerDeleteRequest) (*agentpb.OKResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	_ = h.withDockerWrite(func() error {
		err = h.runtime.ContainerDelete(ctx, req.Id)
		return err
	})
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) DockerImages(ctx context.Context, _ *agentpb.Empty) (*agentpb.DockerImagesResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	items, err := h.runtime.Images(ctx)
	out := make([]*agentpb.DockerImage, 0, len(items))
	for _, item := range items {
		out = append(out, pbDockerImage(item))
	}
	return &agentpb.DockerImagesResponse{Items: out}, remoteError(err)
}

func (h *Handler) DockerImagePull(ctx context.Context, req *agentpb.DockerImagePullRequest) (*agentpb.OKResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	_ = h.withDockerWrite(func() error {
		err = h.runtime.PullImageWithOptions(ctx, req.Reference, GoImagePullOptions(req.Options))
		return err
	})
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) DockerImageDelete(ctx context.Context, req *agentpb.DockerImageDeleteRequest) (*agentpb.OKResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	_ = h.withDockerWrite(func() error {
		err = h.runtime.DeleteImage(ctx, req.Id)
		return err
	})
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) DockerNetworks(ctx context.Context, _ *agentpb.Empty) (*agentpb.DockerNetworksResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	items, err := h.runtime.Networks(ctx)
	out := make([]*agentpb.DockerNetwork, 0, len(items))
	for _, item := range items {
		out = append(out, pbDockerNetwork(item))
	}
	return &agentpb.DockerNetworksResponse{Items: out}, remoteError(err)
}

func (h *Handler) DockerVolumes(ctx context.Context, _ *agentpb.Empty) (*agentpb.DockerVolumesResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	items, err := h.runtime.Volumes(ctx)
	out := make([]*agentpb.DockerVolume, 0, len(items))
	for _, item := range items {
		out = append(out, pbDockerVolume(item))
	}
	return &agentpb.DockerVolumesResponse{Items: out}, remoteError(err)
}

func (h *Handler) DockerVolumeDelete(ctx context.Context, req *agentpb.DockerVolumeDeleteRequest) (*agentpb.OKResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	_ = h.withDockerWrite(func() error {
		err = h.runtime.DeleteVolume(ctx, req.Name)
		return err
	})
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) RuntimeWriteFiles(ctx context.Context, req *agentpb.RuntimeWriteFilesRequest) (*agentpb.OKResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	_ = h.withDockerWrite(func() error {
		err = h.runtime.WriteManagedFiles(ctx, goSpec(req.Spec))
		return err
	})
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) RuntimeReconcile(ctx context.Context, req *agentpb.RuntimeReconcileRequest) (*agentpb.RuntimeReconcileResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	store, err := h.executionEvents()
	if err != nil {
		return nil, status.Error(codes.FailedPrecondition, "durable execution event store is unavailable: "+err.Error())
	}
	input := GoRuntimeReconcileRequest(req)
	session, previous, err := store.Begin(ctx, input)
	if err != nil {
		return nil, status.Error(codes.FailedPrecondition, err.Error())
	}
	if previous != nil {
		if previous.State != "finished" || previous.Result == nil {
			return nil, status.Error(codes.FailedPrecondition, "execution is "+previous.State+"; query its result instead of repeating the mutation")
		}
		return PBRuntimeReconcileResponse(*previous.Result), nil
	}
	defer session.Abandon()
	// Detach mutate work from the RPC lifetime. Panel may drop the unary call
	// (dispatch window / remote timeout) while ensure_image or verify_running is
	// still running; the durable spool + GetExecutionResult recover the outcome.
	runCtx := agentcontract.WithExecutionEventSink(context.WithoutCancel(ctx), session)
	var result agentcontract.RuntimeReconcileResponse
	var runErr error
	_ = h.withDockerWrite(func() error {
		result, runErr = h.reconcileRuntimeAndFirewall(runCtx, input)
		return runErr
	})
	result.ErrorMessage = session.Redact(result.ErrorMessage)
	result.ErrorDetail = session.Redact(result.ErrorDetail)
	// Probe output may quote image config or command output that carries a
	// credential echoed by the image itself; it leaves the agent only redacted.
	result.PreflightOutput = session.Redact(result.PreflightOutput)
	result.ImageVersion = session.Redact(result.ImageVersion)
	for i := range result.Steps {
		result.Steps[i].Detail = session.Redact(result.Steps[i].Detail)
	}
	// Persist even if the initiating RPC disconnected. A durable result can then
	// be recovered through GetExecutionResult by the next Panel process.
	if runErr != nil && result.ErrorCode == "" {
		result.ErrorCode = "runtime_error"
		result.ErrorMessage = session.Redact(runErr.Error())
	}
	if err = session.Finish(context.WithoutCancel(ctx), result, runErr); err != nil {
		return nil, status.Error(codes.Unavailable, "execution result persistence failed: "+err.Error())
	}
	// Reconcile failures have structured results. Returning an RPC error would
	// discard them in gRPC, so business failures remain in this response.
	if runErr != nil && result.ErrorCode == "" {
		result.ErrorCode = "runtime_error"
		result.ErrorMessage = session.Redact(runErr.Error())
	}
	persisted, persistErr := store.Result(context.WithoutCancel(ctx), input.ExecutionID)
	if persistErr != nil {
		return nil, remoteError(persistErr)
	}
	if persisted.State == "unknown" {
		return nil, status.Error(codes.Unavailable, "execution outcome is unknown; query the durable execution result before another mutation")
	}
	return PBRuntimeReconcileResponse(result), nil
}

func (h *Handler) reconcileRuntimeAndFirewall(ctx context.Context, input agentcontract.RuntimeReconcileRequest) (agentcontract.RuntimeReconcileResponse, error) {
	manager := h.firewall
	if manager == nil {
		manager = agentfirewall.New()
	}
	reconcile := h.runtimeReconcile
	if reconcile == nil && h.runtime != nil {
		reconcile = h.runtime.Reconcile
	}
	if reconcile == nil {
		return firewallReconcileFailure("runtime", errors.New("runtime is not configured"))
	}
	desired := applicationFirewallRules(input.Spec)
	ensured := false
	var previousOwned []agentfirewall.Rule
	if input.Action == "apply" {
		var err error
		previousOwned, err = manager.EnsureApplicationRules(ctx, input.ApplicationID, input.SSHPort, input.AgentPort, desired)
		if err != nil {
			return firewallReconcileFailure("ensure_firewall", err)
		}
		ensured = true
	}

	result, runErr := reconcile(ctx, input)
	if runErr != nil || result.ErrorCode != "" {
		if ensured {
			// Roll back only newly added ports while preserving rules that were
			// already owned by this application before the failed update.
			if cleanErr := manager.CleanupApplicationRules(ctx, input.ApplicationID, input.SSHPort, input.AgentPort, previousOwned); cleanErr != nil && result.ErrorCode == "" {
				return mergeFirewallFailure(result, "cleanup_firewall", cleanErr)
			}
		}
		return result, runErr
	}
	switch input.Action {
	case "apply":
		if err := manager.CleanupApplicationRules(ctx, input.ApplicationID, input.SSHPort, input.AgentPort, desired); err != nil {
			return mergeFirewallFailure(result, "cleanup_firewall", err)
		}
	case "stop", "purge":
		if err := manager.CleanupApplicationRules(ctx, input.ApplicationID, input.SSHPort, input.AgentPort, nil); err != nil {
			return mergeFirewallFailure(result, "cleanup_firewall", err)
		}
	}
	return result, nil
}

func applicationFirewallRules(spec appruntime.Spec) []agentfirewall.Rule {
	rules := make([]agentfirewall.Rule, 0, len(spec.Ports))
	for _, port := range spec.Ports {
		if !port.OpenFirewall || port.HostPort <= 0 {
			continue
		}
		rules = append(rules, agentfirewall.Rule{Port: port.HostPort, Protocol: port.Protocol})
	}
	return rules
}

func firewallReconcileFailure(step string, err error) (agentcontract.RuntimeReconcileResponse, error) {
	now := time.Now().UTC()
	return agentcontract.RuntimeReconcileResponse{
		ObservedAt: now, ErrorCode: "firewall_reconcile_failed", ErrorClass: "firewall", ErrorMessage: err.Error(), Retryable: true,
		Steps: []agentcontract.RuntimeReconcileStep{{Name: step, Status: "failed", Detail: err.Error(), StartedAt: &now, FinishedAt: &now}},
	}, err
}

func mergeFirewallFailure(result agentcontract.RuntimeReconcileResponse, step string, err error) (agentcontract.RuntimeReconcileResponse, error) {
	now := time.Now().UTC()
	result.ErrorCode = "firewall_reconcile_failed"
	result.ErrorClass = "firewall"
	result.ErrorMessage = err.Error()
	result.Retryable = true
	result.Steps = append(result.Steps, agentcontract.RuntimeReconcileStep{Name: step, Status: "failed", Detail: err.Error(), StartedAt: &now, FinishedAt: &now})
	return result, err
}

func (h *Handler) RuntimeReload(ctx context.Context, req *agentpb.RuntimeReloadRequest) (*agentpb.RuntimeReloadResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var result agentcontract.RuntimeReloadResponse
	var err error
	_ = h.withDockerWrite(func() error {
		result, err = h.runtime.Reload(ctx, agentcontract.RuntimeReloadRequest{
			Spec:            goSpec(req.Spec),
			ContainerName:   req.ContainerName,
			ValidateCommand: append([]string(nil), req.ValidateCommand...),
			ReloadCommand:   append([]string(nil), req.ReloadCommand...),
		})
		return err
	})
	return &agentpb.RuntimeReloadResponse{
		Reloaded: result.Reloaded,
		Phase:    result.Phase,
		ExitCode: int32(result.ExitCode),
		Output:   result.Output,
		Error:    result.Error,
	}, remoteError(err)
}

func (h *Handler) RuntimeCreateContainer(ctx context.Context, req *agentpb.RuntimeCreateContainerRequest) (*agentpb.RuntimeCreateContainerResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var id string
	var err error
	_ = h.withDockerWrite(func() error {
		id, err = h.runtime.CreateContainer(ctx, goSpec(req.Spec))
		return err
	})
	return &agentpb.RuntimeCreateContainerResponse{ContainerId: id}, remoteError(err)
}

func (h *Handler) RuntimeStop(ctx context.Context, req *agentpb.RuntimeStopRequest) (*agentpb.RuntimeInstanceResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var result agentcontract.RuntimeInstanceResponse
	var err error
	_ = h.withDockerWrite(func() error {
		result, err = h.runtime.Stop(ctx, agentcontract.RuntimeStopRequest{ApplicationID: req.ApplicationId, InstanceID: req.InstanceId, ContainerName: req.ContainerName, Purge: req.Purge, RemoveApplicationData: req.RemoveApplicationData})
		return err
	})
	return pbRuntimeInstance(result), remoteError(err)
}

func (h *Handler) RuntimeRestart(ctx context.Context, req *agentpb.RuntimeRestartRequest) (*agentpb.RuntimeInstanceResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var result agentcontract.RuntimeInstanceResponse
	var err error
	_ = h.withDockerWrite(func() error {
		result, err = h.runtime.Restart(ctx, agentcontract.RuntimeRestartRequest{InstanceID: req.InstanceId, ContainerName: req.ContainerName})
		return err
	})
	return pbRuntimeInstance(result), remoteError(err)
}

func (h *Handler) RuntimeStatus(ctx context.Context, req *agentpb.RuntimeStatusRequest) (*agentpb.RuntimeStatusResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	status, imageVersion, err := h.runtime.StatusWithVersion(ctx, req.InstanceId, req.ContainerName, "", append([]string(nil), req.VersionCommand...))
	return pbRuntimeStatus(agentcontract.RuntimeStatusResponse{InstanceStatus: status, ImageVersion: imageVersion}), remoteError(err)
}

func (h *Handler) RuntimeLogs(ctx context.Context, req *agentpb.RuntimeLogsRequest) (*agentpb.RuntimeLogsResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	logs, err := h.runtime.Logs(ctx, req.InstanceId, req.ContainerName, int(req.Tail))
	return &agentpb.RuntimeLogsResponse{InstanceId: req.InstanceId, Logs: logs}, remoteError(err)
}

const streamChunkSize = 256 << 10

type streamChunkWriter struct {
	send func([]byte) error
}

func (w *streamChunkWriter) Write(p []byte) (int, error) {
	total := 0
	for len(p) > 0 {
		n := len(p)
		if n > streamChunkSize {
			n = streamChunkSize
		}
		chunk := make([]byte, n)
		copy(chunk, p[:n])
		if err := w.send(chunk); err != nil {
			return total, err
		}
		total += n
		p = p[n:]
	}
	return total, nil
}

func containerFSError(err error) error {
	if err == nil {
		return nil
	}
	switch {
	case errors.Is(err, agentdocker.ErrContainerNotRunning):
		return status.Error(codes.FailedPrecondition, err.Error())
	case errors.Is(err, agentdocker.ErrContainerPathNotDir), errors.Is(err, agentdocker.ErrContainerNotRegular):
		return status.Error(codes.InvalidArgument, err.Error())
	case errors.Is(err, os.ErrNotExist):
		return status.Error(codes.NotFound, err.Error())
	default:
		return remoteError(err)
	}
}

func (h *Handler) RuntimePersistentArchive(ctx context.Context, req *agentpb.RuntimePersistentArchiveRequest) (*agentpb.RuntimePersistentArchiveResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	content, err := h.runtime.PersistentArchive(ctx, req.ApplicationId)
	return &agentpb.RuntimePersistentArchiveResponse{ApplicationId: req.ApplicationId, Filename: req.ApplicationId + "-persistent.zip", Content: content}, remoteError(err)
}

func (h *Handler) RuntimePersistentArchiveStream(req *agentpb.RuntimePersistentArchiveRequest, stream agentpb.AgentService_RuntimePersistentArchiveStreamServer) error {
	if err := h.requireRuntime(); err != nil {
		return err
	}
	filename := req.ApplicationId + "-persistent.zip"
	sentAny := false
	writer := &streamChunkWriter{
		send: func(chunk []byte) error {
			msg := &agentpb.RuntimePersistentArchiveChunk{Chunk: chunk}
			if !sentAny {
				msg.ApplicationId = req.ApplicationId
				msg.Filename = filename
				sentAny = true
			}
			return stream.Send(msg)
		},
	}
	if err := h.runtime.PersistentArchiveToWriter(stream.Context(), req.ApplicationId, writer); err != nil {
		return remoteError(err)
	}
	if !sentAny {
		if err := stream.Send(&agentpb.RuntimePersistentArchiveChunk{
			ApplicationId: req.ApplicationId,
			Filename:      filename,
		}); err != nil {
			return err
		}
	}
	return nil
}

func (h *Handler) RuntimePersistentRestore(ctx context.Context, req *agentpb.RuntimePersistentRestoreRequest) (*agentpb.RuntimePersistentRestoreResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	var err error
	_ = h.withDockerWrite(func() error {
		err = h.runtime.RestorePersistentArchive(ctx, req.ApplicationId, req.Content)
		return err
	})
	return &agentpb.RuntimePersistentRestoreResponse{ApplicationId: req.ApplicationId, Restored: err == nil}, remoteError(err)
}

func (h *Handler) RuntimeContainerListDir(ctx context.Context, req *agentpb.RuntimeContainerListDirRequest) (*agentpb.RuntimeContainerListDirResponse, error) {
	if err := h.requireRuntime(); err != nil {
		return nil, err
	}
	res, err := h.runtime.ContainerListDir(ctx, req.InstanceId, req.ContainerName, req.Path)
	if err != nil {
		return nil, containerFSError(err)
	}
	entries := make([]*agentpb.RuntimeContainerFileEntry, 0, len(res.Entries))
	for _, entry := range res.Entries {
		pbEntry := &agentpb.RuntimeContainerFileEntry{
			Name:       entry.Name,
			Path:       entry.Path,
			Type:       entry.Type,
			Size:       entry.Size,
			Mode:       entry.Mode,
			LinkTarget: entry.LinkTarget,
		}
		if !entry.ModTime.IsZero() {
			pbEntry.ModTime = timestamppb.New(entry.ModTime)
		}
		entries = append(entries, pbEntry)
	}
	return &agentpb.RuntimeContainerListDirResponse{
		InstanceId:    res.InstanceID,
		ContainerName: res.ContainerName,
		Path:          res.Path,
		Entries:       entries,
		Truncated:     res.Truncated,
	}, nil
}

func (h *Handler) RuntimeContainerReadFileStream(req *agentpb.RuntimeContainerReadFileRequest, stream agentpb.AgentService_RuntimeContainerReadFileStreamServer) error {
	if err := h.requireRuntime(); err != nil {
		return err
	}
	var meta agentcontract.RuntimeContainerFileMeta
	hasMeta := false
	sentAny := false
	buildFirstHeader := func(chunk []byte) *agentpb.RuntimeContainerReadFileChunk {
		msg := &agentpb.RuntimeContainerReadFileChunk{
			Path:      meta.Path,
			Name:      meta.Name,
			Size:      meta.Size,
			Mode:      meta.Mode,
			Truncated: meta.Truncated,
			Chunk:     chunk,
		}
		if !meta.ModTime.IsZero() {
			msg.ModTime = timestamppb.New(meta.ModTime)
		}
		return msg
	}
	writer := &streamChunkWriter{
		send: func(chunk []byte) error {
			if !sentAny {
				sentAny = true
				return stream.Send(buildFirstHeader(chunk))
			}
			return stream.Send(&agentpb.RuntimeContainerReadFileChunk{Chunk: chunk})
		},
	}
	err := h.runtime.ContainerReadFile(
		stream.Context(),
		req.InstanceId,
		req.ContainerName,
		req.Path,
		req.MaxBytes,
		func(m agentcontract.RuntimeContainerFileMeta) error {
			meta = m
			hasMeta = true
			return nil
		},
		writer,
	)
	if err != nil {
		return containerFSError(err)
	}
	if hasMeta && !sentAny {
		if err := stream.Send(buildFirstHeader(nil)); err != nil {
			return err
		}
	}
	return nil
}

func (h *Handler) StorageConfigureExport(ctx context.Context, req *agentpb.StorageConfigureExportRequest) (*agentpb.OKResponse, error) {
	err := agentstorage.ConfigureExport(ctx, req.Root, req.AllowedHosts, req.Enabled)
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) StorageArchiveDirectory(ctx context.Context, req *agentpb.StorageArchiveDirectoryRequest) (*agentpb.StorageArchiveDirectoryResponse, error) {
	content, err := agentstorage.ArchiveDirectory(ctx, req.Path)
	if err != nil {
		return nil, remoteError(err)
	}
	filename := "storage"
	if base := filepath.Base(req.Path); base != "" && base != "." && base != "/" {
		filename = base
	}
	return &agentpb.StorageArchiveDirectoryResponse{Filename: filename + ".tgz", Content: content}, nil
}

func (h *Handler) StorageDeleteDirectory(ctx context.Context, req *agentpb.StorageDeleteDirectoryRequest) (*agentpb.OKResponse, error) {
	err := agentstorage.DeleteDirectory(ctx, req.Path)
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) StorageEnsureDirectory(ctx context.Context, req *agentpb.StorageEnsureDirectoryRequest) (*agentpb.OKResponse, error) {
	err := agentstorage.EnsureDirectory(ctx, req.Path)
	return &agentpb.OKResponse{Ok: err == nil}, remoteError(err)
}

func (h *Handler) StorageStatus(ctx context.Context, req *agentpb.StorageStatusRequest) (*agentpb.StorageStatusResponse, error) {
	status := agentstorage.Status(ctx, req.Root)
	return &agentpb.StorageStatusResponse{
		ServerInstalled: status.ServerInstalled,
		RootExists:      status.RootExists,
		ExportLive:      status.ExportLive,
		Detail:          status.Detail,
	}, nil
}

func (h *Handler) StorageMountStatus(ctx context.Context, req *agentpb.StorageMountStatusRequest) (*agentpb.StorageMountStatusResponse, error) {
	volumeName := nfsvol.Name(req.Source, req.Target)
	if err := h.requireRuntime(); err != nil {
		return &agentpb.StorageMountStatusResponse{Detail: "runtime is not configured"}, nil
	}
	volumes, err := h.runtime.Volumes(ctx)
	if err != nil {
		return &agentpb.StorageMountStatusResponse{Detail: err.Error()}, nil
	}
	for _, volume := range volumes {
		if volume.Name != volumeName {
			continue
		}
		status := agentstorage.MountStatusAt(ctx, volume.Mountpoint)
		return &agentpb.StorageMountStatusResponse{
			VolumeExists: true,
			Mountpoint:   volume.Mountpoint,
			Mounted:      status.Mounted,
			Writable:     status.Writable,
			Detail:       status.Detail,
		}, nil
	}
	return &agentpb.StorageMountStatusResponse{Detail: "nfs volume not found"}, nil
}
