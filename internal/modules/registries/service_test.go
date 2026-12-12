package registries

import (
	"context"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"panel/internal/modules/servers/credential"
	"panel/internal/platform/config"
	storage "panel/internal/platform/database"
	secretstore "panel/internal/platform/secrets"
)

func newTestRegistriesService(t *testing.T) (*Service, *credential.Service, *storage.Store) {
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
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = store.Close() })
	sec, err := secretstore.Open(cfg, store.AppDB())
	if err != nil {
		t.Fatal(err)
	}
	credSvc := credential.NewService(store.AppDB(), sec)
	return NewService(store.AppDB(), credSvc), credSvc, store
}

func TestRegistryPrefixMatchingAndMirrorIsolation(t *testing.T) {
	svc, credSvc, _ := newTestRegistriesService(t)
	ctx := context.Background()

	hubCred, err := credSvc.Create(ctx, credential.CreateRequest{
		Name: "hub-auth", Type: credential.TypePassword, Username: "hubuser", Password: "hubpassword",
		Usages: []string{credential.UsageImageRegistry},
	})
	if err != nil {
		t.Fatal(err)
	}
	orgCred, err := credSvc.Create(ctx, credential.CreateRequest{
		Name: "org-auth", Type: credential.TypePassword, Username: "orguser", Password: "orgpassword",
		Usages: []string{credential.UsageImageRegistry},
	})
	if err != nil {
		t.Fatal(err)
	}
	sshOnlyCred, err := credSvc.Create(ctx, credential.CreateRequest{
		Name: "ssh-only", Type: credential.TypePassword, Username: "root", Password: "sshpassword",
		Usages: []string{credential.UsageSSH},
	})
	if err != nil {
		t.Fatal(err)
	}

	// Reject SSH-only credential for registry.
	if _, err := svc.Create(ctx, SaveRequest{
		Name: "bad", Prefix: "ghcr.io", CredentialID: sshOnlyCred.ID,
	}); err == nil {
		t.Fatal("expected SSH-only credential to be rejected for image registry")
	}

	// Configure default Docker Hub with mirror AND official auth.
	if _, err := svc.Update(ctx, DefaultRegistryID, SaveRequest{
		Name:           "Docker Hub",
		Prefix:         "docker.io",
		Scheme:         "https",
		CredentialID:   hubCred.ID,
		MirrorEndpoint: "mirror.example.com",
		MirrorScheme:   "https",
	}); err != nil {
		t.Fatal(err)
	}

	// Add more specific prefix docker.io/myorg with its own auth (no mirror leak).
	if _, err := svc.Create(ctx, SaveRequest{
		Name:         "MyOrg Hub",
		Prefix:       "docker.io/myorg",
		Scheme:       "https",
		CredentialID: orgCred.ID,
	}); err != nil {
		t.Fatal(err)
	}

	// Add anonymous private HTTP registry (no credential!).
	if _, err := svc.Create(ctx, SaveRequest{
		Name:   "Local Registry",
		Prefix: "registry.local:5000",
		Scheme: "http",
	}); err != nil {
		t.Fatal(err)
	}

	// 1. Bare official image nginx:1.27 matches default docker.io -> uses mirror WITHOUT hub credentials,
	//    and sets direct fallback WITH hub credentials.
	opts, err := svc.ResolvePullOptions(ctx, "nginx:1.27")
	if err != nil {
		t.Fatal(err)
	}
	if opts == nil || opts.PullReference != "mirror.example.com/library/nginx:1.27" {
		t.Fatalf("unexpected mirror pull opts: %#v", opts)
	}
	if opts.AuthUsername != "" || opts.AuthPassword != "" {
		t.Fatalf("official hub credentials must never be sent to mirror: %#v", opts)
	}
	if !opts.FallbackDirect || opts.FallbackAuthUsername != "hubuser" || opts.FallbackAuthPassword != "hubpassword" {
		t.Fatalf("expected direct fallback with hub credentials: %#v", opts)
	}

	// 2. Specific prefix docker.io/myorg/api:v2 wins over default docker.io and goes direct with orgCred.
	opts, err = svc.ResolvePullOptions(ctx, "myorg/api:v2")
	if err != nil {
		t.Fatal(err)
	}
	if opts == nil || opts.PullReference != "" || opts.AuthUsername != "orguser" || opts.AuthPassword != "orgpassword" {
		t.Fatalf("expected longest prefix docker.io/myorg match, got %#v", opts)
	}

	// 3. Path boundary check: myorg2/api:v2 must NOT match docker.io/myorg!
	opts, err = svc.ResolvePullOptions(ctx, "myorg2/api:v2")
	if err != nil {
		t.Fatal(err)
	}
	if opts == nil || opts.PullReference != "mirror.example.com/myorg2/api:v2" {
		t.Fatalf("path boundary violated for myorg2/api:v2: %#v", opts)
	}

	// 4. Anonymous HTTP registry matches without credentials.
	opts, err = svc.ResolvePullOptions(ctx, "registry.local:5000/team/svc:dev")
	if err != nil {
		t.Fatal(err)
	}
	if opts == nil || opts.Scheme != "http" || opts.AuthUsername != "" || opts.AuthPassword != "" {
		t.Fatalf("expected anonymous http registry opts, got %#v", opts)
	}

	// 5. Default registry cannot be deleted or have prefix changed.
	if err := svc.Delete(ctx, DefaultRegistryID); err == nil {
		t.Fatal("expected deleting default registry to fail")
	}
	if _, err := svc.Update(ctx, DefaultRegistryID, SaveRequest{Name: "X", Prefix: "ghcr.io"}); err == nil {
		t.Fatal("expected changing default registry prefix to fail")
	}
}

func TestRegistryConnectionWithSelfSignedCA(t *testing.T) {
	svc, credSvc, _ := newTestRegistriesService(t)
	ctx := context.Background()

	var regSrv *httptest.Server
	regSrv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/v2/":
			if r.Header.Get("Authorization") != "Bearer ok-token" {
				w.Header().Set("WWW-Authenticate", `Bearer realm="`+regSrv.URL+`/token",service="reg"`)
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.WriteHeader(http.StatusOK)
		case "/token":
			u, p, ok := r.BasicAuth()
			if !ok || u != "ci" || p != "secret" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"token":"ok-token"}`))
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer regSrv.Close()

	caPEM := string(pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: regSrv.Certificate().Raw}))
	host := strings.TrimPrefix(regSrv.URL, "https://")

	cred, err := credSvc.Create(ctx, credential.CreateRequest{
		Name: "ci-cred", Type: credential.TypePassword, Username: "ci", Password: "secret",
		Usages: []string{credential.UsageImageRegistry},
	})
	if err != nil {
		t.Fatal(err)
	}
	reg, err := svc.Create(ctx, SaveRequest{
		Name:         "Self-signed Harbor",
		Prefix:       host + "/team",
		Scheme:       "https",
		CACertPEM:    caPEM,
		CredentialID: cred.ID,
	})
	if err != nil {
		t.Fatal(err)
	}
	res, err := svc.TestConnection(ctx, reg.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !res.OK || !res.Primary.OK || !res.Primary.Authenticated {
		t.Fatalf("expected successful self-signed CA test, got %#v", res)
	}
}
