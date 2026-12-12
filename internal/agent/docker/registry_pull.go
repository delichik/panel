package docker

import (
	"archive/tar"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"runtime"
	"strings"
	"time"

	agentcontract "panel/internal/agent/contract"
)

const registryManifestAccept = "application/vnd.docker.distribution.manifest.v2+json, " +
	"application/vnd.docker.distribution.manifest.list.v2+json, " +
	"application/vnd.oci.image.manifest.v1+json, " +
	"application/vnd.oci.image.index.v1+json"

type pullTargetSpec struct {
	Scheme             string
	InsecureSkipVerify bool
	CACertPEM          string
	Username           string
	Password           string
	ServerAddress      string
}

func (t pullTargetSpec) needsStatelessV2Pull() bool {
	return strings.EqualFold(strings.TrimSpace(t.Scheme), "http") ||
		t.InsecureSkipVerify ||
		strings.TrimSpace(t.CACertPEM) != ""
}

func (c *dockerAPIClient) pullImageWithOptions(ctx context.Context, originalImage string, opts *agentcontract.ImagePullOptions) error {
	originalImage = strings.TrimSpace(originalImage)
	if opts == nil {
		return c.pullImageWithAuth(ctx, originalImage, "", "", "")
	}
	targetRef := strings.TrimSpace(opts.PullReference)
	if targetRef == "" {
		targetRef = originalImage
	}
	primary := pullTargetSpec{
		Scheme:             opts.Scheme,
		InsecureSkipVerify: opts.InsecureSkipVerify,
		CACertPEM:          opts.CACertPEM,
		Username:           opts.AuthUsername,
		Password:           opts.AuthPassword,
		ServerAddress:      opts.AuthServerAddress,
	}
	primaryErr := c.pullTarget(ctx, originalImage, targetRef, primary)
	if primaryErr == nil {
		return nil
	}
	if opts.FallbackDirect && targetRef != originalImage {
		c.emitPullProgress(ctx, "", "mirror pull failed, falling back to direct registry", "")
		fallback := pullTargetSpec{
			Scheme:             opts.FallbackScheme,
			InsecureSkipVerify: opts.FallbackInsecureSkipVerify,
			CACertPEM:          opts.FallbackCACertPEM,
			Username:           opts.FallbackAuthUsername,
			Password:           opts.FallbackAuthPassword,
			ServerAddress:      opts.FallbackAuthServerAddress,
		}
		if fallbackErr := c.pullTarget(ctx, originalImage, originalImage, fallback); fallbackErr == nil {
			return nil
		} else {
			return fmt.Errorf("mirror pull failed (%v); direct fallback failed: %w", primaryErr, fallbackErr)
		}
	}
	return primaryErr
}

func (c *dockerAPIClient) pullTarget(ctx context.Context, originalImage, targetRef string, target pullTargetSpec) error {
	if target.needsStatelessV2Pull() {
		return c.pullViaRegistryV2AndLoad(ctx, originalImage, targetRef, target)
	}
	if err := c.pullImageWithAuth(ctx, targetRef, target.Username, target.Password, target.ServerAddress); err != nil {
		return err
	}
	if targetRef != originalImage {
		repo, tag := dockerPullImageParts(originalImage)
		if repo != "" && tag != "" && !strings.Contains(originalImage, "@") {
			if err := c.tagImage(ctx, targetRef, repo, tag); err != nil {
				return fmt.Errorf("retag mirror image %s -> %s: %w", targetRef, originalImage, err)
			}
			_ = c.untagImage(ctx, targetRef)
		}
	}
	return nil
}

func (c *dockerAPIClient) pullImageWithAuth(ctx context.Context, image, username, password, serverAddress string) error {
	query := dockerPullImageQuery(image)
	req, err := c.newRequest(ctx, http.MethodPost, "/images/create?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	if username != "" || password != "" {
		payload := map[string]string{
			"username": username,
			"password": password,
		}
		if strings.TrimSpace(serverAddress) != "" {
			payload["serveraddress"] = strings.TrimSpace(serverAddress)
		}
		raw, err := json.Marshal(payload)
		if err != nil {
			return err
		}
		req.Header.Set("X-Registry-Auth", base64.StdEncoding.EncodeToString(raw))
	}
	res, err := c.pullClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "pull image")
	}
	decoder := json.NewDecoder(res.Body)
	chunkN := 0
	lastKey := ""
	for {
		var progress struct {
			Status   string `json:"status"`
			ID       string `json:"id"`
			Progress string `json:"progress"`
			Error    string `json:"error"`
		}
		if err := decoder.Decode(&progress); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		text := strings.TrimSpace(strings.Join([]string{progress.ID, progress.Status, progress.Progress, progress.Error}, " "))
		if sink := agentcontract.ExecutionEventSinkFromContext(ctx); sink != nil && text != "" {
			key := progress.ID + "|" + progress.Status
			chunkN++
			if progress.Error != "" || key != lastKey || chunkN%20 == 1 {
				lastKey = key
				stepID, _ := ctx.Value(executionStepKey{}).(string)
				if err := sink.Append(ctx, agentcontract.ExecutionEvent{EventType: "output.chunk", StepID: stepID, Stream: "system", Text: text}); err != nil {
					return &agentcontract.EventPersistenceError{Stage: "output", Err: err}
				}
			}
		}
		if progress.Error != "" {
			return errors.New(progress.Error)
		}
	}
}

func (c *dockerAPIClient) tagImage(ctx context.Context, sourceRef, repo, tag string) error {
	query := url.Values{}
	query.Set("repo", repo)
	if tag != "" {
		query.Set("tag", tag)
	}
	req, err := c.newRequest(ctx, http.MethodPost, "/images/"+url.PathEscape(sourceRef)+"/tag?"+query.Encode(), nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "tag image")
	}
	_, _ = io.Copy(io.Discard, res.Body)
	return nil
}

func (c *dockerAPIClient) untagImage(ctx context.Context, ref string) error {
	req, err := c.newRequest(ctx, http.MethodDelete, "/images/"+url.PathEscape(ref)+"?noprune=true", nil)
	if err != nil {
		return err
	}
	res, err := c.client.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	_, _ = io.Copy(io.Discard, res.Body)
	return nil
}

func (c *dockerAPIClient) emitPullProgress(ctx context.Context, id, status, progress string) {
	sink := agentcontract.ExecutionEventSinkFromContext(ctx)
	if sink == nil {
		return
	}
	text := strings.TrimSpace(strings.Join([]string{id, status, progress}, " "))
	if text == "" {
		return
	}
	stepID, _ := ctx.Value(executionStepKey{}).(string)
	_ = sink.Append(ctx, agentcontract.ExecutionEvent{EventType: "output.chunk", StepID: stepID, Stream: "system", Text: text})
}

type parsedPullRef struct {
	Host       string
	Repository string
	Reference  string
}

func parsePullReference(raw string) (parsedPullRef, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" {
		return parsedPullRef{}, errors.New("image reference is required")
	}
	var reference string
	namePart := trimmed
	if at := strings.IndexByte(trimmed, '@'); at >= 0 {
		reference = strings.TrimSpace(trimmed[at+1:])
		namePart = trimmed[:at]
		// Strip optional tag before @digest (e.g. repo:tag@sha256:...)
		if lastColon := strings.LastIndex(namePart, ":"); lastColon > strings.LastIndex(namePart, "/") {
			namePart = namePart[:lastColon]
		}
	} else if lastColon := strings.LastIndex(namePart, ":"); lastColon > strings.LastIndex(namePart, "/") {
		reference = strings.TrimSpace(namePart[lastColon+1:])
		namePart = namePart[:lastColon]
	} else {
		reference = "latest"
	}
	if namePart == "" || reference == "" {
		return parsedPullRef{}, fmt.Errorf("invalid image reference %q", raw)
	}
	host := "registry-1.docker.io"
	repo := namePart
	if slash := strings.IndexByte(namePart, '/'); slash >= 0 {
		first := namePart[:slash]
		rest := namePart[slash+1:]
		if strings.ContainsAny(first, ".:") || strings.EqualFold(first, "localhost") {
			host = strings.ToLower(first)
			repo = rest
		}
	}
	switch host {
	case "docker.io", "index.docker.io", "registry.hub.docker.io", "registry-1.docker.io":
		host = "registry-1.docker.io"
		if !strings.Contains(repo, "/") {
			repo = "library/" + repo
		}
	}
	return parsedPullRef{Host: host, Repository: repo, Reference: reference}, nil
}

func dockerRepoTagForLoad(originalImage string) string {
	trimmed := strings.TrimSpace(originalImage)
	if trimmed == "" {
		return ""
	}
	if at := strings.IndexByte(trimmed, '@'); at >= 0 {
		beforeAt := trimmed[:at]
		if lastColon := strings.LastIndex(beforeAt, ":"); lastColon > strings.LastIndex(beforeAt, "/") {
			return beforeAt
		}
		return ""
	}
	fromImage, tag := dockerPullImageParts(trimmed)
	if fromImage == "" || tag == "" {
		return ""
	}
	return fromImage + ":" + tag
}

func buildStatelessRegistryHTTPClient(target pullTargetSpec) (*http.Client, error) {
	tlsCfg := &tls.Config{
		MinVersion:         tls.VersionTLS12,
		InsecureSkipVerify: target.InsecureSkipVerify,
	}
	if pemText := strings.TrimSpace(target.CACertPEM); pemText != "" {
		pool, err := x509.SystemCertPool()
		if err != nil || pool == nil {
			pool = x509.NewCertPool()
		}
		if !pool.AppendCertsFromPEM([]byte(pemText)) {
			return nil, errors.New("invalid registry CA certificate PEM")
		}
		tlsCfg.RootCAs = pool
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.TLSClientConfig = tlsCfg
	return &http.Client{
		Transport: transport,
		Timeout:   10 * time.Minute,
	}, nil
}

type ociManifestDescriptor struct {
	MediaType string `json:"mediaType"`
	Digest    string `json:"digest"`
	Size      int64  `json:"size"`
	Platform  *struct {
		OS           string `json:"os"`
		Architecture string `json:"architecture"`
		Variant      string `json:"variant"`
	} `json:"platform,omitempty"`
}

type ociManifestOrIndex struct {
	MediaType string                  `json:"mediaType"`
	Manifests []ociManifestDescriptor `json:"manifests"`
	Config    *ociManifestDescriptor  `json:"config"`
	Layers    []ociManifestDescriptor `json:"layers"`
}

// pullViaRegistryV2AndLoad pulls an image directly from a Registry v2 endpoint
// using an ephemeral in-memory HTTP/TLS client (supporting HTTP, custom CA PEM,
// and InsecureSkipVerify) and streams a Docker-save tar to Docker Engine's
// /images/load API. Nothing is written to /etc/docker/ and no credentials or CA
// certificates are persisted on the agent.
func (c *dockerAPIClient) pullViaRegistryV2AndLoad(ctx context.Context, originalImage, targetRef string, target pullTargetSpec) error {
	parsed, err := parsePullReference(targetRef)
	if err != nil {
		return err
	}
	httpClient, err := buildStatelessRegistryHTTPClient(target)
	if err != nil {
		return err
	}
	defer httpClient.CloseIdleConnections()

	scheme := "https"
	if strings.EqualFold(strings.TrimSpace(target.Scheme), "http") {
		scheme = "http"
	}
	baseURL := fmt.Sprintf("%s://%s", scheme, parsed.Host)
	regClient := &statelessRegistryClient{
		client:   httpClient,
		username: target.Username,
		password: target.Password,
	}

	c.emitPullProgress(ctx, "", "fetching manifest from "+parsed.Host, "")
	manifestURL := fmt.Sprintf("%s/v2/%s/manifests/%s", baseURL, parsed.Repository, url.PathEscape(parsed.Reference))
	manifestBody, err := regClient.getBytes(ctx, manifestURL, registryManifestAccept)
	if err != nil {
		return fmt.Errorf("fetch manifest %s: %w", targetRef, err)
	}
	var doc ociManifestOrIndex
	if err := json.Unmarshal(manifestBody, &doc); err != nil {
		return fmt.Errorf("parse manifest %s: %w", targetRef, err)
	}
	if len(doc.Manifests) > 0 && doc.Config == nil {
		chosen := pickPlatformManifest(doc.Manifests, "linux", runtime.GOARCH)
		if chosen == nil {
			return fmt.Errorf("no manifest matching linux/%s for %s", runtime.GOARCH, targetRef)
		}
		subURL := fmt.Sprintf("%s/v2/%s/manifests/%s", baseURL, parsed.Repository, url.PathEscape(chosen.Digest))
		subBody, err := regClient.getBytes(ctx, subURL, registryManifestAccept)
		if err != nil {
			return fmt.Errorf("fetch platform manifest %s: %w", chosen.Digest, err)
		}
		doc = ociManifestOrIndex{}
		if err := json.Unmarshal(subBody, &doc); err != nil {
			return fmt.Errorf("parse platform manifest %s: %w", chosen.Digest, err)
		}
	}
	if doc.Config == nil || doc.Config.Digest == "" {
		return fmt.Errorf("manifest for %s does not contain an image config", targetRef)
	}

	// Stage the Docker-load archive in a temporary file removed unconditionally
	// on return; only image blobs live in it, never credentials or CA certs.
	tmpFile, err := os.CreateTemp("", "panel-image-load-*.tar")
	if err != nil {
		return fmt.Errorf("create image staging archive: %w", err)
	}
	tmpPath := tmpFile.Name()
	defer func() {
		_ = tmpFile.Close()
		_ = os.Remove(tmpPath)
	}()

	tw := tar.NewWriter(tmpFile)

	// 1. Download and write config JSON blob.
	configURL := fmt.Sprintf("%s/v2/%s/blobs/%s", baseURL, parsed.Repository, url.PathEscape(doc.Config.Digest))
	configBytes, err := regClient.getBytes(ctx, configURL, "")
	if err != nil {
		return fmt.Errorf("download image config %s: %w", doc.Config.Digest, err)
	}
	configFilename := digestHex(doc.Config.Digest) + ".json"
	if err := tw.WriteHeader(&tar.Header{
		Name: configFilename,
		Mode: 0o644,
		Size: int64(len(configBytes)),
	}); err != nil {
		return err
	}
	if _, err := tw.Write(configBytes); err != nil {
		return err
	}

	// 2. Download and write each layer blob.
	layerPaths := make([]string, 0, len(doc.Layers))
	for i, layer := range doc.Layers {
		shortID := digestHex(layer.Digest)
		if len(shortID) > 12 {
			shortID = shortID[:12]
		}
		c.emitPullProgress(ctx, shortID, "Downloading layer", fmt.Sprintf("%d/%d", i+1, len(doc.Layers)))
		layerURL := fmt.Sprintf("%s/v2/%s/blobs/%s", baseURL, parsed.Repository, url.PathEscape(layer.Digest))
		layerName := fmt.Sprintf("blobs/%d_%s.tar", i, digestHex(layer.Digest))
		if err := regClient.streamBlobToTar(ctx, layerURL, tw, layerName); err != nil {
			return fmt.Errorf("download layer %s: %w", layer.Digest, err)
		}
		layerPaths = append(layerPaths, layerName)
	}

	// 3. Write Docker manifest.json with the original RepoTag so Docker Engine
	// registers the exact image name expected by the container spec.
	entry := struct {
		Config   string   `json:"Config"`
		RepoTags []string `json:"RepoTags,omitempty"`
		Layers   []string `json:"Layers"`
	}{
		Config: configFilename,
		Layers: layerPaths,
	}
	if repoTag := dockerRepoTagForLoad(originalImage); repoTag != "" {
		entry.RepoTags = []string{repoTag}
	}
	manifestJSON, err := json.Marshal([]any{entry})
	if err != nil {
		return err
	}
	if err := tw.WriteHeader(&tar.Header{
		Name: "manifest.json",
		Mode: 0o644,
		Size: int64(len(manifestJSON)),
	}); err != nil {
		return err
	}
	if _, err := tw.Write(manifestJSON); err != nil {
		return err
	}
	if err := tw.Close(); err != nil {
		return err
	}
	if _, err := tmpFile.Seek(0, io.SeekStart); err != nil {
		return err
	}

	c.emitPullProgress(ctx, "", "Loading image into Docker", "")
	return c.loadImageTar(ctx, tmpFile)
}

func (c *dockerAPIClient) loadImageTar(ctx context.Context, r io.Reader) error {
	req, err := c.newRequest(ctx, http.MethodPost, "/images/load?quiet=0", r)
	if err != nil {
		return err
	}
	req.Header.Set("Content-Type", "application/x-tar")
	res, err := c.pullClient.Do(req)
	if err != nil {
		return err
	}
	defer res.Body.Close()
	if res.StatusCode < 200 || res.StatusCode >= 300 {
		return dockerError(res, "load image")
	}
	decoder := json.NewDecoder(res.Body)
	for {
		var msg struct {
			Stream      string `json:"stream"`
			Error       string `json:"error"`
			ErrorDetail struct {
				Message string `json:"message"`
			} `json:"errorDetail"`
		}
		if err := decoder.Decode(&msg); err != nil {
			if errors.Is(err, io.EOF) {
				return nil
			}
			return err
		}
		if msg.Error != "" {
			return errors.New(msg.Error)
		}
		if msg.ErrorDetail.Message != "" {
			return errors.New(msg.ErrorDetail.Message)
		}
	}
}

func pickPlatformManifest(manifests []ociManifestDescriptor, targetOS, targetArch string) *ociManifestDescriptor {
	var fallback *ociManifestDescriptor
	for i := range manifests {
		m := &manifests[i]
		if m.Platform == nil {
			continue
		}
		if m.Platform.OS == targetOS && m.Platform.Architecture == targetArch {
			if targetArch == "arm64" && (m.Platform.Variant == "v8" || m.Platform.Variant == "") {
				return m
			}
			if targetArch != "arm64" {
				return m
			}
			if fallback == nil {
				fallback = m
			}
		}
	}
	return fallback
}

func digestHex(digest string) string {
	if _, hexPart, ok := strings.Cut(digest, ":"); ok && hexPart != "" {
		return hexPart
	}
	return digest
}

type statelessRegistryClient struct {
	client   *http.Client
	username string
	password string
	token    string
	useBasic bool
}

func (s *statelessRegistryClient) doAuthRequest(ctx context.Context, targetURL, accept string) (*http.Response, error) {
	doOnce := func() (*http.Response, error) {
		req, err := http.NewRequestWithContext(ctx, http.MethodGet, targetURL, nil)
		if err != nil {
			return nil, err
		}
		if accept != "" {
			req.Header.Set("Accept", accept)
		}
		if s.token != "" {
			req.Header.Set("Authorization", "Bearer "+s.token)
		} else if s.useBasic && (s.username != "" || s.password != "") {
			req.SetBasicAuth(s.username, s.password)
		}
		return s.client.Do(req)
	}
	resp, err := doOnce()
	if err != nil {
		return nil, err
	}
	if resp.StatusCode != http.StatusUnauthorized {
		return resp, nil
	}
	challenge := resp.Header.Get("WWW-Authenticate")
	_, _ = io.Copy(io.Discard, resp.Body)
	resp.Body.Close()

	lower := strings.ToLower(strings.TrimSpace(challenge))
	switch {
	case strings.HasPrefix(lower, "bearer "):
		token, err := s.fetchBearerToken(ctx, challenge)
		if err != nil {
			return nil, err
		}
		s.token = token
		s.useBasic = false
		return doOnce()
	case strings.HasPrefix(lower, "basic") && (s.username != "" || s.password != "") && !s.useBasic:
		s.useBasic = true
		s.token = ""
		return doOnce()
	default:
		return nil, fmt.Errorf("registry authentication required (%s)", challenge)
	}
}

func (s *statelessRegistryClient) fetchBearerToken(ctx context.Context, challenge string) (string, error) {
	realm, params, err := parseWWWAuthenticateBearer(challenge)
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
	if s.username != "" || s.password != "" {
		req.SetBasicAuth(s.username, s.password)
	}
	resp, err := s.client.Do(req)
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

func parseWWWAuthenticateBearer(challenge string) (string, map[string]string, error) {
	trimmed := strings.TrimSpace(challenge)
	if len(trimmed) < len("bearer ") || !strings.EqualFold(trimmed[:len("bearer ")], "bearer ") {
		return "", nil, fmt.Errorf("unsupported auth challenge: %s", challenge)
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
		return "", nil, errors.New("bearer challenge missing realm")
	}
	return realm, params, nil
}

func (s *statelessRegistryClient) getBytes(ctx context.Context, targetURL, accept string) ([]byte, error) {
	resp, err := s.doAuthRequest(ctx, targetURL, accept)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return nil, fmt.Errorf("registry returned %s", resp.Status)
	}
	return io.ReadAll(io.LimitReader(resp.Body, 32<<20))
}

func (s *statelessRegistryClient) streamBlobToTar(ctx context.Context, targetURL string, tw *tar.Writer, name string) error {
	resp, err := s.doAuthRequest(ctx, targetURL, "")
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("registry returned %s", resp.Status)
	}
	if resp.ContentLength >= 0 {
		if err := tw.WriteHeader(&tar.Header{
			Name: name,
			Mode: 0o644,
			Size: resp.ContentLength,
		}); err != nil {
			return err
		}
		_, err = io.Copy(tw, resp.Body)
		return err
	}
	// Unknown Content-Length: stage blob to a temp file so we know exact size for tar header.
	blobTmp, err := os.CreateTemp("", "panel-blob-*.tmp")
	if err != nil {
		return err
	}
	blobPath := blobTmp.Name()
	defer func() {
		_ = blobTmp.Close()
		_ = os.Remove(blobPath)
	}()
	n, err := io.Copy(blobTmp, resp.Body)
	if err != nil {
		return err
	}
	if _, err := blobTmp.Seek(0, io.SeekStart); err != nil {
		return err
	}
	if err := tw.WriteHeader(&tar.Header{
		Name: name,
		Mode: 0o644,
		Size: n,
	}); err != nil {
		return err
	}
	_, err = io.Copy(tw, blobTmp)
	return err
}
