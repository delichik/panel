package gatewayauth

import (
	"crypto/subtle"
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Server exposes the gateway auth Service over a local Unix Socket HTTP
// endpoint. Only /verify, /begin-login and /callback are served.
type Server struct {
	service    *Service
	socketPath string

	mu         sync.Mutex
	listener   net.Listener
	httpServer *http.Server
	serveDone  chan struct{}
	started    bool
}

func NewServer(service *Service, socketPath string) *Server {
	if service == nil {
		service = NewService()
	}
	if strings.TrimSpace(socketPath) == "" {
		socketPath = SocketPath()
	}
	return &Server{service: service, socketPath: socketPath}
}

// Start creates the socket directory/socket with the required permissions and
// starts serving in the background. A failure leaves no usable socket, so the
// gateway fails closed.
func (s *Server) Start() error {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.started {
		return nil
	}
	if s.service == nil {
		s.service = NewService()
	}
	path := strings.TrimSpace(s.socketPath)
	if path == "" {
		path = SocketPath()
	}
	s.socketPath = path
	directory := filepath.Dir(path)
	if err := os.MkdirAll(directory, SocketDirMode); err != nil {
		return fmt.Errorf("create gateway auth socket directory: %w", err)
	}
	if err := os.Chmod(directory, SocketDirMode); err != nil && runtime.GOOS != "windows" {
		return fmt.Errorf("set gateway auth socket directory permissions: %w", err)
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSocket == 0 {
			return fmt.Errorf("gateway auth socket path %q exists and is not a socket", path)
		}
		if err := os.Remove(path); err != nil {
			return fmt.Errorf("remove stale gateway auth socket: %w", err)
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return fmt.Errorf("inspect gateway auth socket path: %w", err)
	}
	listener, err := net.Listen("unix", path)
	if err != nil {
		return fmt.Errorf("listen gateway auth socket: %w", err)
	}
	if err := os.Chmod(path, SocketMode); err != nil && runtime.GOOS != "windows" {
		_ = listener.Close()
		_ = os.Remove(path)
		return fmt.Errorf("set gateway auth socket permissions: %w", err)
	}
	httpServer := &http.Server{
		Handler:           s.Handler(),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      15 * time.Second,
		IdleTimeout:       30 * time.Second,
	}
	done := make(chan struct{})
	s.listener = listener
	s.httpServer = httpServer
	s.serveDone = done
	s.started = true
	go func() {
		_ = httpServer.Serve(listener)
		close(done)
	}()
	return nil
}

// Close stops the HTTP server and removes the socket file. It is idempotent.
func (s *Server) Close() error {
	s.mu.Lock()
	if !s.started {
		s.mu.Unlock()
		return nil
	}
	s.started = false
	httpServer := s.httpServer
	listener := s.listener
	done := s.serveDone
	path := s.socketPath
	s.httpServer = nil
	s.listener = nil
	s.serveDone = nil
	s.mu.Unlock()

	var closeErr error
	if httpServer != nil {
		if err := httpServer.Close(); err != nil && !errors.Is(err, http.ErrServerClosed) {
			closeErr = err
		}
	}
	if listener != nil {
		_ = listener.Close()
	}
	if done != nil {
		<-done
	}
	if info, err := os.Lstat(path); err == nil && info.Mode()&os.ModeSocket != 0 {
		_ = os.Remove(path)
	}
	return closeErr
}

// Service returns the underlying service (tests and bootstrap inspection).
func (s *Server) Service() *Service {
	return s.service
}

// Handler builds the HTTP handler without requiring a started listener.
func (s *Server) Handler() http.Handler {
	service := s.service
	if service == nil {
		service = NewService()
	}
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/verify":
			service.handleVerify(w, r)
		case "/begin-login":
			service.handleBeginLogin(w, r)
		case "/callback":
			service.handleCallback(w, r)
		default:
			writeStatus(w, http.StatusNotFound)
		}
	})
}

func setAuthResponseHeaders(w http.ResponseWriter) {
	w.Header().Set("Cache-Control", "no-store")
	w.Header().Set("Referrer-Policy", "no-referrer")
}

func writeStatus(w http.ResponseWriter, status int) {
	w.WriteHeader(status)
}

func effectiveMethod(r *http.Request) string {
	method := strings.ToUpper(strings.TrimSpace(r.Header.Get(OriginalMethodHeader)))
	if method == "" {
		method = strings.ToUpper(strings.TrimSpace(r.Method))
	}
	return method
}

func isTopLevelNavigation(r *http.Request) bool {
	accept := strings.ToLower(strings.Join(r.Header.Values("Accept"), ","))
	if !strings.Contains(accept, "text/html") {
		return false
	}
	mode := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Mode")))
	dest := strings.ToLower(strings.TrimSpace(r.Header.Get("Sec-Fetch-Dest")))
	return mode == "navigate" || dest == "document"
}

// originAllowedForRequest enforces the Origin check required for state-changing
// methods and WebSocket handshakes on protected domains. Safe browser requests
// do not carry Origin, so GET/HEAD/OPTIONS without Upgrade stay accepted.
func originAllowedForRequest(r *http.Request, domain string) bool {
	method := effectiveMethod(r)
	isWebSocket := strings.Contains(strings.ToLower(r.Header.Get("Upgrade")), "websocket")
	switch method {
	case http.MethodGet, http.MethodHead, http.MethodOptions:
		if !isWebSocket {
			return true
		}
	}
	origin := strings.TrimSpace(r.Header.Get("Origin"))
	if origin == "" || strings.EqualFold(origin, "null") {
		return false
	}
	parsed, err := url.Parse(origin)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return false
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return false
	}
	if proto := strings.ToLower(strings.TrimSpace(r.Header.Get("X-Forwarded-Proto"))); proto != "" && parsed.Scheme != proto {
		return false
	}
	return NormalizeDomain(parsed.Host) == domain
}

func (s *Service) handleVerify(w http.ResponseWriter, r *http.Request) {
	status, upstreamCookie := s.verifyRequest(r)
	w.Header().Set("Cache-Control", "no-store")
	if status == http.StatusNoContent {
		w.Header().Set(ResponseHeaderUpstreamCookie, upstreamCookie)
		w.WriteHeader(http.StatusNoContent)
		return
	}
	w.WriteHeader(status)
}

func (s *Service) handleBeginLogin(w http.ResponseWriter, r *http.Request) {
	setAuthResponseHeaders(w)
	// 标记该响应来自网关认证登录流程：Nginx access log 携带 pgw 字段，供
	// proxy-security 排除普通未登录 401/登录跳转，避免自动封禁误伤访客。
	w.Header().Set(DecisionHeader, "denied")
	if effectiveMethod(r) != http.MethodGet || !isTopLevelNavigation(r) {
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	cfg, ok := s.currentConfig()
	if !ok {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	domain := NormalizeDomain(r.Host)
	_, exists := cfg.routes[domain]
	if !exists || domain == "" {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	originalURI := r.Header.Get(OriginalURIHeader)
	if !validRelativeURI(originalURI) {
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	if authorizeURL, valid := authorizeRedirectURL(cfg.panelAuthorizeURL, "probe"); !valid || authorizeURL == "" {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	state, err := randomToken(32)
	if err != nil {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	verifier, err := randomToken(32)
	if err != nil {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	response, err := s.request(r.Context(), Request{
		Kind:          requestKindCreateTransaction,
		Domain:        domain,
		OriginalURI:   originalURI,
		State:         state,
		CodeChallenge: pkceChallenge(verifier),
	})
	if err != nil || !response.OK || response.TxID == "" {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	location, valid := authorizeRedirectURL(cfg.panelAuthorizeURL, response.TxID)
	if !valid || location == "" {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	cookieValue, err := encodeTransactionCookie(transactionCookie{TxID: response.TxID, State: state, Verifier: verifier})
	if err != nil {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	http.SetCookie(w, &http.Cookie{
		Name:     TransactionCookieName,
		Value:    cookieValue,
		Path:     "/",
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   TransactionCookieMaxAge,
	})
	w.Header().Set("Location", location)
	w.WriteHeader(http.StatusFound)
}

func (s *Service) handleCallback(w http.ResponseWriter, r *http.Request) {
	setAuthResponseHeaders(w)
	if effectiveMethod(r) != http.MethodGet {
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	cfg, ok := s.currentConfig()
	if !ok {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	domain := NormalizeDomain(r.Host)
	route, exists := cfg.routes[domain]
	if !exists || domain == "" {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	cookies := parseRequestCookies(r.Header.Values("Cookie"))
	if cookies.duplicate || cookies.tooMany {
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	transactionValue, exists := cookies.pgw[TransactionCookieName]
	if !exists || transactionValue == "" {
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	transaction, err := decodeTransactionCookie(transactionValue)
	if err != nil {
		clearTransactionCookie(w)
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	query := r.URL.Query()
	code := query.Get("code")
	state := query.Get("state")
	if code == "" || state == "" || len(state) != len(transaction.State) ||
		subtle.ConstantTimeCompare([]byte(state), []byte(transaction.State)) != 1 {
		clearTransactionCookie(w)
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	response, err := s.request(r.Context(), Request{
		Kind:         requestKindRedeemCode,
		Domain:       domain,
		TxID:         transaction.TxID,
		State:        transaction.State,
		Code:         code,
		CodeVerifier: transaction.Verifier,
	})
	if err != nil {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	if !response.OK || response.AccessToken == "" {
		clearTransactionCookie(w)
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	// Re-read the policy snapshot after the Panel round-trip: a revocation or
	// auth_ver bump may have been pushed while the code was being redeemed, and
	// the freshly issued token must be checked against the latest policy.
	latest, ready := s.currentConfig()
	if !ready {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	currentRoute, exists := latest.routes[domain]
	if !exists {
		clearTransactionCookie(w)
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	route = currentRoute
	cfg = latest
	if response.AuthVer != route.AuthVer {
		clearTransactionCookie(w)
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	if response.CookieName != "" && response.CookieName != route.CookieName {
		clearTransactionCookie(w)
		writeStatus(w, http.StatusUnauthorized)
		return
	}
	if _, status := s.verifyToken(response.AccessToken, route, cfg, s.nowTime()); status != 0 {
		if status == http.StatusUnauthorized {
			clearTransactionCookie(w)
		}
		writeStatus(w, status)
		return
	}
	if !validRelativeURI(response.RedirectURI) {
		writeStatus(w, http.StatusServiceUnavailable)
		return
	}
	maxAge := response.MaxAgeSeconds
	if maxAge <= 0 || maxAge > MaxCookieAgeSeconds {
		maxAge = MaxCookieAgeSeconds
	}
	clearTransactionCookie(w)
	http.SetCookie(w, &http.Cookie{
		Name:     route.CookieName,
		Value:    response.AccessToken,
		Path:     "/",
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   maxAge,
	})
	w.Header().Set("Location", response.RedirectURI)
	w.WriteHeader(http.StatusSeeOther)
}

func clearTransactionCookie(w http.ResponseWriter) {
	http.SetCookie(w, &http.Cookie{
		Name:     TransactionCookieName,
		Value:    "",
		Path:     "/",
		Secure:   true,
		HttpOnly: true,
		SameSite: http.SameSiteLaxMode,
		MaxAge:   -1,
	})
}

func authorizeRedirectURL(base, txID string) (string, bool) {
	if strings.TrimSpace(base) == "" || txID == "" {
		return "", false
	}
	parsed, err := url.Parse(base)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "https" && parsed.Scheme != "http") {
		return "", false
	}
	query := parsed.Query()
	query.Set("tx_id", txID)
	parsed.RawQuery = query.Encode()
	return parsed.String(), true
}
