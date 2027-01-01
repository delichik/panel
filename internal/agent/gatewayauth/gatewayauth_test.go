package gatewayauth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"
	"time"
)

const testDomain = "ops.example.com"

var testCookieName = "__Host-PGW-" + "0123456789ab"

type testSigner struct {
	kid string
	key *rsa.PrivateKey
	pem string
}

func newTestSigner(t *testing.T) *testSigner {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	publicKey, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	return &testSigner{
		kid: "kid-1",
		key: key,
		pem: string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: publicKey})),
	}
}

func (s *testSigner) sign(t *testing.T, claims map[string]any) string {
	t.Helper()
	header := map[string]any{"alg": "RS256", "typ": "JWT", "kid": s.kid}
	headerJSON, err := json.Marshal(header)
	if err != nil {
		t.Fatal(err)
	}
	payloadJSON, err := json.Marshal(claims)
	if err != nil {
		t.Fatal(err)
	}
	headerPart := base64.RawURLEncoding.EncodeToString(headerJSON)
	payloadPart := base64.RawURLEncoding.EncodeToString(payloadJSON)
	signingInput := headerPart + "." + payloadPart
	digest := sha256.Sum256([]byte(signingInput))
	signature, err := rsa.SignPKCS1v15(rand.Reader, s.key, crypto.SHA256, digest[:])
	if err != nil {
		t.Fatal(err)
	}
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(signature)
}

func validClaims(now time.Time, route Route, jti string) map[string]any {
	return map[string]any{
		"typ":    "pgw+jwt",
		"iss":    "seamark",
		"aud":    route.Domain,
		"origin": route.Domain,
		"ver":    route.AuthVer,
		"iat":    now.Add(-5 * time.Second).Unix(),
		"exp":    now.Add(30 * time.Minute).Unix(),
		"jti":    jti,
		"sub":    "user-1",
		"ug":     7,
	}
}

func defaultRoute() Route {
	return Route{Domain: testDomain, AuthVer: 1, StrictOffline: false, CookieName: testCookieName}
}

func configFor(signer *testSigner, routes ...Route) Config {
	return Config{
		PolicyHash:        "policy-hash-1",
		Routes:            routes,
		Keys:              []Key{{KID: signer.kid, PublicKeyPEM: signer.pem}},
		PanelAuthorizeURL: "https://panel.example.com/api/v1/gateway-auth/authorize",
	}
}

type fakeClock struct {
	mu      sync.Mutex
	current time.Time
}

func (c *fakeClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.current
}

func (c *fakeClock) Set(value time.Time) {
	c.mu.Lock()
	c.current = value
	c.mu.Unlock()
}

type testSender struct {
	mu      sync.Mutex
	reports []Report
	onSend  func(Report)
}

func (s *testSender) Send(report Report) error {
	s.mu.Lock()
	s.reports = append(s.reports, report)
	hook := s.onSend
	s.mu.Unlock()
	if hook != nil {
		hook(report)
	}
	return nil
}

func (s *testSender) snapshot() []Report {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]Report(nil), s.reports...)
}

func (s *testSender) requestReports() []Request {
	var out []Request
	for _, report := range s.snapshot() {
		out = append(out, report.Requests...)
	}
	return out
}

func newReadyService(t *testing.T, cfg Config) (*Service, *testSender, *fakeClock) {
	t.Helper()
	clock := &fakeClock{current: time.Unix(1_800_000_000, 0).UTC()}
	service := NewService()
	service.now = clock.Now
	sender := &testSender{}
	service.BindSender(sender.Send)
	service.SetServerID("server-1")
	ack := service.ApplyConfig(cfg)
	if ack.Error != "" {
		t.Fatalf("ApplyConfig error = %q", ack.Error)
	}
	return service, sender, clock
}

func gatewayHTTPRequest(method, target, host string, headers map[string]string, cookie string) *http.Request {
	request := httptest.NewRequest(method, target, nil)
	request.Host = host
	for key, value := range headers {
		request.Header.Set(key, value)
	}
	if cookie != "" {
		request.Header.Set("Cookie", cookie)
	}
	return request
}

func serveHandler(service *Service, request *http.Request) *httptest.ResponseRecorder {
	recorder := httptest.NewRecorder()
	NewServer(service, "").Handler().ServeHTTP(recorder, request)
	return recorder
}

func TestVerifyAcceptsValidTokenAndStripsGatewayCookies(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-valid"))
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain,
		map[string]string{"Accept": "text/html"},
		"theme=dark; __Host-PGW-"+strings.Repeat("a", 12)+"=noise; "+route.CookieName+"="+token+"; sid=abc; __Host-PGW-Txn=txn-cookie")
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("status = %d, body = %q", recorder.Code, recorder.Body.String())
	}
	if got, want := recorder.Header().Get(ResponseHeaderUpstreamCookie), "theme=dark; sid=abc"; got != want {
		t.Fatalf("upstream cookie = %q, want %q", got, want)
	}
	_, present := recorder.Header()[http.CanonicalHeaderKey(ResponseHeaderUpstreamCookie)]
	if !present {
		t.Fatal("X-PGW-Upstream-Cookie header must be present on success")
	}
}

func TestVerifyAcceptsServiceTokenForBoundDomainAndRejectsOtherDomains(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	rawToken := "smk_service_token_secret"
	sum := sha256.Sum256([]byte(rawToken))
	cfg := configFor(signer, route)
	otherRoute := route
	otherRoute.Domain = "other.example.test"
	otherRoute.CookieName = "__Host-PGW-other0000001"
	cfg.Routes = append(cfg.Routes, otherRoute)
	cfg.ServiceTokens = []ServiceToken{{ID: "svc_1", Domain: testDomain, TokenHash: hex.EncodeToString(sum[:])}}
	service, _, _ := newReadyService(t, cfg)
	request := gatewayHTTPRequest(http.MethodPost, "http://"+testDomain+"/verify", testDomain,
		map[string]string{ServiceTokenHeader: rawToken, "Origin": "https://untrusted.example"},
		"sid=abc; __Host-PGW-noise=drop")
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("service token status = %d, want 204", recorder.Code)
	}
	if got := recorder.Header().Get(ResponseHeaderUpstreamCookie); got != "sid=abc" {
		t.Fatalf("upstream cookie = %q, want sid=abc", got)
	}
	bad := gatewayHTTPRequest(http.MethodGet, "http://other.example.test/verify", "other.example.test",
		map[string]string{ServiceTokenHeader: rawToken}, "")
	if recorder := serveHandler(service, bad); recorder.Code != http.StatusForbidden {
		t.Fatalf("wrong-domain service token status = %d, want 403", recorder.Code)
	}
}

func TestVerifyServiceTokenHasNoOfflineGraceByDefaultAndHonorsConfiguredGrace(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	rawToken := "smk_service_token_offline"
	sum := sha256.Sum256([]byte(rawToken))
	cfg := configFor(signer, route)
	cfg.ServiceTokens = []ServiceToken{{ID: "svc_1", Domain: testDomain, TokenHash: hex.EncodeToString(sum[:])}}
	service, _, clock := newReadyService(t, cfg)
	service.mu.Lock()
	service.connected = false
	service.disconnectedAt = clock.Now()
	service.mu.Unlock()
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain,
		map[string]string{ServiceTokenHeader: rawToken}, "")
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("default offline service token status = %d, want 503", recorder.Code)
	}

	cfg.ServiceTokenOfflineGraceSeconds = 60
	service, _, clock = newReadyService(t, cfg)
	service.mu.Lock()
	service.connected = false
	service.disconnectedAt = clock.Now()
	service.mu.Unlock()
	if recorder := serveHandler(service, request); recorder.Code != http.StatusNoContent {
		t.Fatalf("within offline grace status = %d, want 204", recorder.Code)
	}
	clock.Set(clock.Now().Add(61 * time.Second))
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("after offline grace status = %d, want 503", recorder.Code)
	}
}

func TestVerifyRequiresSameOriginForWritesAndWebSocketHandshakes(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-origin"))
	cookie := route.CookieName + "=" + token

	for _, tc := range []struct {
		name, method string
		headers      map[string]string
		want         int
	}{
		{name: "same-origin write", method: http.MethodPost, headers: map[string]string{"Origin": "https://" + testDomain}, want: http.StatusNoContent},
		{name: "same-origin write over https", method: http.MethodPost, headers: map[string]string{"Origin": "https://" + testDomain, "X-Forwarded-Proto": "https"}, want: http.StatusNoContent},
		{name: "scheme mismatch write", method: http.MethodPost, headers: map[string]string{"Origin": "https://" + testDomain, "X-Forwarded-Proto": "http"}, want: http.StatusUnauthorized},
		{name: "missing origin on write", method: http.MethodPost, headers: nil, want: http.StatusUnauthorized},
		{name: "cross-origin write", method: http.MethodPut, headers: map[string]string{"Origin": "https://evil.example.com"}, want: http.StatusUnauthorized},
		{name: "null origin", method: http.MethodPost, headers: map[string]string{"Origin": "null"}, want: http.StatusUnauthorized},
		{name: "same-origin websocket", method: http.MethodGet, headers: map[string]string{"Origin": "https://" + testDomain, "Upgrade": "websocket"}, want: http.StatusNoContent},
		{name: "cross-origin websocket", method: http.MethodGet, headers: map[string]string{"Origin": "https://evil.example.com", "Upgrade": "websocket"}, want: http.StatusUnauthorized},
		{name: "safe GET without origin", method: http.MethodGet, headers: nil, want: http.StatusNoContent},
	} {
		t.Run(tc.name, func(t *testing.T) {
			request := gatewayHTTPRequest(tc.method, "http://"+testDomain+"/verify", testDomain, tc.headers, cookie)
			recorder := serveHandler(service, request)
			if recorder.Code != tc.want {
				t.Fatalf("status = %d, want %d", recorder.Code, tc.want)
			}
		})
	}
}

func TestVerifyStripsAllGatewayCookiesAndAllowsEmptyBusinessCookie(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-empty-business"))
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("status = %d", recorder.Code)
	}
	if got := recorder.Header().Get(ResponseHeaderUpstreamCookie); got != "" {
		t.Fatalf("upstream cookie = %q, want empty", got)
	}
}

func TestVerifyRejectsTokenProblems(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	baseTime := time.Unix(1_800_000_100, 0).UTC()

	cases := []struct {
		name   string
		mutate func(map[string]any)
		status int
	}{
		{name: "expired", mutate: func(c map[string]any) { c["exp"] = baseTime.Add(-31 * time.Second).Unix() }, status: 401},
		{name: "future iat", mutate: func(c map[string]any) { c["iat"] = baseTime.Add(31 * time.Second).Unix() }, status: 401},
		{name: "wrong ver", mutate: func(c map[string]any) { c["ver"] = 2 }, status: 401},
		{name: "missing ver", mutate: func(c map[string]any) { delete(c, "ver") }, status: 401},
		{name: "wrong audience", mutate: func(c map[string]any) { c["aud"] = "other.example.com" }, status: 401},
		{name: "wrong origin", mutate: func(c map[string]any) { c["origin"] = "other.example.com" }, status: 401},
		{name: "missing audience", mutate: func(c map[string]any) { delete(c, "aud"); delete(c, "origin") }, status: 401},
		{name: "wrong issuer", mutate: func(c map[string]any) { c["iss"] = "other" }, status: 401},
		{name: "wrong type", mutate: func(c map[string]any) { c["typ"] = "jwt" }, status: 401},
		{name: "missing jti", mutate: func(c map[string]any) { delete(c, "jti") }, status: 401},
		{name: "expired beyond skew only", mutate: func(c map[string]any) { c["exp"] = baseTime.Add(-20 * time.Second).Unix() }, status: 204},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			service, _, clock := newReadyService(t, configFor(signer, route))
			clock.current = baseTime
			claims := validClaims(baseTime, route, "jti-case")
			testCase.mutate(claims)
			token := signer.sign(t, claims)
			request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
			recorder := serveHandler(service, request)
			if recorder.Code != testCase.status {
				t.Fatalf("status = %d, want %d", recorder.Code, testCase.status)
			}
		})
	}
}

func TestVerifyRejectsRevokedJti(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	cfg := configFor(signer, route)
	cfg.RevokedJTIs = []string{"jti-revoked"}
	service, _, clock := newReadyService(t, cfg)
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-revoked"))
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", recorder.Code)
	}
}

func TestVerifyRejectsUnknownKidAndTamperedSignature(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-1"))
	parts := strings.Split(token, ".")
	// 修改签名的首个字符，确保改变实际解码字节；只改 base64url 末字符可能
	// 落在未使用的补齐位上，解码后签名不变而被误判为篡改失败。
	first := parts[2][0]
	if first == 'A' {
		parts[2] = "B" + parts[2][1:]
	} else {
		parts[2] = "A" + parts[2][1:]
	}
	tampered := strings.Join(parts, ".")
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+tampered)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("tampered token status = %d, want 401", recorder.Code)
	}

	other := newTestSigner(t)
	other.kid = "kid-unknown"
	unknownKidToken := other.sign(t, validClaims(clock.Now(), route, "jti-2"))
	request = gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+unknownKidToken)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("unknown kid status = %d, want 401", recorder.Code)
	}
}

func TestVerifyRejectsDuplicateAndExcessiveGatewayCookies(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-cookies"))

	duplicate := route.CookieName + "=" + token + "; " + route.CookieName + "=" + token
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, duplicate)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("duplicate cookie status = %d, want 401", recorder.Code)
	}

	var parts []string
	parts = append(parts, route.CookieName+"="+token)
	for index := 0; index < MaxGatewayCookies-1; index++ {
		parts = append(parts, fmt.Sprintf("__Host-PGW-extra%d=x", index))
	}
	request = gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, strings.Join(parts, "; "))
	if recorder := serveHandler(service, request); recorder.Code != http.StatusNoContent {
		t.Fatalf("exactly %d gateway cookies status = %d, want 204", MaxGatewayCookies, recorder.Code)
	}
	parts = append(parts, "__Host-PGW-extra-overflow=x")
	request = gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, strings.Join(parts, "; "))
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("overflowing gateway cookie status = %d, want 401", recorder.Code)
	}
}

func TestVerifyFailClosedWithoutSnapshotOrForUnknownHost(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()

	empty := NewService()
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"=token")
	if recorder := serveHandler(empty, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("no policy status = %d, want 503", recorder.Code)
	}

	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-host"))
	request = gatewayHTTPRequest(http.MethodGet, "http://other.example.com/verify", "other.example.com", nil, route.CookieName+"="+token)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("unknown host status = %d, want 503", recorder.Code)
	}
	request = gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, "theme=dark")
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("missing token status = %d, want 401", recorder.Code)
	}
}

func TestVerifyRejectsClockSkewBeyondThreshold(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	skewed := configFor(signer, route)
	skewed.PanelTimeUnix = clock.Now().Add(-31 * time.Second).Unix()
	ack := service.ApplyConfig(skewed)
	if ack.Error != "gateway_auth_clock_skew_exceeded" {
		t.Fatalf("skewed config ack = %#v", ack)
	}
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-skew"))
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("clock-skewed node status = %d, want 503", recorder.Code)
	}
}

func TestApplyConfigRejectsBadKeyAndReportsAck(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, sender, _ := newReadyService(t, configFor(signer, route))

	bad := configFor(signer, route)
	bad.Keys = []Key{{KID: "kid-bad", PublicKeyPEM: "not a pem"}}
	ack := service.ApplyConfig(bad)
	if ack.Error == "" || len(ack.Applied) != 0 || ack.PolicyHash != bad.PolicyHash {
		t.Fatalf("bad key ack = %#v", ack)
	}
	reports := sender.snapshot()
	var sawBadAck bool
	for _, report := range reports {
		if report.Ack != nil && report.Ack.Error != "" {
			sawBadAck = true
		}
	}
	if !sawBadAck {
		t.Fatal("expected failed ACK to be sent through the stream sender")
	}
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"=token")
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("after invalid config status = %d, want 503", recorder.Code)
	}

	empty := Config{PolicyHash: "empty-policy"}
	ack = service.ApplyConfig(empty)
	if ack.Error != "" || len(ack.Applied) != 0 || ack.PolicyHash != "empty-policy" {
		t.Fatalf("empty routes ack = %#v", ack)
	}
}

func TestApplyConfigRejectsStaleAuthVerAndKeepsRevocationsMonotonic(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	route.AuthVer = 2
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-old-revocation"))

	revoked := configFor(signer, route)
	revoked.PolicyHash = "policy-revoked"
	revoked.RevokedJTIs = []string{"jti-old-revocation"}
	if ack := service.ApplyConfig(revoked); ack.Error != "" {
		t.Fatalf("revoked config ack = %#v", ack)
	}
	// 后到的快照即使漏掉了旧撤销项，也不能让已吊销 jti 复活。
	withoutRevoked := configFor(signer, route)
	withoutRevoked.PolicyHash = "policy-without-revoked"
	if ack := service.ApplyConfig(withoutRevoked); ack.Error != "" {
		t.Fatalf("config without revoked list ack = %#v", ack)
	}
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("revoked jti resurrected: status = %d, want 401", recorder.Code)
	}

	// 旧 auth_ver 的乱序快照被拒绝，保留当前 v2 策略。
	stale := configFor(signer, route)
	stale.Routes = []Route{{Domain: testDomain, AuthVer: 1, CookieName: route.CookieName}}
	if ack := service.ApplyConfig(stale); ack.Error != "gateway_auth_stale_version" {
		t.Fatalf("stale config ack = %#v", ack)
	}
	current, ok := service.currentConfig()
	if !ok || current.routes[testDomain].AuthVer != 2 {
		t.Fatalf("current route after stale config = %#v", current)
	}
}

func TestOfflineGraceStrictOfflineAndReconnect(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, sender, clock := newReadyService(t, configFor(signer, route))
	_ = sender
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-offline"))
	unbind := func() {}
	// Rebinding below replaces the original sender; simulate a disconnect of
	// the current stream by binding a fresh sender and unbinding it.
	sender2 := &testSender{}
	unbind = service.BindSender(sender2.Send)
	service.ApplyConfig(configFor(signer, route))
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusNoContent {
		t.Fatalf("before disconnect status = %d, want 204", recorder.Code)
	}
	unbind()
	clock.Set(clock.Now().Add(4 * time.Minute))
	if recorder := serveHandler(service, request); recorder.Code != http.StatusNoContent {
		t.Fatalf("within grace status = %d, want 204", recorder.Code)
	}
	clock.Set(clock.Now().Add(time.Minute + time.Second))
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("after grace status = %d, want 503", recorder.Code)
	}

	// A fresh stream must fail-closed until its first policy snapshot arrives.
	sender3 := &testSender{}
	unbind = service.BindSender(sender3.Send)
	defer unbind()
	if recorder := serveHandler(service, request); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("awaiting config status = %d, want 503", recorder.Code)
	}
	service.ApplyConfig(configFor(signer, route))
	if recorder := serveHandler(service, request); recorder.Code != http.StatusNoContent {
		t.Fatalf("after reconnect config status = %d, want 204", recorder.Code)
	}

	strictRoute := route
	strictRoute.StrictOffline = true
	strictService, _, strictClock := newReadyService(t, configFor(signer, strictRoute))
	strictToken := signer.sign(t, validClaims(strictClock.Now(), strictRoute, "jti-strict"))
	strictSender := &testSender{}
	strictUnbind := strictService.BindSender(strictSender.Send)
	strictService.ApplyConfig(configFor(signer, strictRoute))
	strictUnbind()
	strictClock.Set(strictClock.Now().Add(time.Second))
	strictRequest := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, strictRoute.CookieName+"="+strictToken)
	if recorder := serveHandler(strictService, strictRequest); recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("strict offline status = %d, want 503", recorder.Code)
	}
}

func TestOfflineGraceCutoffUsesEarlierTokenExpiry(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	now := clock.Now()
	claims := validClaims(now, route, "jti-short")
	claims["exp"] = now.Add(2 * time.Minute).Unix()
	token := signer.sign(t, claims)
	sender := &testSender{}
	unbind := service.BindSender(sender.Send)
	service.ApplyConfig(configFor(signer, route))
	unbind()
	clock.Set(now.Add(2*time.Minute + 31*time.Second))
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token)
	if recorder := serveHandler(service, request); recorder.Code != http.StatusUnauthorized {
		t.Fatalf("expired token within offline grace status = %d, want 401", recorder.Code)
	}
}

func TestBeginLoginCreatesTransactionAndRedirects(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, sender, clock := newReadyService(t, configFor(signer, route))
	clock.current = clock.Now()
	var captured Request
	sender.onSend = func(report Report) {
		for _, request := range report.Requests {
			if request.Kind == requestKindCreateTransaction {
				captured = request
				service.PendingResponse(Response{RequestID: request.RequestID, OK: true, TxID: "tx-123"})
			}
		}
	}
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/begin-login", testDomain, map[string]string{
		"Accept":             "text/html,application/xhtml+xml",
		"Sec-Fetch-Mode":     "navigate",
		"Sec-Fetch-Dest":     "document",
		OriginalURIHeader:    "/d/42?range=1h",
		OriginalMethodHeader: "GET",
	}, "theme=dark")
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusFound {
		t.Fatalf("status = %d, body = %q", recorder.Code, recorder.Body.String())
	}
	if got, want := recorder.Header().Get("Location"), "https://panel.example.com/api/v1/gateway-auth/authorize?tx_id=tx-123"; got != want {
		t.Fatalf("location = %q, want %q", got, want)
	}
	if recorder.Header().Get("Cache-Control") != "no-store" || recorder.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("cache/referrer headers = %q/%q", recorder.Header().Get("Cache-Control"), recorder.Header().Get("Referrer-Policy"))
	}
	if captured.Kind != requestKindCreateTransaction || captured.ServerID != "server-1" || captured.Domain != testDomain ||
		captured.OriginalURI != "/d/42?range=1h" || captured.State == "" || captured.CodeChallenge == "" {
		t.Fatalf("create transaction request = %#v", captured)
	}
	cookies := recorder.Result().Cookies()
	var txn *http.Cookie
	for _, cookie := range cookies {
		if cookie.Name == TransactionCookieName {
			txn = cookie
		}
	}
	if txn == nil {
		t.Fatalf("missing txn cookie: %v", recorder.Header().Values("Set-Cookie"))
	}
	if !txn.Secure || !txn.HttpOnly || txn.SameSite != http.SameSiteLaxMode || txn.Path != "/" || txn.MaxAge != TransactionCookieMaxAge {
		t.Fatalf("txn cookie attributes = %#v", txn)
	}
	decoded, err := decodeTransactionCookie(txn.Value)
	if err != nil {
		t.Fatal(err)
	}
	if decoded.TxID != "tx-123" || decoded.State != captured.State || decoded.Verifier == "" {
		t.Fatalf("decoded txn cookie = %#v", decoded)
	}
	if captured.CodeChallenge != pkceChallenge(decoded.Verifier) {
		t.Fatalf("code challenge = %q, want PKCE S256 of verifier", captured.CodeChallenge)
	}
}

func TestBeginLoginRejectsNonNavigationsAndUnsafeURIs(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, _ := newReadyService(t, configFor(signer, route))

	baseHeaders := func() map[string]string {
		return map[string]string{
			"Accept":             "text/html",
			"Sec-Fetch-Mode":     "navigate",
			OriginalURIHeader:    "/d/42?range=1h",
			OriginalMethodHeader: "GET",
		}
	}
	cases := []struct {
		name     string
		mutate   func(map[string]string, *http.Request)
		wantCode int
	}{
		{name: "not html accept", mutate: func(h map[string]string, _ *http.Request) { h["Accept"] = "application/json" }, wantCode: 401},
		{name: "no fetch metadata", mutate: func(h map[string]string, _ *http.Request) { delete(h, "Sec-Fetch-Mode"); delete(h, "Sec-Fetch-Dest") }, wantCode: 401},
		{name: "sec fetch dest document", mutate: func(h map[string]string, _ *http.Request) {
			h["Sec-Fetch-Mode"] = "cors"
			h["Sec-Fetch-Dest"] = "document"
		}, wantCode: 503},
		{name: "post original method", mutate: func(h map[string]string, _ *http.Request) { h[OriginalMethodHeader] = "POST" }, wantCode: 401},
		{name: "missing original uri", mutate: func(h map[string]string, _ *http.Request) { delete(h, OriginalURIHeader) }, wantCode: 401},
		{name: "protocol relative uri", mutate: func(h map[string]string, _ *http.Request) { h[OriginalURIHeader] = "//evil.example/x" }, wantCode: 401},
		{name: "backslash uri", mutate: func(h map[string]string, _ *http.Request) { h[OriginalURIHeader] = "/a\\b" }, wantCode: 401},
		{name: "encoded double slash", mutate: func(h map[string]string, _ *http.Request) { h[OriginalURIHeader] = "/%2f%2fevil.example" }, wantCode: 401},
		{name: "double encoded double slash", mutate: func(h map[string]string, _ *http.Request) { h[OriginalURIHeader] = "/%252f%252fevil.example" }, wantCode: 401},
		{name: "crlf", mutate: func(h map[string]string, _ *http.Request) { h[OriginalURIHeader] = "/a%0d%0ab" }, wantCode: 401},
		{name: "absolute url", mutate: func(h map[string]string, _ *http.Request) { h[OriginalURIHeader] = "https://evil.example/" }, wantCode: 401},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			headers := baseHeaders()
			if testCase.name == "sec fetch dest document" {
				// Success path needs a Panel response; without one the request
				// is unavailable, which still proves navigation was accepted.
				service.requestTimeout = 20 * time.Millisecond
			}
			testCase.mutate(headers, nil)
			method := http.MethodGet
			if testCase.name == "post original method" {
				// The production proxy can issue a GET subrequest with the
				// original method carried in X-Original-Method; exercise the
				// POST case with an actual POST as well.
				method = http.MethodPost
			}
			request := gatewayHTTPRequest(method, "http://"+testDomain+"/begin-login", testDomain, headers, "")
			recorded := httptest.NewRecorder()
			NewServer(service, "").Handler().ServeHTTP(recorded, request)
			if recorded.Code != testCase.wantCode {
				t.Fatalf("status = %d, want %d", recorded.Code, testCase.wantCode)
			}
		})
	}
}

func TestCallbackRedeemsCodeVerifiesTokenAndSetsCookies(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, sender, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-callback"))
	var captured Request
	sender.onSend = func(report Report) {
		for _, request := range report.Requests {
			if request.Kind == requestKindRedeemCode {
				captured = request
				service.PendingResponse(Response{
					RequestID:     request.RequestID,
					OK:            true,
					TxID:          request.TxID,
					AccessToken:   token,
					ExpiresAtUnix: clock.Now().Add(30 * time.Minute).Unix(),
					AuthVer:       route.AuthVer,
					CookieName:    route.CookieName,
					MaxAgeSeconds: 1800,
					RedirectURI:   "/d/42?range=1h",
				})
			}
		}
	}
	txnValue, err := encodeTransactionCookie(transactionCookie{TxID: "tx-1", State: "state-xyz", Verifier: "verifier-abc"})
	if err != nil {
		t.Fatal(err)
	}
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/callback?code=code-1&state=state-xyz", testDomain, map[string]string{
		OriginalMethodHeader: "GET",
	}, "theme=dark; "+TransactionCookieName+"="+txnValue)
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusSeeOther {
		t.Fatalf("status = %d, body = %q", recorder.Code, recorder.Body.String())
	}
	if got := recorder.Header().Get("Location"); got != "/d/42?range=1h" {
		t.Fatalf("location = %q", got)
	}
	if recorder.Header().Get("Cache-Control") != "no-store" || recorder.Header().Get("Referrer-Policy") != "no-referrer" {
		t.Fatalf("cache/referrer headers = %q/%q", recorder.Header().Get("Cache-Control"), recorder.Header().Get("Referrer-Policy"))
	}
	if captured.Kind != requestKindRedeemCode || captured.ServerID != "server-1" || captured.Domain != testDomain ||
		captured.TxID != "tx-1" || captured.State != "state-xyz" || captured.Code != "code-1" || captured.CodeVerifier != "verifier-abc" {
		t.Fatalf("redeem request = %#v", captured)
	}
	var routeCookie *http.Cookie
	var rawClear string
	for _, raw := range recorder.Header().Values("Set-Cookie") {
		if strings.HasPrefix(raw, TransactionCookieName+"=") {
			rawClear = raw
		}
	}
	for _, cookie := range recorder.Result().Cookies() {
		if cookie.Name == route.CookieName {
			routeCookie = cookie
		}
	}
	if routeCookie == nil {
		t.Fatalf("missing route cookie: %v", recorder.Header().Values("Set-Cookie"))
	}
	if routeCookie.Value != token || !routeCookie.Secure || !routeCookie.HttpOnly || routeCookie.SameSite != http.SameSiteLaxMode ||
		routeCookie.Path != "/" || routeCookie.MaxAge != 1800 {
		t.Fatalf("route cookie = %#v", routeCookie)
	}
	if rawClear == "" || !strings.Contains(rawClear, "Max-Age=0") || !strings.Contains(rawClear, "Path=/") {
		t.Fatalf("transaction cookie clear header = %q", rawClear)
	}
}

func TestCallbackRejectsBadStateDuplicateCookiesAndPanelFailures(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()

	buildService := func(t *testing.T) (*Service, *testSender, *fakeClock) {
		return newReadyService(t, configFor(signer, route))
	}
	txnValue, _ := encodeTransactionCookie(transactionCookie{TxID: "tx-1", State: "state-xyz", Verifier: "verifier-abc"})
	cases := []struct {
		name     string
		method   string
		query    string
		cookie   string
		wantCode int
	}{
		{name: "wrong method", method: http.MethodPost, query: "?code=c&state=state-xyz", cookie: TransactionCookieName + "=" + txnValue, wantCode: 401},
		{name: "missing txn cookie", method: http.MethodGet, query: "?code=c&state=state-xyz", cookie: "theme=dark", wantCode: 401},
		{name: "duplicate txn cookie", method: http.MethodGet, query: "?code=c&state=state-xyz", cookie: TransactionCookieName + "=" + txnValue + "; " + TransactionCookieName + "=" + txnValue, wantCode: 401},
		{name: "missing code", method: http.MethodGet, query: "?state=state-xyz", cookie: TransactionCookieName + "=" + txnValue, wantCode: 401},
		{name: "state mismatch", method: http.MethodGet, query: "?code=c&state=other", cookie: TransactionCookieName + "=" + txnValue, wantCode: 401},
		{name: "malformed txn cookie", method: http.MethodGet, query: "?code=c&state=state-xyz", cookie: TransactionCookieName + "=not-base64!", wantCode: 401},
		{name: "panel reject", method: http.MethodGet, query: "?code=c&state=state-xyz", cookie: TransactionCookieName + "=" + txnValue, wantCode: 401},
	}
	for _, testCase := range cases {
		t.Run(testCase.name, func(t *testing.T) {
			service, sender, _ := buildService(t)
			sender.onSend = func(report Report) {
				for _, request := range report.Requests {
					if request.Kind == requestKindRedeemCode {
						service.PendingResponse(Response{RequestID: request.RequestID, OK: false, Error: "invalid_state"})
					}
				}
			}
			request := gatewayHTTPRequest(testCase.method, "http://"+testDomain+"/callback"+testCase.query, testDomain, map[string]string{
				OriginalMethodHeader: testCase.method,
			}, testCase.cookie)
			recorder := serveHandler(service, request)
			if recorder.Code != testCase.wantCode {
				t.Fatalf("status = %d, want %d", recorder.Code, testCase.wantCode)
			}
			if testCase.name == "panel reject" && !strings.Contains(strings.Join(recorder.Header().Values("Set-Cookie"), "\n"), "Max-Age=0") {
				t.Fatal("panel reject should clear transaction cookie")
			}
		})
	}
}

func TestCallbackTokenValidationFailures(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	_, _, clock := newReadyService(t, configFor(signer, route))
	txnValue, _ := encodeTransactionCookie(transactionCookie{TxID: "tx-1", State: "state-xyz", Verifier: "verifier-abc"})

	validToken := signer.sign(t, validClaims(clock.Now(), route, "jti-good"))
	badCases := []struct {
		name          string
		response      func(*Service) Response
		wantCode      int
		wantSetCookie bool
	}{
		{name: "token bad signature", response: func(*Service) Response {
			return Response{OK: true, AccessToken: "a.b.c", AuthVer: route.AuthVer, CookieName: route.CookieName, MaxAgeSeconds: 1800, RedirectURI: "/ok"}
		}, wantCode: 401, wantSetCookie: true},
		{name: "token revoked", response: func(svc *Service) Response {
			cfg := configFor(signer, route)
			cfg.RevokedJTIs = []string{"jti-good"}
			svc.ApplyConfig(cfg)
			return Response{OK: true, AccessToken: validToken, AuthVer: route.AuthVer, CookieName: route.CookieName, MaxAgeSeconds: 1800, RedirectURI: "/ok"}
		}, wantCode: 401, wantSetCookie: true},
		{name: "auth ver mismatch", response: func(*Service) Response {
			return Response{OK: true, AccessToken: validToken, AuthVer: route.AuthVer + 1, CookieName: route.CookieName, MaxAgeSeconds: 1800, RedirectURI: "/ok"}
		}, wantCode: 401, wantSetCookie: true},
		{name: "cookie name mismatch", response: func(*Service) Response {
			return Response{OK: true, AccessToken: validToken, AuthVer: route.AuthVer, CookieName: "__Host-PGW-other", MaxAgeSeconds: 1800, RedirectURI: "/ok"}
		}, wantCode: 401, wantSetCookie: true},
		{name: "unsafe redirect", response: func(*Service) Response {
			return Response{OK: true, AccessToken: validToken, AuthVer: route.AuthVer, CookieName: route.CookieName, MaxAgeSeconds: 1800, RedirectURI: "//evil.example/"}
		}, wantCode: 503, wantSetCookie: true},
	}
	for _, testCase := range badCases {
		t.Run(testCase.name, func(t *testing.T) {
			service, sender, clock := newReadyService(t, configFor(signer, route))
			_ = clock
			sender.onSend = func(report Report) {
				for _, request := range report.Requests {
					if request.Kind == requestKindRedeemCode {
						response := testCase.response(service)
						response.RequestID = request.RequestID
						service.PendingResponse(response)
					}
				}
			}
			request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/callback?code=c&state=state-xyz", testDomain, map[string]string{
				OriginalMethodHeader: "GET",
			}, TransactionCookieName+"="+txnValue)
			recorder := serveHandler(service, request)
			if recorder.Code != testCase.wantCode {
				t.Fatalf("status = %d, want %d", recorder.Code, testCase.wantCode)
			}
			if testCase.wantSetCookie {
				if strings.Contains(strings.Join(recorder.Header().Values("Set-Cookie"), "\n"), route.CookieName+"=") {
					t.Fatal("invalid token must not set the gateway credential cookie")
				}
			}
		})
	}
}

func TestCallbackTimesOutWhenPanelDoesNotAnswer(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, _ := newReadyService(t, configFor(signer, route))
	service.requestTimeout = 30 * time.Millisecond
	txnValue, _ := encodeTransactionCookie(transactionCookie{TxID: "tx-1", State: "state-xyz", Verifier: "verifier-abc"})
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/callback?code=c&state=state-xyz", testDomain, map[string]string{
		OriginalMethodHeader: "GET",
	}, TransactionCookieName+"="+txnValue)
	start := time.Now()
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("status = %d, want 503", recorder.Code)
	}
	if time.Since(start) > time.Second {
		t.Fatal("callback did not honor request timeout")
	}
}

func TestPendingResponseAfterStreamDisconnectFailsPendingRequests(t *testing.T) {
	signer := newTestSigner(t)
	route := defaultRoute()
	service, sender, _ := newReadyService(t, configFor(signer, route))
	service.requestTimeout = time.Second
	// Simulate a new stream replacing the original sender, then start a request
	// that never receives a Panel response.
	sender.onSend = func(report Report) {}
	txnValue, _ := encodeTransactionCookie(transactionCookie{TxID: "tx-1", State: "state-xyz", Verifier: "verifier-abc"})
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/callback?code=c&state=state-xyz", testDomain, map[string]string{
		OriginalMethodHeader: "GET",
	}, TransactionCookieName+"="+txnValue)
	resultCh := make(chan int, 1)
	go func() {
		recorded := httptest.NewRecorder()
		NewServer(service, "").Handler().ServeHTTP(recorded, request)
		resultCh <- recorded.Code
	}()
	deadline := time.Now().Add(time.Second)
	for len(sender.requestReports()) == 0 && time.Now().Before(deadline) {
		time.Sleep(time.Millisecond)
	}
	if len(sender.requestReports()) == 0 {
		t.Fatal("expected redeem request to be sent")
	}
	// Rebinding a fresh sender disconnects the previous one and fails pending
	// requests immediately instead of waiting for the timeout.
	fresh := &testSender{}
	unbind := service.BindSender(fresh.Send)
	defer unbind()
	select {
	case code := <-resultCh:
		if code != http.StatusServiceUnavailable {
			t.Fatalf("status = %d, want 503", code)
		}
	case <-time.After(time.Second):
		t.Fatal("pending request was not failed on disconnect")
	}
}

func TestParseRequestCookiesPreservesBusinessCookies(t *testing.T) {
	parsed := parseRequestCookies([]string{"a=1; __Host-PGW-one=2; b=\"x y\"; __Host-PGW-two=3", "__Host-PGW-three=4"})
	if parsed.duplicate || parsed.tooMany {
		t.Fatalf("unexpected flags: %#v", parsed)
	}
	if got, want := parsed.upstreamCookie(), "a=1; b=\"x y\""; got != want {
		t.Fatalf("upstream cookie = %q, want %q", got, want)
	}
	if parsed.pgwCount != 3 || parsed.pgw["__Host-PGW-one"] != "2" || parsed.pgw["__Host-PGW-three"] != "4" {
		t.Fatalf("gateway cookies = %#v", parsed.pgw)
	}
	dup := parseRequestCookies([]string{"__Host-PGW-a=1; __Host-PGW-a=2"})
	if !dup.duplicate {
		t.Fatal("expected duplicate gateway cookie to be flagged")
	}
}

func TestValidRelativeURI(t *testing.T) {
	valid := []string{"/", "/d/42?range=1h", "/a/b%20c", "/a?next=%2Fb", "/%E4%B8%AD%E6%96%87"}
	for _, value := range valid {
		if !validRelativeURI(value) {
			t.Fatalf("validRelativeURI(%q) = false, want true", value)
		}
	}
	invalid := []string{"", "d/42", "//evil.example", "https://evil.example/", "/\\evil", "/a\\b", "/a\r\nb", "/%2f%2fevil.example", "/%252f%252fevil.example", "/a%0d%0ab", "/%5cevil"}
	for _, value := range invalid {
		if validRelativeURI(value) {
			t.Fatalf("validRelativeURI(%q) = true, want false", value)
		}
	}
}

func TestPKCEChallengeMatchesS256Vector(t *testing.T) {
	verifier := "dBjftJeZ4CVP-mB92K27uhbUJU1p1r_wW1gFWFOEjXk"
	want := "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM"
	if got := pkceChallenge(verifier); got != want {
		t.Fatalf("pkceChallenge = %q, want %q", got, want)
	}
}

func TestSocketPathEnvOverride(t *testing.T) {
	t.Setenv(SocketEnv, "/tmp/custom-auth.sock")
	if got := SocketPath(); got != "/tmp/custom-auth.sock" {
		t.Fatalf("SocketPath = %q", got)
	}
	t.Setenv(SocketEnv, "")
	if got := SocketPath(); got != DefaultSocketPath {
		t.Fatalf("SocketPath default = %q", got)
	}
}

func TestVerifyHandlerDoesNotBlockOtherRequestsOnContext(t *testing.T) {
	// Lightweight regression: verify has no external I/O and returns quickly
	// even when the request context is already cancelled.
	signer := newTestSigner(t)
	route := defaultRoute()
	service, _, clock := newReadyService(t, configFor(signer, route))
	token := signer.sign(t, validClaims(clock.Now(), route, "jti-fast"))
	ctx, cancel := context.WithCancel(context.Background())
	cancel()
	request := gatewayHTTPRequest(http.MethodGet, "http://"+testDomain+"/verify", testDomain, nil, route.CookieName+"="+token).WithContext(ctx)
	recorder := serveHandler(service, request)
	if recorder.Code != http.StatusNoContent {
		t.Fatalf("status = %d, want 204", recorder.Code)
	}
}
