package docker

import (
	"archive/tar"
	"bytes"
	"context"
	"encoding/json"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"

	appruntime "panel/internal/modules/applications/runtime"
)

func TestNumericID(t *testing.T) {
	for _, tc := range []struct {
		value string
		want  int
		ok    bool
	}{
		{value: "1000", want: 1000, ok: true},
		{value: "0", want: 0, ok: true},
		{value: " 42 ", want: 42, ok: true},
		{value: "-1"},
		{value: "paseo"},
		{value: ""},
	} {
		got, ok := numericID(tc.value)
		if got != tc.want || ok != tc.ok {
			t.Fatalf("numericID(%q) = %d,%v want %d,%v", tc.value, got, ok, tc.want, tc.ok)
		}
	}
}

func TestLookupPasswdAndGroup(t *testing.T) {
	passwd := []byte("root:x:0:0:root:/root:/bin/sh\npaseo:x:1000:1001::/home/paseo:/bin/sh\n")
	if uid, gid, ok := lookupPasswd(passwd, "paseo"); !ok || uid != 1000 || gid != 1001 {
		t.Fatalf("lookupPasswd = %d,%d,%v", uid, gid, ok)
	}
	if _, _, ok := lookupPasswd(passwd, "missing"); ok {
		t.Fatal("missing user should not resolve")
	}
	group := []byte("root:x:0:\nstaff:x:2000:paseo\n")
	if gid, ok := lookupGroup(group, "staff"); !ok || gid != 2000 {
		t.Fatalf("lookupGroup = %d,%v", gid, ok)
	}
	if _, ok := lookupGroup(group, "missing"); ok {
		t.Fatal("missing group should not resolve")
	}
}

func TestApplyPersistentMountOwnershipAlignsImplicitMounts(t *testing.T) {
	root := t.TempDir()
	implicit := filepath.Join(root, "app-1", "persistent", "data")
	explicit := filepath.Join(root, "app-1", "persistent", "keep")
	for _, dir := range []string{implicit, explicit} {
		if err := os.MkdirAll(dir, 0o700); err != nil {
			t.Fatal(err)
		}
	}
	uid, gid := 2000, 2001
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/images/web:1/json" {
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_, _ = io.WriteString(w, `{"Id":"sha256:image-1","Config":{"User":"1000:1001"}}`)
	}))
	defer server.Close()

	var chowns []struct {
		path string
		uid  int
		gid  int
	}
	rt := &LocalRuntime{
		root:   root,
		client: &dockerAPIClient{host: server.URL, client: server.Client()},
		chownPath: func(path string, uid, gid int) error {
			chowns = append(chowns, struct {
				path string
				uid  int
				gid  int
			}{path: path, uid: uid, gid: gid})
			return nil
		},
	}
	err := rt.applyPersistentMountOwnership(context.Background(), appruntime.Spec{
		ApplicationID: "app-1",
		Image:         "web:1",
		Mounts: []appruntime.Mount{
			{Type: "persistent", Source: implicit, Target: "/data"},
			{Type: "persistent", Source: explicit, Target: "/keep", UID: &uid, GID: &gid},
		},
	})
	if err != nil {
		t.Fatalf("applyPersistentMountOwnership() error = %v", err)
	}
	if len(chowns) != 1 {
		t.Fatalf("chown calls = %#v, want only the implicit mount", chowns)
	}
	if chowns[0].path != implicit || chowns[0].uid != 1000 || chowns[0].gid != 1001 {
		t.Fatalf("chown = %#v", chowns[0])
	}
}

func TestApplyPersistentMountOwnershipSkipsExplicitAndReadOnlyMounts(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
		w.WriteHeader(http.StatusNotFound)
	}))
	defer server.Close()

	uid, gid := 2000, 2001
	rt := &LocalRuntime{
		root:   t.TempDir(),
		client: &dockerAPIClient{host: server.URL, client: server.Client()},
		chownPath: func(path string, uid, gid int) error {
			t.Fatalf("unexpected chown: %s %d:%d", path, uid, gid)
			return nil
		},
	}
	if err := rt.applyPersistentMountOwnership(context.Background(), appruntime.Spec{
		ApplicationID: "app-1",
		Image:         "web:1",
		Mounts: []appruntime.Mount{
			{Type: "persistent", Source: "/opt/panel/apps/app-1/persistent/explicit", Target: "/explicit", UID: &uid, GID: &gid},
			{Type: "persistent", Source: "/opt/panel/apps/app-1/persistent/readonly", Target: "/readonly", ReadOnly: true},
		},
	}); err != nil {
		t.Fatalf("applyPersistentMountOwnership() error = %v", err)
	}
}

func TestImageRuntimeUserIDsResolvesNamedUserAndGroup(t *testing.T) {
	var deleted bool
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/images/paseo:1/json":
			_, _ = io.WriteString(w, `{"Id":"sha256:image-2","Config":{"User":"paseo:staff"}}`)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
			var body map[string]any
			if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
				t.Errorf("decode create body: %v", err)
			}
			labels, _ := body["Labels"].(map[string]any)
			if labels[labelImageProbe] != imageUserProbeLabel {
				t.Errorf("probe label = %#v", body["Labels"])
			}
			_, _ = io.WriteString(w, `{"Id":"probe-1"}`)
		case r.Method == http.MethodGet && r.URL.Path == "/containers/probe-1/archive":
			switch r.URL.Query().Get("path") {
			case "/etc/passwd":
				_, _ = w.Write(testTarFile(t, "passwd", "paseo:x:1000:1001::/home/paseo:/bin/sh\n"))
			case "/etc/group":
				_, _ = w.Write(testTarFile(t, "group", "staff:x:2000:\n"))
			default:
				t.Errorf("archive path = %q", r.URL.Query().Get("path"))
				w.WriteHeader(http.StatusNotFound)
			}
		case r.Method == http.MethodDelete && r.URL.Path == "/containers/probe-1":
			deleted = true
			w.WriteHeader(http.StatusNoContent)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	uid, gid, ok := rt.imageRuntimeUserIDs(context.Background(), "paseo:1", "panel-paseo")
	if !ok || uid != 1000 || gid != 2000 {
		t.Fatalf("imageRuntimeUserIDs = %d,%d,%v want 1000,2000,true", uid, gid, ok)
	}
	if !deleted {
		t.Fatal("image user probe container was not removed")
	}
}

func TestImageRuntimeUserIDsSkipsRootUser(t *testing.T) {
	var inspects, creates int
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/images/web:1/json":
			inspects++
			_, _ = io.WriteString(w, `{"Id":"sha256:image-3","Config":{"User":"0"}}`)
		case r.Method == http.MethodPost && r.URL.Path == "/containers/create":
			creates++
			t.Errorf("numeric/root users must not create a probe container")
			w.WriteHeader(http.StatusInternalServerError)
		default:
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
		}
	}))
	defer server.Close()

	rt := &LocalRuntime{root: t.TempDir(), client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	if _, _, ok := rt.imageRuntimeUserIDs(context.Background(), "web:1", "panel-web"); ok {
		t.Fatal("root user must not trigger ownership alignment")
	}
	if inspects != 1 || creates != 0 {
		t.Fatalf("inspects=%d creates=%d", inspects, creates)
	}
}

func testTarFile(t *testing.T, name, content string) []byte {
	t.Helper()
	var buf bytes.Buffer
	writer := tar.NewWriter(&buf)
	if err := writer.WriteHeader(&tar.Header{Name: name, Mode: 0o644, Size: int64(len(content)), Typeflag: tar.TypeReg}); err != nil {
		t.Fatal(err)
	}
	if _, err := writer.Write([]byte(content)); err != nil {
		t.Fatal(err)
	}
	if err := writer.Close(); err != nil {
		t.Fatal(err)
	}
	return buf.Bytes()
}
