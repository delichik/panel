package registries

import (
	"crypto/x509"
	"net"
	"strconv"
	"strings"

	"panel/internal/platform/database/models"
	panelerr "panel/internal/platform/errors"
)

// NormalizeScheme validates http/https and defaults blank to https.
func NormalizeScheme(raw string) (string, error) {
	switch strings.ToLower(strings.TrimSpace(raw)) {
	case "", SchemeHTTPS:
		return SchemeHTTPS, nil
	case SchemeHTTP:
		return SchemeHTTP, nil
	default:
		return "", panelerr.Validation("image_registry_scheme_invalid", "Registry scheme must be http or https")
	}
}

// ValidateCACertPEM validates optional PEM-encoded CA certificate bundle.
func ValidateCACertPEM(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	pool := x509.NewCertPool()
	if !pool.AppendCertsFromPEM([]byte(trimmed)) {
		return "", panelerr.Validation("image_registry_ca_invalid", "CA certificate must be a valid PEM-encoded X.509 certificate")
	}
	return trimmed, nil
}

// NormalizeMirrorEndpoint validates an optional bare host[:port] endpoint.
func NormalizeMirrorEndpoint(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", nil
	}
	normalized, err := normalizeRegistryHostPort(trimmed)
	if err != nil {
		return "", panelerr.Validation("image_registry_mirror_invalid", "Mirror endpoint must be a bare host or host:port")
	}
	return normalized, nil
}

// NormalizePrefix normalizes and validates a registry prefix such as:
//   - docker.io
//   - ghcr.io
//   - ghcr.io/org-a
//   - harbor.local:5000/team/sub
func NormalizePrefix(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return "", panelerr.Validation("image_registry_prefix_required", "Registry prefix is required")
	}
	if strings.Contains(trimmed, "://") || strings.ContainsAny(trimmed, "?#@\\\"'\t\r\n ") {
		return "", panelerr.Validation("image_registry_prefix_invalid", "Registry prefix must be host[:port] with optional path segments and no scheme")
	}
	trimmed = strings.Trim(trimmed, "/")
	if trimmed == "" {
		return "", panelerr.Validation("image_registry_prefix_invalid", "Registry prefix is invalid")
	}
	parts := strings.Split(trimmed, "/")
	host, err := normalizeRegistryHostPort(parts[0])
	if err != nil {
		return "", panelerr.Validation("image_registry_prefix_invalid", "Registry prefix must start with a valid host or host:port")
	}
	host = canonicalRegistryHost(host)
	if len(parts) == 1 {
		return host, nil
	}
	cleanSegments := make([]string, 0, len(parts)-1)
	for _, seg := range parts[1:] {
		if seg == "" || seg == "." || seg == ".." {
			return "", panelerr.Validation("image_registry_prefix_invalid", "Registry prefix contains invalid path segments")
		}
		cleanSegments = append(cleanSegments, seg)
	}
	return host + "/" + strings.Join(cleanSegments, "/"), nil
}

func canonicalRegistryHost(host string) string {
	switch strings.ToLower(strings.TrimSpace(host)) {
	case "docker.io", "index.docker.io", "registry-1.docker.io", "registry.hub.docker.io":
		return DefaultRegistryPrefix
	default:
		return strings.ToLower(strings.TrimSpace(host))
	}
}

func apiHostForRegistry(canonicalHost string) string {
	if canonicalRegistryHost(canonicalHost) == DefaultRegistryPrefix {
		return DockerHubAPIHost
	}
	return canonicalHost
}

func normalizeRegistryHostPort(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || strings.Contains(trimmed, "://") || strings.ContainsAny(trimmed, "/?#@\\\"'\t\r\n ") {
		return "", panelerr.Validation("image_registry_prefix_invalid", "Invalid registry host")
	}
	if strings.HasPrefix(trimmed, "[") {
		closeIdx := strings.IndexByte(trimmed, ']')
		if closeIdx <= 1 {
			return "", panelerr.Validation("image_registry_prefix_invalid", "Invalid IPv6 host")
		}
		ipText := trimmed[1:closeIdx]
		if ip := net.ParseIP(ipText); ip == nil || !strings.Contains(ipText, ":") {
			return "", panelerr.Validation("image_registry_prefix_invalid", "Invalid IPv6 host")
		}
		rest := trimmed[closeIdx+1:]
		if rest == "" {
			return "[" + strings.ToLower(ipText) + "]", nil
		}
		if !strings.HasPrefix(rest, ":") {
			return "", panelerr.Validation("image_registry_prefix_invalid", "Invalid IPv6 port")
		}
		port, err := parsePort(rest[1:])
		if err != nil {
			return "", err
		}
		return "[" + strings.ToLower(ipText) + "]:" + port, nil
	}
	if strings.Count(trimmed, ":") > 1 {
		return "", panelerr.Validation("image_registry_prefix_invalid", "IPv6 addresses must be enclosed in brackets")
	}
	host := trimmed
	port := ""
	if idx := strings.LastIndexByte(trimmed, ':'); idx >= 0 {
		host = trimmed[:idx]
		var err error
		port, err = parsePort(trimmed[idx+1:])
		if err != nil {
			return "", err
		}
	}
	host = strings.ToLower(strings.TrimSpace(host))
	if err := validateHost(host); err != nil {
		return "", err
	}
	if port != "" {
		return host + ":" + port, nil
	}
	return host, nil
}

func parsePort(raw string) (string, error) {
	if raw == "" {
		return "", panelerr.Validation("image_registry_prefix_invalid", "Port cannot be empty")
	}
	for i := 0; i < len(raw); i++ {
		if raw[i] < '0' || raw[i] > '9' {
			return "", panelerr.Validation("image_registry_prefix_invalid", "Port must be numeric")
		}
	}
	n, err := strconv.Atoi(raw)
	if err != nil || n < 1 || n > 65535 {
		return "", panelerr.Validation("image_registry_prefix_invalid", "Port must be between 1 and 65535")
	}
	return strconv.Itoa(n), nil
}

func validateHost(host string) error {
	if host == "" || len(host) > 253 || strings.HasPrefix(host, ".") || strings.HasSuffix(host, ".") {
		return panelerr.Validation("image_registry_prefix_invalid", "Invalid registry host")
	}
	if ip := net.ParseIP(host); ip != nil && ip.To4() != nil {
		return nil
	}
	labels := strings.Split(host, ".")
	for _, label := range labels {
		if label == "" || len(label) > 63 || strings.HasPrefix(label, "-") || strings.HasSuffix(label, "-") {
			return panelerr.Validation("image_registry_prefix_invalid", "Invalid registry host")
		}
		for i := 0; i < len(label); i++ {
			ch := label[i]
			if !((ch >= 'a' && ch <= 'z') || (ch >= '0' && ch <= '9') || ch == '-') {
				return panelerr.Validation("image_registry_prefix_invalid", "Invalid registry host")
			}
		}
	}
	return nil
}

// ParseImageReference parses and canonicalizes a container image reference.
func ParseImageReference(raw string) (ParsedImageRef, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return ParsedImageRef{}, panelerr.Validation("image_reference_required", "Image reference is required")
	}
	res := ParsedImageRef{Original: trimmed}
	namePart := trimmed
	if at := strings.IndexByte(trimmed, '@'); at >= 0 {
		res.Digest = strings.TrimSpace(trimmed[at+1:])
		res.Pinned = res.Digest != ""
		namePart = trimmed[:at]
		if lastColon := strings.LastIndex(namePart, ":"); lastColon > strings.LastIndex(namePart, "/") {
			res.Tag = strings.TrimSpace(namePart[lastColon+1:])
			namePart = namePart[:lastColon]
		}
	} else if lastColon := strings.LastIndex(namePart, ":"); lastColon > strings.LastIndex(namePart, "/") {
		res.Tag = strings.TrimSpace(namePart[lastColon+1:])
		namePart = namePart[:lastColon]
	} else {
		res.Tag = "latest"
	}
	if namePart == "" {
		return ParsedImageRef{}, panelerr.Validation("image_reference_invalid", "Image reference is invalid")
	}
	registry := DefaultRegistryPrefix
	repo := namePart
	if slash := strings.IndexByte(namePart, '/'); slash >= 0 {
		first := namePart[:slash]
		rest := namePart[slash+1:]
		if strings.ContainsAny(first, ".:") || strings.EqualFold(first, "localhost") {
			registry = canonicalRegistryHost(first)
			repo = rest
		}
	}
	if registry == DefaultRegistryPrefix && !strings.Contains(repo, "/") {
		repo = "library/" + repo
	}
	res.Registry = registry
	res.APIHost = apiHostForRegistry(registry)
	res.Repository = repo
	res.CanonicalPath = registry + "/" + repo
	return res, nil
}

// MatchPrefix selects the registry with the longest path-boundary matching prefix.
func MatchPrefix(canonicalPath string, items []models.ImageRegistry) *models.ImageRegistry {
	var best *models.ImageRegistry
	bestLen := -1
	for i := range items {
		prefix := strings.TrimRight(strings.TrimSpace(items[i].Prefix), "/")
		if prefix == "" {
			continue
		}
		if canonicalPath == prefix || strings.HasPrefix(canonicalPath, prefix+"/") {
			if len(prefix) > bestLen {
				bestLen = len(prefix)
				best = &items[i]
			}
		}
	}
	return best
}

// rewriteMirrorReference produces the image reference pointing to mirrorHost
// while preserving repository and tag/digest.
func rewriteMirrorReference(mirrorHost string, ref ParsedImageRef) string {
	base := strings.TrimRight(strings.TrimSpace(mirrorHost), "/") + "/" + strings.TrimLeft(ref.Repository, "/")
	if ref.Pinned && ref.Digest != "" {
		return base + "@" + ref.Digest
	}
	tag := ref.Tag
	if tag == "" {
		tag = "latest"
	}
	return base + ":" + tag
}
