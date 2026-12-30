package applications

import (
	"bufio"
	"context"
	"crypto/rand"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httputil"
	"net/url"
	"sort"
	"strings"
	"time"

	agentcontract "panel/internal/agent/contract"
	appruntime "panel/internal/modules/applications/runtime"
	panelerr "panel/internal/platform/errors"
)

const (
	httpMappingIdleTimeout   = 10 * time.Minute
	httpMappingMaxLifetime   = 2 * time.Hour
	httpMappingMaxPerUser    = 10
	httpMappingCookieName    = "panel_http_mapping"
	httpMappingPathPrefix    = "/m/"
	httpMappingLaunchPath    = "/.panel-http-mapping/launch"
	httpMappingTicketTTL     = 90 * time.Second
	httpMappingIDBytes       = 16
	httpMappingSecretBytes   = 32
	httpMappingCleanupPeriod = time.Minute
)

func (s *Service) startHTTPMappingCleanup() {
	s.httpMappingCleanupOnce.Do(func() {
		s.httpMappingCleanupStop = make(chan struct{})
		s.httpMappingCleanupDone = make(chan struct{})
		go func() {
			defer close(s.httpMappingCleanupDone)
			ticker := time.NewTicker(httpMappingCleanupPeriod)
			defer ticker.Stop()
			for {
				select {
				case <-s.httpMappingCleanupStop:
					return
				case now := <-ticker.C:
					s.httpMappingMu.Lock()
					s.pruneHTTPMappingsLocked(now.UTC())
					s.httpMappingMu.Unlock()
				}
			}
		}()
	})
}

func (s *Service) stopHTTPMappingCleanup() {
	if s.httpMappingCleanupStop == nil {
		return
	}
	select {
	case <-s.httpMappingCleanupStop:
		return
	default:
		close(s.httpMappingCleanupStop)
	}
	<-s.httpMappingCleanupDone
}

// HTTPMapping is the API projection of an active temporary HTTP mapping.
type HTTPMapping struct {
	ID            string    `json:"id"`
	ApplicationID string    `json:"applicationId"`
	InstanceID    string    `json:"instanceId"`
	ServerID      string    `json:"serverId"`
	ContainerName string    `json:"containerName"`
	Port          int       `json:"port"`
	URL           string    `json:"url"`
	CreatedAt     time.Time `json:"createdAt"`
	LastActiveAt  time.Time `json:"lastActiveAt"`
	ExpiresAt     time.Time `json:"expiresAt"`
}

type CreateHTTPMappingInput struct {
	InstanceID string `json:"instanceId"`
	Port       int    `json:"port"`
}

type httpMapping struct {
	HTTPMapping
	UserID            string
	SessionGeneration int64
	AgentEndpoint     string
	CookieSecret      string
	TicketHash        [32]byte
	TicketExpiresAt   time.Time
	active            int
}

type httpMappingTunnelClient interface {
	OpenHTTPTunnel(ctx context.Context, endpoint string, open agentcontract.RuntimeHTTPTunnelOpen) (agentcontract.RuntimeHTTPTunnel, error)
}

// WithHTTPAccessValidator re-checks, on every proxied request, that the mapping
// owner still has an active Panel session at the captured generation and still
// holds the permissions required by the mapping surface. It takes no session
// token: the mapping never stores a Panel credential.
func WithHTTPAccessValidator(validator func(ctx context.Context, userID string, generation int64) bool) Option {
	return func(s *Service) { s.httpAccessValidator = validator }
}

func (s *Service) httpMappingsLocked() map[string]*httpMapping {
	if s.httpMappings == nil {
		s.httpMappings = map[string]*httpMapping{}
	}
	return s.httpMappings
}

// CreateHTTPMapping registers an in-process mapping and returns the one-time
// launch ticket the browser exchanges for a scoped cookie on the mapping
// origin. The cookie secret itself never leaves the Panel process.
func (s *Service) CreateHTTPMapping(ctx context.Context, appID, userID string, sessionGeneration int64, sessionExpiresAt time.Time, in CreateHTTPMappingInput) (HTTPMapping, string, error) {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return HTTPMapping{}, "", panelerr.Unauthorized("Authentication required")
	}
	if _, err := s.Get(ctx, appID); err != nil {
		return HTTPMapping{}, "", err
	}
	if strings.TrimSpace(in.InstanceID) == "" {
		return HTTPMapping{}, "", panelerr.Validation("http_mapping_instance_required", "Runtime instance is required")
	}
	if in.Port <= 0 || in.Port > 65535 {
		return HTTPMapping{}, "", panelerr.Validation("http_mapping_port_invalid", "Port must be between 1 and 65535")
	}
	instance, err := s.runtimeInstance(ctx, appID, in.InstanceID)
	if err != nil {
		return HTTPMapping{}, "", err
	}
	if instance.Status != appruntime.StatusRunning {
		return HTTPMapping{}, "", panelerr.Validation("http_mapping_instance_not_running", "The selected instance is not running")
	}
	srv, err := s.servers.Get(ctx, instance.ServerID)
	if err != nil {
		return HTTPMapping{}, "", err
	}
	if err := ensureAgentRuntimeReady(srv); err != nil {
		return HTTPMapping{}, "", err
	}
	endpoint, ok := agentURLFromServer(srv)
	if !ok || strings.TrimSpace(endpoint) == "" {
		return HTTPMapping{}, "", panelerr.Validation("agent_required", "Agent is required for temporary HTTP mappings")
	}

	id, err := randomHTTPMappingID()
	if err != nil {
		return HTTPMapping{}, "", err
	}
	secret, err := randomHTTPMappingSecret()
	if err != nil {
		return HTTPMapping{}, "", err
	}
	now := time.Now().UTC()
	expiresAt := now.Add(httpMappingMaxLifetime)
	if !sessionExpiresAt.IsZero() && sessionExpiresAt.Before(expiresAt) {
		expiresAt = sessionExpiresAt
	}
	if !expiresAt.After(now) {
		return HTTPMapping{}, "", panelerr.Unauthorized("Authentication required")
	}
	mapping := &httpMapping{
		HTTPMapping: HTTPMapping{
			ID:            id,
			ApplicationID: appID,
			InstanceID:    instance.ID,
			ServerID:      instance.ServerID,
			ContainerName: instance.ContainerName,
			Port:          in.Port,
			URL:           httpMappingPathPrefix + id + "/",
			CreatedAt:     now,
			LastActiveAt:  now,
			ExpiresAt:     expiresAt,
		},
		UserID:            userID,
		SessionGeneration: sessionGeneration,
		AgentEndpoint:     endpoint,
		CookieSecret:      secret,
	}
	ticket, err := issueHTTPMappingTicket(mapping, now)
	if err != nil {
		return HTTPMapping{}, "", err
	}

	s.httpMappingMu.Lock()
	defer s.httpMappingMu.Unlock()
	s.pruneHTTPMappingsLocked(now)
	count := 0
	for _, existing := range s.httpMappingsLocked() {
		if existing.UserID == userID {
			count++
		}
	}
	if count >= httpMappingMaxPerUser {
		return HTTPMapping{}, "", panelerr.Conflict("http_mapping_limit_reached", "Too many active temporary HTTP mappings")
	}
	s.httpMappingsLocked()[id] = mapping
	return mapping.HTTPMapping, ticket, nil
}

func (s *Service) ListHTTPMappings(ctx context.Context, appID, userID string) ([]HTTPMapping, error) {
	if _, err := s.Get(ctx, appID); err != nil {
		return nil, err
	}
	now := time.Now().UTC()
	s.httpMappingMu.Lock()
	defer s.httpMappingMu.Unlock()
	s.pruneHTTPMappingsLocked(now)
	out := make([]HTTPMapping, 0)
	for _, mapping := range s.httpMappingsLocked() {
		if mapping.ApplicationID != appID || mapping.UserID != userID {
			continue
		}
		out = append(out, mapping.HTTPMapping)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].CreatedAt.After(out[j].CreatedAt) })
	return out, nil
}

func (s *Service) RevokeHTTPMapping(ctx context.Context, appID, userID, mappingID string) error {
	if _, err := s.Get(ctx, appID); err != nil {
		return err
	}
	s.httpMappingMu.Lock()
	defer s.httpMappingMu.Unlock()
	s.pruneHTTPMappingsLocked(time.Now().UTC())
	mapping, ok := s.httpMappingsLocked()[mappingID]
	if !ok || mapping.ApplicationID != appID || mapping.UserID != userID {
		return panelerr.NotFound("http mapping")
	}
	delete(s.httpMappingsLocked(), mappingID)
	return nil
}

// ActivateHTTPMapping issues a fresh one-time launch ticket for a live mapping
// so a browser that lost its scoped cookie can open the link again. The cookie
// secret is not rotated: tabs that are already open keep working.
func (s *Service) ActivateHTTPMapping(ctx context.Context, appID, userID, mappingID string) (HTTPMapping, string, error) {
	if _, err := s.Get(ctx, appID); err != nil {
		return HTTPMapping{}, "", err
	}
	now := time.Now().UTC()
	s.httpMappingMu.Lock()
	defer s.httpMappingMu.Unlock()
	s.pruneHTTPMappingsLocked(now)
	mapping, ok := s.httpMappingsLocked()[mappingID]
	if !ok || mapping.ApplicationID != appID || mapping.UserID != userID || !mapping.usable(now) {
		return HTTPMapping{}, "", panelerr.NotFound("http mapping")
	}
	ticket, err := issueHTTPMappingTicket(mapping, now)
	if err != nil {
		return HTTPMapping{}, "", err
	}
	// Activation counts as activity: the user explicitly reopened the link.
	mapping.LastActiveAt = now
	return mapping.HTTPMapping, ticket, nil
}

func (s *Service) ServeHTTPMapping(w http.ResponseWriter, r *http.Request) {
	if r.Method == http.MethodConnect || r.Method == http.MethodTrace {
		http.Error(w, "Method not allowed", http.StatusMethodNotAllowed)
		return
	}
	if strings.TrimSpace(r.Header.Get("Upgrade")) != "" {
		http.Error(w, "WebSocket is not supported by temporary HTTP mappings", http.StatusNotImplemented)
		return
	}
	mappingID, upstreamPath, ok := parseHTTPMappingPath(r.URL.Path)
	if !ok {
		http.NotFound(w, r)
		return
	}
	if upstreamPath == "" {
		target := httpMappingPathPrefix + mappingID + "/"
		if r.URL.RawQuery != "" {
			target += "?" + r.URL.RawQuery
		}
		http.Redirect(w, r, target, http.StatusPermanentRedirect)
		return
	}
	if upstreamPath == httpMappingLaunchPath {
		s.serveHTTPMappingLaunch(w, r, mappingID)
		return
	}
	mapping, status, err := s.beginHTTPMappingRequest(r, mappingID)
	if err != nil {
		if status == http.StatusUnauthorized {
			w.Header().Set("Cache-Control", "no-store")
		}
		http.Error(w, err.Error(), status)
		return
	}
	defer s.endHTTPMappingRequest(mappingID)

	open := agentcontract.RuntimeHTTPTunnelOpen{
		ApplicationID: mapping.ApplicationID,
		InstanceID:    mapping.InstanceID,
		ContainerName: mapping.ContainerName,
		Port:          mapping.Port,
	}
	tunnelClient, ok := s.runtimeClient.(httpMappingTunnelClient)
	if !ok {
		http.Error(w, "Agent client does not support temporary HTTP mappings", http.StatusNotImplemented)
		return
	}
	prefix := httpMappingPathPrefix + mappingID
	host := r.Host

	proxy := &httputil.ReverseProxy{
		Director: func(req *http.Request) {
			req.URL.Scheme = "http"
			req.URL.Host = "container"
			req.URL.Path = upstreamPath
			req.URL.RawPath = ""
			req.Host = host
			req.Close = true
			req.Header.Set("Connection", "close")
			req.Header.Del("Authorization")
			req.Header.Del("Proxy-Authorization")
			stripHTTPMappingCookies(req.Header)
			req.Header.Set("X-Forwarded-Host", host)
			req.Header.Set("X-Forwarded-Proto", httpMappingScheme(r))
			req.Header.Set("X-Forwarded-Prefix", prefix)
		},
		Transport: &httpMappingTransport{
			client:   tunnelClient,
			endpoint: mapping.AgentEndpoint,
			open:     open,
		},
		ModifyResponse: func(resp *http.Response) error {
			rewriteHTTPMappingHeaders(resp.Header, prefix, host)
			return nil
		},
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "Temporary HTTP mapping upstream is unavailable", http.StatusBadGateway)
		},
		FlushInterval: -1,
	}
	proxy.ServeHTTP(w, r)
}

// serveHTTPMappingLaunch consumes a one-time ticket and installs the scoped
// cookie on the mapping origin. This is the only place the mapping origin
// learns the cookie secret, and it never crosses the Panel origin.
func (s *Service) serveHTTPMappingLaunch(w http.ResponseWriter, r *http.Request, mappingID string) {
	w.Header().Set("Cache-Control", "no-store")
	unauthorized := func() {
		http.Error(w, "Temporary HTTP mapping link is invalid or expired", http.StatusUnauthorized)
	}
	ticket := strings.TrimSpace(r.URL.Query().Get("t"))
	if ticket == "" {
		unauthorized()
		return
	}
	now := time.Now().UTC()
	s.httpMappingMu.Lock()
	s.pruneHTTPMappingsLocked(now)
	mapping, ok := s.httpMappingsLocked()[mappingID]
	secret := ""
	expiresAt := time.Time{}
	if ok && mapping.usable(now) && !mapping.TicketExpiresAt.IsZero() && now.Before(mapping.TicketExpiresAt) {
		sum := sha256.Sum256([]byte(ticket))
		if subtle.ConstantTimeCompare(sum[:], mapping.TicketHash[:]) == 1 {
			secret = mapping.CookieSecret
			expiresAt = mapping.ExpiresAt
			mapping.TicketHash = [32]byte{}
			mapping.TicketExpiresAt = time.Time{}
			mapping.LastActiveAt = now
		}
	}
	s.httpMappingMu.Unlock()
	if secret == "" {
		unauthorized()
		return
	}
	http.SetCookie(w, httpMappingCookie(mappingID, secret, httpMappingCookieMaxAge(expiresAt), r.TLS != nil))
	http.Redirect(w, r, httpMappingPathPrefix+mappingID+"/", http.StatusSeeOther)
}

func (s *Service) beginHTTPMappingRequest(r *http.Request, mappingID string) (httpMapping, int, error) {
	cookie, err := r.Cookie(httpMappingCookieName)
	if err != nil || strings.TrimSpace(cookie.Value) == "" {
		return httpMapping{}, http.StatusUnauthorized, errors.New("Panel authentication required for this mapping")
	}
	now := time.Now().UTC()
	s.httpMappingMu.Lock()
	defer s.httpMappingMu.Unlock()
	s.pruneHTTPMappingsLocked(now)
	mapping, ok := s.httpMappingsLocked()[mappingID]
	if !ok || !mapping.usable(now) {
		return httpMapping{}, http.StatusNotFound, errors.New("Temporary HTTP mapping not found or expired")
	}
	if subtle.ConstantTimeCompare([]byte(cookie.Value), []byte(mapping.CookieSecret)) != 1 {
		return httpMapping{}, http.StatusUnauthorized, errors.New("Panel authentication required for this mapping")
	}
	if s.httpAccessValidator == nil || !s.httpAccessValidator(r.Context(), mapping.UserID, mapping.SessionGeneration) {
		return httpMapping{}, http.StatusUnauthorized, errors.New("Panel authentication required for this mapping")
	}
	mapping.active++
	mapping.LastActiveAt = now
	return *mapping, http.StatusOK, nil
}

func (s *Service) endHTTPMappingRequest(mappingID string) {
	s.httpMappingMu.Lock()
	defer s.httpMappingMu.Unlock()
	if mapping, ok := s.httpMappingsLocked()[mappingID]; ok {
		if mapping.active > 0 {
			mapping.active--
		}
		mapping.LastActiveAt = time.Now().UTC()
	}
}

func (s *Service) pruneHTTPMappingsLocked(now time.Time) {
	for id, mapping := range s.httpMappingsLocked() {
		if !now.Before(mapping.ExpiresAt) || (mapping.active == 0 && now.Sub(mapping.LastActiveAt) > httpMappingIdleTimeout) {
			delete(s.httpMappingsLocked(), id)
		}
	}
}

func (m *httpMapping) usable(now time.Time) bool {
	if !now.Before(m.ExpiresAt) {
		return false
	}
	return now.Sub(m.LastActiveAt) <= httpMappingIdleTimeout
}

func issueHTTPMappingTicket(mapping *httpMapping, now time.Time) (string, error) {
	ticket, err := randomHTTPMappingSecret()
	if err != nil {
		return "", err
	}
	mapping.TicketHash = sha256.Sum256([]byte(ticket))
	mapping.TicketExpiresAt = now.Add(httpMappingTicketTTL)
	return ticket, nil
}

func parseHTTPMappingPath(path string) (mappingID, upstreamPath string, ok bool) {
	if !strings.HasPrefix(path, httpMappingPathPrefix) {
		return "", "", false
	}
	rest := strings.TrimPrefix(path, httpMappingPathPrefix)
	id, tail, found := strings.Cut(rest, "/")
	id = strings.TrimSpace(id)
	if id == "" {
		return "", "", false
	}
	if !found {
		return id, "", true
	}
	return id, "/" + tail, true
}

type httpMappingTransport struct {
	client   httpMappingTunnelClient
	endpoint string
	open     agentcontract.RuntimeHTTPTunnelOpen
}

func (t *httpMappingTransport) RoundTrip(req *http.Request) (*http.Response, error) {
	tunnel, err := t.client.OpenHTTPTunnel(req.Context(), t.endpoint, t.open)
	if err != nil {
		return nil, err
	}
	go func() {
		if writeErr := req.Write(httpMappingTunnelWriter{tunnel: tunnel}); writeErr != nil {
			_ = tunnel.Close()
			return
		}
		_ = tunnel.CloseSend()
	}()
	reader := &httpMappingTunnelReader{tunnel: tunnel}
	resp, err := http.ReadResponse(bufio.NewReader(reader), req)
	if err != nil {
		_ = tunnel.Close()
		return nil, err
	}
	resp.Body = &httpMappingResponseBody{ReadCloser: resp.Body, tunnel: tunnel}
	return resp, nil
}

type httpMappingTunnelWriter struct {
	tunnel agentcontract.RuntimeHTTPTunnel
}

func (w httpMappingTunnelWriter) Write(p []byte) (int, error) {
	if err := w.tunnel.Send(p); err != nil {
		return 0, err
	}
	return len(p), nil
}

type httpMappingTunnelReader struct {
	tunnel agentcontract.RuntimeHTTPTunnel
	buf    []byte
	err    error
}

func (r *httpMappingTunnelReader) Read(p []byte) (int, error) {
	for len(r.buf) == 0 {
		if r.err != nil {
			return 0, r.err
		}
		chunk, err := r.tunnel.Recv()
		if err != nil {
			r.err = err
			return 0, err
		}
		r.buf = chunk
	}
	n := copy(p, r.buf)
	r.buf = r.buf[n:]
	return n, nil
}

type httpMappingResponseBody struct {
	io.ReadCloser
	tunnel agentcontract.RuntimeHTTPTunnel
}

func (b *httpMappingResponseBody) Close() error {
	err := b.ReadCloser.Close()
	_ = b.tunnel.Close()
	return err
}

func stripHTTPMappingCookies(header http.Header) {
	values := header.Values("Cookie")
	header.Del("Cookie")
	for _, value := range values {
		parts := strings.Split(value, ";")
		kept := make([]string, 0, len(parts))
		for _, part := range parts {
			name, _, _ := strings.Cut(strings.TrimSpace(part), "=")
			if name == httpMappingCookieName {
				continue
			}
			kept = append(kept, part)
		}
		if line := strings.TrimSpace(strings.Join(kept, ";")); line != "" {
			header.Add("Cookie", line)
		}
	}
}

// httpMappingDroppedResponseHeaders are origin-scoped or privilege-scoped
// headers a proxied application must never be able to set, even though the
// mapping now lives on its own origin.
var httpMappingDroppedResponseHeaders = []string{
	"Alt-Svc",
	"Clear-Site-Data",
	"Cross-Origin-Embedder-Policy",
	"Cross-Origin-Opener-Policy",
	"Cross-Origin-Resource-Policy",
	"Document-Policy",
	"NEL",
	"Origin-Agent-Cluster",
	"Permissions-Policy",
	"Report-To",
	"Service-Worker-Allowed",
	"Strict-Transport-Security",
}

func rewriteHTTPMappingHeaders(header http.Header, prefix, host string) {
	for _, name := range httpMappingDroppedResponseHeaders {
		header.Del(name)
	}
	if location := header.Get("Location"); location != "" {
		header.Set("Location", rewriteHTTPMappingLocation(location, prefix, host))
	}
	if values := header.Values("Set-Cookie"); len(values) > 0 {
		header.Del("Set-Cookie")
		for _, value := range values {
			cookie, err := http.ParseSetCookie(value)
			if err != nil {
				header.Add("Set-Cookie", value)
				continue
			}
			if cookie.Name == httpMappingCookieName {
				// The proxied application must never replace the Panel-issued
				// mapping cookie that gates this surface.
				continue
			}
			cookie.Domain = ""
			if cookie.Path == "" || cookie.Path == "/" {
				cookie.Path = prefix + "/"
			} else if !strings.HasPrefix(cookie.Path, prefix) {
				cookie.Path = prefix + "/" + strings.TrimPrefix(cookie.Path, "/")
			}
			header.Add("Set-Cookie", cookie.String())
		}
	}
	header.Set("X-Content-Type-Options", "nosniff")
	header.Set("Referrer-Policy", "no-referrer")
}

func rewriteHTTPMappingLocation(location, prefix, host string) string {
	if location == "" || strings.HasPrefix(location, prefix) {
		return location
	}
	if strings.HasPrefix(location, "//") {
		parsed, err := url.Parse(location)
		if err != nil || !strings.EqualFold(parsed.Host, host) || strings.HasPrefix(parsed.Path, prefix) {
			return location
		}
		parsed.Path = prefix + "/" + strings.TrimPrefix(parsed.Path, "/")
		return parsed.String()
	}
	if strings.HasPrefix(location, "/") {
		return prefix + location
	}
	parsed, err := url.Parse(location)
	if err != nil || !parsed.IsAbs() {
		return location
	}
	if !strings.EqualFold(parsed.Host, host) || strings.HasPrefix(parsed.Path, prefix) {
		return location
	}
	parsed.Path = prefix + "/" + strings.TrimPrefix(parsed.Path, "/")
	return parsed.String()
}

func randomHTTPMappingID() (string, error) {
	buf := make([]byte, httpMappingIDBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate http mapping id: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func randomHTTPMappingSecret() (string, error) {
	buf := make([]byte, httpMappingSecretBytes)
	if _, err := rand.Read(buf); err != nil {
		return "", fmt.Errorf("generate http mapping secret: %w", err)
	}
	return base64.RawURLEncoding.EncodeToString(buf), nil
}

func httpMappingCookie(mappingID, value string, maxAge int, secure bool) *http.Cookie {
	return &http.Cookie{
		Name:     httpMappingCookieName,
		Value:    value,
		Path:     httpMappingPathPrefix + mappingID + "/",
		MaxAge:   maxAge,
		HttpOnly: true,
		Secure:   secure,
		SameSite: http.SameSiteLaxMode,
	}
}

func httpMappingCookieMaxAge(expiresAt time.Time) int {
	remaining := int(time.Until(expiresAt).Seconds())
	if remaining < 1 {
		return 1
	}
	return remaining
}

func httpMappingScheme(r *http.Request) string {
	if r.TLS != nil {
		return "https"
	}
	return "http"
}
