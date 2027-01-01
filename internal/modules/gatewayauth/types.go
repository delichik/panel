// Package gatewayauth implements the Panel side of gateway unified
// authentication: per-gateway policy snapshots, short-lived in-memory login
// transactions, authorization codes, RS256 cookie tokens and revocation.
//
// It deliberately does not import the agent client or facilityapps: gateways
// supply domain policy through GatewayMembership / GatewayNodeSource, and the
// bootstrap layer converts these plain structs to and from agentclient types.
package gatewayauth

import (
	"context"
	"time"
)

const (
	// SSOCookieName is the host-only Panel session cookie read by Authorize.
	// It uses the __Secure- prefix because the cookie is intentionally scoped
	// to the authorize path; __Host- cookies must use Path=/ and would be
	// rejected by browsers with a narrower path.
	SSOCookieName = "__Secure-Panel-SSO"
	// SSOCookiePath scopes the SSO cookie to the authorize endpoint only.
	SSOCookiePath = "/api/v1/gateway-auth/authorize"
	// AuthorizePath is the Panel endpoint that exchanges SSO for an auth code.
	AuthorizePath = "/api/v1/gateway-auth/authorize"
	// CallbackPath is the fixed per-domain callback served by the gateway agent.
	CallbackPath = "/_platform/auth/callback"
	// CookiePrefix prefixes gateway access cookies; CookieName derives the rest.
	CookiePrefix = "__Host-PGW-"

	// JWTCookieTTL caps the lifetime of an issued gateway access token.
	JWTCookieTTL = 30 * time.Minute
	// TransactionTTL is how long an in-memory login transaction stays valid.
	TransactionTTL = 5 * time.Minute
	// CodeTTL is how long an authorization code stays redeemable.
	CodeTTL = 60 * time.Second

	// SigningKeyAssetType and SigningKeyPrivateField identify secretstore AAD
	// for encrypted RSA private keys.
	SigningKeyAssetType    = "gateway_auth_signing_key"
	SigningKeyPrivateField = "private_key"
)

// GatewayRequest/Response kinds.
const (
	KindCreateTransaction = "create_transaction"
	KindRedeemCode        = "redeem_code"
)

// Stable gateway_auth error codes returned in GatewayResponse.Error. Agents
// treat them as opaque and never depend on human-readable text.
const (
	ErrorCodeInvalidRequest        = "gateway_auth_invalid_request"
	ErrorCodeUnsupportedKind       = "gateway_auth_unsupported_kind"
	ErrorCodeNotConfigured         = "gateway_auth_not_configured"
	ErrorCodeNotGateway            = "gateway_auth_not_gateway"
	ErrorCodeDomainNotProtected    = "gateway_auth_domain_not_protected"
	ErrorCodeInvalidOriginalURI    = "gateway_auth_invalid_original_uri"
	ErrorCodeInvalidState          = "gateway_auth_invalid_state"
	ErrorCodeInvalidCodeChallenge  = "gateway_auth_invalid_code_challenge"
	ErrorCodeTransactionInvalid    = "gateway_auth_transaction_invalid"
	ErrorCodeTransactionExpired    = "gateway_auth_transaction_expired"
	ErrorCodeStateMismatch         = "gateway_auth_state_mismatch"
	ErrorCodeCodeInvalid           = "gateway_auth_code_invalid"
	ErrorCodeCodeUsed              = "gateway_auth_code_used"
	ErrorCodeCodeExpired           = "gateway_auth_code_expired"
	ErrorCodePKCEFailed            = "gateway_auth_pkce_failed"
	ErrorCodeSessionInvalid        = "gateway_auth_session_invalid"
	ErrorCodeSigningKeyUnavailable = "gateway_auth_signing_key_unavailable"
	ErrorCodeInternal              = "gateway_auth_internal_error"
)

// NodeStatus values reported by NodeStatuses.
const (
	NodeStatusIncompatible = "incompatible"
	NodeStatusOffline      = "offline"
	NodeStatusFailed       = "failed"
	NodeStatusActive       = "active"
	NodeStatusSyncing      = "syncing"
)

// ProtectedRoute is one auth-enabled route served by a gateway node. The
// facility/application layer derives these from reverse_proxy_routes.
type ProtectedRoute struct {
	Domain        string
	AuthVer       int
	StrictOffline bool
}

// PublicKey is a JWKS entry published to gateways.
type PublicKey struct {
	KID          string
	PublicKeyPEM string
}

// RoutePolicy is a ProtectedRoute plus the derived access cookie name.
type RoutePolicy struct {
	Domain        string `json:"domain"`
	AuthVer       int    `json:"authVer"`
	StrictOffline bool   `json:"strictOffline"`
	CookieName    string `json:"cookieName"`
}

// GatewaySnapshot is the complete policy sent to one gateway node.
type GatewaySnapshot struct {
	PolicyHash                      string               `json:"policyHash"`
	Routes                          []RoutePolicy        `json:"routes"`
	PublicKeys                      []PublicKey          `json:"publicKeys"`
	RevokedJTIs                     []string             `json:"revokedJtis"`
	PanelAuthorizeURL               string               `json:"panelAuthorizeUrl"`
	PanelTimeUnix                   int64                `json:"panelTimeUnix"`
	ServiceTokens                   []ServiceTokenPolicy `json:"serviceTokens"`
	ServiceTokenOfflineGraceSeconds int64                `json:"serviceTokenOfflineGraceSeconds"`
}

// GatewayMembership supplies route ownership from the facility/application
// configuration. Implementations must be safe for concurrent use.
type GatewayMembership interface {
	GatewayAuthRoutes(ctx context.Context, serverID string) ([]ProtectedRoute, error)
	IsGatewayForDomain(ctx context.Context, serverID, domain string) (bool, error)
	GatewayServerIDs(ctx context.Context, domain string) ([]string, error)
}

// GatewayNode describes one gateway candidate for a domain.
type GatewayNode struct {
	ServerID  string
	Name      string
	Connected bool
	Capable   bool
}

// GatewayNodeSource reports node connectivity and gateway-auth capability.
type GatewayNodeSource interface {
	GatewayNodesForDomain(ctx context.Context, domain string) ([]GatewayNode, error)
}

// GatewayClusterSource 可选地提供全部网关节点（用于密钥轮换等待在线节点
// 确认新公钥）。未实现时轮换方法按无在线节点处理并立即切签。
type GatewayClusterSource interface {
	GatewayClusterNodes(ctx context.Context) ([]GatewayNode, error)
}

// ServiceTokenEntrySource lists the protected gateway entries available for
// binding a single-entry service token.
type ServiceTokenEntrySource interface {
	GatewayServiceTokenEntries(ctx context.Context) ([]ServiceTokenEntry, error)
}

// ServiceTokenEntry is one selectable protected entrance.
type ServiceTokenEntry struct {
	Domain string `json:"domain"`
	Kind   string `json:"kind"`
	Label  string `json:"label,omitempty"`
}

// ServiceTokenOfflineGraceSource supplies the global offline grace for service
// tokens. Zero (the default and safe value) means no request is allowed after
// the Panel report stream disconnects.
type ServiceTokenOfflineGraceSource interface {
	GatewayServiceTokenOfflineGraceSeconds(ctx context.Context) (int, error)
}

// ServiceTokenPolicy is one gateway service-token verifier entry (hash only).
type ServiceTokenPolicy struct {
	ID            string `json:"id"`
	Domain        string `json:"domain"`
	TokenHash     string `json:"tokenHash"`
	ExpiresAtUnix int64  `json:"expiresAtUnix,omitempty"`
}

// SessionInfo is the subset of a validated Panel session needed to mint a
// gateway token.
type SessionInfo struct {
	UserID     string
	Username   string
	Generation int64
	ExpiresAt  time.Time
}

// SessionValidator validates a Panel SSO cookie token. identity.Service
// implements it with ValidateGatewaySSO.
type SessionValidator interface {
	ValidateGatewaySSO(ctx context.Context, token string) (SessionInfo, bool)
}

// GatewayRequest mirrors AgentGatewayAuthRequest fields (lower-camel JSON
// tags are for tests/logging only).
type GatewayRequest struct {
	RequestID     string `json:"requestId,omitempty"`
	Kind          string `json:"kind"`
	ServerID      string `json:"serverId,omitempty"`
	Domain        string `json:"domain,omitempty"`
	OriginalURI   string `json:"originalUri,omitempty"`
	State         string `json:"state,omitempty"`
	CodeChallenge string `json:"codeChallenge,omitempty"`
	TxID          string `json:"txId,omitempty"`
	Code          string `json:"code,omitempty"`
	CodeVerifier  string `json:"codeVerifier,omitempty"`
}

// GatewayResponse mirrors AgentGatewayAuthResponse fields.
type GatewayResponse struct {
	RequestID     string `json:"requestId,omitempty"`
	OK            bool   `json:"ok"`
	Error         string `json:"error,omitempty"`
	TxID          string `json:"txId,omitempty"`
	AccessToken   string `json:"accessToken,omitempty"`
	ExpiresAtUnix int64  `json:"expiresAtUnix,omitempty"`
	AuthVer       int    `json:"authVer,omitempty"`
	CookieName    string `json:"cookieName,omitempty"`
	MaxAgeSeconds int    `json:"maxAgeSeconds,omitempty"`
	RedirectURI   string `json:"redirectUri,omitempty"`
}

// GatewayAuthAppliedVersion is one domain/version pair acknowledged by an
// agent after applying a policy snapshot.
type GatewayAuthAppliedVersion struct {
	Domain  string `json:"domain"`
	AuthVer int    `json:"authVer"`
}

// GatewayAck mirrors AgentGatewayAuthAck.
type GatewayAck struct {
	PolicyHash string                      `json:"policyHash,omitempty"`
	Applied    []GatewayAuthAppliedVersion `json:"applied,omitempty"`
	Error      string                      `json:"error,omitempty"`
}

// NodeStatus is the per-node synchronization status returned to the Panel UI.
type NodeStatus struct {
	ServerID       string `json:"serverId"`
	ServerName     string `json:"serverName"`
	Status         string `json:"status"`
	Detail         string `json:"detail,omitempty"`
	AppliedAuthVer int    `json:"appliedAuthVer,omitempty"`
}
