package gatewayauth

import (
	"context"
	"crypto"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/subtle"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"errors"
	"net/url"
	"strings"
	"time"

	panelerr "panel/internal/platform/errors"
)

type gatewayJWTClaims struct {
	Typ    string `json:"typ"`
	Iss    string `json:"iss"`
	Aud    string `json:"aud"`
	Origin string `json:"origin"`
	Ver    int    `json:"ver"`
	Iat    int64  `json:"iat"`
	Exp    int64  `json:"exp"`
	Jti    string `json:"jti"`
	Sub    string `json:"sub,omitempty"`
	UG     int64  `json:"ug"`
}

func signGatewayJWT(material rsaKeyMaterial, claims gatewayJWTClaims) (string, error) {
	header, err := json.Marshal(map[string]any{"alg": "RS256", "typ": "JWT", "kid": material.kid})
	if err != nil {
		return "", err
	}
	payload, err := json.Marshal(claims)
	if err != nil {
		return "", err
	}
	signingInput := base64.RawURLEncoding.EncodeToString(header) + "." + base64.RawURLEncoding.EncodeToString(payload)
	digest := sha256.Sum256([]byte(signingInput))
	signature, err := rsa.SignPKCS1v15(rand.Reader, material.private, crypto.SHA256, digest[:])
	if err != nil {
		return "", err
	}
	return signingInput + "." + base64.RawURLEncoding.EncodeToString(signature), nil
}

func constantTimeEqual(a, b string) bool {
	return subtle.ConstantTimeCompare([]byte(a), []byte(b)) == 1
}

// gatewayRoute checks that serverID is a gateway for domain and returns the
// currently protected route (auth enabled). On failure the second return is
// the stable error code.
func (s *Service) gatewayRoute(ctx context.Context, serverID, domain string) (ProtectedRoute, string, error) {
	membership, _, _ := s.membershipDeps()
	if membership == nil {
		return ProtectedRoute{}, ErrorCodeNotConfigured, nil
	}
	isGateway, err := membership.IsGatewayForDomain(ctx, serverID, domain)
	if err != nil {
		return ProtectedRoute{}, "", err
	}
	routes, err := membership.GatewayAuthRoutes(ctx, serverID)
	if err != nil {
		return ProtectedRoute{}, "", err
	}
	var matched ProtectedRoute
	found := false
	for _, route := range routes {
		if normalizeDomain(route.Domain) == domain {
			matched = route
			found = true
			break
		}
	}
	if !isGateway {
		return ProtectedRoute{}, ErrorCodeNotGateway, nil
	}
	if !found {
		return ProtectedRoute{}, ErrorCodeDomainNotProtected, nil
	}
	return matched, "", nil
}

// HandleGatewayRequest processes create_transaction and redeem_code requests
// from a gateway node. Protocol failures never panic and are returned as a
// stable Error code.
func (s *Service) HandleGatewayRequest(ctx context.Context, serverID string, req GatewayRequest) GatewayResponse {
	resp := GatewayResponse{RequestID: req.RequestID}
	serverID = strings.TrimSpace(serverID)
	requestServerID := strings.TrimSpace(req.ServerID)
	if serverID == "" || (requestServerID != "" && requestServerID != serverID) {
		resp.Error = ErrorCodeInvalidRequest
		return resp
	}
	switch strings.TrimSpace(req.Kind) {
	case KindCreateTransaction:
		return s.createTransaction(ctx, serverID, req, resp)
	case KindRedeemCode:
		return s.redeemCode(ctx, serverID, req, resp)
	default:
		resp.Error = ErrorCodeUnsupportedKind
		return resp
	}
}

func (s *Service) createTransaction(ctx context.Context, serverID string, req GatewayRequest, resp GatewayResponse) GatewayResponse {
	domain := normalizeDomain(req.Domain)
	if !validDomain(domain) {
		resp.Error = ErrorCodeInvalidRequest
		return resp
	}
	if !validState(req.State) {
		resp.Error = ErrorCodeInvalidState
		return resp
	}
	if !safeLocalPath(req.OriginalURI) || len(req.OriginalURI) > 4096 {
		resp.Error = ErrorCodeInvalidOriginalURI
		return resp
	}
	if !validCodeChallenge(req.CodeChallenge) {
		resp.Error = ErrorCodeInvalidCodeChallenge
		return resp
	}
	_, code, err := s.gatewayRoute(ctx, serverID, domain)
	if err != nil {
		resp.Error = ErrorCodeInternal
		return resp
	}
	if code != "" {
		resp.Error = code
		return resp
	}

	id, err := randomToken("gtx_", 24)
	if err != nil {
		resp.Error = ErrorCodeInternal
		return resp
	}
	now := s.nowTime()
	tx := &authTransaction{
		TxID:          id,
		ServerID:      serverID,
		Domain:        domain,
		OriginalURI:   req.OriginalURI,
		State:         req.State,
		CodeChallenge: req.CodeChallenge,
		CreatedAt:     now,
		ExpiresAt:     now.Add(TransactionTTL),
	}
	s.mu.Lock()
	s.pruneTransactionsLocked(now)
	if len(s.txs) >= maxInMemoryTxCount {
		s.mu.Unlock()
		resp.Error = ErrorCodeInternal
		return resp
	}
	s.txs[id] = tx
	s.mu.Unlock()
	resp.OK = true
	resp.TxID = id
	return resp
}

// Authorize exchanges a valid Panel SSO cookie for a short-lived authorization
// code and returns the exact gateway callback URL. Missing or invalid SSO
// returns panelerr.Unauthorized so the Handler can redirect to the login page.
func (s *Service) Authorize(ctx context.Context, txID, ssoToken string) (string, error) {
	txID = strings.TrimSpace(txID)
	if txID == "" {
		return "", panelerr.BadRequest("gateway_auth_transaction_required", "Gateway authorization transaction is required")
	}
	s.mu.Lock()
	now := s.nowTime()
	tx, ok := s.txs[txID]
	if !ok {
		s.pruneTransactionsLocked(now)
		s.mu.Unlock()
		return "", panelerr.BadRequest(ErrorCodeTransactionInvalid, "Gateway authorization transaction is invalid or expired")
	}
	if !now.Before(tx.ExpiresAt) {
		delete(s.txs, txID)
		s.mu.Unlock()
		return "", panelerr.BadRequest(ErrorCodeTransactionExpired, "Gateway authorization transaction has expired")
	}
	s.pruneTransactionsLocked(now)
	domain := tx.Domain
	s.mu.Unlock()

	if strings.TrimSpace(ssoToken) == "" || s.validator == nil {
		return "", panelerr.Unauthorized("Authentication required")
	}
	info, valid := s.validator.ValidateGatewaySSO(ctx, ssoToken)
	if !valid || info.UserID == "" {
		return "", panelerr.Unauthorized("Authentication required")
	}
	if !info.ExpiresAt.IsZero() && !s.nowTime().Before(info.ExpiresAt) {
		return "", panelerr.Unauthorized("Authentication required")
	}
	code, err := randomToken("", 32)
	if err != nil {
		return "", err
	}
	codeDigest := sha256.Sum256([]byte(code))
	codeHash := hex.EncodeToString(codeDigest[:])

	now = s.nowTime()
	s.mu.Lock()
	defer s.mu.Unlock()
	current, ok := s.txs[txID]
	if !ok || current != tx {
		return "", panelerr.BadRequest(ErrorCodeTransactionInvalid, "Gateway authorization transaction is invalid or expired")
	}
	if !now.Before(current.ExpiresAt) {
		delete(s.txs, txID)
		return "", panelerr.BadRequest(ErrorCodeTransactionExpired, "Gateway authorization transaction has expired")
	}
	current.SSOToken = ssoToken
	current.UserID = info.UserID
	current.CodeHash = codeHash
	current.CodeExpiresAt = now.Add(CodeTTL)
	current.CodeUsed = false
	callback := "https://" + domain + CallbackPath + "?code=" + url.QueryEscape(code) + "&state=" + url.QueryEscape(current.State)
	return callback, nil
}

func (s *Service) redeemCode(ctx context.Context, serverID string, req GatewayRequest, resp GatewayResponse) GatewayResponse {
	domain := normalizeDomain(req.Domain)
	if !validDomain(domain) || strings.TrimSpace(req.TxID) == "" {
		resp.Error = ErrorCodeInvalidRequest
		return resp
	}
	if req.Code == "" || len(req.Code) > 512 {
		resp.Error = ErrorCodeCodeInvalid
		return resp
	}
	if !validCodeVerifier(req.CodeVerifier) {
		resp.Error = ErrorCodePKCEFailed
		return resp
	}
	route, code, err := s.gatewayRoute(ctx, serverID, domain)
	if err != nil {
		resp.Error = ErrorCodeInternal
		return resp
	}
	if code != "" {
		resp.Error = code
		return resp
	}

	now := s.nowTime()
	s.mu.Lock()
	tx, ok := s.txs[req.TxID]
	if !ok {
		s.pruneTransactionsLocked(now)
		s.mu.Unlock()
		resp.Error = ErrorCodeTransactionInvalid
		return resp
	}
	if !now.Before(tx.ExpiresAt) {
		delete(s.txs, req.TxID)
		s.mu.Unlock()
		resp.Error = ErrorCodeTransactionExpired
		return resp
	}
	s.pruneTransactionsLocked(now)
	// 回调与换码允许命中同一入口集群中的任意节点（无粘滞会话）：事务由节点 A
	// 创建，浏览器回调可以由节点 B 处理。gatewayRoute 已核验当前节点 B 是该
	// 域名的网关，这里只要求域名一致，不要求 tx.ServerID == serverID。
	if tx.Domain != domain {
		s.mu.Unlock()
		resp.Error = ErrorCodeTransactionInvalid
		return resp
	}
	if !constantTimeEqual(req.State, tx.State) {
		s.mu.Unlock()
		resp.Error = ErrorCodeStateMismatch
		return resp
	}
	if tx.CodeHash == "" {
		s.mu.Unlock()
		resp.Error = ErrorCodeCodeInvalid
		return resp
	}
	if tx.CodeUsed {
		s.mu.Unlock()
		resp.Error = ErrorCodeCodeUsed
		return resp
	}
	if !now.Before(tx.CodeExpiresAt) {
		s.mu.Unlock()
		resp.Error = ErrorCodeCodeExpired
		return resp
	}
	codeDigest := sha256.Sum256([]byte(req.Code))
	if !constantTimeEqual(hex.EncodeToString(codeDigest[:]), tx.CodeHash) {
		s.mu.Unlock()
		resp.Error = ErrorCodeCodeInvalid
		return resp
	}
	verifierDigest := sha256.Sum256([]byte(req.CodeVerifier))
	challenge := base64.RawURLEncoding.EncodeToString(verifierDigest[:])
	if !constantTimeEqual(challenge, tx.CodeChallenge) {
		s.mu.Unlock()
		resp.Error = ErrorCodePKCEFailed
		return resp
	}
	// Atomically consume the authorization code before any slow operation.
	tx.CodeUsed = true
	userID := tx.UserID
	ssoToken := tx.SSOToken
	originalURI := tx.OriginalURI
	s.mu.Unlock()

	if userID == "" || ssoToken == "" || s.validator == nil {
		resp.Error = ErrorCodeSessionInvalid
		return resp
	}
	info, valid := s.validator.ValidateGatewaySSO(ctx, ssoToken)
	if !valid || info.UserID == "" || info.UserID != userID {
		resp.Error = ErrorCodeSessionInvalid
		return resp
	}
	now = s.nowTime()
	if !info.ExpiresAt.IsZero() && !now.Before(info.ExpiresAt) {
		resp.Error = ErrorCodeSessionInvalid
		return resp
	}
	expiresAt := now.Add(JWTCookieTTL)
	if !info.ExpiresAt.IsZero() && info.ExpiresAt.Before(expiresAt) {
		expiresAt = info.ExpiresAt
	}
	expUnix := expiresAt.Unix()
	if expUnix <= now.Unix() {
		resp.Error = ErrorCodeSessionInvalid
		return resp
	}
	iat := now.Unix()

	jti, err := randomToken("", 18)
	if err != nil {
		resp.Error = ErrorCodeInternal
		return resp
	}
	material, err := s.activeSigningKey(ctx)
	if err != nil {
		if errors.Is(err, errNoActiveSigningKey) {
			resp.Error = ErrorCodeSigningKeyUnavailable
		} else {
			resp.Error = ErrorCodeInternal
		}
		return resp
	}
	accessToken, err := signGatewayJWT(material, gatewayJWTClaims{
		Typ:    "pgw+jwt",
		Iss:    "seamark",
		Aud:    domain,
		Origin: domain,
		Ver:    route.AuthVer,
		Iat:    iat,
		Exp:    expUnix,
		Jti:    jti,
		Sub:    info.UserID,
		UG:     info.Generation,
	})
	if err != nil {
		resp.Error = ErrorCodeInternal
		return resp
	}
	expiresTime := time.Unix(expUnix, 0).UTC()
	nowText := formatDBTime(now)
	if _, err := s.appDB.ExecContext(ctx, `
		INSERT INTO gateway_auth_tokens(jti, user_id, ug, origin, expires_at, revoked_at, created_at, updated_at)
		VALUES(?, ?, ?, ?, ?, NULL, ?, ?)
	`, jti, info.UserID, info.Generation, domain, formatDBTime(expiresTime), nowText, nowText); err != nil {
		resp.Error = ErrorCodeInternal
		return resp
	}

	resp.OK = true
	resp.AccessToken = accessToken
	resp.ExpiresAtUnix = expUnix
	resp.AuthVer = route.AuthVer
	resp.CookieName = CookieName(domain)
	resp.MaxAgeSeconds = int(JWTCookieTTL / time.Second)
	resp.RedirectURI = originalURI
	return resp
}
