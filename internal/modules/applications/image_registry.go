package applications

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"panel/internal/modules/registries"
	panelerr "panel/internal/platform/errors"
)

const manifestAcceptHeader = "application/vnd.docker.distribution.manifest.v2+json, application/vnd.docker.distribution.manifest.list.v2+json, application/vnd.oci.image.manifest.v1+json, application/vnd.oci.image.index.v1+json"

type ImageDigestResult struct {
	Reference  string `json:"reference"`
	Registry   string `json:"registry,omitempty"`
	Repository string `json:"repository,omitempty"`
	Tag        string `json:"tag,omitempty"`
	Digest     string `json:"digest"`
	Pinned     bool   `json:"pinned"`
}

// ImageRegistryConfig is the dynamically supplied registry override. Endpoint
// is a host[:port] (an optional "http://"/"https://" prefix is tolerated) that
// replaces only the host of the manifest request; Scheme is "http" or "https".
// Empty fields keep the resolver's static defaults.
type ImageRegistryConfig struct {
	Endpoint string
	Scheme   string
}

// ImageRegistryMatcher resolves per-image endpoint/auth/TLS/mirror settings.
type ImageRegistryMatcher func(ctx context.Context, image string) (registries.ResolvedImageConfig, error)

type RegistryImageResolver struct {
	Client *http.Client
	Scheme string
	Host   string
	// configProvider, when non-nil, supplies per-call Endpoint/Scheme values.
	configProvider func() ImageRegistryConfig
	// matcher, when non-nil, resolves per-image prefix/auth/TLS/mirror rules.
	matcher ImageRegistryMatcher
}

func NewRegistryImageResolver() *RegistryImageResolver {
	return &RegistryImageResolver{
		Client: &http.Client{Timeout: 12 * time.Second},
		Scheme: "https",
	}
}

// NewRegistryImageResolverWithConfig builds a resolver whose endpoint and
// scheme are read from provider on every Resolve. A nil provider keeps the
// default behavior (image reference registry, https).
func NewRegistryImageResolverWithConfig(provider func() ImageRegistryConfig) *RegistryImageResolver {
	resolver := NewRegistryImageResolver()
	resolver.configProvider = provider
	return resolver
}

// NewRegistryImageResolverWithMatcher builds a resolver backed by the
// prefix-matched image registries service (supporting auth, custom CA,
// insecureSkipVerify, HTTP, and default Docker Hub mirror fallback).
func NewRegistryImageResolverWithMatcher(matcher ImageRegistryMatcher) *RegistryImageResolver {
	resolver := NewRegistryImageResolver()
	resolver.matcher = matcher
	return resolver
}

// manifestEndpoint returns the scheme and host to use for one manifest request.
// The provider value wins over the static fields; an empty provider value falls
// back to the static field so partial configuration stays usable.
func (r *RegistryImageResolver) manifestEndpoint(ref ImageDigestResult) (string, string) {
	scheme, host := r.Scheme, r.Host
	if hostValue, hostScheme := normalizeRegistryEndpoint(host); hostValue != "" {
		host = hostValue
		if hostScheme != "" {
			scheme = hostScheme
		}
	}
	if r.configProvider != nil {
		config := r.configProvider()
		if endpointHost, endpointScheme := normalizeRegistryEndpoint(config.Endpoint); endpointHost != "" {
			host = endpointHost
			if endpointScheme != "" {
				scheme = endpointScheme
			}
		}
		if configScheme := strings.TrimSpace(config.Scheme); configScheme != "" {
			scheme = configScheme
		}
	}
	host = strings.TrimSpace(host)
	if host == "" {
		host = ref.Registry
	}
	return normalizeRegistryScheme(scheme), host
}

func (r *RegistryImageResolver) manifestURL(ref ImageDigestResult) string {
	scheme, host := r.manifestEndpoint(ref)
	return fmt.Sprintf("%s://%s/v2/%s/manifests/%s", scheme, host, ref.Repository, url.PathEscape(ref.Tag))
}

// normalizeRegistryEndpoint splits an optional scheme prefix and any path
// suffix off a configured endpoint, returning host[:port] and the scheme.
func normalizeRegistryEndpoint(endpoint string) (string, string) {
	endpoint = strings.TrimSpace(endpoint)
	if endpoint == "" {
		return "", ""
	}
	scheme := ""
	if index := strings.Index(endpoint, "://"); index >= 0 {
		scheme = strings.ToLower(strings.TrimSpace(endpoint[:index]))
		endpoint = endpoint[index+3:]
	}
	if index := strings.IndexByte(endpoint, '/'); index >= 0 {
		endpoint = endpoint[:index]
	}
	return strings.TrimSpace(endpoint), scheme
}

func normalizeRegistryScheme(scheme string) string {
	switch strings.ToLower(strings.TrimSpace(scheme)) {
	case "http":
		return "http"
	default:
		return "https"
	}
}

func (r *RegistryImageResolver) Resolve(ctx context.Context, image string) (ImageDigestResult, error) {
	ref, err := parseImageReference(image)
	if err != nil {
		return ImageDigestResult{}, err
	}
	if ref.Pinned {
		return ref, nil
	}
	if r.matcher != nil {
		digest, err := r.resolveViaMatcher(ctx, image, ref)
		if err != nil {
			return ImageDigestResult{}, err
		}
		ref.Digest = digest
		return ref, nil
	}
	digest, err := r.manifestDigest(ctx, ref, "")
	if err != nil {
		return ImageDigestResult{}, err
	}
	ref.Digest = digest
	return ref, nil
}

func (r *RegistryImageResolver) resolveViaMatcher(ctx context.Context, image string, ref ImageDigestResult) (string, error) {
	matched, err := r.matcher(ctx, image)
	if err != nil {
		return "", err
	}
	digest, err := r.manifestDigestWithConfig(ctx, ref, matched.Primary)
	if err == nil {
		return digest, nil
	}
	if matched.Fallback != nil {
		if fallbackDigest, fallbackErr := r.manifestDigestWithConfig(ctx, ref, *matched.Fallback); fallbackErr == nil {
			return fallbackDigest, nil
		}
	}
	return "", err
}

func (r *RegistryImageResolver) manifestDigestWithConfig(ctx context.Context, ref ImageDigestResult, cfg registries.EndpointAuthConfig) (string, error) {
	var client *http.Client
	var closeIdle bool
	if cfg.InsecureSkipVerify || strings.TrimSpace(cfg.CACertPEM) != "" {
		var err error
		client, err = registries.BuildHTTPClient(cfg, 12*time.Second)
		if err != nil {
			return "", err
		}
		closeIdle = true
	} else {
		client = r.Client
		if client == nil {
			client = http.DefaultClient
		}
	}
	if closeIdle {
		defer client.CloseIdleConnections()
	}
	scheme := normalizeRegistryScheme(cfg.Scheme)
	host := strings.TrimSpace(cfg.Host)
	if host == "" {
		host = ref.Registry
	}
	manifestURL := fmt.Sprintf("%s://%s/v2/%s/manifests/%s", scheme, host, ref.Repository, url.PathEscape(ref.Tag))
	return r.fetchManifestDigestWithAuth(ctx, client, manifestURL, ref, cfg.Username, cfg.Password, "", false)
}

func (r *RegistryImageResolver) fetchManifestDigestWithAuth(ctx context.Context, client *http.Client, manifestURL string, ref ImageDigestResult, username, password, bearerToken string, useBasic bool) (string, error) {
	doReq := func(method string) (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, method, manifestURL, nil)
		if err != nil {
			return nil, err
		}
		req.Header.Set("Accept", manifestAcceptHeader)
		if bearerToken != "" {
			req.Header.Set("Authorization", "Bearer "+bearerToken)
		} else if useBasic && (username != "" || password != "") {
			req.SetBasicAuth(username, password)
		}
		return client.Do(req)
	}

	resp, err := doReq(http.MethodHead)
	if err != nil {
		return "", panelerr.BadGateway("image_registry_unreachable", err.Error())
	}
	defer resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized && bearerToken == "" && !useBasic {
		challenge := resp.Header.Get("WWW-Authenticate")
		lower := strings.ToLower(strings.TrimSpace(challenge))
		switch {
		case strings.HasPrefix(lower, "bearer "):
			token, tErr := registries.FetchBearerToken(ctx, client, challenge, username, password)
			if tErr != nil {
				return "", panelerr.BadGateway("image_registry_auth_error", tErr.Error())
			}
			return r.fetchManifestDigestWithAuth(ctx, client, manifestURL, ref, username, password, token, false)
		case strings.HasPrefix(lower, "basic") && (username != "" || password != ""):
			return r.fetchManifestDigestWithAuth(ctx, client, manifestURL, ref, username, password, "", true)
		default:
			return "", panelerr.BadGateway("image_registry_auth_error", "registry requires authentication")
		}
	}

	if resp.StatusCode == http.StatusMethodNotAllowed || (resp.StatusCode >= 200 && resp.StatusCode < 300 && resp.Header.Get("Docker-Content-Digest") == "") {
		getResp, gErr := doReq(http.MethodGet)
		if gErr != nil {
			return "", panelerr.BadGateway("image_registry_unreachable", gErr.Error())
		}
		defer getResp.Body.Close()
		if getResp.StatusCode == http.StatusUnauthorized && bearerToken == "" && !useBasic {
			challenge := getResp.Header.Get("WWW-Authenticate")
			lower := strings.ToLower(strings.TrimSpace(challenge))
			if strings.HasPrefix(lower, "bearer ") {
				token, tErr := registries.FetchBearerToken(ctx, client, challenge, username, password)
				if tErr != nil {
					return "", panelerr.BadGateway("image_registry_auth_error", tErr.Error())
				}
				return r.fetchManifestDigestWithAuth(ctx, client, manifestURL, ref, username, password, token, false)
			}
		}
		if getResp.StatusCode < 200 || getResp.StatusCode >= 300 {
			return "", panelerr.BadGateway("image_registry_error", fmt.Sprintf("registry returned %s for %s", getResp.Status, ref.Reference))
		}
		digest := getResp.Header.Get("Docker-Content-Digest")
		if digest == "" {
			return "", panelerr.BadGateway("image_registry_missing_digest", "registry response did not include Docker-Content-Digest")
		}
		_, _ = io.Copy(io.Discard, getResp.Body)
		return digest, nil
	}

	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", panelerr.BadGateway("image_registry_error", fmt.Sprintf("registry returned %s for %s", resp.Status, ref.Reference))
	}
	return resp.Header.Get("Docker-Content-Digest"), nil
}

func (r *RegistryImageResolver) manifestDigest(ctx context.Context, ref ImageDigestResult, token string) (string, error) {
	client := r.Client
	if client == nil {
		client = http.DefaultClient
	}
	manifestURL := r.manifestURL(ref)
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, manifestURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", manifestAcceptHeader)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", panelerr.BadGateway("image_registry_unreachable", err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized && token == "" {
		token, err := r.fetchBearerToken(ctx, resp.Header.Get("WWW-Authenticate"))
		if err != nil {
			return "", panelerr.BadGateway("image_registry_auth_error", err.Error())
		}
		return r.manifestDigest(ctx, ref, token)
	}
	if resp.StatusCode == http.StatusMethodNotAllowed || resp.Header.Get("Docker-Content-Digest") == "" {
		return r.manifestDigestWithGet(ctx, ref, token)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", panelerr.BadGateway("image_registry_error", fmt.Sprintf("registry returned %s for %s", resp.Status, ref.Reference))
	}
	return resp.Header.Get("Docker-Content-Digest"), nil
}

func (r *RegistryImageResolver) manifestDigestWithGet(ctx context.Context, ref ImageDigestResult, token string) (string, error) {
	client := r.Client
	if client == nil {
		client = http.DefaultClient
	}
	manifestURL := r.manifestURL(ref)
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, manifestURL, nil)
	if err != nil {
		return "", err
	}
	req.Header.Set("Accept", manifestAcceptHeader)
	if token != "" {
		req.Header.Set("Authorization", "Bearer "+token)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", panelerr.BadGateway("image_registry_unreachable", err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusUnauthorized && token == "" {
		token, err := r.fetchBearerToken(ctx, resp.Header.Get("WWW-Authenticate"))
		if err != nil {
			return "", panelerr.BadGateway("image_registry_auth_error", err.Error())
		}
		return r.manifestDigestWithGet(ctx, ref, token)
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", panelerr.BadGateway("image_registry_error", fmt.Sprintf("registry returned %s for %s", resp.Status, ref.Reference))
	}
	digest := resp.Header.Get("Docker-Content-Digest")
	if digest == "" {
		return "", panelerr.BadGateway("image_registry_missing_digest", "registry response did not include Docker-Content-Digest")
	}
	_, _ = io.Copy(io.Discard, resp.Body)
	return digest, nil
}

func (r *RegistryImageResolver) fetchBearerToken(ctx context.Context, challenge string) (string, error) {
	realm, params, err := parseBearerChallenge(challenge)
	if err != nil {
		return "", err
	}
	tokenURL, err := url.Parse(realm)
	if err != nil {
		return "", err
	}
	query := tokenURL.Query()
	for key, value := range params {
		if key == "realm" || value == "" {
			continue
		}
		query.Set(key, value)
	}
	tokenURL.RawQuery = query.Encode()
	client := r.Client
	if client == nil {
		client = http.DefaultClient
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, tokenURL.String(), nil)
	if err != nil {
		return "", err
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", panelerr.BadGateway("image_registry_auth_unreachable", err.Error())
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", panelerr.BadGateway("image_registry_auth_error", fmt.Sprintf("registry auth returned %s", resp.Status))
	}
	var out struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return "", err
	}
	if out.Token != "" {
		return out.Token, nil
	}
	if out.AccessToken != "" {
		return out.AccessToken, nil
	}
	return "", panelerr.BadGateway("image_registry_auth_error", "registry auth response did not include a token")
}

func parseImageReference(image string) (ImageDigestResult, error) {
	image = strings.TrimSpace(image)
	if image == "" {
		return ImageDigestResult{}, panelerr.Validation("application_image_empty", "application image is empty")
	}
	base, digest, pinned := strings.Cut(image, "@")
	if pinned {
		digest = strings.TrimSpace(digest)
		if digest == "" {
			return ImageDigestResult{}, panelerr.Validation("application_image_invalid", "image digest is empty")
		}
		return ImageDigestResult{Reference: image, Digest: digest, Pinned: true}, nil
	}
	tag := "latest"
	lastSlash := strings.LastIndex(base, "/")
	lastColon := strings.LastIndex(base, ":")
	if lastColon > lastSlash {
		tag = base[lastColon+1:]
		base = base[:lastColon]
	}
	if tag == "" {
		return ImageDigestResult{}, panelerr.Validation("application_image_invalid", "image tag is empty")
	}
	parts := strings.Split(base, "/")
	registry := "registry-1.docker.io"
	repository := base
	if len(parts) > 1 && isRegistryHost(parts[0]) {
		registry = parts[0]
		repository = strings.Join(parts[1:], "/")
	}
	if repository == "" {
		return ImageDigestResult{}, panelerr.Validation("application_image_invalid", "image repository is empty")
	}
	if registry == "registry-1.docker.io" && !strings.Contains(repository, "/") {
		repository = "library/" + repository
	}
	return ImageDigestResult{
		Reference:  registry + "/" + repository + ":" + tag,
		Registry:   registry,
		Repository: repository,
		Tag:        tag,
	}, nil
}

func isRegistryHost(value string) bool {
	return strings.Contains(value, ".") || strings.Contains(value, ":") || value == "localhost"
}

func parseBearerChallenge(challenge string) (string, map[string]string, error) {
	scheme, rest, ok := strings.Cut(strings.TrimSpace(challenge), " ")
	if !ok || !strings.EqualFold(scheme, "Bearer") {
		return "", nil, errors.New("registry did not provide a bearer auth challenge")
	}
	params := map[string]string{}
	for _, part := range splitChallengeParams(rest) {
		key, value, ok := strings.Cut(strings.TrimSpace(part), "=")
		if !ok {
			continue
		}
		params[key] = strings.Trim(strings.TrimSpace(value), `"`)
	}
	realm := params["realm"]
	if realm == "" {
		return "", nil, errors.New("registry auth challenge did not include a realm")
	}
	return realm, params, nil
}

func splitChallengeParams(value string) []string {
	var parts []string
	start := 0
	quoted := false
	for i, r := range value {
		switch r {
		case '"':
			quoted = !quoted
		case ',':
			if !quoted {
				parts = append(parts, value[start:i])
				start = i + 1
			}
		}
	}
	parts = append(parts, value[start:])
	return parts
}
