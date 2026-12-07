package registries

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/modules/servers/credential"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
	panelerr "panel/internal/platform/errors"
	httpx "panel/internal/platform/http"
	id "panel/internal/platform/identity"
)

type Service struct {
	db          *sql.DB
	credentials *credential.Service
}

func NewService(db *sql.DB, credentials *credential.Service) *Service {
	return &Service{db: db, credentials: credentials}
}

// EnsureDefault idempotently ensures the built-in default Docker Hub entry exists.
func (s *Service) EnsureDefault(ctx context.Context) error {
	now := time.Now().UTC().Format(time.RFC3339Nano)
	_, err := orm.RawExec(ctx, s.db, `INSERT OR IGNORE INTO image_registries(
		id, name, prefix, is_default, scheme, insecure_skip_verify, ca_cert_pem, credential_id,
		mirror_endpoint, mirror_scheme, mirror_insecure_skip_verify, mirror_ca_cert_pem, mirror_credential_id,
		created_at, updated_at
	) VALUES(?, ?, ?, 1, 'https', 0, '', NULL, '', 'https', 0, '', NULL, ?, ?)`,
		DefaultRegistryID, DefaultRegistryName, DefaultRegistryPrefix, now, now)
	return err
}

func (s *Service) List(ctx context.Context) ([]ImageRegistry, error) {
	if err := s.EnsureDefault(ctx); err != nil {
		return nil, err
	}
	var rows []models.ImageRegistry
	if err := orm.New(s.db).From("image_registries").OrderBy("is_default DESC", "prefix ASC", "id ASC").All(ctx, &rows); err != nil {
		return nil, err
	}
	return s.hydrate(ctx, rows)
}

func (s *Service) ListPage(ctx context.Context, page, pageSize int, query string) (httpx.ListPage[ImageRegistry], error) {
	if err := s.EnsureDefault(ctx); err != nil {
		return httpx.ListPage[ImageRegistry]{}, err
	}
	q := orm.New(s.db).From("image_registries")
	if query != "" {
		term := orm.LikeEscaped(query)
		q.AndLike("name", term).OrLike("prefix", term).OrLike("mirror_endpoint", term)
	}
	total, err := q.Count(ctx)
	if err != nil {
		return httpx.ListPage[ImageRegistry]{}, err
	}
	var rows []models.ImageRegistry
	if err := q.OrderBy("is_default DESC", "prefix ASC", "id ASC").Limit(pageSize).Offset((page - 1) * pageSize).All(ctx, &rows); err != nil {
		return httpx.ListPage[ImageRegistry]{}, err
	}
	items, err := s.hydrate(ctx, rows)
	if err != nil {
		return httpx.ListPage[ImageRegistry]{}, err
	}
	return httpx.ListPage[ImageRegistry]{Items: items, Total: int(total), Page: page, PageSize: pageSize}, nil
}

func (s *Service) Get(ctx context.Context, registryID string) (ImageRegistry, error) {
	if err := s.EnsureDefault(ctx); err != nil {
		return ImageRegistry{}, err
	}
	var row models.ImageRegistry
	err := orm.New(s.db).From("image_registries").Where("id=?", registryID).First(ctx, &row)
	if errors.Is(err, sql.ErrNoRows) {
		return ImageRegistry{}, panelerr.NotFound("image_registry")
	}
	if err != nil {
		return ImageRegistry{}, err
	}
	items, err := s.hydrate(ctx, []models.ImageRegistry{row})
	if err != nil {
		return ImageRegistry{}, err
	}
	return items[0], nil
}

func (s *Service) Create(ctx context.Context, req SaveRequest) (ImageRegistry, error) {
	if err := s.EnsureDefault(ctx); err != nil {
		return ImageRegistry{}, err
	}
	row, err := s.validateAndBuild(ctx, "", false, req)
	if err != nil {
		return ImageRegistry{}, err
	}
	now := time.Now().UTC()
	row.ID = id.New("reg")
	row.CreatedAt = now
	row.UpdatedAt = now
	if err := orm.New(s.db).Insert(ctx, &row); err != nil {
		if isUniqueConstraintError(err) {
			return ImageRegistry{}, panelerr.Conflict("image_registry_prefix_conflict", "An image registry with this prefix already exists")
		}
		return ImageRegistry{}, err
	}
	return s.Get(ctx, row.ID)
}

func (s *Service) Update(ctx context.Context, registryID string, req SaveRequest) (ImageRegistry, error) {
	if err := s.EnsureDefault(ctx); err != nil {
		return ImageRegistry{}, err
	}
	var existing models.ImageRegistry
	err := orm.New(s.db).From("image_registries").Where("id=?", registryID).First(ctx, &existing)
	if errors.Is(err, sql.ErrNoRows) {
		return ImageRegistry{}, panelerr.NotFound("image_registry")
	}
	if err != nil {
		return ImageRegistry{}, err
	}
	if existing.IsDefault {
		if strings.TrimSpace(req.Prefix) != "" {
			normalized, pErr := NormalizePrefix(req.Prefix)
			if pErr != nil {
				return ImageRegistry{}, pErr
			}
			if normalized != existing.Prefix {
				return ImageRegistry{}, panelerr.Validation("image_registry_default_prefix_immutable", "Default Docker Hub registry prefix cannot be changed")
			}
		}
		req.Prefix = existing.Prefix
	}
	row, err := s.validateAndBuild(ctx, existing.ID, existing.IsDefault, req)
	if err != nil {
		return ImageRegistry{}, err
	}
	now := time.Now().UTC()
	_, err = orm.RawExec(ctx, s.db, `UPDATE image_registries SET
		name=?, prefix=?, scheme=?, insecure_skip_verify=?, ca_cert_pem=?, credential_id=?,
		mirror_endpoint=?, mirror_scheme=?, mirror_insecure_skip_verify=?, mirror_ca_cert_pem=?, mirror_credential_id=?,
		updated_at=? WHERE id=?`,
		row.Name, row.Prefix, row.Scheme, row.InsecureSkipVerify, row.CACertPEM, row.CredentialID,
		row.MirrorEndpoint, row.MirrorScheme, row.MirrorInsecureSkipVerify, row.MirrorCACertPEM, row.MirrorCredentialID,
		now.Format(time.RFC3339Nano), existing.ID)
	if err != nil {
		if isUniqueConstraintError(err) {
			return ImageRegistry{}, panelerr.Conflict("image_registry_prefix_conflict", "An image registry with this prefix already exists")
		}
		return ImageRegistry{}, err
	}
	return s.Get(ctx, existing.ID)
}

func (s *Service) Delete(ctx context.Context, registryID string) error {
	var existing models.ImageRegistry
	err := orm.New(s.db).From("image_registries").Where("id=?", registryID).First(ctx, &existing)
	if errors.Is(err, sql.ErrNoRows) {
		return panelerr.NotFound("image_registry")
	}
	if err != nil {
		return err
	}
	if existing.IsDefault {
		return panelerr.Conflict("image_registry_default_immutable", "Default Docker Hub registry cannot be deleted")
	}
	_, err = orm.RawExec(ctx, s.db, `DELETE FROM image_registries WHERE id=?`, registryID)
	return err
}

func (s *Service) validateAndBuild(ctx context.Context, currentID string, isDefault bool, req SaveRequest) (models.ImageRegistry, error) {
	name := strings.TrimSpace(req.Name)
	if name == "" {
		if isDefault {
			name = DefaultRegistryName
		} else {
			return models.ImageRegistry{}, panelerr.Validation("image_registry_name_required", "Registry name is required")
		}
	}
	prefix, err := NormalizePrefix(req.Prefix)
	if err != nil {
		return models.ImageRegistry{}, err
	}
	scheme, err := NormalizeScheme(req.Scheme)
	if err != nil {
		return models.ImageRegistry{}, err
	}
	caCert, err := ValidateCACertPEM(req.CACertPEM)
	if err != nil {
		return models.ImageRegistry{}, err
	}
	credID, err := s.validateRegistryCredential(ctx, req.CredentialID)
	if err != nil {
		return models.ImageRegistry{}, err
	}

	var mirrorEndpoint, mirrorScheme, mirrorCA string
	var mirrorSkipVerify bool
	var mirrorCredID *string
	if isDefault {
		mirrorEndpoint, err = NormalizeMirrorEndpoint(req.MirrorEndpoint)
		if err != nil {
			return models.ImageRegistry{}, err
		}
		mirrorScheme, err = NormalizeScheme(req.MirrorScheme)
		if err != nil {
			return models.ImageRegistry{}, err
		}
		mirrorCA, err = ValidateCACertPEM(req.MirrorCACertPEM)
		if err != nil {
			return models.ImageRegistry{}, err
		}
		mirrorSkipVerify = req.MirrorInsecureSkipVerify
		if mirrorEndpoint != "" {
			mirrorCredID, err = s.validateRegistryCredential(ctx, req.MirrorCredentialID)
			if err != nil {
				return models.ImageRegistry{}, err
			}
		}
	} else {
		mirrorScheme = SchemeHTTPS
	}

	// Check prefix uniqueness proactively for a clear 409 error.
	var conflictCount int64
	q := orm.New(s.db).From("image_registries").Where("prefix=?", prefix)
	if currentID != "" {
		q.Where("id<>?", currentID)
	}
	conflictCount, err = q.Count(ctx)
	if err != nil {
		return models.ImageRegistry{}, err
	}
	if conflictCount > 0 {
		return models.ImageRegistry{}, panelerr.Conflict("image_registry_prefix_conflict", "An image registry with this prefix already exists")
	}

	return models.ImageRegistry{
		Name:                     name,
		Prefix:                   prefix,
		IsDefault:                isDefault,
		Scheme:                   scheme,
		InsecureSkipVerify:       req.InsecureSkipVerify,
		CACertPEM:                caCert,
		CredentialID:             credID,
		MirrorEndpoint:           mirrorEndpoint,
		MirrorScheme:             mirrorScheme,
		MirrorInsecureSkipVerify: mirrorSkipVerify,
		MirrorCACertPEM:          mirrorCA,
		MirrorCredentialID:       mirrorCredID,
	}, nil
}

func (s *Service) validateRegistryCredential(ctx context.Context, rawID string) (*string, error) {
	trimmed := strings.TrimSpace(rawID)
	if trimmed == "" {
		return nil, nil
	}
	if s.credentials == nil {
		return nil, panelerr.Validation("credential_not_found", "Credential service is unavailable")
	}
	cred, err := s.credentials.Get(ctx, trimmed)
	if err != nil {
		return nil, err
	}
	if cred.Type != credential.TypePassword || !hasUsage(cred.Usages, credential.UsageImageRegistry) {
		return nil, panelerr.Validation("credential_usage_incompatible", "Selected credential must be a password credential enabled for image registries")
	}
	return &trimmed, nil
}

func hasUsage(usages []string, target string) bool {
	for _, u := range usages {
		if u == target {
			return true
		}
	}
	return false
}

func (s *Service) hydrate(ctx context.Context, rows []models.ImageRegistry) ([]ImageRegistry, error) {
	credMap := map[string]credential.Credential{}
	if s.credentials != nil && len(rows) > 0 {
		if allCreds, err := s.credentials.List(ctx); err == nil {
			for _, c := range allCreds {
				credMap[c.ID] = c
			}
		}
	}
	out := make([]ImageRegistry, 0, len(rows))
	for _, r := range rows {
		item := ImageRegistry{
			ID:                       r.ID,
			Name:                     r.Name,
			Prefix:                   r.Prefix,
			IsDefault:                r.IsDefault,
			Scheme:                   r.Scheme,
			InsecureSkipVerify:       r.InsecureSkipVerify,
			CACertPEM:                r.CACertPEM,
			MirrorEndpoint:           r.MirrorEndpoint,
			MirrorScheme:             r.MirrorScheme,
			MirrorInsecureSkipVerify: r.MirrorInsecureSkipVerify,
			MirrorCACertPEM:          r.MirrorCACertPEM,
			CreatedAt:                r.CreatedAt,
			UpdatedAt:                r.UpdatedAt,
		}
		if r.CredentialID != nil && *r.CredentialID != "" {
			item.CredentialID = *r.CredentialID
			if c, ok := credMap[item.CredentialID]; ok {
				item.CredentialName = c.Name
				item.CredentialUsername = c.Username
			}
		}
		if r.MirrorCredentialID != nil && *r.MirrorCredentialID != "" {
			item.MirrorCredentialID = *r.MirrorCredentialID
			if c, ok := credMap[item.MirrorCredentialID]; ok {
				item.MirrorCredentialName = c.Name
				item.MirrorCredentialUsername = c.Username
			}
		}
		out = append(out, item)
	}
	return out, nil
}

// ResolveForImage matches the image against all configured registries by longest
// path-boundary prefix and resolves ephemeral credentials in memory.
func (s *Service) ResolveForImage(ctx context.Context, image string) (ResolvedImageConfig, error) {
	ref, err := ParseImageReference(image)
	if err != nil {
		return ResolvedImageConfig{}, err
	}
	if err := s.EnsureDefault(ctx); err != nil {
		return ResolvedImageConfig{}, err
	}
	var rows []models.ImageRegistry
	if err := orm.New(s.db).From("image_registries").All(ctx, &rows); err != nil {
		return ResolvedImageConfig{}, err
	}
	matched := MatchPrefix(ref.CanonicalPath, rows)
	if matched == nil {
		return ResolvedImageConfig{
			Ref: ref,
			Primary: EndpointAuthConfig{
				Host:          ref.APIHost,
				Scheme:        SchemeHTTPS,
				ServerAddress: serverAddressFor(ref.Registry),
			},
		}, nil
	}

	directCfg := EndpointAuthConfig{
		Host:               ref.APIHost,
		Scheme:             matched.Scheme,
		InsecureSkipVerify: matched.InsecureSkipVerify,
		CACertPEM:          matched.CACertPEM,
		ServerAddress:      serverAddressFor(ref.Registry),
	}
	if matched.CredentialID != nil && *matched.CredentialID != "" && s.credentials != nil {
		resolved, err := s.credentials.Resolve(ctx, *matched.CredentialID)
		if err != nil {
			return ResolvedImageConfig{}, err
		}
		directCfg.Username = resolved.Username
		directCfg.Password = resolved.Password
	}

	// Default docker.io mirror acceleration: NEVER send official docker.io
	// credentials to a third-party mirror endpoint. Instead use optional
	// mirrorCredentialId and set directCfg as fallback.
	if matched.IsDefault && strings.TrimSpace(matched.MirrorEndpoint) != "" {
		mirrorHost := strings.TrimSpace(matched.MirrorEndpoint)
		mirrorCfg := EndpointAuthConfig{
			Host:               mirrorHost,
			Scheme:             matched.MirrorScheme,
			InsecureSkipVerify: matched.MirrorInsecureSkipVerify,
			CACertPEM:          matched.MirrorCACertPEM,
			ServerAddress:      mirrorHost,
		}
		if matched.MirrorCredentialID != nil && *matched.MirrorCredentialID != "" && s.credentials != nil {
			resolved, err := s.credentials.Resolve(ctx, *matched.MirrorCredentialID)
			if err != nil {
				return ResolvedImageConfig{}, err
			}
			mirrorCfg.Username = resolved.Username
			mirrorCfg.Password = resolved.Password
		}
		fallback := directCfg
		return ResolvedImageConfig{
			Ref:           ref,
			Primary:       mirrorCfg,
			PullReference: rewriteMirrorReference(mirrorHost, ref),
			Fallback:      &fallback,
		}, nil
	}

	return ResolvedImageConfig{
		Ref:     ref,
		Primary: directCfg,
	}, nil
}

// ResolvePullOptions builds ephemeral per-RPC pull options for Agent.
// Returns nil when no custom mirror, credentials, HTTP, or custom TLS are needed.
func (s *Service) ResolvePullOptions(ctx context.Context, image string) (*agentcontract.ImagePullOptions, error) {
	resolved, err := s.ResolveForImage(ctx, image)
	if err != nil {
		return nil, err
	}
	p := resolved.Primary
	hasCustom := resolved.PullReference != "" ||
		strings.EqualFold(p.Scheme, SchemeHTTP) ||
		p.InsecureSkipVerify ||
		strings.TrimSpace(p.CACertPEM) != "" ||
		p.Username != "" ||
		p.Password != ""
	if !hasCustom {
		return nil, nil
	}
	opts := &agentcontract.ImagePullOptions{
		PullReference:      resolved.PullReference,
		Scheme:             p.Scheme,
		InsecureSkipVerify: p.InsecureSkipVerify,
		CACertPEM:          p.CACertPEM,
		AuthUsername:       p.Username,
		AuthPassword:       p.Password,
		AuthServerAddress:  p.ServerAddress,
	}
	if resolved.Fallback != nil {
		f := resolved.Fallback
		opts.FallbackDirect = true
		opts.FallbackScheme = f.Scheme
		opts.FallbackInsecureSkipVerify = f.InsecureSkipVerify
		opts.FallbackCACertPEM = f.CACertPEM
		opts.FallbackAuthUsername = f.Username
		opts.FallbackAuthPassword = f.Password
		opts.FallbackAuthServerAddress = f.ServerAddress
	}
	return opts, nil
}

func serverAddressFor(canonicalHost string) string {
	if canonicalHost == DefaultRegistryPrefix {
		return DockerHubAuthServer
	}
	return canonicalHost
}

// TestConnection tests reachability and authentication against /v2/ for the
// configured registry (and its mirror endpoint if configured).
func (s *Service) TestConnection(ctx context.Context, registryID string) (TestResult, error) {
	if err := s.EnsureDefault(ctx); err != nil {
		return TestResult{}, err
	}
	var row models.ImageRegistry
	err := orm.New(s.db).From("image_registries").Where("id=?", registryID).First(ctx, &row)
	if errors.Is(err, sql.ErrNoRows) {
		return TestResult{}, panelerr.NotFound("image_registry")
	}
	if err != nil {
		return TestResult{}, err
	}

	host := row.Prefix
	if slash := strings.IndexByte(host, '/'); slash >= 0 {
		host = host[:slash]
	}
	primaryCfg := EndpointAuthConfig{
		Host:               apiHostForRegistry(host),
		Scheme:             row.Scheme,
		InsecureSkipVerify: row.InsecureSkipVerify,
		CACertPEM:          row.CACertPEM,
	}
	if row.CredentialID != nil && *row.CredentialID != "" && s.credentials != nil {
		resolved, err := s.credentials.Resolve(ctx, *row.CredentialID)
		if err != nil {
			return TestResult{}, err
		}
		primaryCfg.Username = resolved.Username
		primaryCfg.Password = resolved.Password
	}

	primaryRes := pingRegistryV2(ctx, primaryCfg)
	result := TestResult{OK: primaryRes.OK, Primary: primaryRes}

	if row.IsDefault && strings.TrimSpace(row.MirrorEndpoint) != "" {
		mirrorCfg := EndpointAuthConfig{
			Host:               strings.TrimSpace(row.MirrorEndpoint),
			Scheme:             row.MirrorScheme,
			InsecureSkipVerify: row.MirrorInsecureSkipVerify,
			CACertPEM:          row.MirrorCACertPEM,
		}
		if row.MirrorCredentialID != nil && *row.MirrorCredentialID != "" && s.credentials != nil {
			resolved, err := s.credentials.Resolve(ctx, *row.MirrorCredentialID)
			if err != nil {
				return TestResult{}, err
			}
			mirrorCfg.Username = resolved.Username
			mirrorCfg.Password = resolved.Password
		}
		mirrorRes := pingRegistryV2(ctx, mirrorCfg)
		result.Mirror = &mirrorRes
		result.OK = primaryRes.OK && mirrorRes.OK
	}
	return result, nil
}

func pingRegistryV2(ctx context.Context, cfg EndpointAuthConfig) EndpointTestResult {
	scheme := cfg.Scheme
	if scheme == "" {
		scheme = SchemeHTTPS
	}
	out := EndpointTestResult{
		Endpoint:      cfg.Host,
		Scheme:        scheme,
		Authenticated: cfg.Username != "" || cfg.Password != "",
	}
	client, err := BuildHTTPClient(cfg, 12*time.Second)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	defer client.CloseIdleConnections()

	targetURL := fmt.Sprintf("%s://%s/v2/", scheme, cfg.Host)
	start := time.Now()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
	if err != nil {
		out.Error = err.Error()
		return out
	}
	resp, err := client.Do(req)
	if err != nil {
		out.LatencyMS = time.Since(start).Milliseconds()
		out.Error = err.Error()
		return out
	}
	_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
	resp.Body.Close()

	if resp.StatusCode == http.StatusUnauthorized {
		challenge := resp.Header.Get("WWW-Authenticate")
		lower := strings.ToLower(strings.TrimSpace(challenge))
		var retryReq *http.Request
		switch {
		case strings.HasPrefix(lower, "bearer "):
			token, tErr := FetchBearerToken(ctx, client, challenge, cfg.Username, cfg.Password)
			if tErr != nil {
				out.LatencyMS = time.Since(start).Milliseconds()
				out.Error = tErr.Error()
				return out
			}
			retryReq, err = http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
			if err == nil {
				retryReq.Header.Set("Authorization", "Bearer "+token)
			}
		case strings.HasPrefix(lower, "basic") && (cfg.Username != "" || cfg.Password != ""):
			retryReq, err = http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
			if err == nil {
				retryReq.SetBasicAuth(cfg.Username, cfg.Password)
			}
		default:
			out.LatencyMS = time.Since(start).Milliseconds()
			out.Error = "registry requires authentication"
			return out
		}
		if err != nil {
			out.LatencyMS = time.Since(start).Milliseconds()
			out.Error = err.Error()
			return out
		}
		resp, err = client.Do(retryReq)
		if err != nil {
			out.LatencyMS = time.Since(start).Milliseconds()
			out.Error = err.Error()
			return out
		}
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		resp.Body.Close()
	}

	out.LatencyMS = time.Since(start).Milliseconds()
	if resp.StatusCode >= 200 && resp.StatusCode < 300 {
		out.OK = true
		return out
	}
	out.Error = fmt.Sprintf("registry returned %s", resp.Status)
	return out
}

// BuildHTTPClient creates an ephemeral http.Client with custom TLS config when needed.
func BuildHTTPClient(cfg EndpointAuthConfig, timeout time.Duration) (*http.Client, error) {
	if timeout <= 0 {
		timeout = 12 * time.Second
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: cfg.InsecureSkipVerify,
	}
	if pemText := strings.TrimSpace(cfg.CACertPEM); pemText != "" {
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM([]byte(pemText)) {
			return nil, panelerr.Validation("image_registry_ca_invalid", "Invalid CA certificate PEM")
		}
		tlsCfg.RootCAs = pool
	}
	transport.TLSClientConfig = tlsCfg
	return &http.Client{Transport: transport, Timeout: timeout}, nil
}

// FetchBearerToken exchanges a Registry v2 Bearer WWW-Authenticate challenge
// for an ephemeral token (optionally using Basic auth when credentials are provided).
func FetchBearerToken(ctx context.Context, client *http.Client, challenge, username, password string) (string, error) {
	realm, params, err := parseBearerChallenge(challenge)
	if err != nil {
		return "", err
	}
	u, err := url.Parse(realm)
	if err != nil {
		return "", err
	}
	q := u.Query()
	for k, v := range params {
		if k == "realm" || v == "" {
			continue
		}
		q.Set(k, v)
	}
	u.RawQuery = q.Encode()
	req, err := http.NewRequestWithContext(ctx, http.MethodGet, u.String(), nil)
	if err != nil {
		return "", err
	}
	if username != "" || password != "" {
		req.SetBasicAuth(username, password)
	}
	resp, err := client.Do(req)
	if err != nil {
		return "", err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return "", fmt.Errorf("token endpoint returned %s", resp.Status)
	}
	var payload struct {
		Token       string `json:"token"`
		AccessToken string `json:"access_token"`
	}
	if err := json.NewDecoder(io.LimitReader(resp.Body, 1<<20)).Decode(&payload); err != nil {
		return "", err
	}
	token := strings.TrimSpace(payload.Token)
	if token == "" {
		token = strings.TrimSpace(payload.AccessToken)
	}
	if token == "" {
		return "", errors.New("token endpoint returned empty token")
	}
	return token, nil
}

func parseBearerChallenge(challenge string) (string, map[string]string, error) {
	trimmed := strings.TrimSpace(challenge)
	if len(trimmed) < len("bearer ") || !strings.EqualFold(trimmed[:len("bearer ")], "bearer ") {
		return "", nil, fmt.Errorf("unsupported registry authentication challenge: %s", challenge)
	}
	rest := strings.TrimSpace(trimmed[len("bearer "):])
	params := map[string]string{}
	for len(rest) > 0 {
		eq := strings.IndexByte(rest, '=')
		if eq <= 0 {
			break
		}
		key := strings.ToLower(strings.TrimSpace(rest[:eq]))
		rest = strings.TrimSpace(rest[eq+1:])
		var val string
		if strings.HasPrefix(rest, "\"") {
			rest = rest[1:]
			end := strings.IndexByte(rest, '"')
			if end < 0 {
				val = rest
				rest = ""
			} else {
				val = rest[:end]
				rest = strings.TrimLeft(rest[end+1:], " ,")
			}
		} else {
			comma := strings.IndexByte(rest, ',')
			if comma < 0 {
				val = strings.TrimSpace(rest)
				rest = ""
			} else {
				val = strings.TrimSpace(rest[:comma])
				rest = strings.TrimLeft(rest[comma+1:], " ,")
			}
		}
		params[key] = val
	}
	realm := strings.TrimSpace(params["realm"])
	if realm == "" {
		return "", nil, errors.New("registry authentication challenge missing realm")
	}
	return realm, params, nil
}

func isUniqueConstraintError(err error) bool {
	if err == nil {
		return false
	}
	msg := strings.ToLower(err.Error())
	return strings.Contains(msg, "unique") || strings.Contains(msg, "constraint failed")
}
