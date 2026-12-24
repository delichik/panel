package applications

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"net/netip"
	"strconv"
	"strings"

	panelerr "panel/internal/platform/errors"
)

const (
	SecurityModeInherit   = "inherit"
	SecurityModeOff       = "off"
	SecurityModeCustom    = "custom"
	IPAccessModeOff       = "off"
	IPAccessModeAllowlist = "allowlist"
	IPAccessModeDenylist  = "denylist"

	DefaultXContentTypeOptions = "nosniff"
	DefaultXFrameOptions       = "SAMEORIGIN"
	DefaultReferrerPolicy      = "strict-origin-when-cross-origin"

	DefaultRealIPHeader = "X-Forwarded-For"

	MaxRateLimitRPS        = 100000
	MaxRateLimitBurst      = 100000
	MaxConcurrentConns     = 10000
	MaxTrustedProxies      = 128
	MaxIPAccessEntries     = 256
	MaxPermissionsPolicy   = 512
	MaxCSPHeaderLength     = 1024
	DefaultRateLimitZoneMB = "10m"

	ThreatCategoryRateLimit      = "rate_limit"
	ThreatCategoryPathScan       = "path_scan"
	ThreatCategoryAuthBruteforce = "auth_bruteforce"
	ThreatCategoryErrorFlood     = "error_flood"
	ThreatCategoryForbiddenProbe = "forbidden_probe"

	ThreatModeOff     = "off"
	ThreatModeObserve = "observe"
	ThreatModeAutoBan = "auto_ban"

	DefaultThreatRetentionDays = 7
	MaxThreatRetentionDays     = 90
	MinThreatWindowSeconds     = 10
	MaxThreatWindowSeconds     = 86400
	MinThreatThreshold         = 1
	MaxThreatThreshold         = 10000
	MinBanDurationSeconds      = 60
	MaxBanDurationSeconds      = 30 * 86400
)

// Allowed values for preset security response headers and real-IP headers.
var (
	allowedXContentTypeOptions = map[string]string{
		"":        "",
		"nosniff": "nosniff",
	}
	allowedXFrameOptions = map[string]string{
		"":           "",
		"deny":       "DENY",
		"sameorigin": "SAMEORIGIN",
	}
	allowedReferrerPolicies = map[string]string{
		"":                                "",
		"no-referrer":                     "no-referrer",
		"same-origin":                     "same-origin",
		"strict-origin":                   "strict-origin",
		"strict-origin-when-cross-origin": "strict-origin-when-cross-origin",
	}
	allowedRealIPHeaders = map[string]string{
		"x-forwarded-for":  "X-Forwarded-For",
		"cf-connecting-ip": "CF-Connecting-IP",
		"x-real-ip":        "X-Real-IP",
		"true-client-ip":   "True-Client-IP",
	}
)

// SecurityHeadersConfig configures preset security response headers at the
// entrance-proxy global layer (`settings_json`).
type SecurityHeadersConfig struct {
	Enabled               bool   `json:"enabled"`
	XContentTypeOptions   string `json:"xContentTypeOptions"`
	XFrameOptions         string `json:"xFrameOptions"`
	ReferrerPolicy        string `json:"referrerPolicy"`
	PermissionsPolicy     string `json:"permissionsPolicy"`
	ContentSecurityPolicy string `json:"contentSecurityPolicy"`
}

// SecurityHeadersOverride is a per-domain override for preset security headers.
// Mode: ""/"inherit" inherits global, "off" disables all preset headers,
// "custom" applies the fields below.
type SecurityHeadersOverride struct {
	Mode                  string `json:"mode,omitempty"`
	XContentTypeOptions   string `json:"xContentTypeOptions,omitempty"`
	XFrameOptions         string `json:"xFrameOptions,omitempty"`
	ReferrerPolicy        string `json:"referrerPolicy,omitempty"`
	PermissionsPolicy     string `json:"permissionsPolicy,omitempty"`
	ContentSecurityPolicy string `json:"contentSecurityPolicy,omitempty"`
}

// RateLimitConfig configures global per-client-IP request rate and concurrent
// connection limits (`limit_req` / `limit_conn`, returning HTTP 429).
type RateLimitConfig struct {
	Enabled           bool `json:"enabled"`
	RequestsPerSecond int  `json:"requestsPerSecond"`
	Burst             int  `json:"burst"`
	MaxConnections    int  `json:"maxConnections"`
}

// RateLimitOverride is a per-domain override for rate/connection limits.
// Mode: ""/"inherit" inherits global, "off" disables limits, "custom" uses
// the fields below.
type RateLimitOverride struct {
	Mode              string `json:"mode,omitempty"`
	RequestsPerSecond int    `json:"requestsPerSecond,omitempty"`
	Burst             int    `json:"burst,omitempty"`
	MaxConnections    int    `json:"maxConnections,omitempty"`
}

// RealIPConfig configures global inbound client-IP restoration via nginx's
// real_ip module (`set_real_ip_from` / `real_ip_header` / `real_ip_recursive`).
type RealIPConfig struct {
	Enabled        bool     `json:"enabled"`
	Header         string   `json:"header"`
	Recursive      bool     `json:"recursive"`
	TrustedProxies []string `json:"trustedProxies"`
}

// IPAccessConfig configures global IP allow/deny rules (`allow` / `deny`).
// Mode: ""/"off" disables rules, "allowlist" allows only listed entries then
// denies all, "denylist" denies listed entries then allows all.
type IPAccessConfig struct {
	Mode    string   `json:"mode"`
	Entries []string `json:"entries"`
}

// IPAccessOverride is a per-domain override for IP access control.
// Mode: ""/"inherit" inherits global, "off" disables rules, "allowlist" or
// "denylist" replaces the global list for this domain.
type IPAccessOverride struct {
	Mode    string   `json:"mode,omitempty"`
	Entries []string `json:"entries,omitempty"`
}

// ReverseProxySecurityPolicy holds per-domain security overrides stored in
// `reverse_proxy_routes.security_json`.
type ReverseProxySecurityPolicy struct {
	SecurityHeaders *SecurityHeadersOverride `json:"securityHeaders,omitempty"`
	RateLimit       *RateLimitOverride       `json:"rateLimit,omitempty"`
	IPAccess        *IPAccessOverride        `json:"ipAccess,omitempty"`
}

// DefaultSecurityHeadersConfig returns safe default preset values (disabled by
// default so upgrades do not alter existing traffic behavior).
func DefaultSecurityHeadersConfig() SecurityHeadersConfig {
	return SecurityHeadersConfig{
		Enabled:               false,
		XContentTypeOptions:   DefaultXContentTypeOptions,
		XFrameOptions:         DefaultXFrameOptions,
		ReferrerPolicy:        DefaultReferrerPolicy,
		PermissionsPolicy:     "",
		ContentSecurityPolicy: "",
	}
}

// DefaultRateLimitConfig returns disabled rate-limit defaults.
func DefaultRateLimitConfig() RateLimitConfig {
	return RateLimitConfig{
		Enabled:           false,
		RequestsPerSecond: 0,
		Burst:             0,
		MaxConnections:    0,
	}
}

// DefaultRealIPConfig returns disabled real-IP restoration defaults.
func DefaultRealIPConfig() RealIPConfig {
	return RealIPConfig{
		Enabled:        false,
		Header:         DefaultRealIPHeader,
		Recursive:      true,
		TrustedProxies: []string{},
	}
}

// DefaultIPAccessConfig returns disabled IP access defaults.
func DefaultIPAccessConfig() IPAccessConfig {
	return IPAccessConfig{
		Mode:    IPAccessModeOff,
		Entries: []string{},
	}
}

// CloneSecurityPolicy makes a deep copy so callers never share mutable slices
// or pointers.
func CloneSecurityPolicy(in *ReverseProxySecurityPolicy) *ReverseProxySecurityPolicy {
	if in == nil {
		return nil
	}
	out := &ReverseProxySecurityPolicy{}
	if in.SecurityHeaders != nil {
		cp := *in.SecurityHeaders
		out.SecurityHeaders = &cp
	}
	if in.RateLimit != nil {
		cp := *in.RateLimit
		out.RateLimit = &cp
	}
	if in.IPAccess != nil {
		cp := *in.IPAccess
		if cp.Entries != nil {
			cp.Entries = append([]string(nil), cp.Entries...)
		}
		out.IPAccess = &cp
	}
	return out
}

// IsEmpty reports whether a per-domain security policy carries no overrides.
func (p *ReverseProxySecurityPolicy) IsEmpty() bool {
	if p == nil {
		return true
	}
	return p.SecurityHeaders == nil && p.RateLimit == nil && p.IPAccess == nil
}

// SecurityPolicyToMap converts a normalized per-domain policy to the JSON map
// persisted in `reverse_proxy_routes.security_json`.
func SecurityPolicyToMap(p *ReverseProxySecurityPolicy) map[string]any {
	if p == nil || p.IsEmpty() {
		return map[string]any{}
	}
	raw, err := json.Marshal(p)
	if err != nil {
		return map[string]any{}
	}
	out := map[string]any{}
	if err := json.Unmarshal(raw, &out); err != nil {
		return map[string]any{}
	}
	return out
}

// SecurityPolicyFromMap parses `reverse_proxy_routes.security_json` into a
// normalized policy pointer (nil when empty/all-inherit).
func SecurityPolicyFromMap(rawMap map[string]any) *ReverseProxySecurityPolicy {
	if len(rawMap) == 0 {
		return nil
	}
	raw, err := json.Marshal(rawMap)
	if err != nil {
		return nil
	}
	var p ReverseProxySecurityPolicy
	if err := json.Unmarshal(raw, &p); err != nil {
		return nil
	}
	return sanitizeSecurityPolicy(&p)
}

// sanitizeSecurityPolicy cleans persisted data on read so corrupt legacy values
// degrade safely to inherit instead of breaking rendering.
func sanitizeSecurityPolicy(in *ReverseProxySecurityPolicy) *ReverseProxySecurityPolicy {
	if in == nil {
		return nil
	}
	out := &ReverseProxySecurityPolicy{}
	if in.SecurityHeaders != nil {
		mode := strings.ToLower(strings.TrimSpace(in.SecurityHeaders.Mode))
		switch mode {
		case SecurityModeOff:
			out.SecurityHeaders = &SecurityHeadersOverride{Mode: SecurityModeOff}
		case SecurityModeCustom:
			if h, err := normalizeSecurityHeaderValues(in.SecurityHeaders.XContentTypeOptions, in.SecurityHeaders.XFrameOptions, in.SecurityHeaders.ReferrerPolicy, in.SecurityHeaders.PermissionsPolicy, in.SecurityHeaders.ContentSecurityPolicy, "security_headers"); err == nil {
				out.SecurityHeaders = &SecurityHeadersOverride{
					Mode:                  SecurityModeCustom,
					XContentTypeOptions:   h.XContentTypeOptions,
					XFrameOptions:         h.XFrameOptions,
					ReferrerPolicy:        h.ReferrerPolicy,
					PermissionsPolicy:     h.PermissionsPolicy,
					ContentSecurityPolicy: h.ContentSecurityPolicy,
				}
			}
		}
	}
	if in.RateLimit != nil {
		mode := strings.ToLower(strings.TrimSpace(in.RateLimit.Mode))
		switch mode {
		case SecurityModeOff:
			out.RateLimit = &RateLimitOverride{Mode: SecurityModeOff}
		case SecurityModeCustom:
			if rl, err := normalizeRateLimitValues(in.RateLimit.RequestsPerSecond, in.RateLimit.Burst, in.RateLimit.MaxConnections, "rate_limit"); err == nil {
				out.RateLimit = &RateLimitOverride{
					Mode:              SecurityModeCustom,
					RequestsPerSecond: rl.RequestsPerSecond,
					Burst:             rl.Burst,
					MaxConnections:    rl.MaxConnections,
				}
			}
		}
	}
	if in.IPAccess != nil {
		mode := strings.ToLower(strings.TrimSpace(in.IPAccess.Mode))
		switch mode {
		case SecurityModeOff:
			out.IPAccess = &IPAccessOverride{Mode: SecurityModeOff, Entries: []string{}}
		case IPAccessModeAllowlist, IPAccessModeDenylist:
			entries := sanitizeIPCidrList(in.IPAccess.Entries, MaxIPAccessEntries, false)
			if mode == IPAccessModeAllowlist && len(entries) == 0 {
				break
			}
			out.IPAccess = &IPAccessOverride{Mode: mode, Entries: entries}
		}
	}
	if out.IsEmpty() {
		return nil
	}
	return out
}

// NormalizeSecurityHeadersConfig validates and normalizes global security
// response header settings.
func NormalizeSecurityHeadersConfig(in SecurityHeadersConfig, errPrefix string) (SecurityHeadersConfig, error) {
	out, err := normalizeSecurityHeaderValues(
		in.XContentTypeOptions,
		in.XFrameOptions,
		in.ReferrerPolicy,
		in.PermissionsPolicy,
		in.ContentSecurityPolicy,
		errPrefix,
	)
	if err != nil {
		return SecurityHeadersConfig{}, err
	}
	out.Enabled = in.Enabled
	return out, nil
}

func normalizeSecurityHeaderValues(xcto, xfo, ref, perm, csp, errPrefix string) (SecurityHeadersConfig, error) {
	code := securityErrCode(errPrefix, "security_headers_invalid")
	normXCTO, ok := allowedXContentTypeOptions[strings.ToLower(strings.TrimSpace(xcto))]
	if !ok {
		return SecurityHeadersConfig{}, panelerr.WithDetails(panelerr.Validation(code, "X-Content-Type-Options value is invalid"), map[string]any{"field": "xContentTypeOptions", "value": strings.TrimSpace(xcto)})
	}
	normXFO, ok := allowedXFrameOptions[strings.ToLower(strings.TrimSpace(xfo))]
	if !ok {
		return SecurityHeadersConfig{}, panelerr.WithDetails(panelerr.Validation(code, "X-Frame-Options value is invalid"), map[string]any{"field": "xFrameOptions", "value": strings.TrimSpace(xfo)})
	}
	normRef, ok := allowedReferrerPolicies[strings.ToLower(strings.TrimSpace(ref))]
	if !ok {
		return SecurityHeadersConfig{}, panelerr.WithDetails(panelerr.Validation(code, "Referrer-Policy value is invalid"), map[string]any{"field": "referrerPolicy", "value": strings.TrimSpace(ref)})
	}
	normPerm := strings.TrimSpace(perm)
	if len(normPerm) > MaxPermissionsPolicy || strings.ContainsAny(normPerm, "\r\n\x00;\"\\$") {
		return SecurityHeadersConfig{}, panelerr.WithDetails(panelerr.Validation(code, "Permissions-Policy value is invalid"), map[string]any{"field": "permissionsPolicy"})
	}
	normCSP := strings.TrimSpace(csp)
	if len(normCSP) > MaxCSPHeaderLength || strings.ContainsAny(normCSP, "\r\n\x00;\"\\$") {
		return SecurityHeadersConfig{}, panelerr.WithDetails(panelerr.Validation(code, "Content-Security-Policy value is invalid"), map[string]any{"field": "contentSecurityPolicy"})
	}
	return SecurityHeadersConfig{
		XContentTypeOptions:   normXCTO,
		XFrameOptions:         normXFO,
		ReferrerPolicy:        normRef,
		PermissionsPolicy:     normPerm,
		ContentSecurityPolicy: normCSP,
	}, nil
}

// NormalizeRateLimitConfig validates global rate/connection limit settings.
func NormalizeRateLimitConfig(in RateLimitConfig, errPrefix string) (RateLimitConfig, error) {
	out, err := normalizeRateLimitValues(in.RequestsPerSecond, in.Burst, in.MaxConnections, errPrefix)
	if err != nil {
		return RateLimitConfig{}, err
	}
	out.Enabled = in.Enabled
	return out, nil
}

func normalizeRateLimitValues(rps, burst, maxConns int, errPrefix string) (RateLimitConfig, error) {
	code := securityErrCode(errPrefix, "rate_limit_invalid")
	if rps < 0 || rps > MaxRateLimitRPS {
		return RateLimitConfig{}, panelerr.WithDetails(panelerr.Validation(code, "requestsPerSecond must be between 0 and 100000"), map[string]any{"field": "requestsPerSecond", "value": rps})
	}
	if burst < 0 || burst > MaxRateLimitBurst {
		return RateLimitConfig{}, panelerr.WithDetails(panelerr.Validation(code, "burst must be between 0 and 100000"), map[string]any{"field": "burst", "value": burst})
	}
	if maxConns < 0 || maxConns > MaxConcurrentConns {
		return RateLimitConfig{}, panelerr.WithDetails(panelerr.Validation(code, "maxConnections must be between 0 and 10000"), map[string]any{"field": "maxConnections", "value": maxConns})
	}
	if rps == 0 {
		burst = 0
	}
	return RateLimitConfig{
		RequestsPerSecond: rps,
		Burst:             burst,
		MaxConnections:    maxConns,
	}, nil
}

// NormalizeRealIPConfig validates global inbound real-IP restoration settings.
// Wildcard CIDRs (/0) are rejected so callers cannot accidentally trust the
// entire internet and defeat IP allowlists or rate limits.
func NormalizeRealIPConfig(in RealIPConfig, errPrefix string) (RealIPConfig, error) {
	code := securityErrCode(errPrefix, "real_ip_invalid")
	headerRaw := strings.TrimSpace(in.Header)
	if headerRaw == "" {
		headerRaw = DefaultRealIPHeader
	}
	header, ok := allowedRealIPHeaders[strings.ToLower(headerRaw)]
	if !ok {
		return RealIPConfig{}, panelerr.WithDetails(panelerr.Validation(code, "real IP header is invalid"), map[string]any{"field": "header", "value": headerRaw})
	}
	entries, err := normalizeIPCidrList(in.TrustedProxies, MaxTrustedProxies, true, code, "trustedProxies")
	if err != nil {
		return RealIPConfig{}, err
	}
	if in.Enabled && len(entries) == 0 {
		return RealIPConfig{}, panelerr.WithDetails(panelerr.Validation(code, "at least one trusted proxy IP or CIDR is required when real IP restoration is enabled"), map[string]any{"field": "trustedProxies"})
	}
	return RealIPConfig{
		Enabled:        in.Enabled,
		Header:         header,
		Recursive:      in.Recursive,
		TrustedProxies: entries,
	}, nil
}

// NormalizeIPAccessConfig validates global IP allowlist/denylist settings.
func NormalizeIPAccessConfig(in IPAccessConfig, errPrefix string) (IPAccessConfig, error) {
	code := securityErrCode(errPrefix, "ip_access_invalid")
	mode := strings.ToLower(strings.TrimSpace(in.Mode))
	if mode == "" {
		mode = IPAccessModeOff
	}
	switch mode {
	case IPAccessModeOff, IPAccessModeAllowlist, IPAccessModeDenylist:
	default:
		return IPAccessConfig{}, panelerr.WithDetails(panelerr.Validation(code, "IP access mode must be off, allowlist, or denylist"), map[string]any{"field": "mode", "value": mode})
	}
	entries, err := normalizeIPCidrList(in.Entries, MaxIPAccessEntries, false, code, "entries")
	if err != nil {
		return IPAccessConfig{}, err
	}
	if mode == IPAccessModeAllowlist && len(entries) == 0 {
		return IPAccessConfig{}, panelerr.WithDetails(panelerr.Validation(code, "IP allowlist requires at least one IP or CIDR entry"), map[string]any{"field": "entries"})
	}
	return IPAccessConfig{
		Mode:    mode,
		Entries: entries,
	}, nil
}

// NormalizeSecurityPolicy validates a per-domain security policy override.
// Returns nil when all sections inherit global settings.
func NormalizeSecurityPolicy(in *ReverseProxySecurityPolicy, errPrefix string) (*ReverseProxySecurityPolicy, error) {
	if in == nil {
		return nil, nil
	}
	out := &ReverseProxySecurityPolicy{}
	if in.SecurityHeaders != nil {
		mode := strings.ToLower(strings.TrimSpace(in.SecurityHeaders.Mode))
		switch mode {
		case "", SecurityModeInherit:
		case SecurityModeOff:
			out.SecurityHeaders = &SecurityHeadersOverride{Mode: SecurityModeOff}
		case SecurityModeCustom:
			h, err := normalizeSecurityHeaderValues(
				in.SecurityHeaders.XContentTypeOptions,
				in.SecurityHeaders.XFrameOptions,
				in.SecurityHeaders.ReferrerPolicy,
				in.SecurityHeaders.PermissionsPolicy,
				in.SecurityHeaders.ContentSecurityPolicy,
				errPrefix,
			)
			if err != nil {
				return nil, err
			}
			out.SecurityHeaders = &SecurityHeadersOverride{
				Mode:                  SecurityModeCustom,
				XContentTypeOptions:   h.XContentTypeOptions,
				XFrameOptions:         h.XFrameOptions,
				ReferrerPolicy:        h.ReferrerPolicy,
				PermissionsPolicy:     h.PermissionsPolicy,
				ContentSecurityPolicy: h.ContentSecurityPolicy,
			}
		default:
			return nil, panelerr.WithDetails(panelerr.Validation(securityErrCode(errPrefix, "security_headers_invalid"), "security headers mode must be inherit, off, or custom"), map[string]any{"field": "mode", "value": mode})
		}
	}
	if in.RateLimit != nil {
		mode := strings.ToLower(strings.TrimSpace(in.RateLimit.Mode))
		switch mode {
		case "", SecurityModeInherit:
		case SecurityModeOff:
			out.RateLimit = &RateLimitOverride{Mode: SecurityModeOff}
		case SecurityModeCustom:
			rl, err := normalizeRateLimitValues(in.RateLimit.RequestsPerSecond, in.RateLimit.Burst, in.RateLimit.MaxConnections, errPrefix)
			if err != nil {
				return nil, err
			}
			out.RateLimit = &RateLimitOverride{
				Mode:              SecurityModeCustom,
				RequestsPerSecond: rl.RequestsPerSecond,
				Burst:             rl.Burst,
				MaxConnections:    rl.MaxConnections,
			}
		default:
			return nil, panelerr.WithDetails(panelerr.Validation(securityErrCode(errPrefix, "rate_limit_invalid"), "rate limit mode must be inherit, off, or custom"), map[string]any{"field": "mode", "value": mode})
		}
	}
	if in.IPAccess != nil {
		code := securityErrCode(errPrefix, "ip_access_invalid")
		mode := strings.ToLower(strings.TrimSpace(in.IPAccess.Mode))
		switch mode {
		case "", SecurityModeInherit:
		case SecurityModeOff:
			out.IPAccess = &IPAccessOverride{Mode: SecurityModeOff, Entries: []string{}}
		case IPAccessModeAllowlist, IPAccessModeDenylist:
			entries, err := normalizeIPCidrList(in.IPAccess.Entries, MaxIPAccessEntries, false, code, "entries")
			if err != nil {
				return nil, err
			}
			if mode == IPAccessModeAllowlist && len(entries) == 0 {
				return nil, panelerr.WithDetails(panelerr.Validation(code, "IP allowlist requires at least one IP or CIDR entry"), map[string]any{"field": "entries"})
			}
			out.IPAccess = &IPAccessOverride{Mode: mode, Entries: entries}
		default:
			return nil, panelerr.WithDetails(panelerr.Validation(code, "IP access mode must be inherit, off, allowlist, or denylist"), map[string]any{"field": "mode", "value": mode})
		}
	}
	if out.IsEmpty() {
		return nil, nil
	}
	return out, nil
}

func securityErrCode(prefix, suffix string) string {
	prefix = strings.TrimSpace(prefix)
	if prefix == "" {
		return "facility_" + suffix
	}
	return prefix + "_" + suffix
}

func normalizeIPCidrList(items []string, maxCount int, rejectWildcard bool, errCode, field string) ([]string, error) {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(items))
	for _, raw := range items {
		value := strings.TrimSpace(raw)
		if value == "" {
			continue
		}
		normalized, err := parseIPCidrEntry(value, rejectWildcard)
		if err != nil {
			return nil, panelerr.WithDetails(panelerr.Validation(errCode, err.Error()), map[string]any{"field": field, "value": value})
		}
		if _, exists := seen[normalized]; exists {
			continue
		}
		seen[normalized] = struct{}{}
		out = append(out, normalized)
	}
	if len(out) > maxCount {
		return nil, panelerr.WithDetails(panelerr.Validation(errCode, "too many IP or CIDR entries"), map[string]any{"field": field, "max": maxCount, "count": len(out)})
	}
	return out, nil
}

func sanitizeIPCidrList(items []string, maxCount int, rejectWildcard bool) []string {
	seen := map[string]struct{}{}
	out := make([]string, 0, len(items))
	for _, raw := range items {
		value := strings.TrimSpace(raw)
		if value == "" {
			continue
		}
		normalized, err := parseIPCidrEntry(value, rejectWildcard)
		if err != nil {
			continue
		}
		if _, exists := seen[normalized]; exists {
			continue
		}
		seen[normalized] = struct{}{}
		out = append(out, normalized)
		if len(out) >= maxCount {
			break
		}
	}
	return out
}

func parseIPCidrEntry(value string, rejectWildcard bool) (string, error) {
	if strings.ContainsAny(value, " \t\r\n\x00;{}#$") {
		return "", panelerr.Validation("invalid_ip", "IP or CIDR entry contains invalid characters")
	}
	if strings.Contains(value, "/") {
		prefix, err := netip.ParsePrefix(value)
		if err != nil {
			return "", panelerr.Validation("invalid_cidr", "invalid CIDR entry")
		}
		prefix = prefix.Masked()
		if rejectWildcard && prefix.Bits() == 0 {
			return "", panelerr.Validation("wildcard_cidr_forbidden", "wildcard CIDR (/0) is not allowed for trusted proxies")
		}
		return prefix.String(), nil
	}
	addr, err := netip.ParseAddr(value)
	if err != nil {
		return "", panelerr.Validation("invalid_ip", "invalid IP address entry")
	}
	if addr.Zone() != "" {
		return "", panelerr.Validation("invalid_ip", "IPv6 zone identifiers are not allowed")
	}
	return addr.Unmap().String(), nil
}

// SecurityHeaderPairs returns the ordered nginx header name/value pairs for an
// effective SecurityHeadersConfig.
func (c SecurityHeadersConfig) HeaderPairs() []HTTPHeader {
	if !c.Enabled {
		return nil
	}
	out := make([]HTTPHeader, 0, 5)
	if c.XContentTypeOptions != "" {
		out = append(out, HTTPHeader{Name: "X-Content-Type-Options", Value: c.XContentTypeOptions})
	}
	if c.XFrameOptions != "" {
		out = append(out, HTTPHeader{Name: "X-Frame-Options", Value: c.XFrameOptions})
	}
	if c.ReferrerPolicy != "" {
		out = append(out, HTTPHeader{Name: "Referrer-Policy", Value: c.ReferrerPolicy})
	}
	if c.PermissionsPolicy != "" {
		out = append(out, HTTPHeader{Name: "Permissions-Policy", Value: c.PermissionsPolicy})
	}
	if c.ContentSecurityPolicy != "" {
		out = append(out, HTTPHeader{Name: "Content-Security-Policy", Value: c.ContentSecurityPolicy})
	}
	return out
}

// ResolveEffectiveSecurityHeaders applies a per-domain override over global
// security header settings.
func ResolveEffectiveSecurityHeaders(override *SecurityHeadersOverride, global SecurityHeadersConfig) SecurityHeadersConfig {
	if override == nil {
		return global
	}
	switch strings.ToLower(strings.TrimSpace(override.Mode)) {
	case SecurityModeOff:
		return SecurityHeadersConfig{Enabled: false}
	case SecurityModeCustom:
		return SecurityHeadersConfig{
			Enabled:               true,
			XContentTypeOptions:   override.XContentTypeOptions,
			XFrameOptions:         override.XFrameOptions,
			ReferrerPolicy:        override.ReferrerPolicy,
			PermissionsPolicy:     override.PermissionsPolicy,
			ContentSecurityPolicy: override.ContentSecurityPolicy,
		}
	default:
		return global
	}
}

// ResolveEffectiveRateLimit applies a per-domain override over global rate and
// connection limit settings and returns whether the result uses the global zone
// or a domain-specific zone.
func ResolveEffectiveRateLimit(override *RateLimitOverride, global RateLimitConfig) (cfg RateLimitConfig, useDomainZone bool) {
	if override == nil {
		return global, false
	}
	switch strings.ToLower(strings.TrimSpace(override.Mode)) {
	case SecurityModeOff:
		return RateLimitConfig{Enabled: false}, false
	case SecurityModeCustom:
		return RateLimitConfig{
			Enabled:           override.RequestsPerSecond > 0 || override.MaxConnections > 0,
			RequestsPerSecond: override.RequestsPerSecond,
			Burst:             override.Burst,
			MaxConnections:    override.MaxConnections,
		}, true
	default:
		return global, false
	}
}

// ResolveEffectiveIPAccess applies a per-domain override over global IP access
// control settings.
func ResolveEffectiveIPAccess(override *IPAccessOverride, global IPAccessConfig) IPAccessConfig {
	if override == nil {
		return global
	}
	switch strings.ToLower(strings.TrimSpace(override.Mode)) {
	case SecurityModeOff:
		return IPAccessConfig{Mode: IPAccessModeOff, Entries: []string{}}
	case IPAccessModeAllowlist, IPAccessModeDenylist:
		return IPAccessConfig{Mode: strings.ToLower(strings.TrimSpace(override.Mode)), Entries: append([]string(nil), override.Entries...)}
	default:
		return global
	}
}

// RateLimitZoneName returns a deterministic, nginx-safe shared-memory zone name
// for either the global policy (domain=="") or a specific domain.
func RateLimitZoneName(prefix, domain string) string {
	domain = strings.ToLower(strings.TrimSpace(domain))
	if domain == "" {
		return prefix + "_global"
	}
	sum := sha256.Sum256([]byte(domain))
	return prefix + "_" + hex.EncodeToString(sum[:6])
}

// FormatLimitReqDirective formats the `limit_req` directive for a server block.
func FormatLimitReqDirective(zone string, burst int) string {
	if burst > 0 {
		return "zone=" + zone + " burst=" + strconv.Itoa(burst) + " nodelay"
	}
	return "zone=" + zone
}

// ThreatRuleConfig defines per-category detection mode and thresholds.
type ThreatRuleConfig struct {
	Category           string `json:"category"`
	Mode               string `json:"mode"` // off | observe | auto_ban
	Threshold          int    `json:"threshold"`
	WindowSeconds      int    `json:"windowSeconds"`
	BanDurationSeconds int    `json:"banDurationSeconds"`
}

// ThreatDetectionConfig defines entrance-proxy real-time threat detection and
// optional per-category auto-banning.
type ThreatDetectionConfig struct {
	Enabled        bool               `json:"enabled"`
	SkipPrivateIPs bool               `json:"skipPrivateIps"`
	RetentionDays  int                `json:"retentionDays"`
	Rules          []ThreatRuleConfig `json:"rules"`
}

// OrderedThreatCategories defines the canonical display/evaluation order.
var OrderedThreatCategories = []string{
	ThreatCategoryPathScan,
	ThreatCategoryAuthBruteforce,
	ThreatCategoryRateLimit,
	ThreatCategoryForbiddenProbe,
	ThreatCategoryErrorFlood,
}

// DefaultThreatDetectionConfig returns conservative defaults: detection is
// enabled in observe-only mode for every category so upgrades never auto-ban
// unexpectedly.
func DefaultThreatDetectionConfig() ThreatDetectionConfig {
	return ThreatDetectionConfig{
		Enabled:        true,
		SkipPrivateIPs: false,
		RetentionDays:  DefaultThreatRetentionDays,
		Rules: []ThreatRuleConfig{
			{Category: ThreatCategoryPathScan, Mode: ThreatModeObserve, Threshold: 3, WindowSeconds: 300, BanDurationSeconds: 3600},
			{Category: ThreatCategoryAuthBruteforce, Mode: ThreatModeObserve, Threshold: 10, WindowSeconds: 300, BanDurationSeconds: 3600},
			{Category: ThreatCategoryRateLimit, Mode: ThreatModeObserve, Threshold: 5, WindowSeconds: 300, BanDurationSeconds: 1800},
			{Category: ThreatCategoryForbiddenProbe, Mode: ThreatModeObserve, Threshold: 15, WindowSeconds: 300, BanDurationSeconds: 3600},
			{Category: ThreatCategoryErrorFlood, Mode: ThreatModeObserve, Threshold: 30, WindowSeconds: 300, BanDurationSeconds: 1800},
		},
	}
}

// IsValidThreatCategory reports whether category is a recognized threat class.
func IsValidThreatCategory(category string) bool {
	category = strings.ToLower(strings.TrimSpace(category))
	for _, known := range OrderedThreatCategories {
		if category == known {
			return true
		}
	}
	return false
}

// RuleFor returns the rule config for the given category.
func (c ThreatDetectionConfig) RuleFor(category string) (ThreatRuleConfig, bool) {
	target := strings.ToLower(strings.TrimSpace(category))
	for _, rule := range c.Rules {
		if strings.ToLower(strings.TrimSpace(rule.Category)) == target {
			return rule, true
		}
	}
	return ThreatRuleConfig{}, false
}

// NormalizeThreatDetectionConfig validates and fills missing categories with
// observe-mode defaults.
func NormalizeThreatDetectionConfig(in ThreatDetectionConfig, errPrefix string) (ThreatDetectionConfig, error) {
	code := securityErrCode(errPrefix, "threat_detection_invalid")
	retention := in.RetentionDays
	if retention == 0 {
		retention = DefaultThreatRetentionDays
	}
	if retention < 1 || retention > MaxThreatRetentionDays {
		return ThreatDetectionConfig{}, panelerr.WithDetails(panelerr.Validation(code, "retentionDays must be between 1 and 90"), map[string]any{"field": "retentionDays", "value": in.RetentionDays})
	}
	defaults := DefaultThreatDetectionConfig()
	byCategory := map[string]ThreatRuleConfig{}
	for _, rule := range defaults.Rules {
		byCategory[rule.Category] = rule
	}
	for _, rule := range in.Rules {
		cat := strings.ToLower(strings.TrimSpace(rule.Category))
		if !IsValidThreatCategory(cat) {
			return ThreatDetectionConfig{}, panelerr.WithDetails(panelerr.Validation(code, "unknown threat category"), map[string]any{"field": "category", "value": rule.Category})
		}
		mode := strings.ToLower(strings.TrimSpace(rule.Mode))
		if mode == "" {
			mode = ThreatModeObserve
		}
		switch mode {
		case ThreatModeOff, ThreatModeObserve, ThreatModeAutoBan:
		default:
			return ThreatDetectionConfig{}, panelerr.WithDetails(panelerr.Validation(code, "threat rule mode must be off, observe, or auto_ban"), map[string]any{"field": "mode", "category": cat, "value": rule.Mode})
		}
		if rule.Threshold < MinThreatThreshold || rule.Threshold > MaxThreatThreshold {
			return ThreatDetectionConfig{}, panelerr.WithDetails(panelerr.Validation(code, "threat rule threshold must be between 1 and 10000"), map[string]any{"field": "threshold", "category": cat, "value": rule.Threshold})
		}
		if rule.WindowSeconds < MinThreatWindowSeconds || rule.WindowSeconds > MaxThreatWindowSeconds {
			return ThreatDetectionConfig{}, panelerr.WithDetails(panelerr.Validation(code, "threat rule windowSeconds must be between 10 and 86400"), map[string]any{"field": "windowSeconds", "category": cat, "value": rule.WindowSeconds})
		}
		if rule.BanDurationSeconds < MinBanDurationSeconds || rule.BanDurationSeconds > MaxBanDurationSeconds {
			return ThreatDetectionConfig{}, panelerr.WithDetails(panelerr.Validation(code, "threat rule banDurationSeconds must be between 60 and 2592000"), map[string]any{"field": "banDurationSeconds", "category": cat, "value": rule.BanDurationSeconds})
		}
		byCategory[cat] = ThreatRuleConfig{
			Category:           cat,
			Mode:               mode,
			Threshold:          rule.Threshold,
			WindowSeconds:      rule.WindowSeconds,
			BanDurationSeconds: rule.BanDurationSeconds,
		}
	}
	ordered := make([]ThreatRuleConfig, 0, len(OrderedThreatCategories))
	for _, cat := range OrderedThreatCategories {
		ordered = append(ordered, byCategory[cat])
	}
	return ThreatDetectionConfig{
		Enabled:        in.Enabled,
		SkipPrivateIPs: in.SkipPrivateIPs,
		RetentionDays:  retention,
		Rules:          ordered,
	}, nil
}

// SanitizeThreatDetectionConfig repairs persisted threat detection config on
// read so invalid legacy fields fall back safely to observe defaults.
func SanitizeThreatDetectionConfig(in *ThreatDetectionConfig) ThreatDetectionConfig {
	defaults := DefaultThreatDetectionConfig()
	if in == nil {
		return defaults
	}
	out := ThreatDetectionConfig{
		Enabled:        in.Enabled,
		SkipPrivateIPs: in.SkipPrivateIPs,
		RetentionDays:  in.RetentionDays,
	}
	if out.RetentionDays < 1 || out.RetentionDays > MaxThreatRetentionDays {
		out.RetentionDays = defaults.RetentionDays
	}
	byCategory := map[string]ThreatRuleConfig{}
	for _, rule := range defaults.Rules {
		byCategory[rule.Category] = rule
	}
	for _, rule := range in.Rules {
		cat := strings.ToLower(strings.TrimSpace(rule.Category))
		if !IsValidThreatCategory(cat) {
			continue
		}
		base := byCategory[cat]
		mode := strings.ToLower(strings.TrimSpace(rule.Mode))
		if mode == ThreatModeOff || mode == ThreatModeObserve || mode == ThreatModeAutoBan {
			base.Mode = mode
		}
		if rule.Threshold >= MinThreatThreshold && rule.Threshold <= MaxThreatThreshold {
			base.Threshold = rule.Threshold
		}
		if rule.WindowSeconds >= MinThreatWindowSeconds && rule.WindowSeconds <= MaxThreatWindowSeconds {
			base.WindowSeconds = rule.WindowSeconds
		}
		if rule.BanDurationSeconds >= MinBanDurationSeconds && rule.BanDurationSeconds <= MaxBanDurationSeconds {
			base.BanDurationSeconds = rule.BanDurationSeconds
		}
		byCategory[cat] = base
	}
	out.Rules = make([]ThreatRuleConfig, 0, len(OrderedThreatCategories))
	for _, cat := range OrderedThreatCategories {
		out.Rules = append(out.Rules, byCategory[cat])
	}
	return out
}
