package gatewayauth

import (
	"context"
	"crypto/rsa"
	"crypto/sha256"
	"encoding/hex"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"sync"
	"sync/atomic"
	"time"
)

// parsedConfig is an immutable, validated policy snapshot. ApplyConfig swaps
// the pointer so in-flight requests can keep using the previous snapshot.
type parsedConfig struct {
	policyHash               string
	routes                   map[string]Route
	keys                     map[string]*rsa.PublicKey
	revoked                  map[string]struct{}
	applied                  []AppliedVersion
	panelAuthorizeURL        string
	panelTimeUnix            int64
	clockSkewExceeded        bool
	serviceTokens            map[string]ServiceToken
	serviceTokenOfflineGrace time.Duration
}

type pendingResult struct {
	resp Response
	err  error
}

type pendingRequest struct {
	ch chan pendingResult
}

func newPendingRequest() *pendingRequest {
	return &pendingRequest{ch: make(chan pendingResult, 1)}
}

func (p *pendingRequest) deliver(result pendingResult) {
	select {
	case p.ch <- result:
	default:
	}
}

// Service owns the gateway auth policy snapshot, JWT verification, and the
// pending login-transaction/redemption requests waiting for Panel responses.
type Service struct {
	mu             sync.Mutex
	cfg            *parsedConfig
	sender         Sender
	bindToken      uint64
	connected      bool
	awaitingConfig bool
	disconnectedAt time.Time
	serverID       string
	pending        map[string]*pendingRequest

	now            func() time.Time
	requestTimeout time.Duration
	offlineGrace   time.Duration
	clockSkew      time.Duration

	requestCounter atomic.Uint64
}

func NewService() *Service {
	return &Service{
		pending:        make(map[string]*pendingRequest),
		now:            time.Now,
		requestTimeout: defaultRequestTimeout,
		offlineGrace:   OfflineGrace,
		clockSkew:      ClockSkew,
	}
}

func (s *Service) nowTime() time.Time {
	clock := s.now
	if clock == nil {
		return time.Now().UTC()
	}
	return clock().UTC()
}

func (s *Service) grace() time.Duration {
	if s.offlineGrace > 0 {
		return s.offlineGrace
	}
	return OfflineGrace
}

// ApplyConfig validates and swaps the current policy snapshot. Every call
// produces an ACK (including when routes are empty or validation fails) which
// is sent immediately when a report stream sender is bound.
func (s *Service) ApplyConfig(input Config) Ack {
	ack := Ack{PolicyHash: input.PolicyHash}
	parsed, err := parseConfig(input)
	now := s.nowTime()
	if err == nil && input.PanelTimeUnix > 0 {
		skew := now.Unix() - input.PanelTimeUnix
		if skew < 0 {
			skew = -skew
		}
		allowed := int64(s.clockSkew / time.Second)
		if allowed < 0 {
			allowed = 0
		}
		if skew > allowed {
			parsed.clockSkewExceeded = true
			ack.Error = "gateway_auth_clock_skew_exceeded"
		}
	}

	s.mu.Lock()
	s.awaitingConfig = false
	if err != nil {
		s.cfg = nil
		ack.Error = err.Error()
	} else if staleRouteVersions(s.cfg, parsed) {
		// 乱序/重复下发的旧策略不能把域名 auth_ver 或已吊销凭证状态回退；
		// 保留当前快照并 ACK 失败，等待 Panel 下一份最新快照。
		ack.Error = "gateway_auth_stale_version"
	} else {
		if s.cfg != nil {
			// 已收到的撤销 jti 在本次进程内只增不减，避免一份不含旧撤销项的
			// 快照（乱序/延迟或旧 Panel）让已吊销凭证复活。
			for jti := range s.cfg.revoked {
				parsed.revoked[jti] = struct{}{}
			}
		}
		s.cfg = parsed
		ack.Applied = append([]AppliedVersion(nil), parsed.applied...)
	}
	if !s.connected && s.disconnectedAt.IsZero() {
		s.disconnectedAt = now
	}
	sender := s.sender
	s.mu.Unlock()

	if sender != nil {
		// ACK delivery is best-effort: the Panel drives snapshot reconciliation
		// and will re-send/retry after a reconnect. A failed enqueue must not
		// corrupt the locally applied policy.
		_ = sender(Report{Ack: &ack})
	}
	return ack
}

func staleRouteVersions(current, next *parsedConfig) bool {
	if current == nil || next == nil {
		return false
	}
	for domain, route := range next.routes {
		if previous, ok := current.routes[domain]; ok && route.AuthVer < previous.AuthVer {
			return true
		}
	}
	return false
}

// BindSender binds the current report stream and returns an unbind callback.
// Binding marks the policy as awaiting a fresh snapshot (fail-closed until the
// first ApplyConfig on this stream); unbinding records the disconnect time used
// by the offline grace policy. A stale unbind (after a newer stream bound) is a
// no-op.
func (s *Service) BindSender(send Sender) func() {
	if send == nil {
		return func() {}
	}
	s.mu.Lock()
	s.bindToken++
	token := s.bindToken
	s.sender = send
	s.connected = true
	s.awaitingConfig = true
	s.disconnectedAt = time.Time{}
	oldPending := s.pending
	s.pending = make(map[string]*pendingRequest)
	s.mu.Unlock()
	for _, pending := range oldPending {
		pending.deliver(pendingResult{err: errStreamDisconnected})
	}
	return func() {
		s.mu.Lock()
		if s.bindToken != token || !s.connected {
			s.mu.Unlock()
			return
		}
		s.sender = nil
		s.connected = false
		s.disconnectedAt = s.nowTime()
		pending := s.pending
		s.pending = make(map[string]*pendingRequest)
		s.mu.Unlock()
		for _, item := range pending {
			item.deliver(pendingResult{err: errStreamDisconnected})
		}
	}
}

// SetServerID records the node identity delivered by Panel's report control so
// Agent-initiated gateway auth requests carry server_id.
func (s *Service) SetServerID(serverID string) {
	value := strings.TrimSpace(serverID)
	if value == "" {
		return
	}
	s.mu.Lock()
	s.serverID = value
	s.mu.Unlock()
}

// PendingResponse delivers a Panel response to the waiting HTTP handler.
// Responses for unknown, timed-out, or disconnected requests are ignored.
func (s *Service) PendingResponse(response Response) {
	if response.RequestID == "" {
		return
	}
	s.mu.Lock()
	pending := s.pending[response.RequestID]
	if pending != nil {
		delete(s.pending, response.RequestID)
	}
	s.mu.Unlock()
	if pending != nil {
		pending.deliver(pendingResult{resp: response})
	}
}

func (s *Service) currentConfig() (*parsedConfig, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.cfg == nil || s.awaitingConfig || s.cfg.clockSkewExceeded {
		return nil, false
	}
	return s.cfg, true
}

func (s *Service) nextRequestID() string {
	if value, err := randomToken(16); err == nil {
		return value
	}
	return fmt.Sprintf("req-%d-%d", time.Now().UnixNano(), s.requestCounter.Add(1))
}

// request sends one gateway auth request to Panel through the active stream and
// waits for its matching response, the timeout, or stream disconnect.
func (s *Service) request(ctx context.Context, input Request) (Response, error) {
	if input.RequestID == "" {
		input.RequestID = s.nextRequestID()
	}
	s.mu.Lock()
	sender := s.sender
	if input.ServerID == "" {
		input.ServerID = s.serverID
	}
	if sender == nil {
		s.mu.Unlock()
		return Response{}, errStreamDisconnected
	}
	if input.ServerID == "" {
		s.mu.Unlock()
		return Response{}, errMissingServerID
	}
	pending := newPendingRequest()
	if s.pending == nil {
		s.pending = make(map[string]*pendingRequest)
	}
	s.pending[input.RequestID] = pending
	timeout := s.requestTimeout
	if timeout <= 0 {
		timeout = defaultRequestTimeout
	}
	s.mu.Unlock()

	removePending := func() {
		s.mu.Lock()
		if s.pending[input.RequestID] == pending {
			delete(s.pending, input.RequestID)
		}
		s.mu.Unlock()
	}
	if err := sender(Report{Requests: []Request{input}}); err != nil {
		removePending()
		return Response{}, err
	}
	timer := time.NewTimer(timeout)
	defer timer.Stop()
	select {
	case <-ctx.Done():
		removePending()
		return Response{}, ctx.Err()
	case <-timer.C:
		removePending()
		return Response{}, errRequestTimeout
	case result := <-pending.ch:
		if result.err != nil {
			return Response{}, result.err
		}
		return result.resp, nil
	}
}

func (s *Service) verifyToken(token string, route Route, cfg *parsedConfig, now time.Time) (verifiedClaims, int) {
	if cfg == nil || len(cfg.keys) == 0 {
		return verifiedClaims{}, http.StatusServiceUnavailable
	}
	return verifyGatewayToken(token, route, cfg.keys, cfg.revoked, now, s.clockSkew)
}

// verifyRequest runs the /verify decision: 204 on success (with the filtered
// business Cookie header value), 401 for credential/cookie problems, 503 when
// the policy/keys are not ready or the offline policy forbids verification.
func (s *Service) verifyRequest(r *http.Request) (int, string) {
	s.mu.Lock()
	cfg := s.cfg
	connected := s.connected
	awaiting := s.awaitingConfig
	disconnectedAt := s.disconnectedAt
	s.mu.Unlock()

	if cfg == nil || awaiting || cfg.clockSkewExceeded {
		return http.StatusServiceUnavailable, ""
	}
	domain := NormalizeDomain(r.Host)
	if domain == "" {
		return http.StatusServiceUnavailable, ""
	}
	route, ok := cfg.routes[domain]
	if !ok {
		return http.StatusServiceUnavailable, ""
	}
	now := s.nowTime()
	if headerToken := strings.TrimSpace(r.Header.Get(ServiceTokenHeader)); headerToken != "" {
		if !connected {
			if cfg.serviceTokenOfflineGrace <= 0 || disconnectedAt.IsZero() || now.After(disconnectedAt.Add(cfg.serviceTokenOfflineGrace)) {
				return http.StatusServiceUnavailable, ""
			}
		}
		sum := sha256.Sum256([]byte(headerToken))
		pol, ok := cfg.serviceTokens[hex.EncodeToString(sum[:])]
		if !ok || pol.Domain != domain {
			return http.StatusForbidden, ""
		}
		if pol.ExpiresAtUnix > 0 && now.Unix() >= pol.ExpiresAtUnix {
			return http.StatusForbidden, ""
		}
		cookies := parseRequestCookies(r.Header.Values("Cookie"))
		if cookies.duplicate || cookies.tooMany {
			return http.StatusForbidden, ""
		}
		return http.StatusNoContent, cookies.upstreamCookie()
	}
	if !originAllowedForRequest(r, domain) {
		return http.StatusUnauthorized, ""
	}
	cookies := parseRequestCookies(r.Header.Values("Cookie"))
	if cookies.duplicate || cookies.tooMany {
		return http.StatusUnauthorized, ""
	}
	token, ok := cookies.pgw[route.CookieName]
	if !ok || token == "" {
		return http.StatusUnauthorized, ""
	}
	if !connected {
		if route.StrictOffline || disconnectedAt.IsZero() {
			return http.StatusServiceUnavailable, ""
		}
		if now.After(disconnectedAt.Add(s.grace())) {
			return http.StatusServiceUnavailable, ""
		}
	}
	if _, status := s.verifyToken(token, route, cfg, now); status != 0 {
		return status, ""
	}
	return http.StatusNoContent, cookies.upstreamCookie()
}

func parseConfig(input Config) (*parsedConfig, error) {
	out := &parsedConfig{
		policyHash:        input.PolicyHash,
		routes:            make(map[string]Route, len(input.Routes)),
		keys:              make(map[string]*rsa.PublicKey, len(input.Keys)),
		revoked:           make(map[string]struct{}, len(input.RevokedJTIs)),
		panelAuthorizeURL: strings.TrimSpace(input.PanelAuthorizeURL),
		panelTimeUnix:     input.PanelTimeUnix,
	}
	for _, item := range input.Routes {
		domain := NormalizeDomain(item.Domain)
		if !validDomain(domain) {
			return nil, fmt.Errorf("invalid gateway auth route domain %q", item.Domain)
		}
		if item.AuthVer < 1 {
			return nil, fmt.Errorf("invalid auth_ver for domain %q", domain)
		}
		if !validGatewayCookieName(item.CookieName) {
			return nil, fmt.Errorf("invalid cookie_name for domain %q", domain)
		}
		if _, exists := out.routes[domain]; exists {
			return nil, fmt.Errorf("duplicate gateway auth route domain %q", domain)
		}
		out.routes[domain] = Route{
			Domain:        domain,
			AuthVer:       item.AuthVer,
			StrictOffline: item.StrictOffline,
			CookieName:    item.CookieName,
		}
		out.applied = append(out.applied, AppliedVersion{Domain: domain, AuthVer: item.AuthVer})
	}
	for _, item := range input.Keys {
		kid := strings.TrimSpace(item.KID)
		if kid == "" {
			return nil, errors.New("gateway auth public key kid is empty")
		}
		if _, exists := out.keys[kid]; exists {
			return nil, fmt.Errorf("duplicate gateway auth public key kid %q", kid)
		}
		publicKey, err := parseRSAPublicKeyPEM(item.PublicKeyPEM)
		if err != nil {
			return nil, fmt.Errorf("invalid public key for kid %q: %w", kid, err)
		}
		out.keys[kid] = publicKey
	}
	if len(out.routes) > 0 && len(out.keys) == 0 {
		return nil, errors.New("gateway auth routes require at least one public key")
	}
	for _, jti := range input.RevokedJTIs {
		if jti != "" {
			out.revoked[jti] = struct{}{}
		}
	}
	out.serviceTokens = make(map[string]ServiceToken, len(input.ServiceTokens))
	if input.ServiceTokenOfflineGraceSeconds > 0 {
		out.serviceTokenOfflineGrace = time.Duration(input.ServiceTokenOfflineGraceSeconds) * time.Second
	}
	for _, item := range input.ServiceTokens {
		domain := NormalizeDomain(item.Domain)
		hash := strings.TrimSpace(item.TokenHash)
		if _, ok := out.routes[domain]; !ok || hash == "" {
			return nil, fmt.Errorf("invalid gateway auth service token %q", item.ID)
		}
		if _, exists := out.serviceTokens[hash]; exists {
			return nil, fmt.Errorf("duplicate gateway auth service token hash")
		}
		out.serviceTokens[hash] = ServiceToken{
			ID:            strings.TrimSpace(item.ID),
			Domain:        domain,
			TokenHash:     hash,
			ExpiresAtUnix: item.ExpiresAtUnix,
		}
	}
	if out.panelAuthorizeURL != "" {
		parsed, err := url.Parse(out.panelAuthorizeURL)
		if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
			return nil, errors.New("invalid panel_authorize_url")
		}
	}
	return out, nil
}

func validDomain(domain string) bool {
	if domain == "" || len(domain) > 253 {
		return false
	}
	for index := 0; index < len(domain); index++ {
		character := domain[index]
		if (character >= 'a' && character <= 'z') ||
			(character >= '0' && character <= '9') ||
			character == '-' || character == '.' || character == '_' {
			continue
		}
		return false
	}
	return true
}

func validGatewayCookieName(name string) bool {
	if !strings.HasPrefix(name, CookiePrefix) || name == TransactionCookieName {
		return false
	}
	if len(name) <= len(CookiePrefix) || len(name) > 64 {
		return false
	}
	suffix := name[len(CookiePrefix):]
	for index := 0; index < len(suffix); index++ {
		character := suffix[index]
		if (character >= 'a' && character <= 'z') ||
			(character >= 'A' && character <= 'Z') ||
			(character >= '0' && character <= '9') ||
			character == '-' || character == '_' {
			continue
		}
		return false
	}
	return true
}
