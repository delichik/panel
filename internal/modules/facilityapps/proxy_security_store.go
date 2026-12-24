package facilityapps

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"net/http"
	"net/netip"
	"sort"
	"strconv"
	"strings"
	"time"

	agentclient "panel/internal/agent/client"
	"panel/internal/modules/applications"
	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
)

const (
	proxySecurityBansPath          = "nginx/security-bans.conf"
	proxySecurityBansContainerPath = "/etc/panel-nginx/security-bans.conf"
	proxySecurityDefaultLimit      = 200
	proxySecurityMaxLimit          = 500
	proxySecurityBanSourceAuto     = "auto"
	proxySecurityBanSourceManual   = "manual"
	proxySecurityBanReloadGap      = 5 * time.Second
)

// ProxySecurityEventDTO is the API representation of one aggregated threat row.
type ProxySecurityEventDTO struct {
	ID               string    `json:"id"`
	ServerID         string    `json:"serverId"`
	ServerName       string    `json:"serverName,omitempty"`
	ClientIP         string    `json:"clientIp"`
	Category         string    `json:"category"`
	Domain           string    `json:"domain,omitempty"`
	SamplePath       string    `json:"samplePath,omitempty"`
	LastStatus       int       `json:"lastStatus"`
	HitCount         int64     `json:"hitCount"`
	ThresholdReached bool      `json:"thresholdReached"`
	Ignored          bool      `json:"ignored"`
	Banned           bool      `json:"banned"`
	FirstSeenAt      time.Time `json:"firstSeenAt"`
	LastSeenAt       time.Time `json:"lastSeenAt"`
	UpdatedAt        time.Time `json:"updatedAt"`
}

// ProxySecuritySummary summarizes current threat events and active bans.
type ProxySecuritySummary struct {
	ActiveBans     int              `json:"activeBans"`
	AutoBans       int              `json:"autoBans"`
	ManualBans     int              `json:"manualBans"`
	SuspiciousIPs  int              `json:"suspiciousIps"`
	TotalHits      int64            `json:"totalHits"`
	CategoryCounts map[string]int64 `json:"categoryCounts"`
}

// ProxySecurityEventsResponse wraps the events list and summary counters.
type ProxySecurityEventsResponse struct {
	Events  []ProxySecurityEventDTO `json:"events"`
	Summary ProxySecuritySummary    `json:"summary"`
}

// ProxyIPBanDTO is the API representation of one active or permanent IP ban.
type ProxyIPBanDTO struct {
	ID        string     `json:"id"`
	IPCidr    string     `json:"ipCidr"`
	Source    string     `json:"source"`
	Category  string     `json:"category,omitempty"`
	ServerID  string     `json:"serverId,omitempty"`
	Domain    string     `json:"domain,omitempty"`
	Note      string     `json:"note,omitempty"`
	ExpiresAt *time.Time `json:"expiresAt,omitempty"`
	CreatedAt time.Time  `json:"createdAt"`
	UpdatedAt time.Time  `json:"updatedAt"`
}

// CreateProxyIPBanInput creates or replaces a manual IP/CIDR ban.
// DurationSeconds == 0 means permanent.
type CreateProxyIPBanInput struct {
	IPCidr          string `json:"ipCidr"`
	DurationSeconds int    `json:"durationSeconds"`
	Category        string `json:"category,omitempty"`
	Domain          string `json:"domain,omitempty"`
	Note            string `json:"note,omitempty"`
}

// SetSecurityEventIgnoredInput toggles ignore state for one threat event.
type SetSecurityEventIgnoredInput struct {
	Ignored bool `json:"ignored"`
}

// SetSecurityDB attaches the dedicated security.db handle used for proxy
// threat observations and dynamic IP bans.
func (s *Service) SetSecurityDB(db *sql.DB) {
	s.securityDB = db
}

func proxySecurityEventID(serverID, clientIP, category string) string {
	sum := sha256.Sum256([]byte(strings.TrimSpace(serverID) + "\x00" + strings.TrimSpace(clientIP) + "\x00" + strings.TrimSpace(category)))
	return hex.EncodeToString(sum[:12])
}

func proxyIPBanID(ipCidr string) string {
	sum := sha256.Sum256([]byte("ban\x00" + strings.TrimSpace(ipCidr)))
	return hex.EncodeToString(sum[:12])
}

// ReportProxySecurityConfig builds the per-gateway Agent detection config pushed
// over the report stream.
func (s *Service) ReportProxySecurityConfig(ctx context.Context, serverID string) (*agentclient.ProxySecurityReportConfig, error) {
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return nil, err
	}
	settings := cfg.Settings.resolved()
	threat := settings.ThreatDetection
	if !threat.Enabled || !containsString(cfg.DeploymentServers, serverID) {
		return &agentclient.ProxySecurityReportConfig{Enabled: false, ContainerName: proxyContainerName}, nil
	}
	rules := make([]agentclient.ProxySecurityRuleReportConfig, 0, len(threat.Rules))
	anyActive := false
	for _, rule := range threat.Rules {
		if rule.Mode != applications.ThreatModeOff {
			anyActive = true
		}
		rules = append(rules, agentclient.ProxySecurityRuleReportConfig{
			Category:           rule.Category,
			Mode:               rule.Mode,
			Threshold:          rule.Threshold,
			WindowSeconds:      rule.WindowSeconds,
			BanDurationSeconds: rule.BanDurationSeconds,
		})
	}
	if !anyActive {
		return &agentclient.ProxySecurityReportConfig{Enabled: false, ContainerName: proxyContainerName}, nil
	}
	ignored := s.collectIgnoredIPs(ctx, settings)
	return &agentclient.ProxySecurityReportConfig{
		Enabled:        true,
		ContainerName:  proxyContainerName,
		Rules:          rules,
		IgnoredIPs:     ignored,
		SkipPrivateIPs: threat.SkipPrivateIPs,
	}, nil
}

func (s *Service) collectIgnoredIPs(ctx context.Context, settings FacilityProxySettings) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0)
	add := func(value string) {
		value = strings.TrimSpace(value)
		if value == "" {
			return
		}
		if _, ok := seen[value]; ok {
			return
		}
		seen[value] = struct{}{}
		out = append(out, value)
	}
	if settings.RealIP.Enabled {
		for _, entry := range settings.RealIP.TrustedProxies {
			add(entry)
		}
	}
	if settings.IPAccess.Mode == applications.IPAccessModeAllowlist {
		for _, entry := range settings.IPAccess.Entries {
			add(entry)
		}
	}
	if s.securityDB != nil {
		rows, err := s.securityDB.QueryContext(ctx, `SELECT DISTINCT client_ip FROM proxy_security_events WHERE ignored=1 LIMIT 512`)
		if err == nil {
			defer rows.Close()
			for rows.Next() {
				var ip string
				if scanErr := rows.Scan(&ip); scanErr == nil {
					add(ip)
				}
			}
		}
	}
	sort.Strings(out)
	return out
}

// SaveReportedProxySecurityEvents persists aggregated threat observations from
// an Agent report stream and applies per-category auto-ban rules when enabled.
func (s *Service) SaveReportedProxySecurityEvents(ctx context.Context, serverID string, events []agentclient.ProxySecurityEvent) error {
	if s.securityDB == nil || len(events) == 0 {
		return nil
	}
	cfg, err := s.loadConfig(ctx)
	if err != nil {
		return err
	}
	settings := cfg.Settings.resolved()
	threat := settings.ThreatDetection
	if !threat.Enabled {
		return nil
	}
	now := time.Now().UTC()
	nowText := formatTime(now)
	banReloadNeeded := false
	ignoredCheck := s.buildSafeIPMatcher(settings)

	for _, ev := range events {
		clientIP := strings.TrimSpace(ev.ClientIP)
		category := strings.ToLower(strings.TrimSpace(ev.Category))
		if clientIP == "" || !applications.IsValidThreatCategory(category) || ev.HitCount <= 0 {
			continue
		}
		addr, parseErr := netip.ParseAddr(clientIP)
		if parseErr != nil {
			continue
		}
		clientIP = addr.Unmap().String()
		firstAt := now
		if ev.FirstSeenUnix > 0 {
			firstAt = time.Unix(ev.FirstSeenUnix, 0).UTC()
		}
		lastAt := now
		if ev.LastSeenUnix > 0 {
			lastAt = time.Unix(ev.LastSeenUnix, 0).UTC()
		}
		id := proxySecurityEventID(serverID, clientIP, category)
		samplePath := truncateSafe(ev.SamplePath, 160)
		domain := truncateSafe(strings.ToLower(strings.TrimSpace(ev.Domain)), 255)
		reached := 0
		if ev.ThresholdReached {
			reached = 1
		}
		_, err := s.securityDB.ExecContext(ctx, `INSERT INTO proxy_security_events(
			id, server_id, client_ip, category, domain, sample_path, last_status, hit_count, threshold_reached, ignored, first_seen_at, last_seen_at, updated_at
		) VALUES(?,?,?,?,?,?,?,?,?,0,?,?,?)
		ON CONFLICT(id) DO UPDATE SET
			domain=CASE WHEN excluded.domain<>'' THEN excluded.domain ELSE proxy_security_events.domain END,
			sample_path=CASE WHEN excluded.sample_path<>'' THEN excluded.sample_path ELSE proxy_security_events.sample_path END,
			last_status=excluded.last_status,
			hit_count=proxy_security_events.hit_count + excluded.hit_count,
			threshold_reached=CASE WHEN excluded.threshold_reached=1 THEN 1 ELSE proxy_security_events.threshold_reached END,
			last_seen_at=CASE WHEN excluded.last_seen_at>proxy_security_events.last_seen_at THEN excluded.last_seen_at ELSE proxy_security_events.last_seen_at END,
			updated_at=excluded.updated_at`,
			id, serverID, clientIP, category, domain, samplePath, ev.LastStatus, ev.HitCount, reached, formatTime(firstAt), formatTime(lastAt), nowText,
		)
		if err != nil {
			return err
		}

		// Evaluate per-category auto-ban rule.
		if !ev.ThresholdReached {
			continue
		}
		rule, ok := threat.RuleFor(category)
		if !ok || rule.Mode != applications.ThreatModeAutoBan {
			continue
		}
		if ignoredCheck(addr.Unmap()) {
			continue
		}
		// Never auto-ban an IP marked ignored on any category.
		var ignoredCount int
		_ = s.securityDB.QueryRowContext(ctx, `SELECT COUNT(*) FROM proxy_security_events WHERE client_ip=? AND ignored=1`, clientIP).Scan(&ignoredCount)
		if ignoredCount > 0 {
			continue
		}
		created, banErr := s.upsertAutoBan(ctx, clientIP, category, serverID, domain, time.Duration(rule.BanDurationSeconds)*time.Second, now)
		if banErr == nil && created {
			banReloadNeeded = true
		}
	}

	if pruned, _ := s.PruneExpiredProxySecurity(ctx, threat.RetentionDays); pruned {
		banReloadNeeded = true
	}
	if banReloadNeeded {
		s.scheduleBanReload(ctx)
	}
	return nil
}

func (s *Service) upsertAutoBan(ctx context.Context, clientIP, category, serverID, domain string, duration time.Duration, now time.Time) (bool, error) {
	id := proxyIPBanID(clientIP)
	expiresAt := now.Add(duration)
	nowText := formatTime(now)
	expText := formatTime(expiresAt)

	var existingSource string
	var existingExp sql.NullString
	err := s.securityDB.QueryRowContext(ctx, `SELECT source, expires_at FROM proxy_ip_bans WHERE ip_cidr=?`, clientIP).Scan(&existingSource, &existingExp)
	if err == nil {
		// Never downgrade a manual or permanent ban to an expiring auto ban.
		if existingSource == proxySecurityBanSourceManual || !existingExp.Valid || strings.TrimSpace(existingExp.String) == "" {
			return false, nil
		}
		prevExp := parseTime(existingExp.String)
		if prevExp.After(now) {
			// Already actively banned; extend silently without triggering extra reload.
			if expiresAt.After(prevExp) {
				_, _ = s.securityDB.ExecContext(ctx, `UPDATE proxy_ip_bans SET expires_at=?, updated_at=? WHERE ip_cidr=?`, expText, nowText, clientIP)
			}
			return false, nil
		}
		_, err = s.securityDB.ExecContext(ctx, `UPDATE proxy_ip_bans SET source=?, category=?, server_id=?, domain=?, expires_at=?, updated_at=? WHERE ip_cidr=?`,
			proxySecurityBanSourceAuto, category, serverID, domain, expText, nowText, clientIP)
		return err == nil, err
	}
	if err != sql.ErrNoRows {
		return false, err
	}
	_, err = s.securityDB.ExecContext(ctx, `INSERT INTO proxy_ip_bans(id, ip_cidr, source, category, server_id, domain, note, expires_at, created_at, updated_at)
		VALUES(?,?,?,?,?,?,'',?,?,?)`,
		id, clientIP, proxySecurityBanSourceAuto, category, serverID, domain, expText, nowText, nowText)
	return err == nil, err
}

func (s *Service) buildSafeIPMatcher(settings FacilityProxySettings) func(netip.Addr) bool {
	addrs := map[netip.Addr]struct{}{}
	prefixes := make([]netip.Prefix, 0)
	addList := func(items []string) {
		for _, item := range items {
			item = strings.TrimSpace(item)
			if item == "" {
				continue
			}
			if strings.Contains(item, "/") {
				if p, err := netip.ParsePrefix(item); err == nil {
					prefixes = append(prefixes, p.Masked())
				}
				continue
			}
			if a, err := netip.ParseAddr(item); err == nil {
				addrs[a.Unmap()] = struct{}{}
			}
		}
	}
	if settings.RealIP.Enabled {
		addList(settings.RealIP.TrustedProxies)
	}
	if settings.IPAccess.Mode == applications.IPAccessModeAllowlist {
		addList(settings.IPAccess.Entries)
	}
	skipPrivate := settings.ThreatDetection.SkipPrivateIPs
	return func(addr netip.Addr) bool {
		addr = addr.Unmap()
		if addr.IsLoopback() || addr.IsUnspecified() || addr.IsLinkLocalUnicast() {
			return true
		}
		if skipPrivate && addr.IsPrivate() {
			return true
		}
		if _, ok := addrs[addr]; ok {
			return true
		}
		for _, prefix := range prefixes {
			if prefix.Contains(addr) {
				return true
			}
		}
		return false
	}
}

func (s *Service) scheduleBanReload(ctx context.Context) {
	s.banReloadMu.Lock()
	now := time.Now().UTC()
	if !s.lastBanReload.IsZero() && now.Sub(s.lastBanReload) < proxySecurityBanReloadGap {
		s.banReloadMu.Unlock()
		return
	}
	s.lastBanReload = now
	s.banReloadMu.Unlock()
	_ = s.triggerReverseProxyReconcile(ctx, "facility_app", nil, nil)
}

// ActiveBanEntries returns active non-expired IP/CIDR bans sorted stably for
// nginx rendering.
func (s *Service) ActiveBanEntries(ctx context.Context) []string {
	if s.securityDB == nil {
		return nil
	}
	nowText := formatTime(time.Now().UTC())
	rows, err := s.securityDB.QueryContext(ctx, `SELECT ip_cidr FROM proxy_ip_bans WHERE expires_at IS NULL OR expires_at = '' OR expires_at > ? ORDER BY ip_cidr ASC`, nowText)
	if err != nil {
		return nil
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var entry string
		if err := rows.Scan(&entry); err != nil {
			continue
		}
		entry = strings.TrimSpace(entry)
		if entry != "" {
			out = append(out, entry)
		}
	}
	return out
}

func renderSecurityBansConfig(entries []string) string {
	var b strings.Builder
	b.WriteString("# Managed by Seamark dynamic IP ban list.\n")
	for _, entry := range entries {
		entry = strings.TrimSpace(entry)
		if entry == "" || strings.ContainsAny(entry, " \t\r\n\x00;{}#$") {
			continue
		}
		b.WriteString("deny " + entry + ";\n")
	}
	return b.String()
}

// PruneExpiredProxySecurity deletes expired bans and old threat events. It
// returns true if any ban rows were removed (caller should reload gateways).
func (s *Service) PruneExpiredProxySecurity(ctx context.Context, retentionDays int) (bool, error) {
	if s.securityDB == nil {
		return false, nil
	}
	if retentionDays <= 0 {
		retentionDays = applications.DefaultThreatRetentionDays
	}
	now := time.Now().UTC()
	banRes, err := s.securityDB.ExecContext(ctx, `DELETE FROM proxy_ip_bans WHERE expires_at IS NOT NULL AND expires_at <> '' AND expires_at <= ?`, formatTime(now))
	if err != nil {
		return false, err
	}
	removedBans, _ := banRes.RowsAffected()
	cutoff := formatTime(now.Add(-time.Duration(retentionDays) * 24 * time.Hour))
	_, _ = s.securityDB.ExecContext(ctx, `DELETE FROM proxy_security_events WHERE last_seen_at < ?`, cutoff)
	return removedBans > 0, nil
}

// ListProxySecurityEvents queries aggregated threat events and summary metrics.
func (s *Service) ListProxySecurityEvents(ctx context.Context, category, serverID string, includeIgnored bool, limit int) (ProxySecurityEventsResponse, error) {
	resp := ProxySecurityEventsResponse{
		Events: []ProxySecurityEventDTO{},
		Summary: ProxySecuritySummary{
			CategoryCounts: map[string]int64{},
		},
	}
	if s.securityDB == nil {
		return resp, nil
	}
	cfg, _ := s.loadConfig(ctx)
	if removed, _ := s.PruneExpiredProxySecurity(ctx, cfg.Settings.resolved().ThreatDetection.RetentionDays); removed {
		s.scheduleBanReload(ctx)
	}
	if limit <= 0 || limit > proxySecurityMaxLimit {
		limit = proxySecurityDefaultLimit
	}
	category = strings.ToLower(strings.TrimSpace(category))
	serverID = strings.TrimSpace(serverID)

	activeBanIPs := map[string]struct{}{}
	nowText := formatTime(time.Now().UTC())
	if banRows, err := s.securityDB.QueryContext(ctx, `SELECT ip_cidr, source FROM proxy_ip_bans WHERE expires_at IS NULL OR expires_at = '' OR expires_at > ?`, nowText); err == nil {
		defer banRows.Close()
		for banRows.Next() {
			var ip, source string
			if scanErr := banRows.Scan(&ip, &source); scanErr != nil {
				continue
			}
			activeBanIPs[strings.TrimSpace(ip)] = struct{}{}
			resp.Summary.ActiveBans++
			if source == proxySecurityBanSourceAuto {
				resp.Summary.AutoBans++
			} else {
				resp.Summary.ManualBans++
			}
		}
	}

	serverNames := s.loadServerNameMap(ctx)
	if sumRows, err := s.securityDB.QueryContext(ctx, `SELECT category, COALESCE(SUM(hit_count), 0), COUNT(DISTINCT client_ip) FROM proxy_security_events WHERE ignored=0 GROUP BY category`); err == nil {
		defer sumRows.Close()
		for sumRows.Next() {
			var cat string
			var hits int64
			var _ips int
			if scanErr := sumRows.Scan(&cat, &hits, &_ips); scanErr != nil {
				continue
			}
			resp.Summary.CategoryCounts[cat] = hits
			resp.Summary.TotalHits += hits
		}
	}
	_ = s.securityDB.QueryRowContext(ctx, `SELECT COUNT(DISTINCT client_ip) FROM proxy_security_events WHERE ignored=0`).Scan(&resp.Summary.SuspiciousIPs)

	query := `SELECT id, server_id, client_ip, category, domain, sample_path, last_status, hit_count, threshold_reached, ignored, first_seen_at, last_seen_at, updated_at FROM proxy_security_events WHERE 1=1`
	args := []any{}
	if !includeIgnored {
		query += ` AND ignored=0`
	}
	if category != "" {
		query += ` AND category=?`
		args = append(args, category)
	}
	if serverID != "" {
		query += ` AND server_id=?`
		args = append(args, serverID)
	}
	query += ` ORDER BY last_seen_at DESC, hit_count DESC LIMIT ?`
	args = append(args, limit)

	rows, err := s.securityDB.QueryContext(ctx, query, args...)
	if err != nil {
		return resp, err
	}
	defer rows.Close()
	for rows.Next() {
		var item ProxySecurityEventDTO
		var reached, ignored int
		var firstAt, lastAt, updatedAt string
		if err := rows.Scan(&item.ID, &item.ServerID, &item.ClientIP, &item.Category, &item.Domain, &item.SamplePath, &item.LastStatus, &item.HitCount, &reached, &ignored, &firstAt, &lastAt, &updatedAt); err != nil {
			return resp, err
		}
		item.ServerName = serverNames[item.ServerID]
		item.ThresholdReached = reached == 1
		item.Ignored = ignored == 1
		_, item.Banned = activeBanIPs[item.ClientIP]
		item.FirstSeenAt = parseTime(firstAt)
		item.LastSeenAt = parseTime(lastAt)
		item.UpdatedAt = parseTime(updatedAt)
		resp.Events = append(resp.Events, item)
	}
	return resp, rows.Err()
}

// SetProxySecurityEventIgnored marks or unmarks a threat event as ignored.
func (s *Service) SetProxySecurityEventIgnored(ctx context.Context, id string, ignored bool) error {
	if s.securityDB == nil {
		return panelerr.NotFound("facility_security_event")
	}
	flag := 0
	if ignored {
		flag = 1
	}
	res, err := s.securityDB.ExecContext(ctx, `UPDATE proxy_security_events SET ignored=?, updated_at=? WHERE id=?`, flag, formatTime(time.Now().UTC()), strings.TrimSpace(id))
	if err != nil {
		return err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return panelerr.NotFound("facility_security_event")
	}
	return nil
}

// ClearProxySecurityEvents clears observed threat events (active bans are untouched).
func (s *Service) ClearProxySecurityEvents(ctx context.Context, category string) error {
	if s.securityDB == nil {
		return nil
	}
	category = strings.ToLower(strings.TrimSpace(category))
	if category != "" {
		_, err := s.securityDB.ExecContext(ctx, `DELETE FROM proxy_security_events WHERE category=?`, category)
		return err
	}
	_, err := s.securityDB.ExecContext(ctx, `DELETE FROM proxy_security_events`)
	return err
}

// ListProxyIPBans lists all active and permanent IP bans.
func (s *Service) ListProxyIPBans(ctx context.Context) ([]ProxyIPBanDTO, error) {
	if s.securityDB == nil {
		return []ProxyIPBanDTO{}, nil
	}
	cfg, _ := s.loadConfig(ctx)
	if removed, _ := s.PruneExpiredProxySecurity(ctx, cfg.Settings.resolved().ThreatDetection.RetentionDays); removed {
		s.scheduleBanReload(ctx)
	}
	nowText := formatTime(time.Now().UTC())
	rows, err := s.securityDB.QueryContext(ctx, `SELECT id, ip_cidr, source, category, server_id, domain, note, expires_at, created_at, updated_at
		FROM proxy_ip_bans WHERE expires_at IS NULL OR expires_at = '' OR expires_at > ?
		ORDER BY created_at DESC`, nowText)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := []ProxyIPBanDTO{}
	for rows.Next() {
		var item ProxyIPBanDTO
		var exp sql.NullString
		var createdAt, updatedAt string
		if err := rows.Scan(&item.ID, &item.IPCidr, &item.Source, &item.Category, &item.ServerID, &item.Domain, &item.Note, &exp, &createdAt, &updatedAt); err != nil {
			return nil, err
		}
		if exp.Valid && strings.TrimSpace(exp.String) != "" {
			parsed := parseTime(exp.String)
			if !parsed.IsZero() {
				item.ExpiresAt = &parsed
			}
		}
		item.CreatedAt = parseTime(createdAt)
		item.UpdatedAt = parseTime(updatedAt)
		out = append(out, item)
	}
	return out, rows.Err()
}

// CreateProxyIPBan creates or upgrades a manual IP/CIDR ban and triggers reload.
func (s *Service) CreateProxyIPBan(ctx context.Context, in CreateProxyIPBanInput) (ProxyIPBanDTO, error) {
	if s.securityDB == nil {
		return ProxyIPBanDTO{}, panelerr.Validation("facility_security_unavailable", "Security database is unavailable")
	}
	norm, err := applications.NormalizeIPAccessConfig(applications.IPAccessConfig{
		Mode:    applications.IPAccessModeDenylist,
		Entries: []string{in.IPCidr},
	}, "facility")
	if err != nil || len(norm.Entries) != 1 {
		return ProxyIPBanDTO{}, panelerr.Validation("facility_ip_access_invalid", "IP or CIDR entry is invalid")
	}
	if in.DurationSeconds < 0 || in.DurationSeconds > applications.MaxBanDurationSeconds {
		return ProxyIPBanDTO{}, panelerr.Validation("facility_ban_duration_invalid", "Ban duration must be 0 (permanent) or between 1 and 2592000 seconds")
	}
	entry := norm.Entries[0]
	now := time.Now().UTC()
	var expiresAt *time.Time
	var expVal any
	if in.DurationSeconds > 0 {
		t := now.Add(time.Duration(in.DurationSeconds) * time.Second)
		expiresAt = &t
		expVal = formatTime(t)
	}
	id := proxyIPBanID(entry)
	category := strings.ToLower(strings.TrimSpace(in.Category))
	if category != "" && !applications.IsValidThreatCategory(category) {
		category = ""
	}
	domain := truncateSafe(strings.ToLower(strings.TrimSpace(in.Domain)), 255)
	note := truncateSafe(strings.TrimSpace(in.Note), 200)
	nowText := formatTime(now)
	_, err = s.securityDB.ExecContext(ctx, `INSERT INTO proxy_ip_bans(id, ip_cidr, source, category, server_id, domain, note, expires_at, created_at, updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?)
		ON CONFLICT(ip_cidr) DO UPDATE SET
			source=excluded.source,
			category=CASE WHEN excluded.category<>'' THEN excluded.category ELSE proxy_ip_bans.category END,
			domain=CASE WHEN excluded.domain<>'' THEN excluded.domain ELSE proxy_ip_bans.domain END,
			note=excluded.note,
			expires_at=excluded.expires_at,
			updated_at=excluded.updated_at`,
		id, entry, proxySecurityBanSourceManual, category, "", domain, note, expVal, nowText, nowText)
	if err != nil {
		return ProxyIPBanDTO{}, err
	}
	_ = s.triggerReverseProxyReconcile(ctx, "facility_app", nil, nil)
	return ProxyIPBanDTO{
		ID:        id,
		IPCidr:    entry,
		Source:    proxySecurityBanSourceManual,
		Category:  category,
		Domain:    domain,
		Note:      note,
		ExpiresAt: expiresAt,
		CreatedAt: now,
		UpdatedAt: now,
	}, nil
}

// DeleteProxyIPBan removes an IP/CIDR ban and triggers gateway reload.
func (s *Service) DeleteProxyIPBan(ctx context.Context, id string) error {
	if s.securityDB == nil {
		return panelerr.NotFound("facility_ip_ban")
	}
	res, err := s.securityDB.ExecContext(ctx, `DELETE FROM proxy_ip_bans WHERE id=?`, strings.TrimSpace(id))
	if err != nil {
		return err
	}
	if affected, _ := res.RowsAffected(); affected == 0 {
		return panelerr.NotFound("facility_ip_ban")
	}
	_ = s.triggerReverseProxyReconcile(ctx, "facility_app", nil, nil)
	return nil
}

func (s *Service) loadServerNameMap(ctx context.Context) map[string]string {
	out := map[string]string{}
	rows, err := s.db.QueryContext(ctx, `SELECT id, name FROM servers`)
	if err != nil {
		return out
	}
	defer rows.Close()
	for rows.Next() {
		var id, name string
		if err := rows.Scan(&id, &name); err == nil {
			out[id] = name
		}
	}
	return out
}

func truncateSafe(value string, maxLen int) string {
	value = strings.TrimSpace(value)
	if len(value) > maxLen {
		return value[:maxLen]
	}
	return value
}

/* ---------- HTTP Handlers ---------- */

func (h *Handler) ListSecurityEvents(w http.ResponseWriter, r *http.Request) {
	q := r.URL.Query()
	includeIgnored := q.Get("includeIgnored") == "true" || q.Get("includeIgnored") == "1"
	limit := proxySecurityDefaultLimit
	if raw := strings.TrimSpace(q.Get("limit")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			limit = n
		}
	}
	svc, ok := h.service.(interface {
		ListProxySecurityEvents(context.Context, string, string, bool, int) (ProxySecurityEventsResponse, error)
	})
	if !ok {
		httpx.Error(w, panelerr.Validation("facility_security_unavailable", "Security service is unavailable"))
		return
	}
	resp, err := svc.ListProxySecurityEvents(r.Context(), q.Get("category"), q.Get("serverId"), includeIgnored, limit)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, resp)
}

func (h *Handler) SetSecurityEventIgnored(w http.ResponseWriter, r *http.Request) {
	var in SetSecurityEventIgnoredInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	svc, ok := h.service.(interface {
		SetProxySecurityEventIgnored(context.Context, string, bool) error
	})
	if !ok {
		httpx.Error(w, panelerr.Validation("facility_security_unavailable", "Security service is unavailable"))
		return
	}
	if err := svc.SetProxySecurityEventIgnored(r.Context(), r.PathValue("id"), in.Ignored); err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) ClearSecurityEvents(w http.ResponseWriter, r *http.Request) {
	svc, ok := h.service.(interface {
		ClearProxySecurityEvents(context.Context, string) error
	})
	if !ok {
		httpx.Error(w, panelerr.Validation("facility_security_unavailable", "Security service is unavailable"))
		return
	}
	if err := svc.ClearProxySecurityEvents(r.Context(), r.URL.Query().Get("category")); err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}

func (h *Handler) ListSecurityBans(w http.ResponseWriter, r *http.Request) {
	svc, ok := h.service.(interface {
		ListProxyIPBans(context.Context) ([]ProxyIPBanDTO, error)
	})
	if !ok {
		httpx.Error(w, panelerr.Validation("facility_security_unavailable", "Security service is unavailable"))
		return
	}
	items, err := svc.ListProxyIPBans(r.Context())
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"items": items})
}

func (h *Handler) CreateSecurityBan(w http.ResponseWriter, r *http.Request) {
	var in CreateProxyIPBanInput
	if !httpx.Decode(w, r, &in) {
		return
	}
	svc, ok := h.service.(interface {
		CreateProxyIPBan(context.Context, CreateProxyIPBanInput) (ProxyIPBanDTO, error)
	})
	if !ok {
		httpx.Error(w, panelerr.Validation("facility_security_unavailable", "Security service is unavailable"))
		return
	}
	item, err := svc.CreateProxyIPBan(r.Context(), in)
	if err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusCreated, item)
}

func (h *Handler) DeleteSecurityBan(w http.ResponseWriter, r *http.Request) {
	svc, ok := h.service.(interface {
		DeleteProxyIPBan(context.Context, string) error
	})
	if !ok {
		httpx.Error(w, panelerr.Validation("facility_security_unavailable", "Security service is unavailable"))
		return
	}
	if err := svc.DeleteProxyIPBan(r.Context(), r.PathValue("id")); err != nil {
		httpx.Error(w, err)
		return
	}
	httpx.JSON(w, http.StatusOK, map[string]any{"ok": true})
}
