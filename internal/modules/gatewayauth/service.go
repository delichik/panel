package gatewayauth

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/sha256"
	"crypto/x509"
	"database/sql"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/pem"
	"errors"
	"fmt"
	"net"
	"sort"
	"strings"
	"sync"
	"time"

	panelerr "panel/internal/platform/errors"
	secretstore "panel/internal/platform/secrets"
)

const (
	dbTimeLayout       = "2006-01-02T15:04:05.000000000Z"
	maxInMemoryTxCount = 4096
)

var errNoActiveSigningKey = errors.New("gatewayauth: no active signing key")

// Option configures a Service at construction time.
type Option func(*Service)

// WithMembership injects the facility/application route membership provider.
func WithMembership(membership GatewayMembership) Option {
	return func(s *Service) { s.membership = membership }
}

// WithNodeSource injects the gateway node connectivity/capability provider.
func WithNodeSource(source GatewayNodeSource) Option {
	return func(s *Service) { s.nodeSource = source }
}

// WithPanelAuthorizeBase injects the Panel public URL builder. The function
// may return either an origin (https://panel.example.com) or the complete
// authorize URL; both are accepted.
func WithPanelAuthorizeBase(base func() string) Option {
	return func(s *Service) { s.panelAuthorizeBase = base }
}

// WithNow overrides the clock for tests.
func WithNow(now func() time.Time) Option {
	return func(s *Service) {
		if now != nil {
			s.now = now
		}
	}
}

type authTransaction struct {
	TxID          string
	ServerID      string
	Domain        string
	OriginalURI   string
	State         string
	CodeChallenge string
	CreatedAt     time.Time
	ExpiresAt     time.Time

	SSOToken      string
	UserID        string
	CodeHash      string
	CodeExpiresAt time.Time
	CodeUsed      bool
}

type ackRecord struct {
	policyHash string
	applied    map[string]int
	err        string
	updatedAt  time.Time
}

// Service owns gateway policy snapshots, transactions, signing keys and token
// revocation state. All exported methods are safe for concurrent use.
type Service struct {
	appDB       *sql.DB
	secretStore *secretstore.Store
	validator   SessionValidator

	depsMu             sync.RWMutex
	membership         GatewayMembership
	nodeSource         GatewayNodeSource
	panelAuthorizeBase func() string

	now func() time.Time

	mu   sync.Mutex
	txs  map[string]*authTransaction
	acks map[string]ackRecord
}

// NewService constructs the gateway auth service and makes sure an active
// RS256 signing key exists. The active private key is verified decryptable on
// startup so a missing master key fails loudly instead of failing at redeem.
func NewService(appDB *sql.DB, secretStore *secretstore.Store, validator SessionValidator, opts ...Option) (*Service, error) {
	if appDB == nil {
		return nil, errors.New("gatewayauth: appDB is required")
	}
	if secretStore == nil {
		return nil, errors.New("gatewayauth: secret store is required")
	}
	if validator == nil {
		return nil, errors.New("gatewayauth: session validator is required")
	}
	s := &Service{
		appDB:       appDB,
		secretStore: secretStore,
		validator:   validator,
		now:         func() time.Time { return time.Now().UTC() },
		txs:         make(map[string]*authTransaction),
		acks:        make(map[string]ackRecord),
	}
	for _, opt := range opts {
		if opt != nil {
			opt(s)
		}
	}
	if s.now == nil {
		s.now = func() time.Time { return time.Now().UTC() }
	}
	if err := s.ensureSigningKey(context.Background()); err != nil {
		return nil, err
	}
	return s, nil
}

// SetMembership replaces the route membership provider (safe after NewService).
func (s *Service) SetMembership(membership GatewayMembership) {
	s.depsMu.Lock()
	s.membership = membership
	s.depsMu.Unlock()
}

// SetNodeSource replaces the node source (safe after NewService).
func (s *Service) SetNodeSource(source GatewayNodeSource) {
	s.depsMu.Lock()
	s.nodeSource = source
	s.depsMu.Unlock()
}

// SetPanelAuthorizeBase replaces the Panel URL builder (safe after
// NewService).
func (s *Service) SetPanelAuthorizeBase(base func() string) {
	s.depsMu.Lock()
	s.panelAuthorizeBase = base
	s.depsMu.Unlock()
}

func (s *Service) membershipDeps() (GatewayMembership, GatewayNodeSource, func() string) {
	s.depsMu.RLock()
	defer s.depsMu.RUnlock()
	return s.membership, s.nodeSource, s.panelAuthorizeBase
}

func (s *Service) nowTime() time.Time { return s.now().UTC() }

func formatDBTime(t time.Time) string { return t.UTC().Format(dbTimeLayout) }

func parseDBTime(value string) (time.Time, error) {
	return time.Parse(time.RFC3339Nano, strings.TrimSpace(value))
}

func formatUnix(t time.Time) int64 { return t.UTC().Unix() }

// ---- signing keys ---------------------------------------------------------

type rsaKeyMaterial struct {
	kid     string
	private *rsa.PrivateKey
}

func generateKeyMaterial() (kid string, publicKeyPEM, privateKeyPEM string, privateKey *rsa.PrivateKey, err error) {
	privateKey, err = rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		return "", "", "", nil, err
	}
	pubDER, err := x509.MarshalPKIXPublicKey(&privateKey.PublicKey)
	if err != nil {
		return "", "", "", nil, err
	}
	privDER, err := x509.MarshalPKCS8PrivateKey(privateKey)
	if err != nil {
		return "", "", "", nil, err
	}
	random, err := randomToken("", 12)
	if err != nil {
		return "", "", "", nil, err
	}
	kid = "pgwk_" + random
	publicKeyPEM = string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: pubDER}))
	privateKeyPEM = string(pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privDER}))
	return kid, publicKeyPEM, privateKeyPEM, privateKey, nil
}

func (s *Service) ensureSigningKey(ctx context.Context) error {
	var kid, ciphertext string
	err := s.appDB.QueryRowContext(ctx, `
		SELECT kid, private_key_ciphertext
		FROM gateway_auth_signing_keys
		WHERE status = 'active'
		ORDER BY created_at DESC, kid DESC
		LIMIT 1
	`).Scan(&kid, &ciphertext)
	if err == nil {
		if _, err := s.decryptPrivateKey(kid, ciphertext); err != nil {
			return fmt.Errorf("gatewayauth: decrypt active signing key: %w", err)
		}
		return nil
	}
	if !errors.Is(err, sql.ErrNoRows) {
		return err
	}

	kid, publicPEM, privatePEM, _, err := generateKeyMaterial()
	if err != nil {
		return err
	}
	encrypted, err := s.secretStore.Encrypt(kid, SigningKeyAssetType, SigningKeyPrivateField, []byte(privatePEM))
	if err != nil {
		return err
	}
	now := s.nowTime()
	tx, err := s.appDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var active int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM gateway_auth_signing_keys WHERE status = 'active'`).Scan(&active); err != nil {
		return err
	}
	if active > 0 {
		// Another startup won the race; its active key is already verified by
		// the caller that inserted it. Re-read inside the transaction would
		// require the same decryption path, so fall back to it before commit.
		return tx.Commit()
	}
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO gateway_auth_signing_keys(kid, algorithm, public_key_pem, private_key_ciphertext, status, expires_at, created_at, updated_at)
		VALUES(?, 'RS256', ?, ?, 'active', NULL, ?, ?)
	`, kid, publicPEM, encrypted, formatDBTime(now), formatDBTime(now)); err != nil {
		return err
	}
	return tx.Commit()
}

func (s *Service) decryptPrivateKey(kid, ciphertext string) (*rsa.PrivateKey, error) {
	plain, err := s.secretStore.Decrypt(kid, SigningKeyAssetType, SigningKeyPrivateField, ciphertext)
	if err != nil {
		return nil, err
	}
	block, _ := pem.Decode(plain)
	if block == nil {
		return nil, errors.New("gatewayauth: signing key PEM is invalid")
	}
	var parsed any
	if block.Type == "RSA PRIVATE KEY" {
		parsed, err = x509.ParsePKCS1PrivateKey(block.Bytes)
	} else {
		parsed, err = x509.ParsePKCS8PrivateKey(block.Bytes)
	}
	if err != nil {
		return nil, err
	}
	key, ok := parsed.(*rsa.PrivateKey)
	if !ok || key.N == nil || key.N.BitLen() < 2048 {
		return nil, errors.New("gatewayauth: signing key must be RSA 2048")
	}
	return key, nil
}

func (s *Service) activeSigningKey(ctx context.Context) (rsaKeyMaterial, error) {
	var kid, ciphertext string
	err := s.appDB.QueryRowContext(ctx, `
		SELECT kid, private_key_ciphertext
		FROM gateway_auth_signing_keys
		WHERE status = 'active'
		ORDER BY created_at DESC, kid DESC
		LIMIT 1
	`).Scan(&kid, &ciphertext)
	if errors.Is(err, sql.ErrNoRows) {
		return rsaKeyMaterial{}, errNoActiveSigningKey
	}
	if err != nil {
		return rsaKeyMaterial{}, err
	}
	key, err := s.decryptPrivateKey(kid, ciphertext)
	if err != nil {
		return rsaKeyMaterial{}, err
	}
	return rsaKeyMaterial{kid: kid, private: key}, nil
}

// RotateSigningKey retires the current active key (keeping its public key
// published until already-issued cookies expire) and creates a new active key.
func (s *Service) RotateSigningKey(ctx context.Context) error {
	kid, publicPEM, privatePEM, _, err := generateKeyMaterial()
	if err != nil {
		return err
	}
	encrypted, err := s.secretStore.Encrypt(kid, SigningKeyAssetType, SigningKeyPrivateField, []byte(privatePEM))
	if err != nil {
		return err
	}
	now := s.nowTime()
	tx, err := s.appDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	var pending int
	if err := tx.QueryRowContext(ctx, `SELECT COUNT(*) FROM gateway_auth_signing_keys WHERE status = 'pending'`).Scan(&pending); err != nil {
		return err
	}
	if pending > 0 {
		return errors.New("gatewayauth: signing key rotation is already pending")
	}
	// 新密钥先以 pending 发布公钥；等所有在线网关节点 ACK 携带新公钥的
	// 快照后，再由 promotePendingSigningKey 切换签名并让旧密钥进入退休期。
	if _, err := tx.ExecContext(ctx, `
		INSERT INTO gateway_auth_signing_keys(kid, algorithm, public_key_pem, private_key_ciphertext, status, expires_at, created_at, updated_at)
		VALUES(?, 'RS256', ?, ?, 'pending', NULL, ?, ?)
	`, kid, publicPEM, encrypted, formatDBTime(now), formatDBTime(now)); err != nil {
		return err
	}
	if err := tx.Commit(); err != nil {
		return err
	}
	return s.promotePendingSigningKey(ctx)
}

// promotePendingSigningKey 在所有在线且具备能力的网关节点 ACK 了包含待生效
// 公钥的策略快照后，把 pending 密钥切为 active，并把旧 active 标记 retired
// （保留公钥到旧凭证 TTL 之后）。无可用节点来源或没有在线节点时直接切签。
func (s *Service) promotePendingSigningKey(ctx context.Context) error {
	var kid string
	err := s.appDB.QueryRowContext(ctx, `
		SELECT kid FROM gateway_auth_signing_keys
		WHERE status = 'pending'
		ORDER BY created_at ASC, kid ASC
		LIMIT 1
	`).Scan(&kid)
	if errors.Is(err, sql.ErrNoRows) {
		return nil
	}
	if err != nil {
		return err
	}
	if cluster, ok := s.nodeSource.(GatewayClusterSource); ok && cluster != nil {
		nodes, err := cluster.GatewayClusterNodes(ctx)
		if err != nil {
			return err
		}
		targets := make([]GatewayNode, 0, len(nodes))
		for _, node := range nodes {
			if node.Connected && node.Capable {
				targets = append(targets, node)
			}
		}
		if len(targets) > 0 {
			acks := s.ackSnapshots()
			for _, node := range targets {
				snapshot, err := s.SnapshotForGateway(ctx, node.ServerID)
				if err != nil {
					return err
				}
				ack, acknowledged := acks[node.ServerID]
				if !acknowledged || ack.err != "" || ack.policyHash != snapshot.PolicyHash {
					return nil
				}
			}
		}
	}
	now := s.nowTime()
	retiredUntil := now.Add(JWTCookieTTL + 30*time.Second)
	tx, err := s.appDB.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer func() { _ = tx.Rollback() }()
	if _, err := tx.ExecContext(ctx, `
		UPDATE gateway_auth_signing_keys
		SET status = 'retired', expires_at = ?, updated_at = ?
		WHERE status = 'active'
	`, formatDBTime(retiredUntil), formatDBTime(now)); err != nil {
		return err
	}
	result, err := tx.ExecContext(ctx, `
		UPDATE gateway_auth_signing_keys
		SET status = 'active', expires_at = NULL, updated_at = ?
		WHERE kid = ? AND status = 'pending'
	`, formatDBTime(now), kid)
	if err != nil {
		return err
	}
	if affected, _ := result.RowsAffected(); affected != 1 {
		return errors.New("gatewayauth: pending signing key changed before promotion")
	}
	return tx.Commit()
}

func (s *Service) publicKeys(ctx context.Context, now time.Time) ([]PublicKey, error) {
	rows, err := s.appDB.QueryContext(ctx, `
		SELECT kid, public_key_pem, status, expires_at
		FROM gateway_auth_signing_keys
		ORDER BY kid ASC
	`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	keys := make([]PublicKey, 0)
	for rows.Next() {
		var kid, pemValue, status string
		var expiresRaw sql.NullString
		if err := rows.Scan(&kid, &pemValue, &status, &expiresRaw); err != nil {
			return nil, err
		}
		var expiresAt time.Time
		if expiresRaw.Valid && strings.TrimSpace(expiresRaw.String) != "" {
			parsed, parseErr := parseDBTime(expiresRaw.String)
			if parseErr != nil {
				return nil, parseErr
			}
			expiresAt = parsed
		}
		switch status {
		case "active", "pending":
			if expiresRaw.Valid && !expiresAt.IsZero() && !now.Before(expiresAt) {
				continue
			}
		case "retired":
			if expiresAt.IsZero() || !now.Before(expiresAt) {
				continue
			}
		default:
			continue
		}
		keys = append(keys, PublicKey{KID: kid, PublicKeyPEM: pemValue})
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return keys, nil
}

// ---- snapshot -------------------------------------------------------------

// CookieName derives a stable, cookie-token-safe gateway cookie name for a
// normalized domain.
func CookieName(domain string) string {
	sum := sha256.Sum256([]byte(normalizeDomain(domain)))
	return CookiePrefix + hex.EncodeToString(sum[:])[:12]
}

func routePolicies(routes []ProtectedRoute) []RoutePolicy {
	byDomain := make(map[string]ProtectedRoute, len(routes))
	for _, route := range routes {
		domain := normalizeDomain(route.Domain)
		if domain == "" {
			continue
		}
		byDomain[domain] = route
	}
	domains := make([]string, 0, len(byDomain))
	for domain := range byDomain {
		domains = append(domains, domain)
	}
	sort.Strings(domains)
	out := make([]RoutePolicy, 0, len(domains))
	for _, domain := range domains {
		route := byDomain[domain]
		out = append(out, RoutePolicy{
			Domain:        domain,
			AuthVer:       route.AuthVer,
			StrictOffline: route.StrictOffline,
			CookieName:    CookieName(domain),
		})
	}
	return out
}

func computePolicyHash(routes []RoutePolicy, keys []PublicKey, revoked []string, panelAuthorizeURL string, serviceTokens []ServiceTokenPolicy, offlineGraceSeconds int64) string {
	canonical := struct {
		Routes                          []RoutePolicy        `json:"routes"`
		PublicKeys                      []PublicKey          `json:"publicKeys"`
		RevokedJTIs                     []string             `json:"revokedJtis"`
		PanelAuthorizeURL               string               `json:"panelAuthorizeUrl"`
		ServiceTokens                   []ServiceTokenPolicy `json:"serviceTokens"`
		ServiceTokenOfflineGraceSeconds int64                `json:"serviceTokenOfflineGraceSeconds"`
	}{
		Routes:                          routes,
		PublicKeys:                      keys,
		RevokedJTIs:                     revoked,
		PanelAuthorizeURL:               panelAuthorizeURL,
		ServiceTokens:                   serviceTokens,
		ServiceTokenOfflineGraceSeconds: offlineGraceSeconds,
	}
	raw, err := json.Marshal(canonical)
	if err != nil {
		return ""
	}
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])
}

func (s *Service) panelAuthorizeURL(ctx context.Context) (string, error) {
	_, _, baseFn := s.membershipDeps()
	base := ""
	if baseFn != nil {
		base = strings.TrimSpace(baseFn())
	}
	if base == "" {
		var value string
		err := s.appDB.QueryRowContext(ctx, `SELECT value FROM runtime_settings WHERE key = ?`, "panel.domain").Scan(&value)
		if err == nil && strings.TrimSpace(value) != "" {
			value = strings.TrimSpace(value)
			if strings.HasPrefix(value, "http://") || strings.HasPrefix(value, "https://") {
				base = value
			} else {
				base = "https://" + value
			}
		} else if err != nil && !errors.Is(err, sql.ErrNoRows) {
			return "", err
		}
	}
	if strings.TrimSpace(base) == "" {
		base = "https://localhost"
	}
	base = strings.TrimRight(strings.TrimSpace(base), "/")
	if strings.HasSuffix(base, AuthorizePath) {
		return base, nil
	}
	return base + AuthorizePath, nil
}

// PanelAuthorizeBaseURL builds the public Panel origin used by gateway login.
// Panel's TLS domain setting cannot carry a port, so a non-default Panel
// listener port must be included explicitly; otherwise the browser is sent to
// https://<domain> on 443 even when Panel itself listens on another port.
func PanelAuthorizeBaseURL(domain, listenAddress string) string {
	domain = strings.TrimSpace(domain)
	if domain == "" {
		return ""
	}
	host := domain
	if _, port, err := net.SplitHostPort(strings.TrimSpace(listenAddress)); err == nil && port != "" && port != "443" {
		host = net.JoinHostPort(domain, port)
	}
	return "https://" + host
}

func (s *Service) revokedJTIs(ctx context.Context, now time.Time) ([]string, error) {
	// Agent 验签允许 ±30s 时钟偏差；在 token exp 之后 30s 内仍可能接受该
	// 凭证，因此撤销集合必须覆盖到 exp+30s，不能只按 exp > now 过滤，否则
	// 刚过期的已撤销 jti 会在偏差窗口内复活。
	cutoff := formatDBTime(now.Add(-30 * time.Second))
	rows, err := s.appDB.QueryContext(ctx, `
		SELECT jti
		FROM gateway_auth_tokens
		WHERE revoked_at IS NOT NULL AND expires_at > ?
		ORDER BY jti ASC
	`, cutoff)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]string, 0)
	for rows.Next() {
		var jti string
		if err := rows.Scan(&jti); err != nil {
			return nil, err
		}
		out = append(out, jti)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// SnapshotForGateway builds the complete policy snapshot for one gateway node.
func (s *Service) SnapshotForGateway(ctx context.Context, serverID string) (GatewaySnapshot, error) {
	membership, _, _ := s.membershipDeps()
	if membership == nil {
		return GatewaySnapshot{}, panelerr.BadGateway(ErrorCodeNotConfigured, "Gateway auth membership is not configured")
	}
	routes, err := membership.GatewayAuthRoutes(ctx, strings.TrimSpace(serverID))
	if err != nil {
		return GatewaySnapshot{}, err
	}
	policies := routePolicies(routes)
	now := s.nowTime()
	keys, err := s.publicKeys(ctx, now)
	if err != nil {
		return GatewaySnapshot{}, err
	}
	revoked, err := s.revokedJTIs(ctx, now)
	if err != nil {
		return GatewaySnapshot{}, err
	}
	authorizeURL, err := s.panelAuthorizeURL(ctx)
	if err != nil {
		return GatewaySnapshot{}, err
	}
	serviceTokens, err := s.serviceTokenPolicies(ctx, policies, now)
	if err != nil {
		return GatewaySnapshot{}, err
	}
	offlineGrace := int64(0)
	if provider, ok := membership.(ServiceTokenOfflineGraceSource); ok {
		seconds, err := provider.GatewayServiceTokenOfflineGraceSeconds(ctx)
		if err != nil {
			return GatewaySnapshot{}, err
		}
		if seconds < 0 {
			seconds = 0
		}
		offlineGrace = int64(seconds)
	}
	return GatewaySnapshot{
		PolicyHash:                      computePolicyHash(policies, keys, revoked, authorizeURL, serviceTokens, offlineGrace),
		Routes:                          policies,
		PublicKeys:                      keys,
		RevokedJTIs:                     revoked,
		PanelAuthorizeURL:               authorizeURL,
		PanelTimeUnix:                   formatUnix(now),
		ServiceTokens:                   serviceTokens,
		ServiceTokenOfflineGraceSeconds: offlineGrace,
	}, nil
}

func (s *Service) serviceTokenPolicies(ctx context.Context, routes []RoutePolicy, now time.Time) ([]ServiceTokenPolicy, error) {
	domains := make(map[string]struct{}, len(routes))
	for _, route := range routes {
		domains[route.Domain] = struct{}{}
	}
	rows, err := s.appDB.QueryContext(ctx, `
		SELECT t.id, t.domain, t.token_hash, t.expires_at
		FROM gateway_auth_service_tokens t
		JOIN users u ON u.id = t.user_id
		WHERE t.revoked_at IS NULL
		  AND u.status = 'active'
		  AND (t.expires_at IS NULL OR t.expires_at > ?)
		ORDER BY t.id ASC
	`, formatDBTime(now))
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := make([]ServiceTokenPolicy, 0)
	for rows.Next() {
		var id, domain, hash string
		var expires sql.NullString
		if err := rows.Scan(&id, &domain, &hash, &expires); err != nil {
			return nil, err
		}
		domain = normalizeDomain(domain)
		if _, ok := domains[domain]; !ok || strings.TrimSpace(hash) == "" {
			continue
		}
		policy := ServiceTokenPolicy{ID: id, Domain: domain, TokenHash: strings.TrimSpace(hash)}
		if expires.Valid && strings.TrimSpace(expires.String) != "" {
			parsed, parseErr := parseDBTime(expires.String)
			if parseErr != nil || !now.Before(parsed) {
				continue
			}
			policy.ExpiresAtUnix = formatUnix(parsed)
		}
		out = append(out, policy)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	return out, nil
}

// ---- ack / node status ----------------------------------------------------

// RecordGatewayAck stores the latest apply acknowledgement for a gateway node.
func (s *Service) RecordGatewayAck(serverID string, ack GatewayAck) {
	serverID = strings.TrimSpace(serverID)
	if serverID == "" {
		return
	}
	record := ackRecord{
		policyHash: strings.TrimSpace(ack.PolicyHash),
		applied:    make(map[string]int, len(ack.Applied)),
		err:        strings.TrimSpace(ack.Error),
		updatedAt:  s.nowTime(),
	}
	for _, applied := range ack.Applied {
		domain := normalizeDomain(applied.Domain)
		if domain != "" {
			record.applied[domain] = applied.AuthVer
		}
	}
	s.mu.Lock()
	s.acks[serverID] = record
	s.mu.Unlock()
	if record.err == "" {
		promoteCtx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		_ = s.promotePendingSigningKey(promoteCtx)
	}
}

func (s *Service) ackSnapshots() map[string]ackRecord {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := make(map[string]ackRecord, len(s.acks))
	for serverID, record := range s.acks {
		applied := make(map[string]int, len(record.applied))
		for domain, version := range record.applied {
			applied[domain] = version
		}
		record.applied = applied
		out[serverID] = record
	}
	return out
}

// NodeStatuses reports per-node synchronization status for one domain.
func (s *Service) NodeStatuses(ctx context.Context, domain string) ([]NodeStatus, error) {
	membership, nodeSource, _ := s.membershipDeps()
	if membership == nil {
		return nil, panelerr.BadGateway(ErrorCodeNotConfigured, "Gateway auth membership is not configured")
	}
	domain = normalizeDomain(domain)
	if !validDomain(domain) {
		return nil, panelerr.BadRequest(ErrorCodeInvalidRequest, "Invalid gateway domain")
	}

	var nodes []GatewayNode
	if nodeSource != nil {
		listed, err := nodeSource.GatewayNodesForDomain(ctx, domain)
		if err != nil {
			return nil, err
		}
		nodes = listed
	} else {
		serverIDs, err := membership.GatewayServerIDs(ctx, domain)
		if err != nil {
			return nil, err
		}
		nodes = make([]GatewayNode, 0, len(serverIDs))
		for _, serverID := range serverIDs {
			nodes = append(nodes, GatewayNode{ServerID: serverID, Name: serverID, Connected: true, Capable: true})
		}
	}

	currentAuthVer, found := 0, false
	serverIDs, err := membership.GatewayServerIDs(ctx, domain)
	if err != nil {
		return nil, err
	}
	lookup := append([]string{}, serverIDs...)
	for _, node := range nodes {
		lookup = append(lookup, node.ServerID)
	}
	seen := make(map[string]struct{}, len(lookup))
	for _, serverID := range lookup {
		serverID = strings.TrimSpace(serverID)
		if serverID == "" {
			continue
		}
		if _, ok := seen[serverID]; ok {
			continue
		}
		seen[serverID] = struct{}{}
		routes, err := membership.GatewayAuthRoutes(ctx, serverID)
		if err != nil {
			return nil, err
		}
		for _, route := range routes {
			if normalizeDomain(route.Domain) == domain {
				currentAuthVer = route.AuthVer
				found = true
				break
			}
		}
		if found {
			break
		}
	}

	acks := s.ackSnapshots()
	out := make([]NodeStatus, 0, len(nodes))
	for _, node := range nodes {
		status := NodeStatus{ServerID: node.ServerID, ServerName: node.Name}
		ack, hasAck := acks[node.ServerID]
		appliedVer, hasApplied := 0, false
		if hasAck {
			appliedVer, hasApplied = ack.applied[domain]
			if hasApplied {
				status.AppliedAuthVer = appliedVer
			}
		}
		switch {
		case !node.Capable:
			status.Status = NodeStatusIncompatible
			status.Detail = "gateway_auth_agent_capability_missing"
		case !node.Connected:
			status.Status = NodeStatusOffline
		case hasAck && ack.err != "":
			status.Status = NodeStatusFailed
			status.Detail = ack.err
		case found && hasApplied && appliedVer == currentAuthVer:
			status.Status = NodeStatusActive
		default:
			status.Status = NodeStatusSyncing
		}
		out = append(out, status)
	}
	return out, nil
}

// ---- token revocation -----------------------------------------------------

// RevokeUserTokens marks every unrevoked token issued to userID as revoked.
func (s *Service) RevokeUserTokens(ctx context.Context, userID string) error {
	userID = strings.TrimSpace(userID)
	if userID == "" {
		return nil
	}
	now := formatDBTime(s.nowTime())
	_, err := s.appDB.ExecContext(ctx, `
		UPDATE gateway_auth_tokens
		SET revoked_at = ?, updated_at = ?
		WHERE user_id = ? AND revoked_at IS NULL
	`, now, now, userID)
	return err
}

// RevokeAllTokens marks every unrevoked token as revoked.
func (s *Service) RevokeAllTokens(ctx context.Context) error {
	now := formatDBTime(s.nowTime())
	_, err := s.appDB.ExecContext(ctx, `
		UPDATE gateway_auth_tokens
		SET revoked_at = ?, updated_at = ?
		WHERE revoked_at IS NULL
	`, now, now)
	return err
}

// ---- transaction helpers --------------------------------------------------

func (s *Service) pruneTransactionsLocked(now time.Time) {
	for id, tx := range s.txs {
		if !now.Before(tx.ExpiresAt) {
			delete(s.txs, id)
		}
	}
}

func randomToken(prefix string, bytesCount int) (string, error) {
	raw := make([]byte, bytesCount)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	return prefix + base64.RawURLEncoding.EncodeToString(raw), nil
}
