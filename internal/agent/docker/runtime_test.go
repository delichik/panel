package docker

import (
	"archive/tar"
	"archive/zip"
	"bytes"
	"context"
	"encoding/binary"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	agentcontract "panel/internal/agent/contract"
	appruntime "panel/internal/modules/applications/runtime"
)

func TestManagedArchiveLimitsRejectCountDepthSizeAndRatio(t *testing.T) {
	for _, tc := range []struct {
		name       string
		path       string
		count      int
		extracted  int64
		compressed int64
	}{
		{name: "count", path: "a", count: managedArchiveMaxFiles + 1, extracted: 1, compressed: 1},
		{name: "depth", path: strings.Repeat("a/", managedArchiveMaxDepth) + "x", count: 1, extracted: 1, compressed: 1},
		{name: "size", path: "a", count: 1, extracted: managedArchiveMaxExtracted + 1, compressed: managedArchiveMaxExtracted},
		{name: "ratio", path: "a", count: 1, extracted: 2 << 20, compressed: 1024},
	} {
		t.Run(tc.name, func(t *testing.T) {
			if err := validateManagedArchiveLimits(tc.path, tc.count, tc.extracted, tc.compressed); err == nil {
				t.Fatal("expected managed archive limit error")
			}
		})
	}
}

func TestManagedArchiveRejectsEmptyDirectoryFlood(t *testing.T) {
	var raw bytes.Buffer
	zw := zip.NewWriter(&raw)
	for i := 0; i <= managedArchiveMaxFiles; i++ {
		header := &zip.FileHeader{Name: fmt.Sprintf("d%05d/", i), Method: zip.Store}
		if _, err := zw.CreateHeader(header); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	zr, err := zip.NewReader(bytes.NewReader(raw.Bytes()), int64(raw.Len()))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := extractManagedZip(zr, t.TempDir(), int64(raw.Len()), managedArchiveOwner{}); err == nil {
		t.Fatal("expected entry limit error")
	}
}

func TestManagedTarRejectsEmptyDirectoryFlood(t *testing.T) {
	var raw bytes.Buffer
	tw := tar.NewWriter(&raw)
	for i := 0; i <= managedArchiveMaxFiles; i++ {
		if err := tw.WriteHeader(&tar.Header{Name: fmt.Sprintf("d%05d/", i), Typeflag: tar.TypeDir, Mode: 0o755}); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := extractManagedTar(tar.NewReader(bytes.NewReader(raw.Bytes())), t.TempDir(), int64(raw.Len()), managedArchiveOwner{}); err == nil {
		t.Fatal("expected entry limit error")
	}
}

func TestManagedTarRejectsIgnoredHeaderFlood(t *testing.T) {
	var raw bytes.Buffer
	tw := tar.NewWriter(&raw)
	for i := 0; i <= managedArchiveMaxFiles; i++ {
		if err := tw.WriteHeader(&tar.Header{Name: fmt.Sprintf("l%05d", i), Typeflag: tar.TypeSymlink, Linkname: "target", Mode: 0o777}); err != nil {
			t.Fatal(err)
		}
	}
	if err := tw.Close(); err != nil {
		t.Fatal(err)
	}
	if _, err := extractManagedTar(tar.NewReader(bytes.NewReader(raw.Bytes())), t.TempDir(), int64(raw.Len()), managedArchiveOwner{}); err == nil {
		t.Fatal("expected entry limit error")
	}
}

func TestPersistentArchiveSkipsSymlinks(t *testing.T) {
	root := t.TempDir()
	secretFile := filepath.Join(t.TempDir(), "host-secret.txt")
	if err := os.WriteFile(secretFile, []byte("top-secret"), 0o600); err != nil {
		t.Fatal(err)
	}
	rt := &LocalRuntime{root: root}
	persistDir := filepath.Join(root, "app-1", "persistent")
	if err := os.MkdirAll(persistDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(persistDir, "ok.txt"), []byte("hello"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Symlink(secretFile, filepath.Join(persistDir, "leak.txt")); err != nil {
		if runtime.GOOS == "windows" {
			t.Skipf("symlink creation unavailable on Windows without privilege: %v", err)
		}
		t.Fatal(err)
	}
	archiveBytes, err := rt.PersistentArchive(context.Background(), "app-1")
	if err != nil {
		t.Fatalf("PersistentArchive failed: %v", err)
	}
	zr, err := zip.NewReader(bytes.NewReader(archiveBytes), int64(len(archiveBytes)))
	if err != nil {
		t.Fatalf("zip.NewReader failed: %v", err)
	}
	foundOK := false
	for _, f := range zr.File {
		if f.Name == "leak.txt" {
			t.Fatal("symlink leak.txt must not be archived")
		}
		if f.Name == "ok.txt" {
			foundOK = true
		}
	}
	if !foundOK {
		t.Fatal("expected ok.txt in archive")
	}
}

func TestDockerAPIClientPullImagePassesExplicitLatestTag(t *testing.T) {
	latest := "latest"
	v1 := "v1"
	cases := []struct {
		name      string
		image     string
		fromImage string
		tag       *string
	}{
		{name: "single name defaults latest", image: "nginx", fromImage: "nginx", tag: &latest},
		{name: "repository defaults latest", image: "team/web", fromImage: "team/web", tag: &latest},
		{name: "explicit tag", image: "team/web:v1", fromImage: "team/web", tag: &v1},
		{name: "registry port defaults latest", image: "registry.example.com:5000/team/web", fromImage: "registry.example.com:5000/team/web", tag: &latest},
		{name: "registry port explicit tag", image: "registry.example.com:5000/team/web:v1", fromImage: "registry.example.com:5000/team/web", tag: &v1},
		{name: "digest reference preserved", image: "team/web@sha256:abc123", fromImage: "team/web@sha256:abc123"},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			queries := make(chan url.Values, 1)
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				if r.Method != http.MethodPost {
					t.Errorf("method = %s, want POST", r.Method)
				}
				if r.URL.Path != "/images/create" {
					t.Errorf("path = %s, want /images/create", r.URL.Path)
				}
				queries <- r.URL.Query()
				w.WriteHeader(http.StatusOK)
			}))
			defer server.Close()

			client := &dockerAPIClient{host: server.URL, pullClient: server.Client()}
			if err := client.pullImage(context.Background(), tc.image); err != nil {
				t.Fatalf("pullImage() error = %v", err)
			}

			query := <-queries
			if got := query.Get("fromImage"); got != tc.fromImage {
				t.Fatalf("fromImage = %q, want %q", got, tc.fromImage)
			}
			gotTags, hasTag := query["tag"]
			if tc.tag == nil {
				if hasTag {
					t.Fatalf("tag query = %#v, want absent", gotTags)
				}
				return
			}
			if !hasTag || len(gotTags) != 1 || gotTags[0] != *tc.tag {
				t.Fatalf("tag query = %#v, want %q", gotTags, *tc.tag)
			}
		})
	}
}

func TestDockerAPIClientCreateContainerOmitsRestartPolicy(t *testing.T) {
	bodies := make(chan map[string]any, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method = %s, want POST", r.Method)
		}
		if r.URL.Path != "/containers/create" {
			t.Errorf("path = %s, want /containers/create", r.URL.Path)
		}
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		bodies <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Id":"container-1"}`))
	}))
	defer server.Close()

	client := &dockerAPIClient{host: server.URL, client: server.Client()}
	_, err := client.createContainer(context.Background(), appruntime.Spec{
		Image:         "nginx:1.27",
		ContainerName: "panel-web",
		Restart:       appruntime.Restart{Policy: "always"},
	})
	if err != nil {
		t.Fatalf("createContainer() error = %v", err)
	}

	body := <-bodies
	hostConfig, ok := body["HostConfig"].(map[string]any)
	if !ok {
		t.Fatalf("HostConfig = %#v", body["HostConfig"])
	}
	if _, ok := hostConfig["RestartPolicy"]; ok {
		t.Fatalf("RestartPolicy was sent in create payload: %#v", hostConfig["RestartPolicy"])
	}
	if hostConfig["NetworkMode"] != managedBridgeNetwork {
		t.Fatalf("NetworkMode = %#v, want %q", hostConfig["NetworkMode"], managedBridgeNetwork)
	}
	if _, ok := hostConfig["ExtraHosts"]; ok {
		t.Fatalf("ExtraHosts must not be sent: %#v", hostConfig["ExtraHosts"])
	}
	if _, ok := body["Entrypoint"]; ok {
		t.Fatalf("Entrypoint must be omitted when unset: %#v", body["Entrypoint"])
	}
	if _, ok := body["WorkingDir"]; ok {
		t.Fatalf("WorkingDir must be omitted when unset: %#v", body["WorkingDir"])
	}
	if _, ok := hostConfig["Memory"]; ok {
		t.Fatalf("Memory must be omitted when unlimited: %#v", hostConfig["Memory"])
	}
	if _, ok := hostConfig["NanoCpus"]; ok {
		t.Fatalf("NanoCpus must be omitted when unlimited: %#v", hostConfig["NanoCpus"])
	}
}

func TestDockerAPIClientCreateContainerAppliesEntrypointAndWorkdir(t *testing.T) {
	bodies := make(chan map[string]any, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		bodies <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Id":"container-2"}`))
	}))
	defer server.Close()

	client := &dockerAPIClient{host: server.URL, client: server.Client()}
	_, err := client.createContainer(context.Background(), appruntime.Spec{
		Image:         "alpine:3.20",
		ContainerName: "panel-worker",
		Entrypoint:    []string{"/bin/sh", "-c"},
		Command:       []string{"sleep 60"},
		Workdir:       "/app",
	})
	if err != nil {
		t.Fatalf("createContainer() error = %v", err)
	}

	body := <-bodies
	entry, ok := body["Entrypoint"].([]any)
	if !ok || len(entry) != 2 || entry[0] != "/bin/sh" || entry[1] != "-c" {
		t.Fatalf("Entrypoint = %#v, want [/bin/sh -c]", body["Entrypoint"])
	}
	if body["WorkingDir"] != "/app" {
		t.Fatalf("WorkingDir = %#v, want /app", body["WorkingDir"])
	}
}

func TestDockerAPIClientStopContainerTreatsAlreadyStoppedAsSuccess(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodPost {
			t.Errorf("method = %s, want POST", r.Method)
		}
		if r.URL.Path != "/containers/panel-web/stop" {
			t.Errorf("path = %s, want stop endpoint", r.URL.Path)
		}
		if r.URL.Query().Get("t") != "10" {
			t.Errorf("timeout = %q, want 10", r.URL.Query().Get("t"))
		}
		w.WriteHeader(http.StatusNotModified)
		_, _ = w.Write([]byte(`{"message":"Container panel-web is already stopped"}`))
	}))
	defer server.Close()

	client := &dockerAPIClient{host: server.URL, client: server.Client()}
	if err := client.stopContainer(context.Background(), "panel-web", 10); err != nil {
		t.Fatalf("stopContainer() error = %v", err)
	}
}

func TestWriteManagedFilesRemovesStaleManagedFiles(t *testing.T) {
	runtime := &LocalRuntime{root: t.TempDir()}
	spec := appruntime.Spec{ApplicationID: "app", InstanceID: "instance", Files: []appruntime.ManagedFile{
		{Path: "nginx/nginx.conf", Content: []byte("first"), Mode: "0644"},
		{Path: "nginx/conf.d/old.conf", Content: []byte("old"), Mode: "0644"},
	}}
	if err := runtime.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	spec.Files = []appruntime.ManagedFile{{Path: "nginx/nginx.conf", Content: []byte("second"), Mode: "0644"}}
	if err := runtime.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	oldPath, err := safeRuntimePath(runtime.root, "app", "instance", "files", "nginx/conf.d/old.conf")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(oldPath); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("stale managed file still exists: %v", err)
	}
	mainPath, _ := safeRuntimePath(runtime.root, "app", "instance", "files", "nginx/nginx.conf")
	content, err := os.ReadFile(mainPath)
	if err != nil || string(content) != "second" {
		t.Fatalf("managed file = %q, %v", content, err)
	}
}

func TestAppliedStateMatchesContainerIdentity(t *testing.T) {
	state := appliedState{ContainerID: "container-1", ContainerName: "panel-nginx", Generation: 2, SpecHash: "hash"}
	if !state.matches(agentcontract.DockerContainer{ID: "container-1", Names: []string{"/panel-nginx"}}) {
		t.Fatal("matching applied state was rejected")
	}
	if state.matches(agentcontract.DockerContainer{ID: "container-2", Names: []string{"/panel-nginx"}}) {
		t.Fatal("applied state from another container was accepted")
	}
}

func TestWriteManagedFilesMigratesLegacyInstanceWorkspace(t *testing.T) {
	root := t.TempDir()
	legacyFile := filepath.Join(root, "app", "instances", "app-srv", "files", "config", "app.conf")
	if err := os.MkdirAll(filepath.Dir(legacyFile), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(legacyFile, []byte("old"), 0o644); err != nil {
		t.Fatal(err)
	}
	r := &LocalRuntime{root: root}
	if err := r.writeManagedFiles(appruntime.Spec{
		ApplicationID: "app",
		InstanceID:    "app-srv",
		Files:         []appruntime.ManagedFile{{Path: "config/app.conf", Content: []byte("new"), Mode: "0644"}},
	}); err != nil {
		t.Fatal(err)
	}
	currentFile := filepath.Join(root, "app", "files", "config", "app.conf")
	if got, err := os.ReadFile(currentFile); err != nil || string(got) != "new" {
		t.Fatalf("migrated file = %q, %v", got, err)
	}
	if _, err := os.Stat(filepath.Join(root, "app", "instances")); !errors.Is(err, os.ErrNotExist) {
		t.Fatalf("legacy instances directory still exists: %v", err)
	}
}

func TestWriteManagedFilesRejectsConflictingLegacyAndCurrentWorkspace(t *testing.T) {
	root := t.TempDir()
	for _, dir := range []string{
		filepath.Join(root, "app", "files"),
		filepath.Join(root, "app", "instances", "app-srv", "files"),
	} {
		if err := os.MkdirAll(dir, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	r := &LocalRuntime{root: root}
	err := r.writeManagedFiles(appruntime.Spec{ApplicationID: "app", InstanceID: "app-srv"})
	if err == nil || !strings.Contains(err.Error(), "both contain files") {
		t.Fatalf("conflicting layout error = %v", err)
	}
}

func TestDockerAPIClientCreateContainerSendsCapAdd(t *testing.T) {
	bodies := make(chan map[string]any, 1)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode body: %v", err)
		}
		bodies <- body
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"Id":"container-1"}`))
	}))
	defer server.Close()

	client := &dockerAPIClient{host: server.URL, client: server.Client()}
	_, err := client.createContainer(context.Background(), appruntime.Spec{
		Image:         "nginx:1.27",
		ContainerName: "panel-web",
		CapAdd:        []string{"NET_ADMIN", "SYS_TIME"},
	})
	if err != nil {
		t.Fatalf("createContainer() error = %v", err)
	}

	body := <-bodies
	hostConfig, ok := body["HostConfig"].(map[string]any)
	if !ok {
		t.Fatalf("HostConfig = %#v", body["HostConfig"])
	}
	got, ok := hostConfig["CapAdd"].([]any)
	if !ok || len(got) != 2 || got[0] != "NET_ADMIN" || got[1] != "SYS_TIME" {
		t.Fatalf("CapAdd = %#v", hostConfig["CapAdd"])
	}
}

func TestLocalRuntimeCreateContainerRetriesAfterNameConflict(t *testing.T) {
	var creates, deletes int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/networks/"+managedBridgeNetwork:
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
			creates++
			if creates == 1 {
				w.WriteHeader(http.StatusConflict)
				_, _ = w.Write([]byte(`{"message":"Conflict. The container name \"/panel-web\" is already in use by container \"old-id\". You have to remove (or rename) that container to be able to reuse that name."}`))
				return
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"Id":"container-2"}`))
		case r.Method == http.MethodGet && r.URL.Path == "/containers/old-id/json":
			// 冲突自愈路径会 inspect 占用者以记录归属信息。
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"Id":"old-id","Name":"/panel-web","Created":"2026-01-01T00:00:00Z","Config":{"Image":"nginx","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"1","panel.application.spec.hash":"h1"}},"State":{"Status":"running","Running":true}}`))
		case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/containers/"):
			deletes++
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	id, err := rt.CreateContainer(context.Background(), appruntime.Spec{
		ApplicationID: "app-1",
		InstanceID:    "inst-1",
		Image:         "nginx:1.27",
		ContainerName: "panel-web",
	})
	if err != nil {
		t.Fatalf("CreateContainer() error = %v", err)
	}
	if id != "container-2" {
		t.Fatalf("id = %q, want container-2", id)
	}
	if creates != 2 {
		t.Fatalf("create attempts = %d, want 2", creates)
	}
	if deletes != 1 {
		t.Fatalf("delete calls = %d, want 1", deletes)
	}
}

func TestLocalRuntimeStatusReportsMissingWhenContainerNotFound(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet {
			t.Errorf("method = %s, want GET", r.Method)
		}
		if r.URL.Path != "/containers/panel-web/json" {
			t.Errorf("path = %s, want /containers/panel-web/json", r.URL.Path)
		}
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"message":"No such container"}`))
	}))
	defer server.Close()

	r := &LocalRuntime{client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	status, err := r.Status(context.Background(), "app-1-server-1", "panel-web", "server-1")
	if err != nil {
		t.Fatal(err)
	}
	if status.Status != appruntime.StatusMissing || status.DesiredState != appruntime.DesiredRunning {
		t.Fatalf("status = %#v", status)
	}
}

func TestPreparePersistentMountsCreatesManagedDirectory(t *testing.T) {
	root := t.TempDir()
	appID := "app-1"
	source := filepath.Join(root, appID, "persistent", "data", "logs")
	r := &LocalRuntime{root: root}
	spec := appruntime.Spec{
		ApplicationID: appID,
		Mounts: []appruntime.Mount{{
			Type:   "persistent",
			Source: source,
			Target: "/opt/data/logs",
			Mode:   "0755",
		}},
	}

	if err := r.preparePersistentMounts(spec); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(source)
	if err != nil {
		t.Fatal(err)
	}
	if !info.IsDir() {
		t.Fatalf("persistent mount source is not a directory: %s", source)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o755 {
		t.Fatalf("mode = %v, want 0755", info.Mode().Perm())
	}
}

func TestWriteManagedFilesAppliesFileMode(t *testing.T) {
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	target := filepath.Join(root, "app-1", "files", "bin", "start.sh")
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(target, []byte("old\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	spec := appruntime.Spec{
		ApplicationID: "app-1",
		InstanceID:    "app-1-srv-a",
		Files: []appruntime.ManagedFile{{
			Path:    "bin/start.sh",
			Content: []byte("#!/bin/sh\n"),
			Mode:    "0755",
		}},
	}

	if err := r.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(target)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o755 {
		t.Fatalf("mode = %v, want 0755", info.Mode().Perm())
	}
}

func TestWriteManagedFilesMakesDirectoriesTraversable(t *testing.T) {
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	parent := filepath.Join(root, "app-1", "files", "static-assets", "asset-1")
	if err := os.MkdirAll(parent, 0o700); err != nil {
		t.Fatal(err)
	}
	spec := appruntime.Spec{
		ApplicationID: "app-1",
		InstanceID:    "app-1-srv-a",
		Files: []appruntime.ManagedFile{{
			Path:    "static-assets/asset-1/index.html",
			Content: []byte("ok"),
			Mode:    "0644",
		}},
	}

	if err := r.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	info, err := os.Stat(parent)
	if err != nil {
		t.Fatal(err)
	}
	if runtime.GOOS != "windows" && info.Mode().Perm() != 0o755 {
		t.Fatalf("parent mode = %v, want 0755", info.Mode().Perm())
	}
}

func TestWriteManagedArchiveKeepsArchiveAndOverwritesExtractedFiles(t *testing.T) {
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	content := testZipArchive(t, map[string]string{"index.html": "<h1>ok</h1>"})
	spec := appruntime.Spec{
		ApplicationID: "app-1",
		InstanceID:    "app-1-srv-a",
		Files: []appruntime.ManagedFile{{
			Kind:    appruntime.ManagedFileKindArchive,
			Path:    "public",
			Content: content,
		}},
	}

	if err := r.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	archivePath := filepath.Join(root, "app-1", "archives", "public.archive")
	extractedPath := filepath.Join(root, "app-1", "files", "public", "index.html")
	if got, err := os.ReadFile(archivePath); err != nil || !bytes.Equal(got, content) {
		t.Fatalf("archive content = %q err=%v", got, err)
	}
	if got, err := os.ReadFile(extractedPath); err != nil || string(got) != "<h1>ok</h1>" {
		t.Fatalf("extracted content = %q err=%v", got, err)
	}
	if hash, drifted, err := r.managedFilesDrift("app-1", "app-1-srv-a"); err != nil || hash == "" || drifted {
		t.Fatalf("managed files should be healthy after write: hash=%q drifted=%v err=%v", hash, drifted, err)
	}

	if err := os.WriteFile(archivePath, []byte("corrupt"), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(extractedPath, []byte("changed"), 0o644); err != nil {
		t.Fatal(err)
	}
	if _, drifted, err := r.managedFilesDrift("app-1", "app-1-srv-a"); err != nil || !drifted {
		t.Fatalf("managed files should drift after node-side changes: drifted=%v err=%v", drifted, err)
	}
	if err := r.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	if got, err := os.ReadFile(archivePath); err != nil || !bytes.Equal(got, content) {
		t.Fatalf("rewritten archive content = %q err=%v", got, err)
	}
	if got, err := os.ReadFile(extractedPath); err != nil || string(got) != "<h1>ok</h1>" {
		t.Fatalf("restored extracted content = %q err=%v", got, err)
	}
	if _, drifted, err := r.managedFilesDrift("app-1", "app-1-srv-a"); err != nil || drifted {
		t.Fatalf("managed files should be healthy after rewrite: drifted=%v err=%v", drifted, err)
	}
}

func testZipArchive(t *testing.T, files map[string]string) []byte {
	t.Helper()
	var buf bytes.Buffer
	zw := zip.NewWriter(&buf)
	for name, content := range files {
		writer, err := zw.Create(name)
		if err != nil {
			t.Fatal(err)
		}
		if _, err := writer.Write([]byte(content)); err != nil {
			t.Fatal(err)
		}
	}
	if err := zw.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}

func TestPreparePersistentMountsRejectsEscapedDirectory(t *testing.T) {
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	err := r.preparePersistentMounts(appruntime.Spec{
		ApplicationID: "app-1",
		Mounts: []appruntime.Mount{{
			Type:   "persistent",
			Source: filepath.Join(root, "other", "data"),
			Target: "/data",
		}},
	})
	if err == nil {
		t.Fatal("expected escaped persistent mount path to be rejected")
	}
}

func TestManagedFilesDriftUsesFingerprintCache(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("managed-file mode semantics differ on Windows")
	}
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	spec := appruntime.Spec{
		ApplicationID: "app-1",
		InstanceID:    "app-1-srv-a",
		Files: []appruntime.ManagedFile{
			{Path: "bin/start.sh", Content: []byte("#!/bin/sh\n"), Mode: "0755"},
			{Kind: appruntime.ManagedFileKindArchive, Path: "public", Content: testZipArchive(t, map[string]string{"index.html": "<h1>ok</h1>"})},
		},
	}
	if err := r.writeManagedFiles(spec); err != nil {
		t.Fatal(err)
	}
	if _, drifted, err := r.managedFilesDrift("app-1", "app-1-srv-a"); err != nil || drifted {
		t.Fatalf("expected healthy after write: drifted=%v err=%v", drifted, err)
	}
	cachePath := filepath.Join(root, "app-1", "state", managedFingerprintsPath)
	if _, err := os.Stat(cachePath); err != nil {
		t.Fatalf("fingerprint cache should exist after first drift check: %v", err)
	}
	// A metadata-only touch must not count as drift and must refresh the cache.
	target := filepath.Join(root, "app-1", "files", "bin", "start.sh")
	now := time.Now()
	if err := os.Chtimes(target, now, now.Add(2*time.Second)); err != nil {
		t.Fatal(err)
	}
	if _, drifted, err := r.managedFilesDrift("app-1", "app-1-srv-a"); err != nil || drifted {
		t.Fatalf("touch should not count as drift: drifted=%v err=%v", drifted, err)
	}
	// A content change must still be detected.
	if err := os.WriteFile(target, []byte("changed\n"), 0o755); err != nil {
		t.Fatal(err)
	}
	if _, drifted, err := r.managedFilesDrift("app-1", "app-1-srv-a"); err != nil || !drifted {
		t.Fatalf("content change should be detected: drifted=%v err=%v", drifted, err)
	}
}

func TestDecodeDockerLogsReaderStreamsFrames(t *testing.T) {
	var raw bytes.Buffer
	for _, payload := range [][]byte{[]byte("hello"), []byte("world")} {
		header := make([]byte, 8)
		binary.BigEndian.PutUint32(header[4:8], uint32(len(payload)))
		raw.Write(header)
		raw.Write(payload)
	}
	got, err := decodeDockerLogsReader(bytes.NewReader(raw.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if got != "helloworld" {
		t.Fatalf("decoded = %q, want %q", got, "helloworld")
	}
}

func TestDecodeDockerLogsReaderStopsOnOversizedFrame(t *testing.T) {
	var raw bytes.Buffer
	header := make([]byte, 8)
	binary.BigEndian.PutUint32(header[4:8], uint32(maxDockerLogFrameBytes+1))
	raw.Write(header)
	raw.Write(make([]byte, 16))
	got, err := decodeDockerLogsReader(bytes.NewReader(raw.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if got != "" {
		t.Fatalf("decoded = %q, want empty when frame exceeds per-frame cap", got)
	}
}

func TestDecodeDockerLogsReaderReturnsPartialOnTruncatedFrame(t *testing.T) {
	var raw bytes.Buffer
	header := make([]byte, 8)
	binary.BigEndian.PutUint32(header[4:8], 100)
	raw.Write(header)
	raw.Write([]byte("short"))
	got, err := decodeDockerLogsReader(bytes.NewReader(raw.Bytes()))
	if err != nil {
		t.Fatal(err)
	}
	if got != "short" {
		t.Fatalf("decoded = %q, want %q", got, "short")
	}
}

func TestRestorePersistentArchiveSwapsAtomicallyAndPreservesOldOnFailure(t *testing.T) {
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	ctx := context.Background()
	dir := filepath.Join(root, "app-1", "persistent")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(dir, "old.txt"), []byte("old"), 0o600); err != nil {
		t.Fatal(err)
	}

	archive := testZipArchive(t, map[string]string{"new.txt": "hello", "sub/a.txt": "nested"})
	if err := r.RestorePersistentArchive(ctx, "app-1", archive); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(filepath.Join(dir, "old.txt")); !os.IsNotExist(err) {
		t.Fatalf("old file still present after restore: %v", err)
	}
	if got, err := os.ReadFile(filepath.Join(dir, "new.txt")); err != nil || string(got) != "hello" {
		t.Fatalf("new file = %q err=%v", got, err)
	}
	if _, err := os.Stat(filepath.Join(dir, "sub", "a.txt")); err != nil {
		t.Fatalf("nested file missing: %v", err)
	}

	// An archive with an escaping path fails validation and must keep the
	// previously restored tree intact.
	bad := testZipArchive(t, map[string]string{"../escape.txt": "x"})
	if err := r.RestorePersistentArchive(ctx, "app-1", bad); err == nil {
		t.Fatal("expected escaping archive to be rejected")
	}
	if got, err := os.ReadFile(filepath.Join(dir, "new.txt")); err != nil || string(got) != "hello" {
		t.Fatalf("existing tree was damaged by failed restore: %q err=%v", got, err)
	}

	// Cancellation before extraction must also preserve the directory.
	cancelled, cancel := context.WithCancel(context.Background())
	cancel()
	if err := r.RestorePersistentArchive(cancelled, "app-1", archive); err == nil {
		t.Fatal("expected cancelled restore to fail")
	}
	if got, err := os.ReadFile(filepath.Join(dir, "new.txt")); err != nil || string(got) != "hello" {
		t.Fatalf("existing tree was damaged by cancelled restore: %q err=%v", got, err)
	}
}

func TestPersistentArchiveMigratesLegacyDataBeforeApply(t *testing.T) {
	root := t.TempDir()
	r := &LocalRuntime{root: root}
	legacyDir := filepath.Join(root, "app-1", "instances", "app-1-srv-a", "persistent")
	if err := os.MkdirAll(legacyDir, 0o700); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(legacyDir, "legacy.txt"), []byte("legacy-data"), 0o600); err != nil {
		t.Fatal(err)
	}
	archive, err := r.PersistentArchive(context.Background(), "app-1")
	if err != nil {
		t.Fatal(err)
	}
	reader, err := zip.NewReader(bytes.NewReader(archive), int64(len(archive)))
	if err != nil {
		t.Fatal(err)
	}
	if len(reader.File) != 1 || reader.File[0].Name != "legacy.txt" {
		t.Fatalf("archive entries = %#v", reader.File)
	}
	file, err := reader.File[0].Open()
	if err != nil {
		t.Fatal(err)
	}
	content, err := io.ReadAll(file)
	_ = file.Close()
	if err != nil || string(content) != "legacy-data" {
		t.Fatalf("archive content = %q err=%v", content, err)
	}
	if _, err := os.Stat(filepath.Join(root, "app-1", "persistent", "legacy.txt")); err != nil {
		t.Fatalf("legacy persistent data was not migrated: %v", err)
	}
}

func TestStopPurgeRemovesOnlyNodeApplicationWorkspace(t *testing.T) {
	root := t.TempDir()
	workspaceDir := filepath.Join(root, "app-1", "files")
	if err := os.MkdirAll(workspaceDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(workspaceDir, "managed.txt"), []byte("managed"), 0o644); err != nil {
		t.Fatal(err)
	}
	persistentDir := filepath.Join(root, "app-1", "persistent")
	if err := os.MkdirAll(persistentDir, 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(filepath.Join(persistentDir, "keep.txt"), []byte("keep"), 0o644); err != nil {
		t.Fatal(err)
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/volumes":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`{"Volumes":[]}`))
		case r.Method == http.MethodGet && r.URL.Path == "/containers/json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = w.Write([]byte(`[]`))
		case r.Method == http.MethodPost && strings.HasSuffix(r.URL.Path, "/stop"):
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && strings.Contains(r.URL.Path, "/containers/"):
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	runtime := &LocalRuntime{root: root, client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	result, err := runtime.Stop(context.Background(), agentcontract.RuntimeStopRequest{
		ApplicationID: "app-1", InstanceID: "app-1-srv-1", ContainerName: "panel-app", Purge: true,
	})
	if err != nil {
		t.Fatalf("Stop() error = %v", err)
	}
	if result.Status != "purged" {
		t.Fatalf("status = %q, want purged", result.Status)
	}
	if _, err := os.Stat(workspaceDir); !os.IsNotExist(err) {
		t.Fatalf("application workspace still exists or stat failed: %v", err)
	}
	if _, err := os.Stat(filepath.Join(persistentDir, "keep.txt")); err != nil {
		t.Fatalf("persistent data was removed: %v", err)
	}
}

func TestManagedContainerMatchesDesiredRuntimeRequiresManagedBridgeNetwork(t *testing.T) {
	inspect := dockerInspectResponse{}
	inspect.Config.Labels = map[string]string{
		"panel.application.spec.hash":  "hash",
		"panel.application.generation": "2",
	}
	inspect.State.Running = true
	inspect.HostConfig.NetworkMode = managedBridgeNetwork
	if !managedContainerMatchesDesiredRuntime(inspect, "hash", 2, "app-1", "app-1-srv-1") {
		t.Fatal("managed bridge container should be reusable")
	}
	inspect.HostConfig.NetworkMode = "host"
	if managedContainerMatchesDesiredRuntime(inspect, "hash", 2, "app-1", "app-1-srv-1") {
		t.Fatal("legacy host-network container must be recreated")
	}
}

func TestManagedContainerMatchesDesiredRuntimeRejectsLegacyWorkspaceBind(t *testing.T) {
	inspect := dockerInspectResponse{}
	inspect.Config.Labels = map[string]string{
		"panel.application.spec.hash":  "hash",
		"panel.application.generation": "2",
	}
	inspect.State.Running = true
	inspect.HostConfig.NetworkMode = managedBridgeNetwork
	inspect.HostConfig.Binds = []string{"/opt/panel/apps/app-1/instances/app-1-srv-1/files/app.conf:/etc/app.conf:ro"}
	if managedContainerMatchesDesiredRuntime(inspect, "hash", 2, "app-1", "app-1-srv-1") {
		t.Fatal("container using the legacy instance workspace must be recreated")
	}
	inspect.HostConfig.Binds = []string{"/opt/panel/apps/app-1/files/app.conf:/etc/app.conf:ro"}
	if !managedContainerMatchesDesiredRuntime(inspect, "hash", 2, "app-1", "app-1-srv-1") {
		t.Fatal("container using the flat application workspace should be reusable")
	}
}

func TestReconcileStartsMatchingExitedContainerBeforeVerify(t *testing.T) {
	var inspectCalls, startCalls int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			inspectCalls++
			running := inspectCalls > 1
			status := "exited"
			exitCode := 255
			if running {
				status, exitCode = "running", 0
			}
			w.Header().Set("Content-Type", "application/json")
			_, _ = fmt.Fprintf(w, `{"Id":"container-1","Name":"/panel-web","Config":{"Image":"example/web:1","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"2","panel.application.spec.hash":"hash"}},"HostConfig":{"NetworkMode":"panel-apps"},"State":{"Status":%q,"Running":%t,"ExitCode":%d}}`, status, running, exitCode)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/panel-web/start":
			startCalls++
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	runtime := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	result, err := runtime.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "hash"},
	})
	if err != nil {
		t.Fatalf("Reconcile() error = %v", err)
	}
	if result.ObservedState != appruntime.StatusRunning {
		t.Fatalf("observed state = %q, want running; result=%#v", result.ObservedState, result)
	}
	if startCalls != 1 || inspectCalls < 3 {
		t.Fatalf("start calls = %d, inspect calls = %d; want one start and repeated verification", startCalls, inspectCalls)
	}
	startIndex, verifyIndex := -1, -1
	for i, step := range result.Steps {
		if step.Name == "start_container" {
			startIndex = i
		}
		if step.Name == "verify_running" {
			verifyIndex = i
		}
	}
	if startIndex < 0 || verifyIndex != startIndex+1 {
		t.Fatalf("steps = %#v", result.Steps)
	}
}

func TestReconcileStartFailureAttachesContainerLogs(t *testing.T) {
	started := "2026-11-11T16:10:00Z"
	finished := "2026-11-11T16:10:01Z"
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Id": "container-start-1", "Name": "/panel-web",
				"Config":     map[string]any{"Image": "example/web:1", "Labels": map[string]string{"panel.application.managed": "true", "panel.application.id": "app-1", "panel.application.instance.id": "inst-1", "panel.application.generation": "2", "panel.application.spec.hash": "hash"}},
				"HostConfig": map[string]any{"NetworkMode": "panel-apps"},
				"State":      map[string]any{"Status": "exited", "Running": false, "ExitCode": 1, "Error": "boot failed", "StartedAt": started, "FinishedAt": finished},
			})
		case r.Method == http.MethodPost && r.URL.Path == "/containers/panel-web/start":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"message":"cannot start container"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/containers/container-start-1/json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Id": "container-start-1", "Name": "/panel-web",
				"Config": map[string]any{"Image": "example/web:1"},
				"State":  map[string]any{"Status": "exited", "Running": false, "ExitCode": 1, "Error": "boot failed", "StartedAt": started, "FinishedAt": finished},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/containers/container-start-1/logs":
			_, _ = io.WriteString(w, "nginx: [emerg] bad config\n")
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	runtime := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	result, err := runtime.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-start-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "hash"},
	})
	if err == nil {
		t.Fatal("Reconcile() error = nil, want start failure")
	}
	if result.ErrorCode != "start_container_failed" {
		t.Fatalf("ErrorCode = %q", result.ErrorCode)
	}
	if !strings.Contains(result.ErrorDetail, "containerLogs:") || !strings.Contains(result.ErrorDetail, "nginx: [emerg] bad config") {
		t.Fatalf("start failure must attach readable container logs: %q", result.ErrorDetail)
	}
}

func TestReconcileCreateFailureExplainsMissingContainerLogs(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-new/json":
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"message":"No such container"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/images/create":
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodGet && r.URL.Path == "/networks/"+managedBridgeNetwork:
			w.WriteHeader(http.StatusOK)
			_, _ = io.WriteString(w, `{"Name":"panel-apps"}`)
		case r.Method == http.MethodPost && strings.HasPrefix(r.URL.Path, "/containers/create"):
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"message":"create refused"}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	httpClient := server.Client()
	runtime := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: httpClient, pullClient: httpClient}}
	result, err := runtime.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-create-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 1, DesiredSpecHash: "hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-new", Image: "example/web:1", Generation: 1, SpecHash: "hash"},
	})
	if err == nil {
		t.Fatal("Reconcile() error = nil, want create failure")
	}
	if result.ErrorCode != "create_container_failed" {
		t.Fatalf("ErrorCode = %q", result.ErrorCode)
	}
	if !strings.Contains(result.ErrorDetail, "containerLogs: unavailable (container never created)") {
		t.Fatalf("create failure must explain missing logs: %q", result.ErrorDetail)
	}
}

func TestReconcileReportsBoundedExitedContainerDiagnostic(t *testing.T) {
	longDockerError := "token=top-secret " + strings.Repeat("process failed ", 500)
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/container-1/logs":
			_, _ = io.WriteString(w, "container startup failed\n")
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			w.Header().Set("Content-Type", "application/json")
			body := map[string]any{
				"Id": "container-1", "Name": "/panel-web",
				"Config":     map[string]any{"Image": "example/web:1", "Labels": map[string]string{"panel.application.managed": "true", "panel.application.id": "app-1", "panel.application.instance.id": "inst-1", "panel.application.generation": "2", "panel.application.spec.hash": "hash"}},
				"HostConfig": map[string]any{"NetworkMode": "panel-apps"},
				"State":      map[string]any{"Status": "exited", "Running": false, "ExitCode": 255, "Error": longDockerError, "StartedAt": "2026-09-14T01:00:00Z", "FinishedAt": "2026-09-14T01:00:01Z"},
			}
			_ = json.NewEncoder(w).Encode(body)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/panel-web/start":
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	runtime := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	result, err := runtime.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "hash"},
	})
	if err == nil {
		t.Fatal("Reconcile() error = nil, want exited-container failure")
	}
	if result.ErrorCode != "container_not_running" || !strings.Contains(result.ErrorDetail, "status=failed") || !strings.Contains(result.ErrorDetail, "exitCode=255") || !strings.Contains(result.ErrorDetail, "dockerError=") {
		t.Fatalf("result did not retain exit diagnostics: %#v", result)
	}
	if !strings.Contains(result.ErrorDetail, "containerLogs:") || !strings.Contains(result.ErrorDetail, "container startup failed") {
		t.Fatalf("result must attach this run's logs for troubleshooting: %q", result.ErrorDetail)
	}
	if len([]rune(result.ErrorDetail)) > maxContainerDiagnosticRunes+startupLogRunes+100 {
		t.Fatalf("diagnostic runes = %d, want bounded", len([]rune(result.ErrorDetail)))
	}
	if strings.Contains(result.ErrorDetail, "top-secret") || !strings.Contains(result.ErrorDetail, "token=[REDACTED]") {
		t.Fatalf("diagnostic secret was not redacted: %q", result.ErrorDetail)
	}
}

func dockerRequestIndex(t *testing.T, calls []string, want string) int {
	t.Helper()
	for index, call := range calls {
		if call == want {
			return index
		}
	}
	t.Fatalf("expected Docker request %q in %#v", want, calls)
	return -1
}

func reconcileStepIndex(t *testing.T, steps []agentcontract.RuntimeReconcileStep, name string) int {
	t.Helper()
	for index, step := range steps {
		if step.Name == name {
			return index
		}
	}
	t.Fatalf("expected reconcile step %q in %#v", name, steps)
	return -1
}

// TestReconcilePullsImageBeforeReplacingMismatchedContainer pins the deploy
// safety order: an identity/tag mismatch must pull the desired image before the
// old container is stopped or removed, so a pull failure cannot take the
// previous version offline.
func TestReconcilePullsImageBeforeReplacingMismatchedContainer(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path)
		mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"Id":"container-old","Name":"/panel-web","Config":{"Image":"example/web:0","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"1","panel.application.spec.hash":"old-hash"}},"HostConfig":{"NetworkMode":"panel-apps"},"State":{"Status":"running","Running":true,"StartedAt":"2026-01-01T00:00:00Z"}}`)
		case r.Method == http.MethodPost && r.URL.Path == "/images/create":
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/panel-web/stop":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodDelete && r.URL.Path == "/containers/panel-web":
			w.WriteHeader(http.StatusNoContent)
		case r.Method == http.MethodGet && r.URL.Path == "/networks/"+managedBridgeNetwork:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"Name":"panel-apps"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"message":"create refused"}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	httpClient := server.Client()
	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: httpClient, pullClient: httpClient}}
	result, err := rt.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-order-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "new-hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "new-hash"},
	})
	if err == nil {
		t.Fatal("Reconcile() error = nil, want the create failure to stop the apply")
	}
	if result.ErrorCode != "create_container_failed" {
		t.Fatalf("ErrorCode = %q, want create_container_failed", result.ErrorCode)
	}

	mu.Lock()
	snapshot := append([]string(nil), calls...)
	mu.Unlock()
	pull := dockerRequestIndex(t, snapshot, "POST /images/create")
	stop := dockerRequestIndex(t, snapshot, "POST /containers/panel-web/stop")
	remove := dockerRequestIndex(t, snapshot, "DELETE /containers/panel-web")
	create := dockerRequestIndex(t, snapshot, "POST /containers/create")
	if !(pull < stop && stop < remove && remove < create) {
		t.Fatalf("expected pull before stop/remove/create, got %#v", snapshot)
	}
	if stepPull, stepStop := reconcileStepIndex(t, result.Steps, "ensure_image"), reconcileStepIndex(t, result.Steps, "replace_stop"); stepPull > stepStop {
		t.Fatalf("ensure_image step must precede replace_stop: %#v", result.Steps)
	}
}

// TestReconcilePullFailureKeepsExistingContainer verifies the failure side of
// the same contract: when the pull fails the previous container must not be
// stopped, removed or replaced.
func TestReconcilePullFailureKeepsExistingContainer(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path)
		mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"Id":"container-old","Name":"/panel-web","Config":{"Image":"example/web:0","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"1","panel.application.spec.hash":"old-hash"}},"HostConfig":{"NetworkMode":"panel-apps"},"State":{"Status":"running","Running":true,"StartedAt":"2026-01-01T00:00:00Z"}}`)
		case r.Method == http.MethodPost && r.URL.Path == "/images/create":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"message":"pull access denied"}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	httpClient := server.Client()
	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: httpClient, pullClient: httpClient}}
	result, err := rt.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-pull-fail-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "new-hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "new-hash"},
	})
	if err == nil {
		t.Fatal("Reconcile() error = nil, want the pull failure")
	}
	if result.ErrorCode != "image_pull_failed" || result.ErrorClass != "registry_unavailable" {
		t.Fatalf("result = %#v, want image_pull_failed/registry_unavailable", result)
	}
	mu.Lock()
	snapshot := append([]string(nil), calls...)
	mu.Unlock()
	for _, call := range snapshot {
		if strings.Contains(call, "/stop") || strings.HasPrefix(call, "DELETE /containers/") ||
			strings.Contains(call, "/containers/create") || strings.Contains(call, "/start") {
			t.Fatalf("old container must not be touched after a failed pull, got %#v", snapshot)
		}
	}
	if reconcileStepIndex(t, result.Steps, "ensure_image") < 0 {
		t.Fatalf("steps = %#v, want a recorded ensure_image attempt", result.Steps)
	}
	for _, step := range result.Steps {
		if step.Name == "replace_stop" || step.Name == "replace_remove" {
			t.Fatalf("failed pull must not record replace steps: %#v", result.Steps)
		}
	}
}

// TestReconcileFirstInstallPullsBeforeCreate keeps the no-container path intact:
// there is nothing to stop or remove, and the image is still pulled first.
func TestReconcileFirstInstallPullsBeforeCreate(t *testing.T) {
	var mu sync.Mutex
	var calls []string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		mu.Lock()
		calls = append(calls, r.Method+" "+r.URL.Path)
		mu.Unlock()
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			w.WriteHeader(http.StatusNotFound)
			_, _ = io.WriteString(w, `{"message":"No such container"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/images/create":
			w.WriteHeader(http.StatusOK)
		case r.Method == http.MethodGet && r.URL.Path == "/networks/"+managedBridgeNetwork:
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"Name":"panel-apps"}`)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
			w.WriteHeader(http.StatusInternalServerError)
			_, _ = io.WriteString(w, `{"message":"create refused"}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	httpClient := server.Client()
	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: httpClient, pullClient: httpClient}}
	result, err := rt.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-first-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 1, DesiredSpecHash: "hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 1, SpecHash: "hash"},
	})
	if err == nil {
		t.Fatal("Reconcile() error = nil, want the create failure to stop the apply")
	}
	if result.ErrorCode != "create_container_failed" {
		t.Fatalf("ErrorCode = %q, want create_container_failed", result.ErrorCode)
	}
	mu.Lock()
	snapshot := append([]string(nil), calls...)
	mu.Unlock()
	pull := dockerRequestIndex(t, snapshot, "POST /images/create")
	create := dockerRequestIndex(t, snapshot, "POST /containers/create")
	if pull > create {
		t.Fatalf("first install must pull before create, got %#v", snapshot)
	}
	for _, call := range snapshot {
		if strings.Contains(call, "/stop") || strings.HasPrefix(call, "DELETE /containers/") {
			t.Fatalf("first install has no old container to stop/remove, got %#v", snapshot)
		}
	}
}

func TestReconcileReportsObservedImageDigestFromContainerImageID(t *testing.T) {
	startedAt := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano)
	for _, tc := range []struct {
		name          string
		imageResponse string
		imageStatus   int
		wantDigest    string
	}{
		{
			name:          "resolved from RepoDigests",
			imageStatus:   http.StatusOK,
			imageResponse: `{"Id":"sha256:image-1","RepoTags":["example/web:1"],"RepoDigests":["example/web@sha256:feedface"]}`,
			wantDigest:    "sha256:feedface",
		},
		{
			name:          "unreadable image metadata is best effort",
			imageStatus:   http.StatusNotFound,
			imageResponse: `{"message":"No such image"}`,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var imageInspects int
			server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
					w.Header().Set("Content-Type", "application/json")
					_ = json.NewEncoder(w).Encode(map[string]any{
						"Id": "container-1", "Name": "/panel-web", "Image": "sha256:image-1",
						"Config":     map[string]any{"Image": "example/web:1", "Labels": map[string]string{"panel.application.managed": "true", "panel.application.id": "app-1", "panel.application.instance.id": "inst-1", "panel.application.generation": "2", "panel.application.spec.hash": "hash"}},
						"HostConfig": map[string]any{"NetworkMode": "panel-apps"},
						"State":      map[string]any{"Status": "running", "Running": true, "StartedAt": startedAt},
					})
				case r.Method == http.MethodGet && r.URL.Path == "/images/sha256:image-1/json":
					imageInspects++
					w.Header().Set("Content-Type", "application/json")
					w.WriteHeader(tc.imageStatus)
					_, _ = io.WriteString(w, tc.imageResponse)
				default:
					t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer server.Close()

			rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
			result, err := rt.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
				ExecutionID: "exec-digest-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "hash",
				Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "hash"},
			})
			if err != nil {
				t.Fatalf("Reconcile() error = %v", err)
			}
			if imageInspects != 1 {
				t.Fatalf("image inspect calls = %d, want 1", imageInspects)
			}
			if result.ObservedImageDigest != tc.wantDigest {
				t.Fatalf("ObservedImageDigest = %q, want %q", result.ObservedImageDigest, tc.wantDigest)
			}
		})
	}
}

func TestVerifyExecutionReportsObservedImageDigestFromContainerImageID(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
			w.Header().Set("Content-Type", "application/json")
			_ = json.NewEncoder(w).Encode(map[string]any{
				"Id": "container-1", "Name": "/panel-web", "Image": "sha256:image-1",
				"Config":     map[string]any{"Image": "example/web:1", "Labels": map[string]string{"panel.application.managed": "true", "panel.application.id": "app-1", "panel.application.instance.id": "inst-1", "panel.application.generation": "2", "panel.application.spec.hash": "hash", "panel.application.managed_files.hash": ""}},
				"HostConfig": map[string]any{"NetworkMode": "panel-apps"},
				"State":      map[string]any{"Status": "running", "Running": true, "StartedAt": "2026-01-01T00:00:00Z"},
			})
		case r.Method == http.MethodGet && r.URL.Path == "/images/sha256:image-1/json":
			w.Header().Set("Content-Type", "application/json")
			_, _ = io.WriteString(w, `{"Id":"sha256:image-1","RepoDigests":["example/web@sha256:cafebabe"]}`)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	result, matched, err := rt.VerifyExecution(context.Background(), agentcontract.RuntimeReconcileRequest{
		ExecutionID: "exec-verify-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "hash",
		Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:1", Generation: 2, SpecHash: "hash"},
	})
	if err != nil {
		t.Fatalf("VerifyExecution() error = %v", err)
	}
	if !matched {
		t.Fatalf("VerifyExecution() matched = false; result=%#v", result)
	}
	if result.ObservedImageDigest != "sha256:cafebabe" {
		t.Fatalf("ObservedImageDigest = %q, want sha256:cafebabe", result.ObservedImageDigest)
	}
}

func TestDockerBindsRejectsManagedFilePathTraversal(t *testing.T) {
	root := t.TempDir()
	for _, badSource := range []string{"../../../etc", "/../../etc/passwd", ".."} {
		_, err := dockerBinds(root, appruntime.Spec{
			ApplicationID: "app-1",
			Mounts: []appruntime.Mount{{
				Type:   "managed_file",
				Source: badSource,
				Target: "/etc/leak",
			}},
		})
		if err == nil {
			t.Fatalf("dockerBinds(%q) succeeded, want path traversal error", badSource)
		}
	}
}

func TestWriteManagedArchiveEntryEnforcesMaxBytes(t *testing.T) {
	targetDir := t.TempDir()
	_, _, err := writeManagedArchiveEntry(targetDir, "bomb.txt", 0o600, strings.NewReader("0123456789abcdef"), 8, managedArchiveOwner{})
	if err == nil {
		t.Fatal("expected writeManagedArchiveEntry to reject payload exceeding maxBytes")
	}
	if _, statErr := os.Stat(filepath.Join(targetDir, "bomb.txt")); !os.IsNotExist(statErr) {
		t.Fatalf("oversized archive entry should be removed, statErr=%v", statErr)
	}
}

func TestReconcileOldImageCleanup(t *testing.T) {
	const (
		oldImageID = "sha256:old-image-id"
		newImageID = "sha256:new-image-id"
	)
	for _, tc := range []struct {
		name           string
		newImageID     string
		newRunning     bool
		containersJSON string
		deleteStatus   int
		wantDelete     bool
		wantStep       bool
		wantErr        bool
	}{
		{
			name:           "deletes unused old image after verified replace",
			newImageID:     newImageID,
			newRunning:     true,
			containersJSON: `[{"Id":"container-new","Names":["/panel-web"],"Image":"example/web:2","ImageID":"` + newImageID + `","State":"running"}]`,
			deleteStatus:   http.StatusOK,
			wantDelete:     true,
			wantStep:       true,
		},
		{
			name:           "keeps old image when another container uses it",
			newImageID:     newImageID,
			newRunning:     true,
			containersJSON: `[{"Id":"container-new","ImageID":"` + newImageID + `"},{"Id":"container-other","ImageID":"` + oldImageID + `"}]`,
			deleteStatus:   http.StatusOK,
			wantDelete:     false,
			wantStep:       true,
		},
		{
			name:           "best-effort ignores delete conflict or server error",
			newImageID:     newImageID,
			newRunning:     true,
			containersJSON: `[{"Id":"container-new","ImageID":"` + newImageID + `"}]`,
			deleteStatus:   http.StatusConflict,
			wantDelete:     true,
			wantStep:       true,
		},
		{
			name:           "does not delete old image when verify fails",
			newImageID:     newImageID,
			newRunning:     false,
			containersJSON: `[]`,
			deleteStatus:   http.StatusOK,
			wantDelete:     false,
			wantStep:       false,
			wantErr:        true,
		},
		{
			name:           "skips cleanup when image ID is unchanged",
			newImageID:     oldImageID,
			newRunning:     true,
			containersJSON: `[{"Id":"container-new","ImageID":"` + oldImageID + `"}]`,
			deleteStatus:   http.StatusOK,
			wantDelete:     false,
			wantStep:       false,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var mu sync.Mutex
				var deleted []string
				created := false
				jsonResp := func(status int, body string) *http.Response {
					return &http.Response{
						StatusCode: status,
						Status:     fmt.Sprintf("%d %s", status, http.StatusText(status)),
						Header:     http.Header{"Content-Type": []string{"application/json"}},
						Body:       io.NopCloser(strings.NewReader(body)),
					}
				}
				startedAt := time.Now().UTC().Add(-time.Minute).Format(time.RFC3339Nano)
				httpClient := &http.Client{Transport: startupDockerTransport(func(r *http.Request) (*http.Response, error) {
					switch {
					case r.Method == http.MethodGet && r.URL.Path == "/containers/panel-web/json":
						if !created {
							return jsonResp(http.StatusOK, `{"Id":"container-old","Name":"/panel-web","Image":"`+oldImageID+`","Config":{"Image":"example/web:1","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"1","panel.application.spec.hash":"old-hash"}},"HostConfig":{"NetworkMode":"panel-apps"},"State":{"Status":"running","Running":true,"StartedAt":"`+startedAt+`"}}`), nil
						}
						state := `{"Status":"exited","Running":false,"ExitCode":1,"StartedAt":"` + startedAt + `","FinishedAt":"` + startedAt + `"}`
						if tc.newRunning {
							state = `{"Status":"running","Running":true,"StartedAt":"` + startedAt + `"}`
						}
						return jsonResp(http.StatusOK, `{"Id":"container-new","Name":"/panel-web","Image":"`+tc.newImageID+`","Config":{"Image":"example/web:2","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"2","panel.application.spec.hash":"new-hash"}},"HostConfig":{"NetworkMode":"panel-apps"},"State":`+state+`}`), nil
					case r.Method == http.MethodGet && r.URL.Path == "/containers/container-new/json":
						state := `{"Status":"exited","Running":false,"ExitCode":1,"StartedAt":"` + startedAt + `","FinishedAt":"` + startedAt + `"}`
						if tc.newRunning {
							state = `{"Status":"running","Running":true,"StartedAt":"` + startedAt + `"}`
						}
						return jsonResp(http.StatusOK, `{"Id":"container-new","Name":"/panel-web","Image":"`+tc.newImageID+`","Config":{"Image":"example/web:2","Labels":{"panel.application.managed":"true","panel.application.id":"app-1","panel.application.instance.id":"inst-1","panel.application.generation":"2","panel.application.spec.hash":"new-hash"}},"HostConfig":{"NetworkMode":"panel-apps"},"State":`+state+`}`), nil
					case r.Method == http.MethodPost && r.URL.Path == "/images/create":
						return jsonResp(http.StatusOK, `{"status":"Pull complete"}`), nil
					case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/images/") && strings.HasSuffix(r.URL.Path, "/json"):
						return jsonResp(http.StatusOK, `{"Id":"`+tc.newImageID+`","RepoDigests":["example/web@sha256:newdigest"]}`), nil
					case r.Method == http.MethodPost && r.URL.Path == "/containers/panel-web/stop":
						return jsonResp(http.StatusNoContent, ``), nil
					case r.Method == http.MethodDelete && r.URL.Path == "/containers/panel-web":
						return jsonResp(http.StatusNoContent, ``), nil
					case r.Method == http.MethodGet && r.URL.Path == "/networks/"+managedBridgeNetwork:
						return jsonResp(http.StatusOK, `{"Name":"panel-apps"}`), nil
					case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
						created = true
						return jsonResp(http.StatusCreated, `{"Id":"container-new"}`), nil
					case r.Method == http.MethodPost && r.URL.Path == "/containers/container-new/start":
						return jsonResp(http.StatusNoContent, ``), nil
					case r.Method == http.MethodGet && r.URL.Path == "/containers/container-new/logs":
						return jsonResp(http.StatusOK, ``), nil
					case r.Method == http.MethodGet && r.URL.Path == "/containers/json":
						return jsonResp(http.StatusOK, tc.containersJSON), nil
					case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/images/"):
						id, _ := url.PathUnescape(strings.TrimPrefix(r.URL.Path, "/images/"))
						mu.Lock()
						deleted = append(deleted, id)
						mu.Unlock()
						return jsonResp(tc.deleteStatus, `{}`), nil
					default:
						return jsonResp(http.StatusNotFound, `{"message":"not found"}`), nil
					}
				})}

				rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: "http://docker", client: httpClient, pullClient: httpClient}}
				result, err := rt.Reconcile(context.Background(), agentcontract.RuntimeReconcileRequest{
					ExecutionID: "exec-cleanup-1", ApplicationID: "app-1", InstanceID: "inst-1", Action: "apply", DesiredGeneration: 2, DesiredSpecHash: "new-hash",
					Spec: appruntime.Spec{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-web", Image: "example/web:2", Generation: 2, SpecHash: "new-hash"},
				})
				if (err != nil) != tc.wantErr {
					t.Fatalf("Reconcile() error = %v, wantErr=%v (result=%#v)", err, tc.wantErr, result)
				}
				hasStep := false
				for _, step := range result.Steps {
					if step.Name == "cleanup_old_image" {
						hasStep = true
						break
					}
				}
				if hasStep != tc.wantStep {
					t.Fatalf("cleanup_old_image step present = %v, want %v (steps=%#v)", hasStep, tc.wantStep, result.Steps)
				}
				mu.Lock()
				gotDeleted := append([]string(nil), deleted...)
				mu.Unlock()
				if tc.wantDelete {
					if len(gotDeleted) != 1 || gotDeleted[0] != oldImageID {
						t.Fatalf("deleted images = %v, want [%s]", gotDeleted, oldImageID)
					}
				} else if len(gotDeleted) != 0 {
					t.Fatalf("deleted images = %v, want none", gotDeleted)
				}
			})
		})
	}
}

func TestPullImageWithOptionsOldImageCleanup(t *testing.T) {
	const (
		oldImageID = "sha256:pull-old"
		newImageID = "sha256:pull-new"
	)
	for _, tc := range []struct {
		name           string
		containersJSON string
		wantDelete     bool
	}{
		{
			name:           "deletes unused old image after tag updates",
			containersJSON: `[{"Id":"c1","ImageID":"` + newImageID + `"}]`,
			wantDelete:     true,
		},
		{
			name:           "keeps old image still referenced by a container",
			containersJSON: `[{"Id":"c1","ImageID":"` + oldImageID + `"}]`,
			wantDelete:     false,
		},
	} {
		t.Run(tc.name, func(t *testing.T) {
			pulled := false
			var deleted []string
			dockerSrv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				switch {
				case r.Method == http.MethodGet && strings.HasPrefix(r.URL.Path, "/images/") && strings.HasSuffix(r.URL.Path, "/json"):
					w.Header().Set("Content-Type", "application/json")
					id := oldImageID
					if pulled {
						id = newImageID
					}
					_, _ = io.WriteString(w, `{"Id":"`+id+`"}`)
				case r.Method == http.MethodPost && r.URL.Path == "/images/create":
					pulled = true
					w.WriteHeader(http.StatusOK)
					_, _ = io.WriteString(w, `{"status":"Pull complete"}`+"\n")
				case r.Method == http.MethodGet && r.URL.Path == "/containers/json":
					w.Header().Set("Content-Type", "application/json")
					_, _ = io.WriteString(w, tc.containersJSON)
				case r.Method == http.MethodDelete && strings.HasPrefix(r.URL.Path, "/images/"):
					id, _ := url.PathUnescape(strings.TrimPrefix(r.URL.Path, "/images/"))
					deleted = append(deleted, id)
					w.WriteHeader(http.StatusOK)
				default:
					t.Errorf("unexpected docker request: %s %s", r.Method, r.URL.String())
					w.WriteHeader(http.StatusNotFound)
				}
			}))
			defer dockerSrv.Close()

			rt := &LocalRuntime{
				root:   t.TempDir(),
				client: &dockerAPIClient{host: dockerSrv.URL, client: dockerSrv.Client(), pullClient: dockerSrv.Client()},
			}
			if err := rt.PullImageWithOptions(context.Background(), "nginx", nil); err != nil {
				t.Fatalf("PullImageWithOptions() error = %v", err)
			}
			if tc.wantDelete {
				if len(deleted) != 1 || deleted[0] != oldImageID {
					t.Fatalf("deleted = %v, want [%s]", deleted, oldImageID)
				}
			} else if len(deleted) != 0 {
				t.Fatalf("deleted = %v, want none", deleted)
			}
		})
	}
}
