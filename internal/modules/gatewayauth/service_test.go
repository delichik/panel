package gatewayauth

import (
	"context"
	"crypto"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"testing"
	"time"

	"panel/internal/platform/config"
	storage "panel/internal/platform/database"
	panelerr "panel/internal/platform/errors"
	secretstore "panel/internal/platform/secrets"
)

type fakeMembership struct {
	routes          map[string][]ProtectedRoute
	served          map[string]map[string]bool
	serversByDomain map[string][]string
	offlineGrace    int
}

func (f *fakeMembership) GatewayServiceTokenOfflineGraceSeconds(context.Context) (int, error) {
	return f.offlineGrace, nil
}

func (f *fakeMembership) GatewayAuthRoutes(_ context.Context, serverID string) ([]ProtectedRoute, error) {
	return append([]ProtectedRoute(nil), f.routes[serverID]...), nil
}

func (f *fakeMembership) IsGatewayForDomain(_ context.Context, serverID, domain string) (bool, error) {
	return f.served[serverID][normalizeDomain(domain)], nil
}

func (f *fakeMembership) GatewayServerIDs(_ context.Context, domain string) ([]string, error) {
	return append([]string(nil), f.serversByDomain[normalizeDomain(domain)]...), nil
}

type fakeNodeSource struct {
	nodes map[string][]GatewayNode
}

func (f *fakeNodeSource) GatewayNodesForDomain(_ context.Context, domain string) ([]GatewayNode, error) {
	return append([]GatewayNode(nil), f.nodes[normalizeDomain(domain)]...), nil
}

func (f *fakeNodeSource) GatewayClusterNodes(_ context.Context) ([]GatewayNode, error) {
	seen := map[string]struct{}{}
	out := make([]GatewayNode, 0)
	for _, nodes := range f.nodes {
		for _, node := range nodes {
			if _, ok := seen[node.ServerID]; ok {
				continue
			}
			seen[node.ServerID] = struct{}{}
			out = append(out, node)
		}
	}
	return out, nil
}

type fakeValidator struct {
	sessions map[string]SessionInfo
}

func (f *fakeValidator) ValidateGatewaySSO(_ context.Context, token string) (SessionInfo, bool) {
	info, ok := f.sessions[token]
	return info, ok
}

type testClock struct {
	mu  sync.Mutex
	now time.Time
}

func (c *testClock) Now() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.now
}

func (c *testClock) Advance(d time.Duration) {
	c.mu.Lock()
	c.now = c.now.Add(d)
	c.mu.Unlock()
}

type gatewayTestEnv struct {
	svc   *Service
	ms    *fakeMembership
	nodes *fakeNodeSource
	v     *fakeValidator
	clock *testClock
	cfg   config.Config
}

func newGatewayTestEnv(t *testing.T) *gatewayTestEnv {
	t.Helper()
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	store, err := storage.Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	t.Cleanup(func() { _ = store.Close() })
	secrets, err := secretstore.Open(cfg, store.AppDB())
	if err != nil {
		t.Fatalf("open secret store: %v", err)
	}
	ms := &fakeMembership{
		routes: map[string][]ProtectedRoute{
			"srv-1": {{Domain: "app.example.test", AuthVer: 2}},
		},
		served: map[string]map[string]bool{
			"srv-1": {
				"app.example.test":      true,
				"disabled.example.test": true,
			},
		},
		serversByDomain: map[string][]string{
			"app.example.test": {"srv-1"},
		},
	}
	nodes := &fakeNodeSource{nodes: map[string][]GatewayNode{}}
	validator := &fakeValidator{sessions: map[string]SessionInfo{}}
	clock := &testClock{now: time.Date(2030, 1, 2, 3, 4, 5, 0, time.UTC)}
	svc, err := NewService(store.AppDB(), secrets, validator,
		WithMembership(ms),
		WithNodeSource(nodes),
		WithPanelAuthorizeBase(func() string { return "https://panel.example.test/" }),
		WithNow(clock.Now),
	)
	if err != nil {
		t.Fatalf("new gatewayauth service: %v", err)
	}
	return &gatewayTestEnv{svc: svc, ms: ms, nodes: nodes, v: validator, clock: clock, cfg: cfg}
}

func pkceChallenge(verifier string) string {
	sum := sha256.Sum256([]byte(verifier))
	return base64.RawURLEncoding.EncodeToString(sum[:])
}

func createTransaction(t *testing.T, env *gatewayTestEnv, serverID, domain, state, verifier, originalURI string) GatewayResponse {
	t.Helper()
	resp := env.svc.HandleGatewayRequest(context.Background(), serverID, GatewayRequest{
		RequestID:     "create-" + state,
		Kind:          KindCreateTransaction,
		ServerID:      serverID,
		Domain:        domain,
		OriginalURI:   originalURI,
		State:         state,
		CodeChallenge: pkceChallenge(verifier),
	})
	if !resp.OK {
		t.Fatalf("create_transaction(%s/%s) failed: %s", serverID, domain, resp.Error)
	}
	return resp
}

func parseCallbackCode(t *testing.T, callback string) (code, state string) {
	t.Helper()
	parsed, err := url.Parse(callback)
	if err != nil {
		t.Fatalf("parse callback %q: %v", callback, err)
	}
	return parsed.Query().Get("code"), parsed.Query().Get("state")
}

type issuedCode struct {
	txID     string
	code     string
	state    string
	verifier string
	domain   string
	serverID string
}

func issueCode(t *testing.T, env *gatewayTestEnv, serverID, domain, ssoToken string) issuedCode {
	t.Helper()
	state := "state-" + fmt.Sprintf("%d", env.clock.Now().UnixNano()) + "-" + domain
	verifier := "verifier-very-long-secret-" + state
	created := createTransaction(t, env, serverID, domain, state, verifier, "/dashboard?tab=1")
	callback, err := env.svc.Authorize(context.Background(), created.TxID, ssoToken)
	if err != nil {
		t.Fatalf("authorize tx %s: %v", created.TxID, err)
	}
	code, callbackState := parseCallbackCode(t, callback)
	if code == "" || callbackState != state {
		t.Fatalf("callback %q missing code/state", callback)
	}
	return issuedCode{txID: created.TxID, code: code, state: state, verifier: verifier, domain: domain, serverID: serverID}
}

func redeemRequest(issued issuedCode) GatewayRequest {
	return GatewayRequest{
		RequestID:    "redeem-" + issued.state,
		Kind:         KindRedeemCode,
		ServerID:     issued.serverID,
		Domain:       issued.domain,
		TxID:         issued.txID,
		State:        issued.state,
		Code:         issued.code,
		CodeVerifier: issued.verifier,
	}
}

func decodeJWT(t *testing.T, token string) (header map[string]any, payload map[string]any, signingInput string, signature []byte) {
	t.Helper()
	parts := strings.Split(token, ".")
	if len(parts) != 3 {
		t.Fatalf("token is not a JWT: %q", token)
	}
	rawHeader, err := base64.RawURLEncoding.DecodeString(parts[0])
	if err != nil {
		t.Fatalf("decode header: %v", err)
	}
	rawPayload, err := base64.RawURLEncoding.DecodeString(parts[1])
	if err != nil {
		t.Fatalf("decode payload: %v", err)
	}
	sig, err := base64.RawURLEncoding.DecodeString(parts[2])
	if err != nil {
		t.Fatalf("decode signature: %v", err)
	}
	if err := json.Unmarshal(rawHeader, &header); err != nil {
		t.Fatalf("header json: %v", err)
	}
	if err := json.Unmarshal(rawPayload, &payload); err != nil {
		t.Fatalf("payload json: %v", err)
	}
	return header, payload, parts[0] + "." + parts[1], sig
}

func TestGatewaySnapshotRoutesKeysAndPolicyHash(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	now := env.clock.Now()
	env.ms.routes["srv-1"] = []ProtectedRoute{
		{Domain: "B.Example.Test.", AuthVer: 2, StrictOffline: true},
		{Domain: "A.Example.Test", AuthVer: 1},
	}

	snapshot, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(snapshot.Routes) != 2 {
		t.Fatalf("routes = %d, want 2", len(snapshot.Routes))
	}
	if snapshot.Routes[0].Domain != "a.example.test" || snapshot.Routes[1].Domain != "b.example.test" {
		t.Fatalf("routes must be normalized and sorted: %#v", snapshot.Routes)
	}
	if snapshot.Routes[0].AuthVer != 1 || snapshot.Routes[0].StrictOffline {
		t.Fatalf("route a policy = %#v", snapshot.Routes[0])
	}
	if snapshot.Routes[1].AuthVer != 2 || !snapshot.Routes[1].StrictOffline {
		t.Fatalf("route b policy = %#v", snapshot.Routes[1])
	}
	if snapshot.Routes[0].CookieName != CookieName("a.example.test") ||
		snapshot.Routes[1].CookieName != CookieName("b.example.test") {
		t.Fatalf("cookie names = %q / %q", snapshot.Routes[0].CookieName, snapshot.Routes[1].CookieName)
	}
	if !strings.HasPrefix(snapshot.Routes[0].CookieName, CookiePrefix) || len(snapshot.Routes[0].CookieName) <= len(CookiePrefix) {
		t.Fatalf("cookie name must carry the gateway prefix: %q", snapshot.Routes[0].CookieName)
	}
	if CookieName("APP.example.test.") != CookieName("app.example.test") {
		t.Fatal("cookie name must be derived from the normalized domain")
	}
	if snapshot.PanelAuthorizeURL != "https://panel.example.test/api/v1/gateway-auth/authorize" {
		t.Fatalf("panel authorize url = %q", snapshot.PanelAuthorizeURL)
	}
	if snapshot.PanelTimeUnix != now.Unix() {
		t.Fatalf("panel time = %d, want %d", snapshot.PanelTimeUnix, now.Unix())
	}
	if snapshot.PolicyHash == "" || len(snapshot.PolicyHash) != 64 {
		t.Fatalf("policy hash = %q", snapshot.PolicyHash)
	}
	if len(snapshot.PublicKeys) != 1 {
		t.Fatalf("public keys = %d, want 1", len(snapshot.PublicKeys))
	}
	key := snapshot.PublicKeys[0]
	if key.KID == "" || !strings.Contains(key.PublicKeyPEM, "BEGIN PUBLIC KEY") {
		t.Fatalf("public key = %#v", key)
	}
	block, _ := pem.Decode([]byte(key.PublicKeyPEM))
	if block == nil {
		t.Fatal("public key PEM invalid")
	}
	parsed, err := x509.ParsePKIXPublicKey(block.Bytes)
	if err != nil {
		t.Fatalf("parse public key: %v", err)
	}
	rsaPublic, ok := parsed.(*rsa.PublicKey)
	if !ok || rsaPublic.N.BitLen() < 2048 {
		t.Fatalf("public key must be RSA 2048, got %T", parsed)
	}
	var ciphertext string
	if err := env.svc.appDB.QueryRow(`SELECT private_key_ciphertext FROM gateway_auth_signing_keys WHERE kid = ?`, key.KID).Scan(&ciphertext); err != nil {
		t.Fatalf("read private key ciphertext: %v", err)
	}
	if strings.Contains(ciphertext, "PRIVATE KEY") || ciphertext == "" {
		t.Fatal("private key must be encrypted at rest")
	}

	// PanelTimeUnix changes every snapshot but must not change the hash.
	env.clock.Advance(10 * time.Second)
	next, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("second snapshot: %v", err)
	}
	if next.PanelTimeUnix == snapshot.PanelTimeUnix {
		t.Fatal("panel time should advance")
	}
	if next.PolicyHash != snapshot.PolicyHash {
		t.Fatal("policy hash must ignore panel time")
	}
	// Any route version change must change the hash.
	env.ms.routes["srv-1"][0].AuthVer = 3
	changed, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("third snapshot: %v", err)
	}
	if changed.PolicyHash == snapshot.PolicyHash {
		t.Fatal("policy hash must change when auth_ver changes")
	}
}

func TestSigningKeyRotationKeepsOldKeyPublishedUntilExpiry(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: env.clock.Now().Add(2 * time.Hour)}
	first, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(first.PublicKeys) != 1 {
		t.Fatalf("initial keys = %d, want 1", len(first.PublicKeys))
	}
	oldKID := first.PublicKeys[0].KID
	if err := env.svc.RotateSigningKey(ctx); err != nil {
		t.Fatalf("rotate: %v", err)
	}
	rotated, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot after rotate: %v", err)
	}
	if len(rotated.PublicKeys) != 2 {
		t.Fatalf("keys after rotate = %d, want 2 (new + retiring)", len(rotated.PublicKeys))
	}
	newKID := ""
	for _, key := range rotated.PublicKeys {
		if key.KID != oldKID {
			newKID = key.KID
		}
	}
	if newKID == "" {
		t.Fatal("rotation did not publish a new key")
	}
	if rotated.PolicyHash == first.PolicyHash {
		t.Fatal("key rotation must change the policy hash")
	}

	// Restarting the service must reuse the existing active key, not mint another.
	storeSecrets, err := secretstore.Open(env.cfg, env.svc.appDB)
	if err != nil {
		t.Fatalf("reopen secret store: %v", err)
	}
	restarted, err := NewService(env.svc.appDB, storeSecrets, env.v,
		WithMembership(env.ms), WithNodeSource(env.nodes), WithNow(env.clock.Now))
	if err != nil {
		t.Fatalf("restart service: %v", err)
	}
	restartedSnapshot, err := restarted.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("restarted snapshot: %v", err)
	}
	if len(restartedSnapshot.PublicKeys) != 2 {
		t.Fatalf("restart must not create another active key, keys = %d", len(restartedSnapshot.PublicKeys))
	}

	// A token issued after rotation must be signed by the new active key.
	issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
	redeemed := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemRequest(issued))
	if !redeemed.OK {
		t.Fatalf("redeem after rotate: %s", redeemed.Error)
	}
	header, _, _, _ := decodeJWT(t, redeemed.AccessToken)
	if header["kid"] != newKID {
		t.Fatalf("token kid = %v, want new key %s", header["kid"], newKID)
	}

	env.clock.Advance(JWTCookieTTL + 31*time.Second)
	expired, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot after key expiry: %v", err)
	}
	if len(expired.PublicKeys) != 1 || expired.PublicKeys[0].KID != newKID {
		t.Fatalf("retired key must stop being published after expiry: %#v", expired.PublicKeys)
	}
}

func TestSigningKeyRotationWaitsForAllOnlineGatewayAcks(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: env.clock.Now().Add(2 * time.Hour)}
	env.nodes.nodes[normalizeDomain("app.example.test")] = []GatewayNode{
		{ServerID: "srv-1", Name: "one", Connected: true, Capable: true},
		{ServerID: "srv-2", Name: "two", Connected: true, Capable: true},
	}
	first, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	oldKID := first.PublicKeys[0].KID
	if err := env.svc.RotateSigningKey(ctx); err != nil {
		t.Fatalf("start rotation: %v", err)
	}
	rotated, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot after rotation start: %v", err)
	}
	newKID := ""
	for _, key := range rotated.PublicKeys {
		if key.KID != oldKID {
			newKID = key.KID
		}
	}
	if newKID == "" || rotated.PolicyHash == first.PolicyHash {
		t.Fatalf("pending key not published: %#v", rotated)
	}

	// 一个节点 ACK 后仍不能切签，旧 active 继续用于签发。
	env.svc.RecordGatewayAck("srv-1", GatewayAck{PolicyHash: rotated.PolicyHash})
	stillOld := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
	stillOldResp := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemRequest(stillOld))
	if !stillOldResp.OK {
		t.Fatalf("redeem while waiting for ACK: %s", stillOldResp.Error)
	}
	if header, _, _, _ := decodeJWT(t, stillOldResp.AccessToken); header["kid"] != oldKID {
		t.Fatalf("token kid while rotation pending = %v, want old %s", header["kid"], oldKID)
	}

	// 第二个在线节点 ACK 包含新公钥的快照后自动切签。
	otherSnapshot, err := env.svc.SnapshotForGateway(ctx, "srv-2")
	if err != nil {
		t.Fatalf("snapshot srv-2: %v", err)
	}
	// 不同节点服务的受保护域名集合可以不同，策略哈希按节点分别计算；ACK
	// 必须匹配该节点自身收到的最新快照。
	env.svc.RecordGatewayAck("srv-2", GatewayAck{PolicyHash: otherSnapshot.PolicyHash})
	after := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
	afterResp := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemRequest(after))
	if !afterResp.OK {
		t.Fatalf("redeem after promotion: %s", afterResp.Error)
	}
	if header, _, _, _ := decodeJWT(t, afterResp.AccessToken); header["kid"] != newKID {
		t.Fatalf("token kid after promotion = %v, want %s", header["kid"], newKID)
	}
}

func TestAuthorizationAndRedeemIssueGatewayJWT(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	now := env.clock.Now()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: now.Add(2 * time.Hour)}
	env.ms.routes["srv-1"][0].AuthVer = 3
	state := "state-flow"
	verifier := "verifier-flow-1234567890abcdef"
	created := createTransaction(t, env, "srv-1", "APP.example.test.", state, verifier, "/dashboard?tab=1")
	if created.TxID == "" || created.RequestID != "create-"+state {
		t.Fatalf("create response = %#v", created)
	}

	if _, err := env.svc.Authorize(ctx, created.TxID, "not-a-valid-sso"); err == nil {
		t.Fatal("authorize must reject an invalid SSO token")
	} else {
		var domainErr *panelerr.Error
		if !errors.As(err, &domainErr) || domainErr.HTTPStatus != http.StatusUnauthorized {
			t.Fatalf("invalid SSO must return Unauthorized, got %v", err)
		}
	}

	callback, err := env.svc.Authorize(ctx, created.TxID, "sso-1")
	if err != nil {
		t.Fatalf("authorize: %v", err)
	}
	if !strings.HasPrefix(callback, "https://app.example.test"+CallbackPath+"?") {
		t.Fatalf("callback = %q", callback)
	}
	code, callbackState := parseCallbackCode(t, callback)
	if code == "" || callbackState != state {
		t.Fatalf("callback code/state missing: %q", callback)
	}

	redeemReq := GatewayRequest{
		RequestID:    "redeem-1",
		Kind:         KindRedeemCode,
		ServerID:     "srv-1",
		Domain:       "app.example.test",
		TxID:         created.TxID,
		State:        state,
		Code:         code,
		CodeVerifier: verifier,
	}
	resp := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemReq)
	if !resp.OK {
		t.Fatalf("redeem failed: %s", resp.Error)
	}
	if resp.RequestID != "redeem-1" || resp.AccessToken == "" {
		t.Fatalf("redeem response = %#v", resp)
	}
	if resp.ExpiresAtUnix != now.Add(JWTCookieTTL).Unix() {
		t.Fatalf("expires_at = %d, want %d", resp.ExpiresAtUnix, now.Add(JWTCookieTTL).Unix())
	}
	if resp.AuthVer != 3 || resp.CookieName != CookieName("app.example.test") || resp.MaxAgeSeconds != 1800 {
		t.Fatalf("redeem policy fields = %#v", resp)
	}
	if resp.RedirectURI != "/dashboard?tab=1" {
		t.Fatalf("redirect_uri = %q", resp.RedirectURI)
	}

	header, payload, signingInput, signature := decodeJWT(t, resp.AccessToken)
	if header["alg"] != "RS256" || header["typ"] != "JWT" || header["kid"] == "" {
		t.Fatalf("JWT header = %#v", header)
	}
	if payload["typ"] != "pgw+jwt" || payload["iss"] != "seamark" ||
		payload["aud"] != "app.example.test" || payload["origin"] != "app.example.test" {
		t.Fatalf("JWT identity claims = %#v", payload)
	}
	if payload["ver"] != float64(3) || payload["sub"] != "usr_1" || payload["ug"] != float64(7) {
		t.Fatalf("JWT policy claims = %#v", payload)
	}
	if int64(payload["iat"].(float64)) != now.Unix() ||
		int64(payload["exp"].(float64)) != now.Add(JWTCookieTTL).Unix() {
		t.Fatalf("JWT iat/exp = %#v", payload)
	}
	jti, _ := payload["jti"].(string)
	if jti == "" {
		t.Fatal("JWT must carry a jti")
	}

	snapshot, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	pemBlock, _ := pem.Decode([]byte(snapshot.PublicKeys[0].PublicKeyPEM))
	key, err := x509.ParsePKIXPublicKey(pemBlock.Bytes)
	if err != nil {
		t.Fatalf("parse snapshot key: %v", err)
	}
	rsaPublic, ok := key.(*rsa.PublicKey)
	if !ok {
		t.Fatalf("snapshot key type = %T", key)
	}
	digest := sha256.Sum256([]byte(signingInput))
	if err := rsa.VerifyPKCS1v15(rsaPublic, crypto.SHA256, digest[:], signature); err != nil {
		t.Fatalf("snapshot key must verify the token signature: %v", err)
	}

	var storedJTI, storedUser, storedOrigin string
	if err := env.svc.appDB.QueryRow(`SELECT jti, user_id, origin FROM gateway_auth_tokens WHERE jti = ?`, jti).Scan(&storedJTI, &storedUser, &storedOrigin); err != nil {
		t.Fatalf("token index row missing: %v", err)
	}
	if storedUser != "usr_1" || storedOrigin != "app.example.test" {
		t.Fatalf("token index row = jti=%q user=%q origin=%q", storedJTI, storedUser, storedOrigin)
	}

	replay := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemReq)
	if replay.OK || replay.Error != ErrorCodeCodeUsed {
		t.Fatalf("replayed code response = %#v, want %s", replay, ErrorCodeCodeUsed)
	}

	// exp must be capped by the session expiry when that is sooner.
	shortSession := now.Add(10 * time.Minute)
	env.v.sessions["sso-short"] = SessionInfo{UserID: "usr_2", Username: "bob", Generation: 9, ExpiresAt: shortSession}
	issuedShort := issueCode(t, env, "srv-1", "app.example.test", "sso-short")
	shortResp := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemRequest(issuedShort))
	if !shortResp.OK {
		t.Fatalf("short redeem failed: %s", shortResp.Error)
	}
	if shortResp.ExpiresAtUnix != shortSession.Unix() {
		t.Fatalf("exp must be capped by session expiry: got %d want %d", shortResp.ExpiresAtUnix, shortSession.Unix())
	}
	if shortResp.MaxAgeSeconds != 1800 {
		t.Fatalf("max_age_seconds = %d, want 1800", shortResp.MaxAgeSeconds)
	}
}

func TestCreateTransactionRejectsUnsafeInputs(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	base := func() GatewayRequest {
		return GatewayRequest{
			RequestID:     "req",
			Kind:          KindCreateTransaction,
			ServerID:      "srv-1",
			Domain:        "app.example.test",
			OriginalURI:   "/ok",
			State:         "state-1",
			CodeChallenge: pkceChallenge("verifier-state-1"),
		}
	}
	env.ms.routes["srv-2"] = []ProtectedRoute{{Domain: "app.example.test", AuthVer: 1}}
	env.ms.served["srv-2"] = map[string]bool{"app.example.test": true}

	cases := []struct {
		name     string
		serverID string
		mutate   func(*GatewayRequest)
		want     string
	}{
		{name: "unsupported kind", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.Kind = "bogus" }, want: ErrorCodeUnsupportedKind},
		{name: "request server mismatch", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.ServerID = "srv-2" }, want: ErrorCodeInvalidRequest},
		{name: "empty server", serverID: "", want: ErrorCodeInvalidRequest},
		{name: "invalid domain", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.Domain = "bad domain" }, want: ErrorCodeInvalidRequest},
		{name: "domain with port", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.Domain = "app.example.test:443" }, want: ErrorCodeInvalidRequest},
		{name: "missing state", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.State = "" }, want: ErrorCodeInvalidState},
		{name: "control in state", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.State = "bad\nstate" }, want: ErrorCodeInvalidState},
		{name: "absolute uri", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = "https://evil.example/" }, want: ErrorCodeInvalidOriginalURI},
		{name: "protocol relative uri", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = "//evil.example/" }, want: ErrorCodeInvalidOriginalURI},
		{name: "backslash uri", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = `/a\b` }, want: ErrorCodeInvalidOriginalURI},
		{name: "encoded protocol relative", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = "/%2f%2fevil.example/" }, want: ErrorCodeInvalidOriginalURI},
		{name: "encoded backslash", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = "/%5cevil.example/" }, want: ErrorCodeInvalidOriginalURI},
		{name: "double encoded newline", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = "/%250aevil" }, want: ErrorCodeInvalidOriginalURI},
		{name: "raw crlf", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.OriginalURI = "/ok\r\n" }, want: ErrorCodeInvalidOriginalURI},
		{name: "missing pkce challenge", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.CodeChallenge = "" }, want: ErrorCodeInvalidCodeChallenge},
		{name: "server is not a gateway", serverID: "srv-9", mutate: func(r *GatewayRequest) { r.ServerID = "" }, want: ErrorCodeNotGateway},
		{name: "auth disabled domain", serverID: "srv-1", mutate: func(r *GatewayRequest) { r.Domain = "disabled.example.test" }, want: ErrorCodeDomainNotProtected},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			req := base()
			if tc.mutate != nil {
				tc.mutate(&req)
			}
			resp := env.svc.HandleGatewayRequest(ctx, tc.serverID, req)
			if resp.OK || resp.Error != tc.want {
				t.Fatalf("response = %#v, want error %s", resp, tc.want)
			}
			if resp.RequestID != req.RequestID {
				t.Fatalf("request id = %q, want %q", resp.RequestID, req.RequestID)
			}
		})
	}
	if len(env.svc.txs) != 0 {
		t.Fatalf("failed requests must not create transactions: %d", len(env.svc.txs))
	}

	for _, original := range []string{"/", "/a/b?x=1#frag", "/%2e%2e/relative"} {
		req := base()
		req.State = "state-" + original
		req.OriginalURI = original
		resp := env.svc.HandleGatewayRequest(ctx, "srv-1", req)
		if !resp.OK || resp.TxID == "" {
			t.Fatalf("safe original_uri %q rejected: %#v", original, resp)
		}
	}
	if len(env.svc.txs) != 3 {
		t.Fatalf("safe requests created %d transactions, want 3", len(env.svc.txs))
	}
}

func TestRedeemValidationConsumesCodeOnlyOnSuccess(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	now := env.clock.Now()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: now.Add(2 * time.Hour)}
	env.ms.routes["srv-2"] = []ProtectedRoute{{Domain: "app.example.test", AuthVer: 2}}
	env.ms.served["srv-2"] = map[string]bool{"app.example.test": true}

	redeem := func(issued issuedCode, mutate func(*GatewayRequest)) GatewayResponse {
		req := redeemRequest(issued)
		if mutate != nil {
			mutate(&req)
		}
		return env.svc.HandleGatewayRequest(ctx, issued.serverID, req)
	}

	t.Run("state mismatch does not consume", func(t *testing.T) {
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
		if resp := redeem(issued, func(r *GatewayRequest) { r.State = "wrong" }); resp.OK || resp.Error != ErrorCodeStateMismatch {
			t.Fatalf("state mismatch = %#v", resp)
		}
		if resp := redeem(issued, nil); !resp.OK {
			t.Fatalf("code should survive state mismatch: %s", resp.Error)
		}
	})
	t.Run("wrong code does not consume", func(t *testing.T) {
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
		if resp := redeem(issued, func(r *GatewayRequest) { r.Code = "wrong-code" }); resp.OK || resp.Error != ErrorCodeCodeInvalid {
			t.Fatalf("wrong code = %#v", resp)
		}
		if resp := redeem(issued, nil); !resp.OK {
			t.Fatalf("code should survive wrong-code attempt: %s", resp.Error)
		}
	})
	t.Run("wrong verifier does not consume", func(t *testing.T) {
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
		if resp := redeem(issued, func(r *GatewayRequest) { r.CodeVerifier = "wrong-verifier" }); resp.OK || resp.Error != ErrorCodePKCEFailed {
			t.Fatalf("wrong verifier = %#v", resp)
		}
		if resp := redeem(issued, nil); !resp.OK {
			t.Fatalf("code should survive PKCE failure: %s", resp.Error)
		}
	})
	t.Run("unauthorized transaction has no code", func(t *testing.T) {
		created := createTransaction(t, env, "srv-1", "app.example.test", "state-never-authorized", "verifier-never-authorized", "/ok")
		req := GatewayRequest{Kind: KindRedeemCode, ServerID: "srv-1", Domain: "app.example.test", TxID: created.TxID, State: "state-never-authorized", Code: "some-code", CodeVerifier: "verifier-never-authorized"}
		resp := env.svc.HandleGatewayRequest(ctx, "srv-1", req)
		if resp.OK || resp.Error != ErrorCodeCodeInvalid {
			t.Fatalf("unauthorized redeem = %#v", resp)
		}
	})
	t.Run("gateway node B redeems callback created by node A", func(t *testing.T) {
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
		req := redeemRequest(issued)
		req.ServerID = "srv-2"
		resp := env.svc.HandleGatewayRequest(ctx, "srv-2", req)
		if !resp.OK || resp.AccessToken == "" || resp.AuthVer != 2 {
			t.Fatalf("cross-node redeem = %#v", resp)
		}
	})
	t.Run("code expiry and reauthorize", func(t *testing.T) {
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
		env.clock.Advance(CodeTTL + time.Second)
		if resp := redeem(issued, nil); resp.OK || resp.Error != ErrorCodeCodeExpired {
			t.Fatalf("expired code = %#v", resp)
		}
		callback, err := env.svc.Authorize(ctx, issued.txID, "sso-1")
		if err != nil {
			t.Fatalf("reauthorize: %v", err)
		}
		newCode, _ := parseCallbackCode(t, callback)
		reissued := issued
		reissued.code = newCode
		if resp := redeem(reissued, nil); !resp.OK {
			t.Fatalf("reissued code failed: %s", resp.Error)
		}
	})
	t.Run("transaction expiry", func(t *testing.T) {
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-1")
		env.clock.Advance(TransactionTTL + time.Second)
		if resp := redeem(issued, nil); resp.OK || resp.Error != ErrorCodeTransactionExpired {
			t.Fatalf("expired transaction = %#v", resp)
		}
	})
	t.Run("expired session rejects and consumes", func(t *testing.T) {
		env.v.sessions["sso-temp"] = SessionInfo{UserID: "usr_9", Username: "temp", Generation: 2, ExpiresAt: env.clock.Now().Add(time.Hour)}
		issued := issueCode(t, env, "srv-1", "app.example.test", "sso-temp")
		delete(env.v.sessions, "sso-temp")
		if resp := redeem(issued, nil); resp.OK || resp.Error != ErrorCodeSessionInvalid {
			t.Fatalf("invalid session = %#v", resp)
		}
		if resp := redeem(issued, nil); resp.OK || resp.Error != ErrorCodeCodeUsed {
			t.Fatalf("code should be consumed before session revalidation: %#v", resp)
		}
	})
}

func TestRevocationSnapshotOnlyCarriesUnexpiredRevokedJTIs(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	now := env.clock.Now()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: now.Add(2 * time.Hour)}
	env.v.sessions["sso-2"] = SessionInfo{UserID: "usr_2", Username: "bob", Generation: 8, ExpiresAt: now.Add(2 * time.Hour)}

	issue := func(token string) string {
		issued := issueCode(t, env, "srv-1", "app.example.test", token)
		resp := env.svc.HandleGatewayRequest(ctx, "srv-1", redeemRequest(issued))
		if !resp.OK {
			t.Fatalf("redeem %s: %s", token, resp.Error)
		}
		_, payload, _, _ := decodeJWT(t, resp.AccessToken)
		return payload["jti"].(string)
	}
	jti1 := issue("sso-1")
	jti2 := issue("sso-2")

	snapshot, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot: %v", err)
	}
	if len(snapshot.RevokedJTIs) != 0 {
		t.Fatalf("no token revoked yet: %v", snapshot.RevokedJTIs)
	}
	if err := env.svc.RevokeUserTokens(ctx, "usr_1"); err != nil {
		t.Fatalf("revoke user: %v", err)
	}
	snapshot, _ = env.svc.SnapshotForGateway(ctx, "srv-1")
	if len(snapshot.RevokedJTIs) != 1 || snapshot.RevokedJTIs[0] != jti1 {
		t.Fatalf("revoked after user revoke = %v, want [%s]", snapshot.RevokedJTIs, jti1)
	}
	if err := env.svc.RevokeAllTokens(ctx); err != nil {
		t.Fatalf("revoke all: %v", err)
	}
	snapshot, _ = env.svc.SnapshotForGateway(ctx, "srv-1")
	want := []string{jti1, jti2}
	sort.Strings(want)
	if strings.Join(snapshot.RevokedJTIs, ",") != strings.Join(want, ",") {
		t.Fatalf("revoked after revoke all = %v, want %v", snapshot.RevokedJTIs, want)
	}

	// Revocation state remains in the index, but expired jtis disappear from
	// snapshots after the Agent's ±30s clock-skew window.
	env.clock.Advance(JWTCookieTTL + 31*time.Second)
	expired, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatalf("snapshot after expiry: %v", err)
	}
	if len(expired.RevokedJTIs) != 0 {
		t.Fatalf("expired revoked jtis must not be sent: %v", expired.RevokedJTIs)
	}
	var revoked int
	if err := env.svc.appDB.QueryRow(`SELECT COUNT(*) FROM gateway_auth_tokens WHERE revoked_at IS NOT NULL`).Scan(&revoked); err != nil {
		t.Fatalf("count revoked rows: %v", err)
	}
	if revoked != 2 {
		t.Fatalf("revocation rows = %d, want 2", revoked)
	}
}

func TestNodeStatusesCombinesCapabilityConnectivityAndAck(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	env.ms.routes["srv-1"] = []ProtectedRoute{{Domain: "app.example.test", AuthVer: 2}}
	env.nodes.nodes["app.example.test"] = []GatewayNode{
		{ServerID: "srv-1", Name: "Active", Connected: true, Capable: true},
		{ServerID: "srv-2", Name: "Stale", Connected: true, Capable: true},
		{ServerID: "srv-3", Name: "Old Agent", Connected: true, Capable: false},
		{ServerID: "srv-4", Name: "Offline", Connected: false, Capable: true},
		{ServerID: "srv-5", Name: "Failed", Connected: true, Capable: true},
		{ServerID: "srv-6", Name: "Fresh", Connected: true, Capable: true},
	}
	env.svc.RecordGatewayAck("srv-1", GatewayAck{PolicyHash: "hash", Applied: []GatewayAuthAppliedVersion{{Domain: "app.example.test", AuthVer: 2}}})
	env.svc.RecordGatewayAck("srv-2", GatewayAck{Applied: []GatewayAuthAppliedVersion{{Domain: "app.example.test", AuthVer: 1}}})
	env.svc.RecordGatewayAck("srv-3", GatewayAck{Applied: []GatewayAuthAppliedVersion{{Domain: "app.example.test", AuthVer: 2}}})
	env.svc.RecordGatewayAck("srv-4", GatewayAck{Applied: []GatewayAuthAppliedVersion{{Domain: "app.example.test", AuthVer: 2}}})
	env.svc.RecordGatewayAck("srv-5", GatewayAck{Applied: []GatewayAuthAppliedVersion{{Domain: "app.example.test", AuthVer: 2}}, Error: "apply failed"})

	statuses, err := env.svc.NodeStatuses(ctx, "APP.example.test.")
	if err != nil {
		t.Fatalf("node statuses: %v", err)
	}
	if len(statuses) != 6 {
		t.Fatalf("statuses = %d, want 6", len(statuses))
	}
	byServer := map[string]NodeStatus{}
	for _, status := range statuses {
		byServer[status.ServerID] = status
	}
	expect := func(serverID, wantStatus string, wantApplied int, wantDetail string) {
		t.Helper()
		got, ok := byServer[serverID]
		if !ok {
			t.Fatalf("missing status for %s", serverID)
		}
		if got.Status != wantStatus || got.AppliedAuthVer != wantApplied || got.Detail != wantDetail {
			t.Fatalf("%s status = %#v, want status=%s applied=%d detail=%q", serverID, got, wantStatus, wantApplied, wantDetail)
		}
	}
	expect("srv-1", NodeStatusActive, 2, "")
	expect("srv-2", NodeStatusSyncing, 1, "")
	expect("srv-3", NodeStatusIncompatible, 2, "gateway_auth_agent_capability_missing")
	expect("srv-4", NodeStatusOffline, 2, "")
	expect("srv-5", NodeStatusFailed, 2, "apply failed")
	expect("srv-6", NodeStatusSyncing, 0, "")

	if _, err := env.svc.NodeStatuses(ctx, "bad domain"); err == nil {
		t.Fatal("invalid domain must return an error")
	}

	// SetNodeSource works after construction; without a node source the
	// membership server list is used with connectivity/capability assumed.
	env.svc.SetNodeSource(nil)
	fallback, err := env.svc.NodeStatuses(ctx, "app.example.test")
	if err != nil {
		t.Fatalf("fallback node statuses: %v", err)
	}
	if len(fallback) != 1 || fallback[0].ServerID != "srv-1" || fallback[0].Status != NodeStatusActive {
		t.Fatalf("fallback statuses = %#v", fallback)
	}
}

func TestTransactionExpiryInAuthorize(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	env.v.sessions["sso-1"] = SessionInfo{UserID: "usr_1", Username: "alice", Generation: 7, ExpiresAt: env.clock.Now().Add(time.Hour)}
	created := createTransaction(t, env, "srv-1", "app.example.test", "state-expire", "verifier-expire", "/ok")
	env.clock.Advance(TransactionTTL + time.Second)
	if _, err := env.svc.Authorize(ctx, created.TxID, "sso-1"); err == nil {
		t.Fatal("expired transaction must not authorize")
	} else {
		var domainErr *panelerr.Error
		if !errors.As(err, &domainErr) || domainErr.Code != ErrorCodeTransactionExpired {
			t.Fatalf("expired authorize error = %v", err)
		}
	}
}

func TestPanelAuthorizeBaseURLIncludesNonDefaultPort(t *testing.T) {
	cases := []struct {
		domain string
		listen string
		want   string
	}{
		{"seamark.imiku.moe", "0.0.0.0:8443", "https://seamark.imiku.moe:8443"},
		{"seamark.imiku.moe", "127.0.0.1:8443", "https://seamark.imiku.moe:8443"},
		{"panel.example.test", ":443", "https://panel.example.test"},
		{"panel.example.test", "", "https://panel.example.test"},
		{"", ":8443", ""},
	}
	for _, tc := range cases {
		if got := PanelAuthorizeBaseURL(tc.domain, tc.listen); got != tc.want {
			t.Fatalf("PanelAuthorizeBaseURL(%q, %q) = %q, want %q", tc.domain, tc.listen, got, tc.want)
		}
	}
}

func TestGatewaySnapshotIncludesActiveServiceTokensAndOfflineGrace(t *testing.T) {
	env := newGatewayTestEnv(t)
	ctx := context.Background()
	now := env.clock.Now()
	env.ms.offlineGrace = 45
	if _, err := env.svc.appDB.ExecContext(ctx, `INSERT INTO users(id,username,display_name,password_hash,status,builtin,generation,must_change_password,created_at,updated_at)
		VALUES('usr_svc','svc','Service','hash','active',0,1,0,?,?)`, formatDBTime(now), formatDBTime(now)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.appDB.ExecContext(ctx, `INSERT INTO gateway_auth_service_tokens(id,user_id,note,domain,token_hash,token_prefix,expires_at,revoked_at,revoked_by,last_used_at,created_at,updated_at)
		VALUES('svc_1','usr_svc','app','app.example.test','hash-1','smk_abc',NULL,NULL,'',NULL,?,?)`, formatDBTime(now), formatDBTime(now)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.appDB.ExecContext(ctx, `INSERT INTO gateway_auth_service_tokens(id,user_id,note,domain,token_hash,token_prefix,expires_at,revoked_at,revoked_by,last_used_at,created_at,updated_at)
		VALUES('svc_2','usr_svc','temp','app.example.test','hash-2','smk_def',NULL,NULL,'',NULL,?,?)`, formatDBTime(now), formatDBTime(now)); err != nil {
		t.Fatal(err)
	}
	if _, err := env.svc.appDB.ExecContext(ctx, `INSERT INTO gateway_auth_service_tokens(id,user_id,note,domain,token_hash,token_prefix,expires_at,revoked_at,revoked_by,last_used_at,created_at,updated_at)
		VALUES('svc_3','usr_svc','other','other.example.test','hash-3','smk_ghi',NULL,NULL,'',NULL,?,?)`, formatDBTime(now), formatDBTime(now)); err != nil {
		t.Fatal(err)
	}
	snapshot, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatal(err)
	}
	if snapshot.ServiceTokenOfflineGraceSeconds != 45 {
		t.Fatalf("offline grace = %d, want 45", snapshot.ServiceTokenOfflineGraceSeconds)
	}
	if len(snapshot.ServiceTokens) != 2 {
		t.Fatalf("service tokens = %#v, want only app.example.test tokens", snapshot.ServiceTokens)
	}
	for _, token := range snapshot.ServiceTokens {
		if token.Domain != "app.example.test" || token.ExpiresAtUnix != 0 {
			t.Fatalf("unexpected service token policy %#v", token)
		}
	}
	if snapshot.PolicyHash == "" {
		t.Fatal("policy hash must include service tokens and offline grace")
	}
	env.ms.offlineGrace = 0
	changed, err := env.svc.SnapshotForGateway(ctx, "srv-1")
	if err != nil {
		t.Fatal(err)
	}
	if changed.PolicyHash == snapshot.PolicyHash {
		t.Fatal("changing service token offline grace must change the policy hash")
	}
}
