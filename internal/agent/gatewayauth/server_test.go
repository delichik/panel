package gatewayauth

import (
	"context"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"testing"
	"time"
)

func unixHTTPClient(socketPath string) *http.Client {
	return &http.Client{
		Timeout: 3 * time.Second,
		Transport: &http.Transport{
			DialContext: func(ctx context.Context, _, _ string) (net.Conn, error) {
				var dialer net.Dialer
				return dialer.DialContext(ctx, "unix", socketPath)
			},
		},
	}
}

func TestServerServesOverUnixSocketAndRemovesSocketOnClose(t *testing.T) {
	dir, err := os.MkdirTemp("", "pgw")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	socketPath := filepath.Join(dir, "run", "auth.sock")
	server := NewServer(NewService(), socketPath)
	if err := server.Start(); err != nil {
		t.Fatalf("Start: %v", err)
	}
	if runtime.GOOS != "windows" {
		dirInfo, err := os.Stat(filepath.Dir(socketPath))
		if err != nil {
			t.Fatal(err)
		}
		if dirInfo.Mode().Perm() != SocketDirMode {
			t.Fatalf("socket directory mode = %o, want %o", dirInfo.Mode().Perm(), SocketDirMode)
		}
		socketInfo, err := os.Stat(socketPath)
		if err != nil {
			t.Fatal(err)
		}
		if socketInfo.Mode()&os.ModeSocket == 0 {
			t.Fatalf("socket path mode = %v, want socket", socketInfo.Mode())
		}
		if socketInfo.Mode().Perm() != SocketMode {
			t.Fatalf("socket mode = %o, want %o", socketInfo.Mode().Perm(), SocketMode)
		}
	}
	client := unixHTTPClient(socketPath)
	response, err := client.Get("http://gateway/verify")
	if err != nil {
		t.Fatalf("GET /verify: %v", err)
	}
	body, _ := io.ReadAll(response.Body)
	response.Body.Close()
	if response.StatusCode != http.StatusServiceUnavailable || len(body) != 0 {
		t.Fatalf("/verify without policy = %d %q, want 503 empty", response.StatusCode, body)
	}
	response, err = client.Get("http://gateway/other")
	if err != nil {
		t.Fatalf("GET /other: %v", err)
	}
	response.Body.Close()
	if response.StatusCode != http.StatusNotFound {
		t.Fatalf("/other status = %d, want 404", response.StatusCode)
	}

	if err := server.Close(); err != nil {
		t.Fatalf("Close: %v", err)
	}
	if _, err := os.Lstat(socketPath); !os.IsNotExist(err) {
		t.Fatalf("socket still exists after Close: %v", err)
	}
	// Restarting on the same path must work and Close must be idempotent.
	server2 := NewServer(NewService(), socketPath)
	if err := server2.Start(); err != nil {
		t.Fatalf("restart Start: %v", err)
	}
	if err := server2.Close(); err != nil {
		t.Fatalf("restart Close: %v", err)
	}
	if err := server2.Close(); err != nil {
		t.Fatalf("second Close: %v", err)
	}
}

func TestServerStartRejectsNonSocketPath(t *testing.T) {
	dir, err := os.MkdirTemp("", "pgw")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	socketPath := filepath.Join(dir, "auth.sock")
	if err := os.WriteFile(socketPath, []byte("not a socket"), 0o600); err != nil {
		t.Fatal(err)
	}
	server := NewServer(NewService(), socketPath)
	if err := server.Start(); err == nil {
		t.Fatal("Start succeeded on a regular file path")
	}
	if data, err := os.ReadFile(socketPath); err != nil || string(data) != "not a socket" {
		t.Fatalf("Start must not clobber an existing regular file: %q %v", data, err)
	}
}

func TestServerStartFailsWhenDirectoryCannotBeCreated(t *testing.T) {
	dir, err := os.MkdirTemp("", "pgw")
	if err != nil {
		t.Fatal(err)
	}
	defer os.RemoveAll(dir)
	blocker := filepath.Join(dir, "blocked")
	if err := os.WriteFile(blocker, []byte("x"), 0o600); err != nil {
		t.Fatal(err)
	}
	server := NewServer(NewService(), filepath.Join(blocker, "auth.sock"))
	if err := server.Start(); err == nil {
		t.Fatal("Start should fail when the socket directory cannot be created")
	}
}
