package server

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/url"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	agentcontract "panel/internal/agent/contract"
	agentsecurity "panel/internal/agent/security"
	serverdomain "panel/internal/modules/servers/domain"
	"panel/internal/modules/servers/ports"
	serversqlite "panel/internal/modules/servers/store/sqlite"
	"panel/internal/modules/tasks"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	"panel/internal/platform/linux"
	"panel/internal/platform/linux/remoteops"
	"panel/internal/platform/logging"
	"panel/internal/platform/secrets"
	"panel/internal/platform/ssh"

	"go.uber.org/zap"
)

const connectivitySudoTimeout = 8 * time.Second
const serverInfoTaskType = "server_info_collect"
const connectivityResourceType = "server"
const connectivityMaxRetries = 8

// ufwInstallTimeout bounds the firewall step that installs UFW, asserts the base
// rules and enables the policy; ufwManageTimeout bounds a single rule mutation.
const ufwInstallTimeout = 5 * time.Minute
const ufwManageTimeout = time.Minute

const restartTaskType = "server_restart"
const restartTimeout = 15 * time.Second
const agentDeployTaskType = "server_agent_deploy"
const agentCertificateResetTaskType = "agent_certificate_reset"
const agentCertificateResourceType = "agent_certificate"
const agentDeployTimeout = 2 * time.Minute

// agentPrepareRestartTimeout bounds how long a deployment waits for the agent
// to report restart readiness before proceeding (logged as a degraded path).
const agentPrepareRestartTimeout = 10 * time.Minute
const agentPrepareRestartProgressInterval = 15 * time.Second

// agentDeployCompatibilityMaxAttempts and agentDeployCompatibilityPollInterval
// bound the post-deploy health poll instead of a fixed sleep.
const agentDeployCompatibilityMaxAttempts = 10
const agentDeployCompatibilityPollInterval = time.Second
const agentAutoDeployMaxFailures = 2
const agentAutoDeployHealthyChecksToReset = 5
const agentCertificateRenewBefore = 7 * 24 * time.Hour
const reverseProxyEnabledTrait = "agent.reverse_proxy.enabled"
const defaultAgentListenAddress = "0.0.0.0:9786"
const defaultAgentPort = 9786
const agentRemoteBinaryPath = "/usr/local/bin/panel-agent"
const agentRemoteConfigDir = "/etc/panel-agent"
const agentRemoteServicePath = "/etc/systemd/system/panel-agent.service"

// agentRemoteMPTCPSysctlPath persists CVE-2026-98432 mitigations across reboot.
const agentRemoteMPTCPSysctlPath = "/etc/sysctl.d/99-panel-mptcp-mitigation.conf"

// agentBundleRoot is the fixed panel-agent bundle location. It is a var only
// so tests can point it at a temporary directory; it is not configurable.
var agentBundleRoot = "/app/panel-agents"

// reverseProxyTCPPorts and reverseProxyUDPPorts are the host ports the reverse
// proxy facility publishes: HTTP/HTTPS over TCP and HTTP/3 over UDP 443. The
// UDP rule is required for HTTP/3 (QUIC); clients fall back to HTTP/2 when it is
// filtered, so opening it is a prerequisite rather than a hard dependency.
var reverseProxyTCPPorts = []int{80, 443}
var reverseProxyUDPPorts = []int{443}

type Service struct {
	db                   *sql.DB
	repo                 ports.ServerRepository
	secrets              *secretstore.Store
	metricsDB            *sql.DB
	exec                 sshx.RemoteExecutor
	agent                agentcontract.Client
	agentTLS             *agentsecurity.TLSAssets
	agentKeys            agentTLSProvider
	panelTLS             panelTLSProvider
	tasks                *tasks.Service
	firewallChannelCheck func(context.Context, Server) error
	// agentDeliverySettings supplies the runtime agent download configuration.
	// It is nil when no provider is wired, which means HTTP delivery is off and
	// the deploy task keeps using the SSH upload.
	agentDeliverySettings func() AgentDeliverySettings
	// dnsSyncTrigger notifies the reverse proxy facility when server
	// addresses change so affected proxy domains can resync their records.
	dnsSyncTrigger func(context.Context, []string) error
	// serverReferenceReconciler 由持有服务器引用的模块实现：服务器删除提交后
	// 重新收敛本模块保存的引用，避免继续渲染指向已不存在节点的配置。
	serverReferenceReconciler ServerReferenceReconciler
	// proxyConfigured 是“是否存在非直连服务器”的快速开关：绝大多数安装没有
	// 配置连接代理，agent 拨号不应为每次 RPC 都查询全部服务器。首次为 false
	// 时做一次性检测；保存非直连代理后置位。
	proxyConfigured      atomic.Bool
	proxyConfiguredCheck sync.Once
}

// ServerReferenceReconciler 由在自身配置内嵌服务器 ID 的模块实现。
//
// 服务器删除事务已经修剪了持久化的引用，模块仍需重新渲染运行态配置（入口代理
// 的 nginx 配置、存储共享的导出配置等），否则运行态会继续指向已删除的节点。
type ServerReferenceReconciler interface {
	// ReconcileAfterServerRemoved 在服务器删除提交后重新收敛本模块的引用。
	ReconcileAfterServerRemoved(ctx context.Context, serverID string) error
}

// hostKeyTrustExecutor is the narrow capability the server service needs to
// explicitly trust a changed SSH host key. It is intentionally not part of
// sshx.RemoteExecutor so other consumers and test fakes are unaffected.
type hostKeyTrustExecutor interface {
	TrustHostKey(ctx context.Context, target sshx.Target) error
}
type agentTLSProvider interface {
	EnsureAgentTLSAssets(ctx context.Context) (*agentsecurity.TLSAssets, error)
	IssueAgentServerCertificate(ctx context.Context, serverID, serverName string, hosts []string) (agentsecurity.ServerCertificate, []byte, error)
	ResetAgentCA(ctx context.Context) (*agentsecurity.TLSAssets, error)
	ResetAgentClientCertificate(ctx context.Context) (*agentsecurity.TLSAssets, error)
	DeleteAgentServerCertificate(ctx context.Context, serverID string) error
}

// panelTLSProvider keeps the system-certificate endpoint independent from the
// keyassets implementation. The DTO lives in the servers domain package so
// keyassets can provide it without importing the servers service package.
type panelTLSProvider interface {
	PanelSystemCertificateInfos(context.Context) ([]serverdomain.SystemCertificate, error)
	ResetPanelTLS(context.Context, string) (tasks.Task, error)
}

type Option func(*Service)

func WithMetricsDB(db *sql.DB) Option {
	return func(s *Service) { s.metricsDB = db }
}

// WithSecretStore 注入 SOCKS5 密码等服务器级机密使用的加密存储。
func WithSecretStore(store *secretstore.Store) Option {
	return func(s *Service) { s.secrets = store }
}

func WithAgentClient(client agentcontract.Client) Option {
	return func(s *Service) { s.agent = client }
}

func WithAgentTLSAssets(assets *agentsecurity.TLSAssets) Option {
	return func(s *Service) { s.agentTLS = assets }
}

func WithAgentTLSProvider(provider agentTLSProvider) Option {
	return func(s *Service) { s.agentKeys = provider }
}

func WithPanelTLSProvider(provider panelTLSProvider) Option {
	return func(s *Service) { s.panelTLS = provider }
}

func (s *Service) SetDNSSyncTrigger(trigger func(context.Context, []string) error) {
	s.dnsSyncTrigger = trigger
}

// SetServerReferenceReconciler 注入“节点已删除”的收敛入口。删除事务已经修剪
// 了持久化引用，模块仍需重新渲染运行态配置。
func (s *Service) SetServerReferenceReconciler(reconciler ServerReferenceReconciler) {
	s.serverReferenceReconciler = reconciler
}

func NewService(db *sql.DB, exec sshx.RemoteExecutor, taskSvc *tasks.Service, opts ...Option) *Service {
	s := &Service{db: db, repo: serversqlite.NewServerRepository(db), exec: exec, tasks: taskSvc}
	for _, opt := range opts {
		opt(s)
	}
	return s
}

func (s *Service) notifyDNSSync(ctx context.Context, serverID string, changed bool) {
	if !changed || s.dnsSyncTrigger == nil {
		return
	}
	if err := s.dnsSyncTrigger(ctx, []string{serverID}); err != nil {
		logging.From(ctx).Warn("reverse proxy DNS sync trigger failed", zap.String("server_id", serverID), zap.Error(err))
	}
}

func (s *Service) latestLoadAverage(ctx context.Context, serverID string) string {
	if s.metricsDB == nil {
		return ""
	}
	var loads []string
	err := orm.New(s.metricsDB).From("metrics_snapshots").Where("server_id=?", serverID).OrderBy("time DESC").Limit(1).Pluck(ctx, "load_average", &loads)
	if err != nil || len(loads) == 0 {
		return ""
	}
	return loads[0]
}

func (s *Service) prepareServerForRead(ctx context.Context, srv Server) Server {
	srv.DockerHost = normalizeDockerHost(srv.DockerHost)
	applyDistroSystemTraits(srv.OS, srv.Traits)
	if srv.Traits != nil {
		// Refresh derived 1h stability without requiring a new stream write.
		applyReportStability(srv.Traits, time.Now().UTC(), false)
	}
	srv.IsPanelHost = isPanelHostBootID(readLocalBootID(), srv.Traits[agentcontract.TraitSystemBootID])
	srv.LoadAverage = s.latestLoadAverage(ctx, srv.ID)
	// Legacy servers registered before ipv4/ipv6 were persisted only carry the
	// derived host; split it back so edit forms and DNS sync can use the stored
	// addresses without waiting for a re-save.
	if strings.TrimSpace(srv.IPv4) == "" && strings.TrimSpace(srv.IPv6) == "" {
		srv.IPv4, srv.IPv6 = SplitAddress(srv.Host)
	}
	return srv
}

func (s *Service) TestConnectivity(ctx context.Context, serverID string) (Server, error) {
	if s.exec == nil {
		return Server{}, panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		return Server{}, err
	}
	target := serverTarget(srv)
	if _, err := s.exec.Exec(ctx, target, sshx.CommandSpec{Command: "true", Timeout: connectivitySudoTimeout}); err != nil {
		// classifySSHHandshakeError 会把 ErrHostKeyMismatch 转成无 cause 的 panelerr，
		// 因此需同时检查底层哨兵错误与稳定错误码 ssh_host_key_mismatch（SSH-OPS-002）。
		hostKeyMismatch := isHostKeyMismatchError(err)
		_ = s.recordReachability(ctx, serverID, false, hostKeyMismatch, err.Error())
		return Server{}, err
	}
	// SSH-OPS-003: 只有结论已知（root / passwordless_sudo / 确定的 none）时才
	// 落库 privilege_mode；传输层/会话层的瞬时失败（mode==""）只刷新可达性，
	// 否则一次网络抖动就会把 root 节点永久降级为 none。
	mode, _ := s.detectPrivilege(ctx, target)
	if strings.TrimSpace(mode) == "" {
		if err := s.recordReachability(ctx, serverID, true, false, ""); err != nil {
			return Server{}, err
		}
		return s.Get(ctx, serverID)
	}
	if err := s.recordConnectivity(ctx, serverID, true, mode, false, ""); err != nil {
		return Server{}, err
	}
	return s.Get(ctx, serverID)
}

func isHostKeyMismatchError(err error) bool {
	if errors.Is(err, sshx.ErrHostKeyMismatch) {
		return true
	}
	var perr *panelerr.Error
	return errors.As(err, &perr) && perr.Code == "ssh_host_key_mismatch"
}

// refreshPrivilegeForDeploy 在 Agent 部署前重新探测特权模式，用于自愈“曾因一次
// 瞬时 SSH 失败被永久降级为 none”的存量记录（SSH-OPS-003）。已有 root/sudo
// 的节点原样返回，不发起任何远端探测。探测结果为确定的 none（含 sudo -n 以
// 非零退出）时把“无特权”作为已知结论返回 (srv, nil)，让部署侧给出清晰的
// privileged_access_required；只有结论未知（传输/会话层错误）才上浮 error。
func (s *Service) refreshPrivilegeForDeploy(ctx context.Context, srv Server) (Server, error) {
	if hasPrivilege(srv) {
		return srv, nil
	}
	if s.exec == nil {
		return srv, panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	mode, err := s.detectPrivilege(ctx, serverTarget(srv))
	switch mode {
	case sshx.PrivilegeModeRoot, sshx.PrivilegeModeSudo:
		if recordErr := s.recordConnectivity(ctx, srv.ID, true, mode, false, ""); recordErr != nil {
			return srv, recordErr
		}
		return s.Get(ctx, srv.ID)
	case sshx.PrivilegeModeNone:
		// 确定的 none 不可自愈，也不是探测失败；部署侧据此报 privileged_access_required。
		return srv, nil
	default:
		// 空 mode 表示探测结论未知（瞬时失败），必须上浮原始错误。
		return srv, err
	}
}

// TrustHostKey explicitly replaces the recorded SSH host key for a server
// after an administrator confirms the changed key is expected. It connects
// once with a callback that captures the presented host key, persists it, then
// runs the normal connectivity probe to refresh reachability and clear the
// stale mismatch error.
func (s *Service) TrustHostKey(ctx context.Context, serverID string) (Server, error) {
	if s.exec == nil {
		return Server{}, panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	truster, ok := s.exec.(hostKeyTrustExecutor)
	if !ok {
		return Server{}, panelerr.Validation("host_key_trust_unavailable", "Host key trust is not supported by the current executor")
	}
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		return Server{}, err
	}
	if err := truster.TrustHostKey(ctx, serverTarget(srv)); err != nil {
		return Server{}, err
	}
	return s.TestConnectivity(ctx, serverID)
}

func (s *Service) UFWState(ctx context.Context, serverID string) (UFWState, error) {
	srv, err := s.ensureUFWManageable(ctx, serverID)
	if err != nil {
		return UFWState{}, err
	}
	status, err := s.fetchUFWStatus(ctx, srv)
	if err != nil {
		return UFWState{}, err
	}
	return ufwStateFromStatus(srv.ID, true, status), nil
}

func (s *Service) AllowUFW(ctx context.Context, serverID string, req UFWAllowRequest) (UFWState, error) {
	srv, err := s.ensureUFWManageable(ctx, serverID)
	if err != nil {
		return UFWState{}, err
	}
	if err := validateProtectedUFWPort(req.Port, srv); err != nil {
		return UFWState{}, err
	}
	if err := s.verifyFirewallControlChannels(ctx, srv); err != nil {
		return UFWState{}, err
	}
	if maintenance, baseURL, ok, err := s.agentMaintenance(srv); ok || err != nil {
		if err != nil {
			return UFWState{}, err
		}
		status, callErr := maintenance.UFWAllow(ctx, baseURL, agentcontract.UFWAllowRequest{
			Rule:      remoteops.UFWRule{Port: req.Port, Protocol: req.Protocol, From: req.From},
			SSHPort:   normalizedTCPPort(srv.Port),
			AgentPort: agentControlPort(srv),
		})
		if callErr != nil {
			_ = s.handleAgentCertificateTimeError(ctx, srv, callErr)
			return UFWState{}, callErr
		}
		if err := s.verifyFirewallControlChannels(ctx, srv); err != nil {
			// Leave the agent timer armed so the mutation rolls back; do not confirm.
			logging.From(ctx).Warn("firewall postflight failed after allow; agent will roll back", zap.String("serverId", srv.ID), zap.Error(err))
			return UFWState{}, err
		}
		s.confirmFirewallPending(ctx, maintenance, baseURL, srv.ID)
		return ufwStateFromStatus(srv.ID, true, status), nil
	}
	if err := s.ensureUFWInstalled(ctx, srv); err != nil {
		return UFWState{}, err
	}
	script, err := remoteops.UFWAllowScript([]remoteops.UFWRule{{Port: req.Port, Protocol: req.Protocol, From: req.From}})
	if err != nil {
		return UFWState{}, err
	}
	if _, err := (remoteops.Runner{Exec: s.exec, Target: serverTarget(srv)}).RunSudoLogged(ctx, script, ufwManageTimeout); err != nil {
		return UFWState{}, err
	}
	status, err := s.fetchUFWStatusSSH(ctx, srv)
	if err != nil {
		return UFWState{}, err
	}
	if err := s.verifyFirewallControlChannels(ctx, srv); err != nil {
		return UFWState{}, err
	}
	return ufwStateFromStatus(srv.ID, true, status), nil
}

func (s *Service) DeleteUFWRule(ctx context.Context, serverID string, number int) (UFWState, error) {
	srv, err := s.ensureUFWManageable(ctx, serverID)
	if err != nil {
		return UFWState{}, err
	}
	if err := s.verifyFirewallControlChannels(ctx, srv); err != nil {
		return UFWState{}, err
	}
	if maintenance, baseURL, ok, err := s.agentMaintenance(srv); ok || err != nil {
		if err != nil {
			return UFWState{}, err
		}
		current, statusErr := s.fetchUFWStatus(ctx, srv)
		if statusErr != nil {
			return UFWState{}, statusErr
		}
		if _, validateErr := validateUFWRuleDeletion(current, number, srv); validateErr != nil {
			return UFWState{}, validateErr
		}
		status, callErr := maintenance.UFWDelete(ctx, baseURL, agentcontract.UFWDeleteRequest{Number: number, SSHPort: normalizedTCPPort(srv.Port), AgentPort: agentControlPort(srv)})
		if callErr != nil {
			_ = s.handleAgentCertificateTimeError(ctx, srv, callErr)
			return UFWState{}, callErr
		}
		if err := s.verifyFirewallControlChannels(ctx, srv); err != nil {
			logging.From(ctx).Warn("firewall postflight failed after delete; agent will roll back", zap.String("serverId", srv.ID), zap.Error(err))
			return UFWState{}, err
		}
		s.confirmFirewallPending(ctx, maintenance, baseURL, srv.ID)
		return ufwStateFromStatus(srv.ID, true, status), nil
	}
	if err := s.ensureUFWInstalled(ctx, srv); err != nil {
		return UFWState{}, err
	}
	current, err := s.fetchUFWStatusSSH(ctx, srv)
	if err != nil {
		return UFWState{}, err
	}
	rule, err := validateUFWRuleDeletion(current, number, srv)
	if err != nil {
		return UFWState{}, err
	}
	script, err := remoteops.UFWSafeDeleteRuleScript(rule, normalizedTCPPort(srv.Port), agentControlPort(srv))
	if err != nil {
		return UFWState{}, err
	}
	if _, err := (remoteops.Runner{Exec: s.exec, Target: serverTarget(srv)}).RunSudoLogged(ctx, script, ufwManageTimeout); err != nil {
		return UFWState{}, err
	}
	status, err := s.fetchUFWStatusSSH(ctx, srv)
	if err != nil {
		return UFWState{}, err
	}
	if err := s.verifyFirewallControlChannels(ctx, srv); err != nil {
		// No agent timer on the SSH path; best-effort restore so a postflight
		// failure cannot leave the control plane locked out.
		if restoreErr := s.restoreUFWRuleSSH(ctx, srv, rule); restoreErr != nil {
			logging.From(ctx).Warn("firewall SSH postflight failed and restore also failed", zap.String("serverId", srv.ID), zap.Error(err), zap.NamedError("restore", restoreErr))
		} else {
			logging.From(ctx).Warn("firewall SSH postflight failed; restored deleted rule", zap.String("serverId", srv.ID), zap.Error(err))
		}
		return UFWState{}, err
	}
	return ufwStateFromStatus(srv.ID, true, status), nil
}

func (s *Service) restoreUFWRuleSSH(ctx context.Context, srv Server, rule remoteops.UFWRuleStatus) error {
	port, ok := remoteops.UFWRuleTargetPort(rule)
	if !ok || s.exec == nil {
		return panelerr.Validation("ufw_rule_target_unknown", "Unable to resolve UFW rule target; refusing restore")
	}
	protocol := "tcp"
	if strings.Contains(strings.ToLower(rule.To), "/udp") {
		protocol = "udp"
	}
	from := strings.TrimSpace(rule.From)
	if index := strings.LastIndex(from, "#"); index >= 0 {
		from = strings.TrimSpace(from[:index])
	}
	if strings.EqualFold(from, "anywhere") || strings.HasPrefix(strings.ToLower(from), "anywhere") {
		from = ""
	}
	script, err := remoteops.UFWAllowScript([]remoteops.UFWRule{{Port: port, Protocol: protocol, From: from}})
	if err != nil {
		return err
	}
	_, err = (remoteops.Runner{Exec: s.exec, Target: serverTarget(srv)}).RunSudoLogged(ctx, script, ufwManageTimeout)
	return err
}

func (s *Service) VerifyFirewallControlChannels(ctx context.Context, serverID string) error {
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		return err
	}
	return s.verifyFirewallControlChannels(ctx, srv)
}

// confirmFirewallPending tells the agent to keep the latest firewall mutation
// after Panel opened fresh SSH and Agent connections. Confirm failures only
// log: the agent timer remains the safety net and must not block other flows.
func (s *Service) confirmFirewallPending(ctx context.Context, maintenance agentcontract.MaintenanceClient, baseURL, serverID string) {
	if maintenance == nil {
		return
	}
	if err := maintenance.UFWConfirmPending(ctx, baseURL); err != nil {
		logging.From(ctx).Warn("firewall pending confirm failed; agent timer remains armed", zap.String("serverId", serverID), zap.Error(err))
	}
}

func (s *Service) verifyFirewallControlChannels(ctx context.Context, srv Server) error {
	if s.firewallChannelCheck != nil {
		return s.firewallChannelCheck(ctx, srv)
	}
	if s.exec == nil {
		return panelerr.Validation("server_executor_unavailable", "SSH connectivity verification is unavailable")
	}
	checkCtx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	if _, err := s.exec.Exec(checkCtx, serverTarget(srv), sshx.CommandSpec{Command: "true", Timeout: connectivitySudoTimeout}); err != nil {
		return panelerr.Validation("firewall_ssh_preflight_failed", "SSH connectivity must be healthy before and after firewall changes: "+err.Error())
	}
	baseURL, ok := agentURL(srv)
	if !ok || s.agent == nil {
		return panelerr.Validation("firewall_agent_preflight_failed", "Panel Agent connectivity is required for firewall changes")
	}
	health, err := s.agent.Health(checkCtx, baseURL)
	if err != nil || !strings.EqualFold(strings.TrimSpace(health.Status), "ok") {
		if err != nil {
			return panelerr.Validation("firewall_agent_preflight_failed", "Panel Agent connectivity must be healthy before and after firewall changes: "+err.Error())
		}
		return panelerr.Validation("firewall_agent_preflight_failed", "Panel Agent connectivity must be healthy before and after firewall changes")
	}
	return nil
}

func validateProtectedUFWPort(port int, srv Server) error {
	if port == normalizedTCPPort(srv.Port) {
		return panelerr.Validation("ufw_ssh_port_protected", "The SSH firewall port cannot be modified")
	}
	if port == agentControlPort(srv) {
		return panelerr.Validation("ufw_agent_port_protected", "The Panel Agent firewall port cannot be modified")
	}
	return nil
}

func agentControlPort(srv Server) int {
	endpoint, ok := agentURL(srv)
	if !ok {
		return defaultAgentPort
	}
	parsed, err := url.Parse(endpoint)
	if err != nil || parsed.Port() == "" {
		return defaultAgentPort
	}
	port, err := strconv.Atoi(parsed.Port())
	if err != nil || port <= 0 || port > 65535 {
		return defaultAgentPort
	}
	return port
}

func validateUFWRuleDeletion(status remoteops.UFWStatus, number int, srv Server) (remoteops.UFWRuleStatus, error) {
	for _, rule := range status.Rules {
		if rule.Number != number {
			continue
		}
		port, ok := remoteops.UFWRuleTargetPort(rule)
		if !ok {
			return remoteops.UFWRuleStatus{}, panelerr.Validation("ufw_rule_target_unknown", "Unable to resolve UFW rule target; refusing deletion")
		}
		if err := validateProtectedUFWPort(port, srv); err != nil {
			return remoteops.UFWRuleStatus{}, err
		}
		if remoteops.UFWRuleManagedByApplication(rule) {
			return remoteops.UFWRuleStatus{}, panelerr.Validation("ufw_application_rule_managed", "Application-managed UFW rules cannot be deleted manually")
		}
		return rule, nil
	}
	return remoteops.UFWRuleStatus{}, panelerr.Validation("ufw_rule_target_unknown", "Unable to resolve UFW rule target; refusing deletion")
}

func (s *Service) Restart(ctx context.Context, serverID string) (tasks.Task, error) {
	if s.exec == nil {
		return tasks.Task{}, panelerr.Validation("server_executor_unavailable", "Server executor is unavailable")
	}
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		return tasks.Task{}, err
	}
	if !srv.Reachable {
		return tasks.Task{}, panelerr.Validation("server_not_reachable", "Server connectivity has not been confirmed")
	}
	if !hasPrivilege(srv) {
		return tasks.Task{}, panelerr.Validation("privileged_access_required", "Root or passwordless sudo access is required")
	}
	task, _, err := tasks.NewManager(s.tasks).CreateAndRun(ctx, tasks.CreateInput{
		Type:         restartTaskType,
		ServerID:     serverID,
		ResourceType: connectivityResourceType,
		ResourceID:   serverID,
		TriggerType:  "user",
		Summary:      "Restarting server",
		MaxRetries:   0,
	}, tasks.Trigger{Type: "user", Manual: true})
	return task, err
}

// RunRestartTask recovers server_restart after process restart via registered Execute.
func (s *Service) RunRestartTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	if s.exec == nil {
		return panelerr.Validation("server_executor_unavailable", "Server executor is unavailable")
	}
	serverID := firstNonEmpty(task.ServerID, task.ResourceID)
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		if isNotFoundError(err) && s.tasks != nil {
			_ = s.tasks.Cancel(ctx, task.ID, "Task cancelled because the server was removed")
		}
		return err
	}
	if !srv.Reachable {
		return panelerr.Validation("server_not_reachable", "Server connectivity has not been confirmed")
	}
	if !hasPrivilege(srv) {
		return panelerr.Validation("privileged_access_required", "Root or passwordless sudo access is required")
	}
	if task.Status != tasks.StatusRunning {
		if err := s.tasks.Start(ctx, task.ID); err != nil {
			return err
		}
	}
	s.runRestart(ctx, task.ID, srv)
	return nil
}

func (s *Service) ensureUFWManageable(ctx context.Context, serverID string) (Server, error) {
	if s.exec == nil {
		return Server{}, panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		return Server{}, err
	}
	if !srv.OS.Supported {
		return Server{}, panelerr.Validation("server_not_supported", "Server distribution is not supported")
	}
	if !srv.Reachable {
		return Server{}, panelerr.Validation("server_not_reachable", "Server connectivity has not been confirmed")
	}
	adapter, ok := linux.AdapterFor(srv.OS)
	if !ok {
		return Server{}, panelerr.Validation("server_not_supported", "Server distribution is not supported")
	}
	if !adapter.SupportsUFW() {
		return Server{}, panelerr.Validation("ufw_not_supported", "UFW is not supported on this distribution")
	}
	if !hasPrivilege(srv) && !hasCompatibleAgent(srv) {
		return Server{}, panelerr.Validation("privileged_access_required", "Root or passwordless sudo access is required")
	}
	return srv, nil
}

func (s *Service) fetchUFWStatus(ctx context.Context, srv Server) (remoteops.UFWStatus, error) {
	if hasCompatibleAgent(srv) {
		baseURL, ok := agentURL(srv)
		if !ok {
			return remoteops.UFWStatus{}, panelerr.Validation("agent_required", "Agent is required for UFW status")
		}
		if s.agent == nil {
			return remoteops.UFWStatus{}, panelerr.Validation("agent_runtime_unavailable", "Agent runtime client is unavailable")
		}
		status, err := s.agent.UFWStatus(ctx, baseURL)
		if err != nil {
			_ = s.handleAgentCertificateTimeError(ctx, srv, err)
		}
		return status, err
	}
	// UFW-API-001: without a compatible Agent, privileged SSH is the status path.
	return s.fetchUFWStatusSSH(ctx, srv)
}

func (s *Service) fetchUFWStatusSSH(ctx context.Context, srv Server) (remoteops.UFWStatus, error) {
	res, err := s.exec.ExecSudo(ctx, serverTarget(srv), sshx.CommandSpec{Command: remoteops.UFWStatusScript(), Timeout: ufwManageTimeout})
	if err != nil {
		return remoteops.UFWStatus{}, err
	}
	return remoteops.ParseUFWStatus(res.Stdout), nil
}

func (s *Service) ensureUFWInstalled(ctx context.Context, srv Server) error {
	status, err := s.fetchUFWStatusSSH(ctx, srv)
	if err != nil {
		return err
	}
	if !status.Installed {
		return panelerr.Validation("ufw_not_installed", "UFW is not installed on this server")
	}
	return nil
}

func ufwStateFromStatus(serverID string, supported bool, status remoteops.UFWStatus) UFWState {
	rules := make([]UFWRule, 0, len(status.Rules))
	for _, rule := range status.Rules {
		rules = append(rules, UFWRule{Number: rule.Number, To: rule.To, Action: rule.Action, From: rule.From})
	}
	return UFWState{
		ServerID:  serverID,
		Supported: supported,
		Installed: status.Installed,
		Active:    status.Active,
		Status:    status.Status,
		Default:   status.Default,
		Rules:     rules,
	}
}

func (s *Service) ProbeConnectivity(ctx context.Context, req SaveRequest) (ProbeResult, error) {
	if s.exec == nil {
		return ProbeResult{}, panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	if err := validateProbe(req); err != nil {
		return ProbeResult{}, err
	}
	if err := s.validateProxyProbe(ctx, req); err != nil {
		return ProbeResult{}, err
	}

	proxyMode, _ := normalizeServerProxyMode(req.ProxyMode)
	target := sshx.Target{
		ServerID:     strings.TrimSpace(req.ProbeServerID),
		Host:         derivedServerHost(req),
		Port:         req.Port,
		Username:     req.SSHUsername,
		CredentialID: req.CredentialID,
		Proxy: sshx.ProxySpec{
			Mode:           proxyMode,
			TunnelServerID: strings.TrimSpace(req.TunnelServerID),
			Socks5Address:  strings.TrimSpace(req.Socks5Address),
			Socks5Username: strings.TrimSpace(req.Socks5Username),
			Socks5Password: req.Socks5Password,
		},
	}
	probeCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()

	osInfo, err := linux.Detect(probeCtx, s.exec, target)
	if err != nil {
		return ProbeResult{Reachable: false, Error: err.Error(), Traits: map[string]string{}}, nil
	}

	mode, privilegeErr := s.detectPrivilege(probeCtx, target)
	// 探测结论未知（SSH-OPS-003）时按 none 展示，但不把未知当成“确定无特权”；
	// 探测错误文本通过 PasswordlessSudoText 保留给界面提示。
	displayMode := mode
	if strings.TrimSpace(displayMode) == "" {
		displayMode = sshx.PrivilegeModeNone
	}
	root := displayMode == sshx.PrivilegeModeRoot
	passwordless := displayMode == sshx.PrivilegeModeSudo

	architecture, architectureErr := s.detectArchitectureInfo(probeCtx, target)
	if architectureErr != nil {
		return ProbeResult{Reachable: false, Error: architectureErr.Error(), Traits: map[string]string{}}, nil
	}
	sysTraits := map[string]string{}
	applyDistroSystemTraits(osInfo, sysTraits)

	result := ProbeResult{
		Reachable:        true,
		PasswordlessSudo: passwordless,
		Root:             root,
		Privileged:       displayMode != sshx.PrivilegeModeNone,
		PrivilegeMode:    displayMode,
		OS:               osInfo,
		Architecture:     architecture,
		Traits:           sysTraits,
	}
	if privilegeErr != nil && displayMode == sshx.PrivilegeModeNone {
		result.PasswordlessSudoText = privilegeErr.Error()
	}
	if !osInfo.Supported {
		result.Error = "unsupported distribution"
	}
	return result, nil
}

func (s *Service) EnsureInitialInfoTask(ctx context.Context, serverID string, runNow bool) (tasks.Task, error) {
	return s.ensureServerInfoTask(ctx, serverID, runNow, "Collecting initial server information", "", true)
}

func (s *Service) RunServerInfoTask(tc tasks.TaskContext) error {
	ctx, task := tc.Context, tc.Task
	if s.exec == nil {
		return panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	serverID := task.ServerID
	if serverID == "" {
		serverID = task.ResourceID
	}
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		if isNotFoundError(err) && s.tasks != nil {
			_ = s.tasks.Cancel(ctx, task.ID, "Task cancelled because the server was removed")
		}
		return err
	}
	taskCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	s.runServerInfoTask(taskCtx, task, srv)
	return nil
}

func (s *Service) ensureServerInfoTask(ctx context.Context, serverID string, runNow bool, summary string, operationID string, bootstrap bool) (tasks.Task, error) {
	if s.exec == nil {
		return tasks.Task{}, panelerr.Validation("server_executor_unavailable", "Server connectivity test executor is unavailable")
	}
	if _, err := s.Get(ctx, serverID); err != nil {
		return tasks.Task{}, err
	}
	task, created, err := tasks.NewManager(s.tasks).Create(ctx, tasks.CreateInput{
		OperationID:  operationID,
		Type:         serverInfoTaskType,
		ServerID:     serverID,
		ResourceType: connectivityResourceType,
		ResourceID:   serverID,
		Summary:      summary,
		MaxRetries:   connectivityMaxRetries,
		ParamsJSON:   `{"bootstrap":` + strconv.FormatBool(bootstrap) + `}`,
	}, tasks.Trigger{Type: "scheduler", Periodic: !runNow})
	if err != nil {
		return tasks.Task{}, err
	}
	if !created {
		if runNow && task.Status != tasks.StatusRunning {
			task, err = s.tasks.RunNow(ctx, task.ID)
			if err != nil {
				return tasks.Task{}, err
			}
			s.dispatchRegisteredTask(task)
			return s.awaitTaskRunning(ctx, task.ID, 2*time.Second)
		}
		return task, nil
	}
	if runNow {
		s.dispatchRegisteredTask(task)
		return s.awaitTaskRunning(ctx, task.ID, 2*time.Second)
	}
	return task, nil
}

func (s *Service) runServerInfoTask(ctx context.Context, task tasks.Task, srv Server) {
	taskID := task.ID
	defer s.tasks.FinishExecution(taskID)
	if err := ctx.Err(); err != nil {
		return
	}
	if err := s.tasks.Start(ctx, taskID); err != nil {
		return
	}
	target := serverTarget(srv)
	_ = s.tasks.Advance(ctx, taskID, "connecting", "connecting to server")
	if serverInfoBootstrap(task) {
		s.runInitialServerInfoCollection(ctx, task, srv, target)
		return
	}
	_ = s.tasks.Advance(ctx, taskID, "traits", "collecting full system information")
	if err := s.refreshServerTraits(ctx, taskID, srv); err != nil {
		_ = s.tasks.FailRetryable(ctx, taskID, err)
		return
	}
	_ = s.tasks.Complete(ctx, taskID, "Server information collected")
}

func (s *Service) runInitialServerInfoCollection(ctx context.Context, task tasks.Task, srv Server, target sshx.Target) {
	taskID := task.ID
	osInfo, err := linux.Detect(ctx, s.exec, target)
	if err != nil {
		_ = s.markCheck(ctx, srv.ID, false, linux.OSRelease{}, sshx.PrivilegeModeNone, nil, err.Error())
		s.failConnectivityTask(ctx, task, srv, err)
		return
	}
	_ = s.tasks.Advance(ctx, taskID, "architecture", "detecting server architecture")
	architecture, err := s.detectArchitectureInfo(ctx, target)
	if err != nil {
		_ = s.markCheck(ctx, srv.ID, true, osInfo, sshx.PrivilegeModeNone, nil, err.Error())
		s.failConnectivityTask(ctx, task, srv, err)
		return
	}
	if err := s.markArchitecture(ctx, srv.ID, architecture); err != nil {
		s.failConnectivityTask(ctx, task, srv, err)
		return
	}
	_ = s.tasks.Advance(ctx, taskID, "verifying", "checking privileged access")
	mode, privilegeErr := s.detectPrivilege(ctx, target)
	if privilegeErr != nil {
		_ = s.tasks.AppendLog(ctx, taskID, "system", "privileged access unavailable: "+privilegeErr.Error())
	}
	if strings.TrimSpace(mode) == "" {
		// 结论未知（瞬时探测失败）时本次按 none 展示：初始采集没有可保留的
		// 既有特权结论，但也不能把失败当成“确定无特权”。
		mode = sshx.PrivilegeModeNone
	}
	sysTraits := map[string]string{}
	applyDistroSystemTraits(osInfo, sysTraits)
	msg := ""
	if !osInfo.Supported {
		msg = "unsupported distribution"
	}
	if err := s.markCheck(ctx, srv.ID, true, osInfo, mode, sysTraits, msg); err != nil {
		s.failConnectivityTask(ctx, task, srv, err)
		return
	}
	if !osInfo.Supported {
		_ = s.tasks.Complete(ctx, taskID, "Connected, but distribution is unsupported")
		return
	}
	if mode == sshx.PrivilegeModeNone {
		_ = s.tasks.Complete(ctx, taskID, "Architecture detected, privileged access unavailable")
		return
	}
	_ = s.tasks.Complete(ctx, taskID, "Architecture detected")
	_, _ = s.ensureAgentDeployTask(context.Background(), srv.ID, "system", true)
}

func (s *Service) failConnectivityTask(ctx context.Context, task tasks.Task, srv Server, err error) {
	if !serverInfoBootstrap(task) {
		_ = s.tasks.FailRetryable(ctx, task.ID, err)
		return
	}
	// 用户创建的服务器不会被系统自动删除；初始信息采集失败只把任务置失败，
	// 并标记不可达与具体错误，记录保留供用户重试、编辑或自行删除。
	_ = s.tasks.AppendLog(ctx, task.ID, "system", "server registration failed; the server is kept for retry")
	if recErr := s.recordReachability(ctx, srv.ID, false, false, "server registration failed: "+err.Error()); recErr != nil {
		_ = s.tasks.AppendLog(ctx, task.ID, "stderr", "failed to record registration failure: "+recErr.Error())
	}
	_ = s.tasks.Fail(ctx, task.ID, err)
}

func serverInfoBootstrap(task tasks.Task) bool {
	var params struct {
		Bootstrap bool `json:"bootstrap"`
	}
	return json.Unmarshal([]byte(task.ParamsJSON), &params) == nil && params.Bootstrap
}

func (s *Service) RecordMetricsReachability(ctx context.Context, serverID string, reachable bool, message string) error {
	return s.recordReachability(ctx, serverID, reachable, false, message)
}

func (s *Service) recordReachability(ctx context.Context, serverID string, reachable bool, hostKeyMismatch bool, message string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	return orm.New(s.db).From("servers").Where("id=?", serverID).UpdateColumns(ctx, map[string]any{
		"reachable": reachable, "last_checked_at": now, "last_error": message, "host_key_mismatch": hostKeyMismatch, "updated_at": now,
	})
}

func (s *Service) recordConnectivity(ctx context.Context, serverID string, reachable bool, mode string, hostKeyMismatch bool, message string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	return orm.New(s.db).From("servers").Where("id=?", serverID).UpdateColumns(ctx, map[string]any{
		"reachable": reachable, "privilege_mode": mode, "privilege_last_checked_at": now,
		"last_checked_at": now, "last_error": message, "host_key_mismatch": hostKeyMismatch, "updated_at": now,
	})
}

func (s *Service) runRestart(ctx context.Context, taskID string, srv Server) {
	defer s.tasks.FinishExecution(taskID)
	_ = s.tasks.Advance(ctx, taskID, "restarting", "scheduling server restart")
	if maintenance, baseURL, ok, err := s.agentMaintenance(srv); ok || err != nil {
		if err != nil {
			_ = s.tasks.Fail(ctx, taskID, err)
			return
		}
		if callErr := maintenance.RestartSystem(ctx, baseURL); callErr != nil {
			_ = s.handleAgentCertificateTimeError(ctx, srv, callErr)
			_ = s.tasks.Fail(ctx, taskID, callErr)
			return
		}
		_ = s.tasks.Complete(ctx, taskID, "Server restart scheduled")
		return
	}
	if _, err := (remoteops.Runner{Exec: s.exec, Target: serverTarget(srv), Log: serverTaskLogSink{s.tasks, taskID}}).RunSudoLogged(ctx, remoteops.RestartScript(), restartTimeout); err != nil {
		_ = s.tasks.Fail(ctx, taskID, err)
		return
	}
	_ = s.tasks.Complete(ctx, taskID, "Server restart scheduled")
}

func (s *Service) agentMaintenance(srv Server) (agentcontract.MaintenanceClient, string, bool, error) {
	baseURL, configured := agentURL(srv)
	maintenance, available := s.agent.(agentcontract.MaintenanceClient)
	if !available {
		if configured {
			return nil, "", true, panelerr.Validation("agent_runtime_unavailable", "Agent runtime client is unavailable")
		}
		// No Agent URL: callers with privilege may fall back to SSH (UFW-API-001).
		return nil, "", false, nil
	}
	if !configured {
		// Compatible Agent is not configured; do not invent agent_required so
		// privileged SSH paths (AllowUFW / DeleteUFWRule) remain reachable.
		return nil, "", false, nil
	}
	if srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
		return nil, "", true, panelerr.Validation("agent_incompatible", "Agent is not compatible with server maintenance")
	}
	return maintenance, baseURL, true, nil
}

func hasCompatibleAgent(srv Server) bool {
	_, configured := agentURL(srv)
	return configured && srv.Traits[agentcontract.TraitStatus] == agentcontract.StatusCompatible
}

func (s *Service) detectArchitectureInfo(ctx context.Context, target sshx.Target) (ArchitectureInfo, error) {
	res, err := s.exec.Exec(ctx, target, sshx.CommandSpec{Command: "uname -m", Timeout: connectivitySudoTimeout})
	if err != nil {
		return ArchitectureInfo{}, err
	}
	rawMachine := strings.TrimSpace(res.Stdout)
	if rawMachine == "" {
		return ArchitectureInfo{}, panelerr.Validation("server_architecture_invalid", "Server architecture response is invalid")
	}
	arch := normalizeAgentArch(rawMachine)
	if arch == "" {
		return ArchitectureInfo{}, panelerr.Validation("agent_binary_unavailable", "panel-agent binary is unavailable for target platform")
	}
	return ArchitectureInfo{OS: "linux", Arch: arch, RawMachine: rawMachine}, nil
}

func (s *Service) markArchitecture(ctx context.Context, serverID string, architecture ArchitectureInfo) error {
	if s.db == nil || strings.TrimSpace(serverID) == "" {
		return nil
	}
	return orm.New(s.db).From("servers").Where("id=?", serverID).UpdateColumns(ctx, map[string]any{
		"architecture_os":      architecture.OS,
		"architecture_arch":    architecture.Arch,
		"architecture_machine": architecture.RawMachine,
		"updated_at":           time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func (s *Service) detectOS(ctx context.Context, srv Server, target sshx.Target) (linux.OSRelease, error) {
	if baseURL, ok := agentURL(srv); ok {
		if srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
			s.recoverAgentForSystemDetection(ctx, srv)
			return linux.OSRelease{}, panelerr.Validation("agent_incompatible", "Agent is not compatible with system detection")
		}
		if s.agent == nil {
			return linux.OSRelease{}, panelerr.Validation("agent_runtime_unavailable", "Agent runtime client is unavailable")
		}
		info, err := s.agent.OSRelease(ctx, baseURL)
		if err == nil {
			return info, nil
		}
		_ = s.handleAgentCertificateTimeError(ctx, srv, err)
		return linux.OSRelease{}, err
	}
	return linux.Detect(ctx, s.exec, target)
}

func (s *Service) detectSystemTraitsForServer(ctx context.Context, srv Server, _ sshx.Target) (map[string]string, error) {
	if baseURL, ok := agentURL(srv); ok {
		if srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
			s.recoverAgentForSystemDetection(ctx, srv)
			return nil, panelerr.Validation("agent_incompatible", "Agent is not compatible with system detection")
		}
		if s.agent == nil {
			return nil, panelerr.Validation("agent_runtime_unavailable", "Agent runtime client is unavailable")
		}
		traits, err := s.agent.SystemTraits(ctx, baseURL)
		if err == nil {
			return traits, nil
		}
		_ = s.handleAgentCertificateTimeError(ctx, srv, err)
		return nil, err
	}
	return nil, panelerr.Validation("agent_required", "Agent is required for full system information collection")
}

func systemCertificateFromInfo(id, certificateType, name string, info agentsecurity.CertificateInfo) SystemCertificate {
	notBefore := info.NotBefore
	notAfter := info.NotAfter
	return SystemCertificate{
		ID:          id,
		Type:        certificateType,
		Name:        name,
		CommonName:  info.CommonName,
		Fingerprint: info.Fingerprint,
		NotBefore:   &notBefore,
		NotAfter:    &notAfter,
		Status:      certificateTimeStatus(info, time.Now()),
		BuiltIn:     true,
		CanReset:    true,
	}
}

func agentServerCertificateFromTraits(srv Server) (SystemCertificate, bool) {
	fingerprint := strings.TrimSpace(srv.Traits[agentcontract.TraitCertificateFingerprint])
	if fingerprint == "" {
		return SystemCertificate{}, false
	}
	notBefore, err := parseAgentCertificateTraitTime(srv.Traits[agentcontract.TraitCertificateNotBefore])
	if err != nil {
		return SystemCertificate{}, false
	}
	notAfter, err := parseAgentCertificateTraitTime(srv.Traits[agentcontract.TraitCertificateNotAfter])
	if err != nil {
		return SystemCertificate{}, false
	}
	info := agentsecurity.CertificateInfo{
		Fingerprint: fingerprint,
		CommonName:  "panel-agent-" + srv.ID,
		NotBefore:   notBefore,
		NotAfter:    notAfter,
	}
	out := systemCertificateFromInfo("agent-server:"+srv.ID, "tls_certificate", "Agent server certificate - "+srv.Name, info)
	out.ServerID = srv.ID
	out.ServerName = srv.Name
	return out, true
}

func parseAgentCertificateTraitTime(value string) (time.Time, error) {
	value = strings.TrimSpace(value)
	if value == "" {
		return time.Time{}, errors.New("agent certificate time is empty")
	}
	return time.Parse(time.RFC3339Nano, value)
}

func certificateTimeStatus(info agentsecurity.CertificateInfo, now time.Time) string {
	if now.Before(info.NotBefore) {
		return "not_yet_valid"
	}
	if now.After(info.NotAfter) {
		return "expired"
	}
	return "valid"
}

func (s *Service) setAgentAutoDeployBlocked(ctx context.Context, serverID string, blocked bool) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	if blocked {
		traits[agentcontract.TraitAutoDeployBlocked] = "true"
	} else {
		delete(traits, agentcontract.TraitAutoDeployBlocked)
	}
	return s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) markAgentStatus(ctx context.Context, serverID, status, version, msg string) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	traits[agentcontract.TraitStatus] = status
	traits[agentcontract.TraitLastChecked] = time.Now().UTC().Format(time.RFC3339Nano)
	if version != "" {
		traits[agentcontract.TraitVersion] = version
	}
	if msg == "" {
		delete(traits, agentcontract.TraitLastError)
	} else {
		traits[agentcontract.TraitLastError] = msg
	}
	if status == agentcontract.StatusCompatible {
		streak := traitInt(traits, agentcontract.TraitHealthSuccessStreak) + 1
		if streak >= agentAutoDeployHealthyChecksToReset {
			delete(traits, agentcontract.TraitHealthSuccessStreak)
			delete(traits, agentcontract.TraitAutoDeployFailures)
			delete(traits, agentcontract.TraitAutoDeployLastFailure)
			delete(traits, agentcontract.TraitAutoDeployBlocked)
		} else {
			traits[agentcontract.TraitHealthSuccessStreak] = strconv.Itoa(streak)
		}
	} else {
		delete(traits, agentcontract.TraitHealthSuccessStreak)
	}
	return s.saveServerTraits(ctx, serverID, traits)
}

const traitAgentCapabilities = "agent.capabilities"

// markAgentCapabilities records the capability list from a successful Health
// response as a JSON array trait. Optional capabilities such as gateway-auth
// are advertised here while not participating in version compatibility.
func (s *Service) markAgentCapabilities(ctx context.Context, serverID string, capabilities []string) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	normalized := make([]string, 0, len(capabilities))
	seen := map[string]struct{}{}
	for _, capability := range capabilities {
		capability = strings.TrimSpace(capability)
		if capability == "" {
			continue
		}
		if _, ok := seen[capability]; ok {
			continue
		}
		seen[capability] = struct{}{}
		normalized = append(normalized, capability)
	}
	raw, err := json.Marshal(normalized)
	if err != nil {
		return err
	}
	next := string(raw)
	if traits[traitAgentCapabilities] == next {
		return nil
	}
	traits[traitAgentCapabilities] = next
	return s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) recordAgentAutoDeployFailure(ctx context.Context, serverID string) (int, error) {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return 0, err
	}
	failures := traitInt(traits, agentcontract.TraitAutoDeployFailures) + 1
	traits[agentcontract.TraitAutoDeployFailures] = strconv.Itoa(failures)
	traits[agentcontract.TraitAutoDeployLastFailure] = time.Now().UTC().Format(time.RFC3339Nano)
	delete(traits, agentcontract.TraitHealthSuccessStreak)
	return failures, s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) resetAgentAutoDeployBackoffTime(ctx context.Context, serverID string) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	if traitInt(traits, agentcontract.TraitAutoDeployFailures) == 0 {
		return nil
	}
	traits[agentcontract.TraitAutoDeployLastFailure] = time.Now().UTC().Format(time.RFC3339Nano)
	delete(traits, agentcontract.TraitHealthSuccessStreak)
	return s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) loadServerTraits(ctx context.Context, serverID string) (map[string]string, error) {
	var raw []string
	if err := orm.New(s.db).From("servers").Where("id=?", serverID).Pluck(ctx, "traits", &raw); err != nil {
		return nil, err
	}
	traits := map[string]string{}
	if len(raw) > 0 && raw[0] != "" {
		_ = json.Unmarshal([]byte(raw[0]), &traits)
	}
	return traits, nil
}

func (s *Service) saveServerTraits(ctx context.Context, serverID string, traits map[string]string) error {
	traitsJSON, _ := json.Marshal(traits)
	return orm.New(s.db).From("servers").Where("id=?", serverID).UpdateColumns(ctx, map[string]any{
		"traits":     string(traitsJSON),
		"updated_at": time.Now().UTC().Format(time.RFC3339Nano),
	})
}

func traitInt(traits map[string]string, key string) int {
	value, err := strconv.Atoi(strings.TrimSpace(traits[key]))
	if err != nil || value < 0 {
		return 0
	}
	return value
}

func (s *Service) markAgentCertificate(ctx context.Context, serverID string, info agentsecurity.CertificateInfo) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	traits[agentcontract.TraitCertificateFingerprint] = info.Fingerprint
	traits[agentcontract.TraitCertificateNotBefore] = info.NotBefore.UTC().Format(time.RFC3339Nano)
	traits[agentcontract.TraitCertificateNotAfter] = info.NotAfter.UTC().Format(time.RFC3339Nano)
	return s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) clearAgentCertificate(ctx context.Context, serverID string) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	delete(traits, agentcontract.TraitCertificateFingerprint)
	delete(traits, agentcontract.TraitCertificateNotBefore)
	delete(traits, agentcontract.TraitCertificateNotAfter)
	return s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) markAgentConfigured(ctx context.Context, serverID, url string) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	traits[agentcontract.TraitEnabled] = "true"
	traits[agentcontract.TraitURL] = strings.TrimSpace(url)
	delete(traits, agentcontract.TraitLastError)
	delete(traits, agentcontract.TraitAutoDeployBlocked)
	return s.saveServerTraits(ctx, serverID, traits)
}

func (s *Service) RecordAgentReportStream(ctx context.Context, serverID string, connected bool, lastMessageAt time.Time, msg string) error {
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	prevStatus := strings.TrimSpace(traits[agentcontract.TraitReportStatus])
	now := time.Now().UTC()
	recordDisconnect := false
	if connected {
		traits[agentcontract.TraitReportStatus] = agentcontract.ReportStatusConnected
		delete(traits, agentcontract.TraitReportLastError)
	} else {
		traits[agentcontract.TraitReportStatus] = agentcontract.ReportStatusDisconnected
		if strings.TrimSpace(msg) != "" {
			traits[agentcontract.TraitReportLastError] = strings.TrimSpace(msg)
		}
		// Only real connected→disconnected edges count toward stability.
		recordDisconnect = prevStatus == agentcontract.ReportStatusConnected
	}
	if !lastMessageAt.IsZero() {
		traits[agentcontract.TraitReportLastMessageAt] = lastMessageAt.UTC().Format(time.RFC3339Nano)
	}
	applyReportStability(traits, now, recordDisconnect)
	return s.saveServerTraits(ctx, serverID, traits)
}

// SyncRebootRequired queries the node's Agent SystemTraits and persists
// sys.reboot_required (and sys.reboot_required_packages) as well as
// sys.boot_id when reported. Legacy Agents omitting those keys leave existing
// traits untouched.
func (s *Service) SyncRebootRequired(ctx context.Context, serverID string) error {
	if s == nil || s.agent == nil {
		return nil
	}
	srv, err := s.Get(ctx, serverID)
	if err != nil {
		return err
	}
	baseURL, ok := agentURL(srv)
	if !ok || srv.Traits[agentcontract.TraitStatus] != agentcontract.StatusCompatible {
		return nil
	}
	return s.syncRebootRequiredWithAgent(ctx, srv.ID, baseURL)
}

func (s *Service) syncRebootRequiredWithAgent(ctx context.Context, serverID, baseURL string) error {
	if s == nil || s.agent == nil || strings.TrimSpace(baseURL) == "" {
		return nil
	}
	detected, err := s.agent.SystemTraits(ctx, baseURL)
	if err != nil {
		return err
	}
	raw, hasReboot := detected[agentcontract.TraitSystemRebootRequired]
	nextBootID := normalizeBootID(detected[agentcontract.TraitSystemBootID])
	if !hasReboot && nextBootID == "" {
		return nil
	}
	traits, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}
	changed := false
	if hasReboot {
		required := strings.EqualFold(strings.TrimSpace(raw), "true")
		nextRequired := strconv.FormatBool(required)
		nextPkgs := ""
		if required {
			nextPkgs = strings.TrimSpace(detected[agentcontract.TraitSystemRebootRequiredPackages])
		}
		if traits[agentcontract.TraitSystemRebootRequired] != nextRequired ||
			traits[agentcontract.TraitSystemRebootRequiredPackages] != nextPkgs {
			traits[agentcontract.TraitSystemRebootRequired] = nextRequired
			if nextPkgs != "" {
				traits[agentcontract.TraitSystemRebootRequiredPackages] = nextPkgs
			} else {
				delete(traits, agentcontract.TraitSystemRebootRequiredPackages)
			}
			changed = true
		}
	}
	if nextBootID != "" && traits[agentcontract.TraitSystemBootID] != nextBootID {
		traits[agentcontract.TraitSystemBootID] = nextBootID
		changed = true
	}
	if !changed {
		return nil
	}
	return s.saveServerTraits(ctx, serverID, traits)
}

func agentEnvFile(bundle AgentCertificateBundle) string {
	return strings.Join([]string{
		"PANEL_AGENT_LISTEN_ADDRESS=" + systemdQuote(bundle.ListenAddress),
		"PANEL_AGENT_CA_FILE=" + systemdQuote(agentRemoteConfigDir+"/ca.pem"),
		"PANEL_AGENT_CERT_FILE=" + systemdQuote(agentRemoteConfigDir+"/server.pem"),
		"PANEL_AGENT_KEY_FILE=" + systemdQuote(agentRemoteConfigDir+"/server-key.pem"),
		"PANEL_AGENT_DOCKER_HOST=" + systemdQuote(bundle.DockerHost),
	}, "\n") + "\n"
}

// agentMPTCPMitigationSysctl is the persistent sysctl drop-in applied during
// agent deploy. It shrinks the public CVE-2026-98432 exploit surface; it does
// not replace a patched kernel.
func agentMPTCPMitigationSysctl() string {
	return "net.mptcp.enabled = 0\nnet.ipv4.tcp_migrate_req = 0\n"
}

// agentApplyMPTCPMitigationScript applies the mitigation immediately. Missing
// keys (kernels without MPTCP) must not fail the deploy.
func agentApplyMPTCPMitigationScript() string {
	return strings.Join([]string{
		`# CVE-2026-98432 mitigation: disable MPTCP and TCP request migration.`,
		`if command -v sysctl >/dev/null 2>&1; then`,
		`  sysctl -w net.mptcp.enabled=0 >/dev/null 2>&1 || true`,
		`  sysctl -w net.ipv4.tcp_migrate_req=0 >/dev/null 2>&1 || true`,
		`else`,
		`  [ -w /proc/sys/net/mptcp/enabled ] && echo 0 > /proc/sys/net/mptcp/enabled || true`,
		`  [ -w /proc/sys/net/ipv4/tcp_migrate_req ] && echo 0 > /proc/sys/net/ipv4/tcp_migrate_req || true`,
		`fi`,
	}, "\n")
}

func agentSystemdUnit() string {
	return `[Unit]
Description=Panel Agent
After=network-online.target docker.service
Wants=network-online.target

[Service]
Type=simple
EnvironmentFile=/etc/panel-agent/panel-agent.env
ExecStart=/usr/local/bin/panel-agent --srv
Restart=always
RestartSec=5s

[Install]
WantedBy=multi-user.target
`
}

// agentRestartScript restarts an already-installed panel-agent without touching
// the binary on disk. It is used when only configuration changes (certificates
// or the listen URL) need to be picked up.
func agentRestartScript() string {
	return strings.Join([]string{
		"set -eu",
		"systemctl stop panel-agent.service >/dev/null 2>&1 || true",
		`if command -v pkill >/dev/null 2>&1; then`,
		`  pkill -x panel-agent >/dev/null 2>&1 || true`,
		`  pkill -f '^/usr/local/bin/panel-agent($| )' >/dev/null 2>&1 || true`,
		`fi`,
		agentServiceStartScript(),
	}, "\n")
}

// agentServiceStartScript enables and starts panel-agent and waits until the
// service is active and listening on the default agent port.
func agentServiceStartScript() string {
	port := strconv.Itoa(defaultAgentPort)
	return strings.Join([]string{
		agentApplyMPTCPMitigationScript(),
		"systemctl daemon-reload",
		`if ! systemctl enable panel-agent.service; then`,
		`  echo "[panel] failed to enable panel-agent.service" >&2`,
		`  systemctl status panel-agent.service --no-pager -l >&2 || true`,
		`  exit 1`,
		`fi`,
		`if ! systemctl restart panel-agent.service; then`,
		`  echo "[panel] failed to restart panel-agent.service" >&2`,
		`  systemctl status panel-agent.service --no-pager -l >&2 || true`,
		`  journalctl -u panel-agent.service -n 80 --no-pager >&2 || true`,
		`  exit 1`,
		`fi`,
		`for i in 1 2 3 4 5 6 7 8 9 10; do`,
		`  systemctl is-active --quiet panel-agent.service && break`,
		`  sleep 1`,
		`done`,
		`if ! systemctl is-active --quiet panel-agent.service; then`,
		`  echo "[panel] panel-agent.service is not active after restart" >&2`,
		`  systemctl status panel-agent.service --no-pager -l >&2 || true`,
		`  journalctl -u panel-agent.service -n 80 --no-pager >&2 || true`,
		`  exit 1`,
		`fi`,
		`if command -v ss >/dev/null 2>&1; then`,
		`  listeners=""`,
		`  for i in 1 2 3 4 5 6 7 8 9 10 11 12 13 14 15; do`,
		`    listeners="$(ss -ltnp 'sport = :` + port + `' 2>/dev/null || true)"`,
		`    printf '%s\n' "$listeners" | grep -q LISTEN && break`,
		`    sleep 1`,
		`  done`,
		`  if ! printf '%s\n' "$listeners" | grep -q LISTEN; then`,
		`    echo "[panel] panel-agent did not open tcp/` + port + `" >&2`,
		`    systemctl status panel-agent.service --no-pager -l >&2 || true`,
		`    journalctl -u panel-agent.service -n 80 --no-pager >&2 || true`,
		`    exit 1`,
		`  fi`,
		`  if ! printf '%s\n' "$listeners" | grep -q panel-agent; then`,
		`    echo "[panel] tcp/` + port + ` listener did not expose a panel-agent process name; continuing with TLS certificate verification" >&2`,
		`    printf '%s\n' "$listeners" >&2`,
		`  fi`,
		`fi`,
		`echo "[panel] panel-agent service started"`,
	}, "\n")
}
func verifyRemoteAgentCertificateFile(ctx context.Context, runner remoteops.Runner, certificatePEM []byte) error {
	sum := sha256.Sum256(certificatePEM)
	script := strings.Join([]string{
		"set -eu",
		`if ! command -v sha256sum >/dev/null 2>&1; then`,
		`  echo "[panel] sha256sum is required to verify panel-agent certificate deployment" >&2`,
		`  exit 1`,
		`fi`,
		`actual="$(sha256sum ` + remoteops.ShellQuote(agentRemoteConfigDir+"/server.pem") + ` | awk '{print $1}')"`,
		`expected="` + fmt.Sprintf("%x", sum[:]) + `"`,
		`if [ "$actual" != "$expected" ]; then`,
		`  echo "[panel] deployed panel-agent certificate file does not match the newly issued certificate" >&2`,
		`  exit 1`,
		`fi`,
		`echo "[panel] panel-agent certificate file verified"`,
	}, "\n")
	_, err := runner.RunSudoLogged(ctx, script, agentDeployTimeout)
	return err
}

func verifyRemoteAgentServedCertificate(ctx context.Context, runner remoteops.Runner, bundle AgentCertificateBundle) error {
	info, err := agentsecurity.ParseCertificateInfo([]byte(bundle.Certificate))
	if err != nil {
		return err
	}
	endpoint := strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(bundle.AgentURL), "https://"), "http://")
	serverName := endpoint
	port := strconv.Itoa(defaultAgentPort)
	if host, urlPort, splitErr := net.SplitHostPort(endpoint); splitErr == nil {
		serverName = host
		port = urlPort
	}
	script := strings.Join([]string{
		"set -eu",
		`if ! command -v openssl >/dev/null 2>&1; then`,
		`  echo "[panel] openssl is required to verify the certificate served on tcp/` + port + `" >&2`,
		`  exit 1`,
		`fi`,
		`fingerprint="$(timeout 10 openssl s_client -connect 127.0.0.1:` + port + ` -servername ` + remoteops.ShellQuote(serverName) + ` -showcerts </dev/null 2>/dev/null | openssl x509 -noout -fingerprint -sha256 2>/dev/null | awk -F= '{print $2}' | tr -d ':' | tr '[:lower:]' '[:upper:]')"`,
		`expected="` + info.Fingerprint + `"`,
		`if [ -z "$fingerprint" ]; then`,
		`  echo "[panel] tcp/` + port + ` did not serve a readable TLS certificate" >&2`,
		`  exit 1`,
		`fi`,
		`if [ "$fingerprint" != "$expected" ]; then`,
		`  echo "[panel] tcp/` + port + ` is serving an unexpected certificate fingerprint: $fingerprint" >&2`,
		`  echo "[panel] expected newly issued certificate fingerprint: $expected" >&2`,
		`  exit 1`,
		`fi`,
		`echo "[panel] panel-agent served certificate verified"`,
	}, "\n")
	_, err = runner.RunSudoLogged(ctx, script, agentDeployTimeout)
	return err
}

func systemdQuote(value string) string {
	return `"` + strings.ReplaceAll(strings.ReplaceAll(value, `\`, `\\`), `"`, `\"`) + `"`
}

func firstNonEmpty(values ...string) string {
	for _, value := range values {
		if strings.TrimSpace(value) != "" {
			return value
		}
	}
	return ""
}

func removeString(values []string, target string) ([]string, bool) {
	out := make([]string, 0, len(values))
	changed := false
	for _, value := range values {
		if value == target {
			changed = true
			continue
		}
		out = append(out, value)
	}
	return out, changed
}

func isNotFoundError(err error) bool {
	var pe *panelerr.Error
	return errors.As(err, &pe) && pe.Code == "not_found"
}

// agentBundleArtifactFor resolves the compressed agent bundle and its
// precomputed checksum for the target platform of one server.
func (s *Service) agentBundleArtifactFor(ctx context.Context, srv Server) (agentBundleArtifact, error) {
	platform, err := s.agentTargetPlatform(ctx, srv)
	if err != nil {
		return agentBundleArtifact{}, err
	}
	artifact, ok := lookupAgentBundleArtifact(platform)
	if !ok {
		return agentBundleArtifact{}, panelerr.Validation("agent_binary_unavailable", "panel-agent binary is unavailable for "+platform)
	}
	return artifact, nil
}

func (s *Service) agentTargetPlatform(ctx context.Context, srv Server) (string, error) {
	osName := strings.ToLower(strings.TrimSpace(srv.Architecture.OS))
	arch := normalizeAgentArch(srv.Architecture.Arch)
	if arch == "" {
		arch = normalizeAgentArch(srv.Architecture.RawMachine)
	}
	if arch == "" && s.exec != nil {
		architecture, err := s.detectArchitectureInfo(ctx, serverTarget(srv))
		if err == nil {
			osName = architecture.OS
			arch = architecture.Arch
			_ = s.markArchitecture(ctx, srv.ID, architecture)
		}
	}
	if osName == "" {
		osName = "linux"
	}
	if osName != "linux" || arch == "" {
		return "", panelerr.Validation("agent_binary_unavailable", "panel-agent binary is unavailable for target architecture")
	}
	return osName + "-" + arch, nil
}

func normalizeAgentArch(value string) string {
	fields := strings.Fields(strings.ToLower(strings.TrimSpace(value)))
	if len(fields) == 0 {
		return ""
	}
	switch fields[0] {
	case "amd64", "x86_64":
		return "amd64"
	case "arm64", "aarch64":
		return "arm64"
	default:
		return ""
	}
}

func agentURLForPort(host string, port int) string {
	return "https://" + net.JoinHostPort(strings.TrimSpace(host), strconv.Itoa(port))
}

func agentDefaultURL(host string) string {
	return agentURLForPort(host, defaultAgentPort)
}

// agentDefaultURLFor returns the canonical agent URL for a server.
func agentDefaultURLFor(srv Server) string {
	return agentURLForPort(srv.Host, defaultAgentPort)
}

func serverHasAgentConfigured(current Server, nextTraits map[string]string) bool {
	return traitEnabled(current.Traits[agentcontract.TraitEnabled]) ||
		strings.TrimSpace(current.Traits[agentcontract.TraitURL]) != "" ||
		traitEnabled(nextTraits[agentcontract.TraitEnabled]) ||
		strings.TrimSpace(nextTraits[agentcontract.TraitURL]) != ""
}

func agentURL(srv Server) (string, bool) {
	if !traitEnabled(srv.Traits[agentcontract.TraitEnabled]) {
		return "", false
	}
	url := strings.TrimSpace(srv.Traits[agentcontract.TraitURL])
	if url == "" {
		return "", false
	}
	if !agentURLMatchesDefault(srv) {
		return "", false
	}
	return url, true
}

func configuredAgentURL(srv Server) (string, bool) {
	if !traitEnabled(srv.Traits[agentcontract.TraitEnabled]) {
		return "", false
	}
	url := strings.TrimSpace(srv.Traits[agentcontract.TraitURL])
	return url, url != ""
}

func agentURLMatchesDefault(srv Server) bool {
	url, ok := configuredAgentURL(srv)
	return ok && strings.TrimRight(url, "/") == agentDefaultURLFor(srv)
}

func isVirtualNetworkInterface(name string) bool {
	name = strings.ToLower(strings.TrimSpace(name))
	if name == "" || name == "lo" {
		return true
	}
	for _, prefix := range []string{
		"docker", "veth", "br-", "virbr", "cni", "flannel", "cali",
		"tun", "tap", "wg", "zt",
	} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

type serverTaskLogSink struct {
	tasks  *tasks.Service
	taskID string
}

func (s serverTaskLogSink) AppendLog(ctx context.Context, stream, line string) error {
	return s.tasks.AppendLog(ctx, s.taskID, stream, line)
}

func (s *Service) refreshServerTraits(ctx context.Context, taskID string, srv Server) error {
	target := serverTarget(srv)
	osInfo, err := s.detectOS(ctx, srv, target)
	if err != nil {
		return err
	}
	mode := privilegeMode(srv)
	sysTraits := map[string]string{}
	if osInfo.Supported {
		detected, traitsErr := s.detectSystemTraitsForServer(ctx, srv, target)
		if traitsErr == nil {
			sysTraits = detected
			if strings.EqualFold(strings.TrimSpace(sysTraits[agentcontract.TraitSystemRebootRequired]), "false") {
				delete(sysTraits, agentcontract.TraitSystemRebootRequiredPackages)
			}
			if bootID := normalizeBootID(sysTraits[agentcontract.TraitSystemBootID]); bootID != "" {
				sysTraits[agentcontract.TraitSystemBootID] = bootID
			} else {
				delete(sysTraits, agentcontract.TraitSystemBootID)
			}
		} else {
			_ = s.tasks.AppendLog(ctx, taskID, "system", "failed to detect system traits: "+traitsErr.Error())
			if status, statusErr := s.fetchUFWStatusSSH(ctx, srv); statusErr == nil {
				sysTraits["sys.ufw_installed"] = boolString(status.Installed)
				sysTraits["sys.ufw_active"] = boolString(status.Active)
			}
		}
	}
	applyDistroSystemTraits(osInfo, sysTraits)
	msg := ""
	if !osInfo.Supported {
		msg = "unsupported distribution"
	}
	return s.markCheck(ctx, srv.ID, true, osInfo, mode, sysTraits, msg)
}

func uniqueUFWRules(rules []remoteops.UFWRule) []remoteops.UFWRule {
	out := make([]remoteops.UFWRule, 0, len(rules))
	seen := map[string]struct{}{}
	for _, rule := range rules {
		key := strconv.Itoa(rule.Port) + "/" + strings.ToLower(rule.Protocol) + "/" + strings.ToLower(rule.From)
		if _, ok := seen[key]; ok {
			continue
		}
		seen[key] = struct{}{}
		out = append(out, rule)
	}
	return out
}

func normalizedTCPPort(port int) int {
	if port <= 0 || port > 65535 {
		return 22
	}
	return port
}

func traitEnabled(value string) bool {
	switch strings.ToLower(strings.TrimSpace(value)) {
	case "true", "1", "yes", "on":
		return true
	default:
		return false
	}
}

func applyDistroSystemTraits(osInfo linux.OSRelease, traits map[string]string) {
	if traits == nil {
		return
	}
	if osInfo.Supported {
		traits["sys.os"] = strings.ToLower(osInfo.ID + "-" + osInfo.VersionID)
	}
	if adapter, ok := linux.AdapterFor(osInfo); ok {
		traits["sys.ufw_supported"] = boolString(adapter.SupportsUFW())
	} else if osInfo.ID != "" || osInfo.VersionID != "" || osInfo.PrettyName != "" {
		traits["sys.ufw_supported"] = "false"
	}
}

func (s *Service) markCheck(ctx context.Context, serverID string, reachable bool, osInfo linux.OSRelease, privilegeMode string, sysTraits map[string]string, msg string) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	passwordless := privilegeMode == sshx.PrivilegeModeSudo
	var sudoCheckedAt any = now
	if privilegeMode == sshx.PrivilegeModeRoot {
		sudoCheckedAt = nil
	}

	// 首先拉取已有的 traits (包含用户打的 custom.env 等自定义特征)
	current, err := s.loadServerTraits(ctx, serverID)
	if err != nil {
		return err
	}

	// 剔除之前可刷新的 sys. 特征，用本次新探测到的 sysTraits 覆盖。
	for k := range current {
		if strings.HasPrefix(k, "sys.") {
			delete(current, k)
		}
	}
	for k, v := range sysTraits {
		current[k] = v
	}

	traitsJSON, _ := json.Marshal(current)

	return orm.New(s.db).From("servers").Where("id=?", serverID).UpdateColumns(ctx, map[string]any{
		"reachable":                 reachable,
		"os_id":                     osInfo.ID,
		"os_version_id":             osInfo.VersionID,
		"os_pretty_name":            osInfo.PrettyName,
		"os_supported":              osInfo.Supported,
		"sudo_passwordless":         passwordless,
		"sudo_last_checked_at":      sudoCheckedAt,
		"privilege_mode":            privilegeMode,
		"privilege_last_checked_at": now,
		"last_checked_at":           now,
		"traits":                    string(traitsJSON),
		"last_error":                msg,
		"updated_at":                now,
	})
}

func serverTarget(srv Server) sshx.Target {
	return Target(srv)
}

// detectPrivilege 探测目标节点的特权模式（SSH-OPS-003）：
//   - id -u 成功且输出 0 -> root，不再探测 sudo；
//   - id -u 成功且非 0 -> 用 sudo -n true 判定 passwordless_sudo；
//   - sudo -n true 以“命令非零退出”（Code=remote_command_failed）失败 -> 确定的 none；
//   - 其它任何执行错误都是“结论未知”，返回空 mode 和错误，绝不回落为 none，
//     避免一次瞬时 SSH 失败把 root 节点永久降级。
func (s *Service) detectPrivilege(ctx context.Context, target sshx.Target) (string, error) {
	rootResult, rootErr := s.exec.Exec(ctx, target, sshx.CommandSpec{Command: "id -u", Timeout: connectivitySudoTimeout})
	if rootErr != nil {
		return "", rootErr
	}
	if strings.TrimSpace(rootResult.Stdout) == "0" {
		return sshx.PrivilegeModeRoot, nil
	}
	target.PrivilegeMode = sshx.PrivilegeModeSudo
	sudoResult, sudoErr := s.exec.ExecSudo(ctx, target, sshx.CommandSpec{Command: "true", Timeout: connectivitySudoTimeout})
	if sudoErr == nil {
		if sudoResult.ExitCode == 0 {
			return sshx.PrivilegeModeSudo, nil
		}
		return sshx.PrivilegeModeNone, nil
	}
	var panelErr *panelerr.Error
	if errors.As(sudoErr, &panelErr) && panelErr.Code == "remote_command_failed" {
		// sudo 存在但拒绝免密执行：这是确定的“无特权”结论。
		return sshx.PrivilegeModeNone, sudoErr
	}
	return "", sudoErr
}

func validateSave(req SaveRequest) error {
	if strings.TrimSpace(req.Name) == "" || strings.TrimSpace(req.CredentialID) == "" {
		return panelerr.Validation("server_invalid", "Server name and credentialId are required")
	}
	if err := validateServerAddress(req); err != nil {
		return err
	}
	if req.Port <= 0 || req.Port > 65535 {
		return panelerr.Validation("server_port_invalid", "Server port must be between 1 and 65535")
	}
	if strings.TrimSpace(normalizeDockerHost(req.DockerHost)) == "" {
		return panelerr.Validation("server_docker_host_required", "Docker host is required")
	}
	return nil
}

func validateProbe(req SaveRequest) error {
	if strings.TrimSpace(req.CredentialID) == "" {
		return panelerr.Validation("server_invalid", "Server credentialId is required")
	}
	if err := validateServerAddress(req); err != nil {
		return err
	}
	if req.Port <= 0 || req.Port > 65535 {
		return panelerr.Validation("server_port_invalid", "Server port must be between 1 and 65535")
	}
	return nil
}

func validateServerAddress(req SaveRequest) error {
	if strings.TrimSpace(req.Host) != "" {
		return panelerr.Validation("server_host_derived", "Server host is derived from ipv4/ipv6 and cannot be set directly")
	}
	ipv4 := strings.TrimSpace(req.IPv4)
	ipv6 := strings.TrimSpace(req.IPv6)
	if ipv4 == "" && ipv6 == "" {
		return panelerr.Validation("server_address_required", "At least one of ipv4 or ipv6 is required")
	}
	if ipv4 != "" {
		parsed := net.ParseIP(ipv4)
		if parsed == nil || parsed.To4() == nil {
			return panelerr.Validation("server_ipv4_invalid", "ipv4 must be a valid IPv4 address")
		}
	}
	if ipv6 != "" {
		parsed := net.ParseIP(ipv6)
		if parsed == nil || parsed.To4() != nil {
			return panelerr.Validation("server_ipv6_invalid", "ipv6 must be a valid IPv6 address")
		}
	}
	return nil
}

func derivedServerHost(req SaveRequest) string {
	if strings.TrimSpace(req.IPv4) != "" {
		return strings.TrimSpace(req.IPv4)
	}
	return strings.TrimSpace(req.IPv6)
}

// SplitAddress maps a connection address into ipv4/ipv6 literals. Hostnames
// intentionally return empty values: server addresses must be IP literals.
func SplitAddress(value string) (ipv4, ipv6 string) {
	parsed := net.ParseIP(strings.TrimSpace(value))
	if parsed == nil {
		return "", ""
	}
	if parsed.To4() != nil {
		return parsed.String(), ""
	}
	return "", parsed.String()
}

func normalizeDockerHost(value string) string {
	value = strings.TrimSpace(value)
	if value == "" {
		return agentcontract.DefaultDockerHost
	}
	return value
}

func normalizeServerVariables(variables, traits map[string]string) map[string]string {
	out := map[string]string{}
	for key, value := range variables {
		key = strings.TrimSpace(key)
		if key != "" {
			out[key] = value
		}
	}
	for key, value := range traits {
		if strings.HasPrefix(key, "custom.") {
			if _, exists := out[strings.TrimPrefix(key, "custom.")]; !exists {
				out[strings.TrimPrefix(key, "custom.")] = value
			}
		}
	}
	return out
}

func boolString(v bool) string {
	if v {
		return "true"
	}
	return "false"
}
