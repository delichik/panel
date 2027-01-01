// Package gatewayauth implements the Agent-side gateway unified authentication
// service: a local Unix Socket HTTP endpoint consumed by the OpenResty gateway
// and the policy/JWT state synchronized from Panel over the report stream.
package gatewayauth

import (
	"errors"
	"net/http"
	"os"
	"strings"
	"time"
)

const (
	// DefaultSocketPath is the well-known host path bind-mounted into the
	// gateway container.
	DefaultSocketPath = "/run/panel-gateway-auth/auth.sock"
	// SocketEnv overrides DefaultSocketPath (tests and non-standard installs).
	SocketEnv = "PANEL_AGENT_GATEWAY_AUTH_SOCKET"

	SocketDirMode os.FileMode = 0o755
	SocketMode    os.FileMode = 0o666

	// CookiePrefix marks every gateway-owned cookie (including the short-lived
	// transaction cookie). These cookies must never reach upstream services and
	// upstream responses must never set them.
	CookiePrefix = "__Host-PGW-"
	// TransactionCookieName binds a browser to an in-flight login transaction.
	TransactionCookieName = "__Host-PGW-Txn"
	// MaxGatewayCookies is the maximum number of PGW cookies accepted on one
	// request before the request is rejected.
	MaxGatewayCookies = 8

	TransactionCookieMaxAge = 300
	MaxCookieAgeSeconds     = 1800

	// OfflineGrace is how long non-strict routes may keep verifying locally
	// after the Panel report stream disconnects.
	OfflineGrace = 5 * time.Minute
	// ClockSkew is the tolerated drift between Panel and Agent clocks.
	ClockSkew = 30 * time.Second

	ResponseHeaderUpstreamCookie = "X-PGW-Upstream-Cookie"
	// DecisionHeader marks responses produced by the gateway-auth login flow.
	// Nginx logs it via $upstream_http_x_pgw_auth_result so proxy-security can
	// avoid classifying ordinary 401/login responses as brute-force probing.
	DecisionHeader       = "X-PGW-Auth-Result"
	OriginalURIHeader    = "X-Original-URI"
	OriginalMethodHeader = "X-Original-Method"
	ServiceTokenHeader   = "X-Seamark-Service-Token"

	requestKindCreateTransaction = "create_transaction"
	requestKindRedeemCode        = "redeem_code"

	defaultRequestTimeout = 10 * time.Second
)

var (
	errStreamDisconnected = errors.New("gateway auth report stream is disconnected")
	errMissingServerID    = errors.New("gateway auth server id is not assigned yet")
	errRequestTimeout     = errors.New("gateway auth request to panel timed out")
	errRequestQueueFull   = errors.New("gateway auth report queue is full")
)

// Config is the gateway auth policy snapshot delivered by Panel. It mirrors
// AgentGatewayAuthConfig.
type Config struct {
	PolicyHash                      string
	Routes                          []Route
	Keys                            []Key
	RevokedJTIs                     []string
	PanelTimeUnix                   int64
	PanelAuthorizeURL               string
	ServiceTokens                   []ServiceToken
	ServiceTokenOfflineGraceSeconds int64
}

// ServiceToken mirrors AgentGatewayAuthServiceToken (hash only, never the raw token).
type ServiceToken struct {
	ID            string
	Domain        string
	TokenHash     string
	ExpiresAtUnix int64
}

// Route mirrors AgentGatewayAuthRoute.
type Route struct {
	Domain        string
	AuthVer       int
	StrictOffline bool
	CookieName    string
}

// Key mirrors AgentGatewayAuthKey.
type Key struct {
	KID          string
	PublicKeyPEM string
}

// Request mirrors AgentGatewayAuthRequest: an Agent-initiated login transaction
// or code redemption request sent to Panel.
type Request struct {
	RequestID     string
	Kind          string
	ServerID      string
	Domain        string
	OriginalURI   string
	State         string
	CodeChallenge string
	TxID          string
	Code          string
	CodeVerifier  string
}

// Response mirrors AgentGatewayAuthResponse.
type Response struct {
	RequestID     string
	OK            bool
	Error         string
	TxID          string
	AccessToken   string
	ExpiresAtUnix int64
	AuthVer       int
	CookieName    string
	MaxAgeSeconds int
	RedirectURI   string
}

// AppliedVersion mirrors AgentGatewayAuthAppliedVersion.
type AppliedVersion struct {
	Domain  string
	AuthVer int
}

// Ack mirrors AgentGatewayAuthAck.
type Ack struct {
	PolicyHash string
	Applied    []AppliedVersion
	Error      string
}

// Report is an AgentGatewayAuthReport: requests and/or a policy ACK to send to
// Panel through the report stream.
type Report struct {
	Requests []Request
	Ack      *Ack
}

// Sender delivers a gateway auth report to the currently bound Panel report
// stream. It must be safe to call from HTTP handler goroutines; the rpc handler
// serializes the actual gRPC Send.
type Sender func(Report) error

// SocketPath returns the configured socket path, honoring SocketEnv.
func SocketPath() string {
	if value := strings.TrimSpace(os.Getenv(SocketEnv)); value != "" {
		return value
	}
	return DefaultSocketPath
}

// IsGatewayCookie reports whether name is a gateway-owned cookie.
func IsGatewayCookie(name string) bool {
	return strings.HasPrefix(name, CookiePrefix)
}

func httpStatusText(status int) string {
	switch status {
	case http.StatusUnauthorized:
		return "unauthorized"
	case http.StatusServiceUnavailable:
		return "service unavailable"
	case http.StatusNotFound:
		return "not found"
	default:
		return http.StatusText(status)
	}
}
