package docker

import (
	"context"
	"encoding/json"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
)

func TestOpenHTTPTunnelValidatesContainerAndDialsPort(t *testing.T) {
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	port := listener.Addr().(*net.TCPAddr).Port
	accepted := make(chan net.Conn, 1)
	go func() {
		conn, err := listener.Accept()
		if err == nil {
			accepted <- conn
		}
	}()

	labels := map[string]string{
		"panel.application.managed":     "true",
		"panel.application.id":          "app-1",
		"panel.application.instance.id": "inst-1",
	}
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method != http.MethodGet || r.URL.Path != "/containers/panel-app/json" {
			t.Errorf("unexpected Docker request: %s %s", r.Method, r.URL.Path)
			w.WriteHeader(http.StatusNotFound)
			return
		}
		_ = json.NewEncoder(w).Encode(map[string]any{
			"Id":     "container-1",
			"Name":   "/panel-app",
			"Config": map[string]any{"Labels": labels},
			"State":  map[string]any{"Running": true, "Pid": 12},
			"NetworkSettings": map[string]any{
				"Networks": map[string]any{
					managedBridgeNetwork: map[string]any{"IPAddress": "127.0.0.1"},
				},
			},
		})
	}))
	defer server.Close()

	rt := &LocalRuntime{client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	conn, err := rt.OpenHTTPTunnel(context.Background(), "app-1", "inst-1", "panel-app", port)
	if err != nil {
		t.Fatalf("OpenHTTPTunnel() error = %v", err)
	}
	conn.Close()
	peered := <-accepted
	peered.Close()

	if _, err := rt.OpenHTTPTunnel(context.Background(), "app-other", "inst-1", "panel-app", port); err == nil || !strings.Contains(err.Error(), "application does not match") {
		t.Fatalf("application mismatch error = %v", err)
	}
	if _, err := rt.OpenHTTPTunnel(context.Background(), "app-1", "inst-other", "panel-app", port); err == nil || !strings.Contains(err.Error(), "instance does not match") {
		t.Fatalf("instance mismatch error = %v", err)
	}
	if _, err := rt.OpenHTTPTunnel(context.Background(), "app-1", "inst-1", "panel-app", 0); err == nil || !strings.Contains(err.Error(), "invalid container port") {
		t.Fatalf("port validation error = %v", err)
	}

	labels["panel.application.managed"] = "false"
	if _, err := rt.OpenHTTPTunnel(context.Background(), "app-1", "inst-1", "panel-app", port); err == nil || !strings.Contains(err.Error(), "not managed") {
		t.Fatalf("unmanaged container error = %v", err)
	}
}

func TestOpenHTTPTunnelRequiresRunningContainer(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_ = json.NewEncoder(w).Encode(map[string]any{
			"Id":     "container-1",
			"Config": map[string]any{"Labels": map[string]string{"panel.application.managed": "true"}},
			"State":  map[string]any{"Running": false},
		})
	}))
	defer server.Close()

	rt := &LocalRuntime{client: &dockerAPIClient{host: server.URL, client: server.Client()}}
	_, err := rt.OpenHTTPTunnel(context.Background(), "app-1", "inst-1", "panel-app", 8080)
	if err == nil || !strings.Contains(err.Error(), "not running") {
		t.Fatalf("stopped container error = %v", err)
	}
}
