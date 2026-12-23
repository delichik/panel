package server

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
	id "panel/internal/platform/identity"
	"panel/internal/platform/logging"

	"go.uber.org/zap"
)

func (s *Service) Create(ctx context.Context, req SaveRequest) (Server, error) {
	if err := validateSave(req); err != nil {
		return Server{}, err
	}
	if err := s.validateServerCredentialUsage(ctx, req.CredentialID); err != nil {
		return Server{}, err
	}
	serverID := id.New("srv")
	proxy, err := s.validateProxySave(ctx, serverID, req, nil)
	if err != nil {
		return Server{}, err
	}
	now := time.Now().UTC()
	srv := Server{
		ID:           serverID,
		Name:         req.Name,
		Host:         derivedServerHost(req),
		IPv4:         strings.TrimSpace(req.IPv4),
		IPv6:         strings.TrimSpace(req.IPv6),
		Port:         req.Port,
		SSHUsername:  req.SSHUsername,
		CredentialID: req.CredentialID,
		DockerHost:   normalizeDockerHost(req.DockerHost),
		Traits:       map[string]string{},
		Variables:    normalizeServerVariables(req.Variables, map[string]string{}),
		Notes:        req.Notes,
		CreatedAt:    now,
		UpdatedAt:    now,

		ProxyMode:                proxy.mode,
		TunnelServerID:           proxy.tunnelServerID,
		Socks5Address:            proxy.socks5Address,
		Socks5Username:           proxy.socks5Username,
		Socks5PasswordCiphertext: proxy.socks5PasswordCiphertext,
	}
	if srv.Traits == nil {
		srv.Traits = map[string]string{}
	}
	if err := s.repo.Insert(ctx, srv); err != nil {
		return Server{}, err
	}
	s.noteProxyConfigured(proxy.mode)
	if s.exec != nil {
		task, err := s.EnsureInitialInfoTask(ctx, srv.ID, true)
		if err != nil {
			// 记录一旦写入就不再由系统自动删除；派发失败时保留记录并标记失败态，供用户重试、编辑或自行删除。
			_ = s.recordReachability(ctx, srv.ID, false, false, "initial server task could not be started: "+err.Error())
			return Server{}, err
		}
		srv.InitialTaskID = task.ID
	}
	return srv, nil
}

func (s *Service) validateServerCredentialUsage(ctx context.Context, credentialID string) error {
	if s.db == nil {
		return nil
	}
	var usagesRaw string
	err := s.db.QueryRowContext(ctx, `SELECT COALESCE(NULLIF(usages_json, ''), '["ssh"]') FROM credentials WHERE id = ?`, strings.TrimSpace(credentialID)).Scan(&usagesRaw)
	if err == sql.ErrNoRows {
		return nil // let FK or credential lookup handle missing ID if tests use fake repos
	}
	if err != nil {
		return err
	}
	var usages []string
	if err := json.Unmarshal([]byte(usagesRaw), &usages); err != nil || len(usages) == 0 {
		return nil
	}
	for _, u := range usages {
		if u == "ssh" {
			return nil
		}
	}
	return panelerr.Validation("credential_usage_incompatible", "Selected credential is not enabled for SSH access")
}

func (s *Service) Update(ctx context.Context, serverID string, req SaveRequest) (Server, error) {
	if err := validateSave(req); err != nil {
		return Server{}, err
	}
	if err := s.validateServerCredentialUsage(ctx, req.CredentialID); err != nil {
		return Server{}, err
	}
	current, err := s.Get(ctx, serverID)
	if err != nil {
		return Server{}, err
	}
	proxy, err := s.validateProxySave(ctx, serverID, req, &current)
	if err != nil {
		return Server{}, err
	}
	nextHost := derivedServerHost(req)
	nextIPv4 := strings.TrimSpace(req.IPv4)
	nextIPv6 := strings.TrimSpace(req.IPv6)
	previousIPv4 := strings.TrimSpace(current.IPv4)
	previousIPv6 := strings.TrimSpace(current.IPv6)
	nextAgentURL := agentURLForPort(nextHost, defaultAgentPort)
	hostChanged := strings.TrimSpace(current.Host) != nextHost
	if hostChanged && serverHasAgentConfigured(current, current.Traits) {
		current.Traits[agentcontract.TraitEnabled] = "true"
		current.Traits[agentcontract.TraitURL] = nextAgentURL
		current.Traits[agentcontract.TraitStatus] = agentcontract.StatusIncompatible
		current.Traits[agentcontract.TraitLastError] = "server host changed; agent redeployment required"
		delete(current.Traits, agentcontract.TraitCertificateFingerprint)
		delete(current.Traits, agentcontract.TraitCertificateNotBefore)
		delete(current.Traits, agentcontract.TraitCertificateNotAfter)
	} else if serverHasAgentConfigured(current, current.Traits) &&
		strings.TrimSpace(current.Traits[agentcontract.TraitURL]) != nextAgentURL {
		// The agent's reachable URL changed (e.g. a NAT external port was set).
		// No redeployment is required — the provider maps the public port to the
		// internal 9786 — but the panel must reconnect to the new endpoint.
		current.Traits[agentcontract.TraitEnabled] = "true"
		current.Traits[agentcontract.TraitURL] = nextAgentURL
		current.Traits[agentcontract.TraitStatus] = agentcontract.StatusIncompatible
		current.Traits[agentcontract.TraitLastError] = "agent URL changed; reconnecting"
	}
	current.Name = req.Name
	current.Host = nextHost
	current.IPv4 = nextIPv4
	current.IPv6 = nextIPv6
	current.Port = req.Port
	current.SSHUsername = req.SSHUsername
	current.CredentialID = req.CredentialID
	current.DockerHost = normalizeDockerHost(req.DockerHost)
	current.Variables = normalizeServerVariables(req.Variables, current.Traits)
	current.Notes = req.Notes
	current.UpdatedAt = time.Now().UTC()
	current.ProxyMode = proxy.mode
	current.TunnelServerID = proxy.tunnelServerID
	current.Socks5Address = proxy.socks5Address
	current.Socks5Username = proxy.socks5Username
	current.Socks5PasswordCiphertext = proxy.socks5PasswordCiphertext
	if err := s.repo.Update(ctx, current); err != nil {
		return Server{}, err
	}
	s.noteProxyConfigured(proxy.mode)
	if s.exec != nil {
		// The server is already persisted. A failed connectivity probe only
		// marks the server unreachable (TestConnectivity records that) and must
		// not fail the update or skip the DNS sync below.
		if _, err := s.TestConnectivity(ctx, serverID); err != nil {
			logging.From(ctx).Warn("server update connectivity probe failed", zap.String("server_id", serverID), zap.Error(err))
		}
	}
	s.notifyDNSSync(ctx, serverID, previousIPv4 != nextIPv4 || previousIPv6 != nextIPv6)
	return s.Get(ctx, serverID)
}

func (s *Service) Delete(ctx context.Context, serverID string) error {
	return s.deleteLocal(ctx, serverID, "")
}

func (s *Service) deleteLocal(ctx context.Context, serverID, exceptTaskID string) error {
	if s.tasks != nil {
		if _, err := s.tasks.CancelByServerExcept(ctx, serverID, exceptTaskID, "Task cancelled because the server was removed"); err != nil {
			return err
		}
	}
	var disabledApps []disabledAppNotice
	if err := orm.WithTx(ctx, s.db, func(tx *sql.Tx) error {
		// 引用修剪必须与删除同事务：留下悬空引用会让应用删除、设施渲染等后续
		// 操作永久失败，而 jobs 的 RESTRICT 外键会直接让删除本身失败。
		notices, err := s.cleanupServerReferences(ctx, tx, serverID)
		if err != nil {
			return err
		}
		res, err := orm.RawExec(ctx, tx, `DELETE FROM servers WHERE id=?`, serverID)
		if err != nil {
			return err
		}
		affected, _ := res.RowsAffected()
		if affected == 0 {
			return panelerr.NotFound("server")
		}
		disabledApps = notices
		return nil
	}); err != nil {
		return err
	}
	emitDisabledAppNotices(ctx, serverID, disabledApps)
	if s.serverReferenceReconciler != nil {
		// 引用已随删除事务修剪，设施侧只需重新渲染，避免继续使用旧配置。
		if err := s.serverReferenceReconciler.ReconcileAfterServerRemoved(ctx, serverID); err != nil {
			logging.From(ctx).Warn("server reference reconcile failed", zap.String("server_id", serverID), zap.Error(err))
		}
	}
	if s.metricsDB != nil {
		const batchSize int64 = 1000
		for {
			if err := ctx.Err(); err != nil {
				return err
			}
			res, err := orm.RawExec(ctx, s.metricsDB, `DELETE FROM metrics_snapshots WHERE id IN (SELECT id FROM metrics_snapshots WHERE server_id=? LIMIT ?)`, serverID, batchSize)
			if err != nil {
				return err
			}
			deleted, err := res.RowsAffected()
			if err != nil {
				return err
			}
			if deleted < batchSize {
				break
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-time.After(5 * time.Millisecond):
			}
		}
	}
	if s.agentKeys != nil {
		// ID-unique asset naming keeps an orphan harmless, so cleanup failure
		// must not turn an already-committed delete into a reported failure.
		if err := s.agentKeys.DeleteAgentServerCertificate(ctx, serverID); err != nil {
			logging.From(ctx).Warn("agent server certificate cleanup failed", zap.String("server_id", serverID), zap.Error(err))
		}
	}
	if s.tasks != nil {
		// Post-commit cancel is best-effort: the first CancelByServer already ran
		// before the AppDB delete. A second failure must not report delete as
		// failed after the server row is gone (SRV-DEL-004/005 retry → 404).
		if _, err := s.tasks.CancelByServerExcept(ctx, serverID, exceptTaskID, "Task cancelled because the server was removed"); err != nil {
			logging.From(ctx).Warn("post-delete task cancel failed", zap.String("server_id", serverID), zap.Error(err))
		}
	}
	s.notifyDNSSync(ctx, serverID, true)
	return nil
}

// removeServerFromApplicationTargets 修剪应用的部署节点，并返回显式把该节点
// 列为部署目标的应用。
//
// 修剪部署节点属于应用配置变化，必须在同一删除事务中递增对应应用的 version
// 和配置 updated_at。
func (s *Service) removeServerFromApplicationTargets(ctx context.Context, tx *sql.Tx, serverID string) ([]string, error) {
	var rows []models.Application
	if err := orm.New(tx).From("applications").Where("deployment_server_ids_json<>?", "").All(ctx, &rows); err != nil {
		return nil, err
	}
	type update struct {
		id  string
		raw string
	}
	updates := []update{}
	affected := []string{}
	for _, app := range rows {
		next, changed := removeString(app.DeploymentServerIDsJSON, serverID)
		if !changed {
			continue
		}
		encoded, err := json.Marshal(next)
		if err != nil {
			return nil, err
		}
		updates = append(updates, update{id: app.ID, raw: string(encoded)})
		affected = append(affected, app.ID)
	}
	for _, item := range updates {
		if _, err := orm.RawExec(ctx, tx, `UPDATE applications SET version=version+1,deployment_server_ids_json=?,updated_at=? WHERE id=?`, item.raw, time.Now().UTC().Format(time.RFC3339Nano), item.id); err != nil {
			return nil, err
		}
	}
	return affected, nil
}

func (s *Service) List(ctx context.Context) ([]Server, error) {
	out, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	all := serverByID(out)
	for i := range out {
		s.decorateServerProxy(&out[i], all)
		out[i] = s.prepareServerForRead(ctx, out[i])
	}
	return out, nil
}

func (s *Service) ListSummaries(ctx context.Context) ([]ServerSummary, error) {
	out, err := s.repo.ListSummaries(ctx)
	if err != nil {
		return nil, err
	}
	all, err := s.repo.List(ctx)
	if err != nil {
		return nil, err
	}
	byID := serverByID(all)
	localBootID := readLocalBootID()
	for i := range out {
		s.decorateSummaryProxy(&out[i], byID)
		if full, ok := byID[out[i].ID]; ok {
			out[i].IsPanelHost = isPanelHostBootID(localBootID, full.Traits[agentcontract.TraitSystemBootID])
		}
	}
	return out, nil
}

func (s *Service) ListSummaryPage(ctx context.Context, page, pageSize int, query string) (httpx.ListPage[ServerSummary], error) {
	result, err := s.repo.ListSummaryPage(ctx, page, pageSize, query)
	if err != nil {
		return httpx.ListPage[ServerSummary]{}, err
	}
	all, err := s.repo.List(ctx)
	if err != nil {
		return httpx.ListPage[ServerSummary]{}, err
	}
	byID := serverByID(all)
	localBootID := readLocalBootID()
	for i := range result.Items {
		s.decorateSummaryProxy(&result.Items[i], byID)
		if full, ok := byID[result.Items[i].ID]; ok {
			result.Items[i].IsPanelHost = isPanelHostBootID(localBootID, full.Traits[agentcontract.TraitSystemBootID])
		}
	}
	return result, nil
}

func (s *Service) Get(ctx context.Context, serverID string) (Server, error) {
	srv, err := s.repo.Get(ctx, serverID)
	if err != nil {
		return Server{}, err
	}
	all, listErr := s.repo.List(ctx)
	if listErr != nil {
		// 读取派生代理状态失败不应让单台服务器读取整体失败；退化为只含自身的
		// 视图（隧道名缺失、悬空引用按失效处理）。
		all = []Server{srv}
	}
	s.decorateServerProxy(&srv, serverByID(all))
	return s.prepareServerForRead(ctx, srv), nil
}

func serverByID(servers []Server) map[string]Server {
	out := make(map[string]Server, len(servers))
	for _, srv := range servers {
		out[srv.ID] = srv
	}
	return out
}
