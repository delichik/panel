package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/base64"
	"encoding/json"
	"encoding/pem"
	"io"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	agentcontract "panel/internal/agent/contract"
)

func TestPullImageWithOptionsAuthAndMirrorRetag(t *testing.T) {
	var seenAuth string
	var seenCreate []string
	var seenTag []string
	var seenDelete []string

	dockerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodPost && r.URL.Path == "/images/create":
			seenAuth = r.Header.Get("X-Registry-Auth")
			seenCreate = append(seenCreate, r.URL.Query().Get("fromImage")+":"+r.URL.Query().Get("tag"))
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"status":"Pull complete"}` + "\n"))
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/tag"):
			seenTag = append(seenTag, r.URL.Query().Get("repo")+":"+r.URL.Query().Get("tag"))
			w.WriteHeader(http.StatusCreated)
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/images/"):
			seenDelete = append(seenDelete, r.URL.Path)
			w.WriteHeader(http.StatusOK)
		default:
			t.Errorf("unexpected docker request: %s %s", r.Method, r.URL.String())
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer dockerSrv.Close()

	client := &dockerAPIClient{
		host:       dockerSrv.URL,
		client:     dockerSrv.Client(),
		pullClient: dockerSrv.Client(),
	}

	err := client.pullImageWithOptions(context.Background(), "nginx:1.27", &agentcontract.ImagePullOptions{
		PullReference:     "mirror.example.com/library/nginx:1.27",
		Scheme:            "https",
		AuthUsername:      "mirror-user",
		AuthPassword:      "mirror-pass",
		AuthServerAddress: "mirror.example.com",
	})
	if err != nil {
		t.Fatalf("pullImageWithOptions() error = %v", err)
	}
	if len(seenCreate) != 1 || seenCreate[0] != "mirror.example.com/library/nginx:1.27" {
		t.Fatalf("seenCreate = %v", seenCreate)
	}
	if len(seenTag) != 1 || seenTag[0] != "nginx:1.27" {
		t.Fatalf("seenTag = %v", seenTag)
	}
	if len(seenDelete) != 1 {
		t.Fatalf("expected mirror alias untag, got %v", seenDelete)
	}
	decoded, err := base64.StdEncoding.DecodeString(seenAuth)
	if err != nil {
		t.Fatalf("invalid X-Registry-Auth: %v", err)
	}
	var authPayload map[string]string
	if err := json.Unmarshal(decoded, &authPayload); err != nil {
		t.Fatalf("unmarshal X-Registry-Auth: %v", err)
	}
	if authPayload["username"] != "mirror-user" || authPayload["password"] != "mirror-pass" {
		t.Fatalf("unexpected auth payload: %#v", authPayload)
	}
}

func TestPullImageWithOptionsFallbackDirect(t *testing.T) {
	var seenCreate []string
	var seenAuths []string
	dockerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/images/create" {
			ref := r.URL.Query().Get("fromImage") + ":" + r.URL.Query().Get("tag")
			seenCreate = append(seenCreate, ref)
			seenAuths = append(seenAuths, r.Header.Get("X-Registry-Auth"))
			if strings.HasPrefix(ref, "mirror.example.com/") {
				w.WriteHeader(http.StatusNotFound)
				_, _ = w.Write([]byte(`{"message":"manifest unknown"}`))
				return
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"status":"Pull complete"}` + "\n"))
			return
		}
		w.WriteHeader(http.StatusNotFound)
	}))
	defer dockerSrv.Close()

	client := &dockerAPIClient{
		host:       dockerSrv.URL,
		client:     dockerSrv.Client(),
		pullClient: dockerSrv.Client(),
	}

	err := client.pullImageWithOptions(context.Background(), "myorg/private:v1", &agentcontract.ImagePullOptions{
		PullReference:             "mirror.example.com/myorg/private:v1",
		Scheme:                    "https",
		FallbackDirect:            true,
		FallbackScheme:            "https",
		FallbackAuthUsername:      "hub-user",
		FallbackAuthPassword:      "hub-secret",
		FallbackAuthServerAddress: "https://index.docker.io/v1/",
	})
	if err != nil {
		t.Fatalf("expected fallback to succeed, got %v", err)
	}
	if len(seenCreate) != 2 || seenCreate[0] != "mirror.example.com/myorg/private:v1" || seenCreate[1] != "myorg/private:v1" {
		t.Fatalf("seenCreate = %v", seenCreate)
	}
	// Mirror request must NOT receive Docker Hub credentials.
	if seenAuths[0] != "" {
		t.Fatalf("mirror pull must not receive official auth, got %q", seenAuths[0])
	}
	if seenAuths[1] == "" {
		t.Fatal("direct fallback pull must receive official auth")
	}
}

func TestPullImageWithOptionsCustomCACertViaStatelessV2Load(t *testing.T) {
	configBlob := []byte(`{"architecture":"amd64","os":"linux","rootfs":{"type":"layers","diff_ids":["sha256:1111"]}}`)
	layerBlob := []byte("mock-layer-tar-bytes")
	manifestJSON := `{
		"schemaVersion": 2,
		"mediaType": "application/vnd.docker.distribution.manifest.v2+json",
		"config": {"mediaType": "application/vnd.docker.container.image.v1+json", "digest": "sha256:aaaa", "size": 90},
		"layers": [{"mediaType": "application/vnd.docker.image.rootfs.diff.tar.gzip", "digest": "sha256:bbbb", "size": 20}]
	}`

	var regSrv *httptest.Server
	regSrv = httptest.NewTLSServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/token":
			user, pass, ok := r.BasicAuth()
			if !ok || user != "harbor-user" || pass != "harbor-pass" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"token":"ephemeral-jwt"}`))
		case "/v2/team/app/manifests/1.0":
			if r.Header.Get("Authorization") != "Bearer ephemeral-jwt" {
				w.Header().Set("WWW-Authenticate", `Bearer realm="`+regSrv.URL+`/token",service="harbor",scope="repository:team/app:pull"`)
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			w.Header().Set("Content-Type", "application/vnd.docker.distribution.manifest.v2+json")
			_, _ = w.Write([]byte(manifestJSON))
		case "/v2/team/app/blobs/sha256:aaaa":
			if r.Header.Get("Authorization") != "Bearer ephemeral-jwt" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write(configBlob)
		case "/v2/team/app/blobs/sha256:bbbb":
			if r.Header.Get("Authorization") != "Bearer ephemeral-jwt" {
				w.WriteHeader(http.StatusUnauthorized)
				return
			}
			_, _ = w.Write(layerBlob)
		default:
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer regSrv.Close()

	caPEM := string(pem.EncodeToMemory(&pem.Block{
		Type:  "CERTIFICATE",
		Bytes: regSrv.Certificate().Raw,
	}))
	regHost := strings.TrimPrefix(regSrv.URL, "https://")
	imageRef := regHost + "/team/app:1.0"

	var loadedTar []byte
	dockerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodPost && r.URL.Path == "/images/load" {
			var err error
			loadedTar, err = io.ReadAll(r.Body)
			if err != nil {
				t.Errorf("read load body: %v", err)
			}
			w.WriteHeader(http.StatusOK)
			_, _ = w.Write([]byte(`{"stream":"Loaded image: ` + imageRef + `\n"}` + "\n"))
			return
		}
		t.Errorf("unexpected docker request: %s %s", r.Method, r.URL.String())
		w.WriteHeader(http.StatusNotFound)
	}))
	defer dockerSrv.Close()

	client := &dockerAPIClient{
		host:       dockerSrv.URL,
		client:     dockerSrv.Client(),
		pullClient: dockerSrv.Client(),
	}

	err := client.pullImageWithOptions(context.Background(), imageRef, &agentcontract.ImagePullOptions{
		Scheme:       "https",
		CACertPEM:    caPEM,
		AuthUsername: "harbor-user",
		AuthPassword: "harbor-pass",
	})
	if err != nil {
		t.Fatalf("stateless v2 pull with custom CA failed: %v", err)
	}
	if len(loadedTar) == 0 {
		t.Fatal("expected tar archive uploaded to /images/load")
	}

	// Verify manifest.json inside uploaded tar has the exact RepoTags and config/layers.
	tr := tar.NewReader(bytes.NewReader(loadedTar))
	entries := map[string][]byte{}
	for {
		hdr, err := tr.Next()
		if err == io.EOF {
			break
		}
		if err != nil {
			t.Fatalf("read tar: %v", err)
		}
		data, err := io.ReadAll(tr)
		if err != nil {
			t.Fatalf("read tar entry %s: %v", hdr.Name, err)
		}
		entries[hdr.Name] = data
	}
	if string(entries["aaaa.json"]) != string(configBlob) {
		t.Fatalf("config blob mismatch: %q", string(entries["aaaa.json"]))
	}
	if string(entries["blobs/0_bbbb.tar"]) != string(layerBlob) {
		t.Fatalf("layer blob mismatch: %q", string(entries["blobs/0_bbbb.tar"]))
	}
	var manifest []struct {
		Config   string   `json:"Config"`
		RepoTags []string `json:"RepoTags"`
		Layers   []string `json:"Layers"`
	}
	if err := json.Unmarshal(entries["manifest.json"], &manifest); err != nil {
		t.Fatalf("parse manifest.json: %v", err)
	}
	if len(manifest) != 1 || len(manifest[0].RepoTags) != 1 || manifest[0].RepoTags[0] != imageRef {
		t.Fatalf("unexpected manifest.json: %#v", manifest)
	}
}
