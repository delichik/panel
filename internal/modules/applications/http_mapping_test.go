package applications

import (
	"bytes"
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"net/url"
	"strings"
	"sync"
	"testing"
	"time"

	agentcontract "panel/internal/agent/contract"
)

func TestParseHTTPMappingPath(t *testing.T) {
	tests := []struct {
		path     string
		id       string
		upstream string
		ok       bool
	}{
		{path: "/m/abc/", id: "abc", upstream: "/", ok: true},
		{path: "/m/abc/static/app.js", id: "abc", upstream: "/static/app.js", ok: true},
		{path: "/m/abc", id: "abc", upstream: "", ok: true},
		{path: "/m/", ok: false},
		{path: "/other/abc/", ok: false},
	}
	for _, test := range tests {
		id, upstream, ok := parseHTTPMappingPath(test.path)
		if id != test.id || upstream != test.upstream || ok != test.ok {
			t.Fatalf("parseHTTPMappingPath(%q) = (%q, %q, %v), want (%q, %q, %v)", test.path, id, upstream, ok, test.id, test.upstream, test.ok)
		}
	}
}

func TestHTTPMappingIdleExpiryAndActiveRequest(t *testing.T) {
	now := time.Now().UTC()
	service := &Service{httpMappings: map[string]*httpMapping{
		"idle": {
			HTTPMapping: HTTPMapping{ID: "idle", LastActiveAt: now.Add(-httpMappingIdleTimeout - time.Second), ExpiresAt: now.Add(time.Hour)},
		},
		"busy": {
			HTTPMapping: HTTPMapping{ID: "busy", LastActiveAt: now.Add(-httpMappingIdleTimeout - time.Second), ExpiresAt: now.Add(time.Hour)},
			active:      1,
		},
		"fresh": {
			HTTPMapping: HTTPMapping{ID: "fresh", LastActiveAt: now, ExpiresAt: now.Add(time.Hour)},
		},
	}}
	service.pruneHTTPMappingsLocked(now)
	if _, ok := service.httpMappings["idle"]; ok {
		t.Fatal("idle mapping without active requests must be pruned")
	}
	if _, ok := service.httpMappings["busy"]; !ok {
		t.Fatal("mapping with an in-flight request must not be pruned")
	}
	if _, ok := service.httpMappings["fresh"]; !ok {
		t.Fatal("recent mapping must be kept")
	}
}

func TestStripHTTPMappingCookies(t *testing.T) {
	header := http.Header{}
	header.Add("Cookie", "app=1; "+httpMappingCookieName+"=secret; theme=dark")
	stripHTTPMappingCookies(header)
	if got := header.Get("Cookie"); strings.Contains(got, httpMappingCookieName) {
		t.Fatalf("mapping cookie leaked upstream: %q", got)
	} else if !strings.Contains(got, "app=1") || !strings.Contains(got, "theme=dark") {
		t.Fatalf("upstream cookies were dropped: %q", got)
	}
}

func TestRewriteHTTPMappingHeaders(t *testing.T) {
	header := http.Header{}
	header.Set("Location", "/login?next=%2F")
	header.Add("Set-Cookie", "session=abc; Path=/; HttpOnly")
	header.Add("Set-Cookie", httpMappingCookieName+"=evil; Path=/")
	header.Set("Service-Worker-Allowed", "/")
	header.Set("Clear-Site-Data", `"*"`)
	header.Set("Strict-Transport-Security", "max-age=31536000")
	header.Set("Alt-Svc", `h3=":443"`)
	rewriteHTTPMappingHeaders(header, "/m/map-1", "panel.example")
	if got := header.Get("Location"); got != "/m/map-1/login?next=%2F" {
		t.Fatalf("Location = %q", got)
	}
	cookies := header.Values("Set-Cookie")
	if len(cookies) != 1 {
		t.Fatalf("upstream mapping cookie was not stripped: %v", cookies)
	}
	cookie := cookies[0]
	if !strings.Contains(cookie, "Path=/m/map-1/") || strings.Contains(cookie, "Domain=") {
		t.Fatalf("Set-Cookie was not scoped to the mapping: %q", cookie)
	}
	for _, name := range []string{"Service-Worker-Allowed", "Clear-Site-Data", "Strict-Transport-Security", "Alt-Svc"} {
		if value := header.Get(name); value != "" {
			t.Fatalf("%s must be stripped from proxied responses, got %q", name, value)
		}
	}
	if got := header.Get("X-Content-Type-Options"); got != "nosniff" {
		t.Fatalf("X-Content-Type-Options = %q", got)
	}
}

func TestRewriteHTTPMappingLocationProtocolRelative(t *testing.T) {
	if got := rewriteHTTPMappingLocation("//panel.example/login", "/m/map-1", "panel.example"); got != "//panel.example/m/map-1/login" {
		t.Fatalf("protocol-relative Location = %q", got)
	}
	if got := rewriteHTTPMappingLocation("//evil.example/login", "/m/map-1", "panel.example"); got != "//evil.example/login" {
		t.Fatalf("external protocol-relative Location must be kept: %q", got)
	}
}

func TestBeginHTTPMappingRequestValidatesCookieAndAccess(t *testing.T) {
	const secret = "mapping-secret"
	now := time.Now().UTC()
	denied := false
	service := &Service{httpMappings: map[string]*httpMapping{
		"map-1": {
			HTTPMapping:       HTTPMapping{ID: "map-1", ApplicationID: "app-1", LastActiveAt: now, ExpiresAt: now.Add(time.Hour)},
			UserID:            "user-1",
			SessionGeneration: 7,
			CookieSecret:      secret,
		},
	}}
	service.httpAccessValidator = func(_ context.Context, userID string, generation int64) bool {
		return !denied && userID == "user-1" && generation == 7
	}
	request := func(cookie string) *http.Request {
		req := httptest.NewRequest(http.MethodGet, "https://mapping.example/m/map-1/", nil)
		if cookie != "" {
			req.AddCookie(&http.Cookie{Name: httpMappingCookieName, Value: cookie})
		}
		return req
	}

	mapping, status, err := service.beginHTTPMappingRequest(request(secret), "map-1")
	if err != nil || status != http.StatusOK || mapping.UserID != "user-1" {
		t.Fatalf("valid request = (%+v, %d, %v)", mapping, status, err)
	}
	service.endHTTPMappingRequest("map-1")

	if _, status, _ := service.beginHTTPMappingRequest(request("wrong"), "map-1"); status != http.StatusUnauthorized {
		t.Fatalf("wrong secret status = %d", status)
	}
	if _, status, _ := service.beginHTTPMappingRequest(request(""), "map-1"); status != http.StatusUnauthorized {
		t.Fatalf("missing cookie status = %d", status)
	}
	denied = true
	if _, status, _ := service.beginHTTPMappingRequest(request(secret), "map-1"); status != http.StatusUnauthorized {
		t.Fatalf("revoked session status = %d", status)
	}
	denied = false
	service.httpAccessValidator = nil
	if _, status, _ := service.beginHTTPMappingRequest(request(secret), "map-1"); status != http.StatusUnauthorized {
		t.Fatalf("missing access validator must fail closed, status = %d", status)
	}

	service.httpMappingMu.Lock()
	service.httpMappings["map-1"].LastActiveAt = now.Add(-httpMappingIdleTimeout - time.Second)
	service.httpMappingMu.Unlock()
	if _, status, _ := service.beginHTTPMappingRequest(request(secret), "map-1"); status != http.StatusNotFound {
		t.Fatalf("idle mapping status = %d", status)
	}
}

func TestHTTPMappingExpiryCannotBeBypassedByActiveRequest(t *testing.T) {
	now := time.Now().UTC()
	service := &Service{httpMappings: map[string]*httpMapping{
		"map-1": {
			HTTPMapping:  HTTPMapping{ID: "map-1", LastActiveAt: now, ExpiresAt: now.Add(-time.Second)},
			CookieSecret: "secret",
			active:       1,
		},
	}}
	service.httpAccessValidator = func(context.Context, string, int64) bool { return true }
	req := httptest.NewRequest(http.MethodGet, "https://mapping.example/m/map-1/", nil)
	req.AddCookie(&http.Cookie{Name: httpMappingCookieName, Value: "secret"})
	if _, status, _ := service.beginHTTPMappingRequest(req, "map-1"); status != http.StatusNotFound {
		t.Fatalf("expired mapping with an in-flight request must be rejected, status = %d", status)
	}
}

func TestServeHTTPMappingLaunchIssuesScopedCookieOnce(t *testing.T) {
	now := time.Now().UTC()
	service := &Service{httpMappings: map[string]*httpMapping{}}
	mapping := &httpMapping{
		HTTPMapping:  HTTPMapping{ID: "map-1", LastActiveAt: now, ExpiresAt: now.Add(time.Hour)},
		CookieSecret: "cookie-secret",
	}
	ticket, err := issueHTTPMappingTicket(mapping, now)
	if err != nil {
		t.Fatal(err)
	}
	service.httpMappings["map-1"] = mapping

	launch := func(value string) *httptest.ResponseRecorder {
		target := "https://mapping.example/m/map-1" + httpMappingLaunchPath + "?t=" + url.QueryEscape(value)
		req := httptest.NewRequest(http.MethodGet, target, nil)
		recorder := httptest.NewRecorder()
		service.serveHTTPMappingLaunch(recorder, req, "map-1")
		return recorder
	}

	recorder := launch(ticket)
	if recorder.Code != http.StatusSeeOther {
		t.Fatalf("launch status = %d, body = %q", recorder.Code, recorder.Body.String())
	}
	cookies := recorder.Result().Cookies()
	if len(cookies) != 1 {
		t.Fatalf("launch cookies = %v", cookies)
	}
	cookie := cookies[0]
	if cookie.Name != httpMappingCookieName || cookie.Value != "cookie-secret" || cookie.Path != "/m/map-1/" || !cookie.HttpOnly {
		t.Fatalf("launch cookie = %+v", cookie)
	}
	if recorder.Header().Get("Location") != "/m/map-1/" {
		t.Fatalf("launch redirect = %q", recorder.Header().Get("Location"))
	}

	if reuse := launch(ticket); reuse.Code != http.StatusUnauthorized {
		t.Fatalf("reused ticket status = %d", reuse.Code)
	}
	if wrong := launch("wrong-ticket"); wrong.Code != http.StatusUnauthorized {
		t.Fatalf("wrong ticket status = %d", wrong.Code)
	}
}

func TestHTTPMappingLaunchTicketExpires(t *testing.T) {
	now := time.Now().UTC()
	service := &Service{httpMappings: map[string]*httpMapping{}}
	mapping := &httpMapping{
		HTTPMapping:  HTTPMapping{ID: "map-1", LastActiveAt: now, ExpiresAt: now.Add(time.Hour)},
		CookieSecret: "cookie-secret",
	}
	ticket, err := issueHTTPMappingTicket(mapping, now)
	if err != nil {
		t.Fatal(err)
	}
	mapping.TicketExpiresAt = now.Add(-time.Second)
	service.httpMappings["map-1"] = mapping

	req := httptest.NewRequest(http.MethodGet, "https://mapping.example/m/map-1"+httpMappingLaunchPath+"?t="+url.QueryEscape(ticket), nil)
	recorder := httptest.NewRecorder()
	service.serveHTTPMappingLaunch(recorder, req, "map-1")
	if recorder.Code != http.StatusUnauthorized {
		t.Fatalf("expired ticket status = %d", recorder.Code)
	}
}

func TestHTTPMappingLaunchProjection(t *testing.T) {
	launch := httpMappingLaunch("https://mapping.example", HTTPMapping{ID: "map-1", URL: "/m/map-1/"}, "ticket/1")
	if launch.URL != "https://mapping.example/m/map-1/" {
		t.Fatalf("URL = %q", launch.URL)
	}
	want := "https://mapping.example/m/map-1/.panel-http-mapping/launch?t=ticket%2F1"
	if launch.LaunchURL != want {
		t.Fatalf("LaunchURL = %q, want %q", launch.LaunchURL, want)
	}
}

func TestHTTPMappingHostMatches(t *testing.T) {
	tests := []struct {
		expected string
		actual   string
		want     bool
	}{
		{expected: "mapping.example", actual: "mapping.example", want: true},
		{expected: "mapping.example:8444", actual: "mapping.example", want: true},
		{expected: "MAPPING.Example", actual: "mapping.example:8444", want: true},
		{expected: "[::1]:8444", actual: "[::1]", want: true},
		{expected: "mapping.example", actual: "panel.example", want: false},
		{expected: "mapping.example", actual: "", want: false},
	}
	for _, test := range tests {
		if got := httpMappingHostMatches(test.expected, test.actual); got != test.want {
			t.Fatalf("httpMappingHostMatches(%q, %q) = %v, want %v", test.expected, test.actual, got, test.want)
		}
	}
}

func TestHTTPMappingTransportWritesRequestAndReadsResponse(t *testing.T) {
	tunnel := &fakeHTTPTunnel{response: "HTTP/1.1 200 OK\r\nContent-Length: 2\r\nContent-Type: text/plain\r\n\r\nok", sendDone: make(chan struct{})}
	client := &fakeTunnelClient{tunnel: tunnel}
	transport := &httpMappingTransport{
		client:   client,
		endpoint: "agent:9786",
		open:     agentcontract.RuntimeHTTPTunnelOpen{ApplicationID: "app-1", InstanceID: "inst-1", ContainerName: "panel-app", Port: 8080},
	}
	req, err := http.NewRequest(http.MethodGet, "http://container/hello?x=1", nil)
	if err != nil {
		t.Fatal(err)
	}
	req.Close = true
	resp, err := transport.RoundTrip(req)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	body, err := io.ReadAll(resp.Body)
	if err != nil {
		t.Fatal(err)
	}
	if resp.StatusCode != http.StatusOK || string(body) != "ok" {
		t.Fatalf("response = %d %q", resp.StatusCode, body)
	}
	if !client.opened || client.open.Port != 8080 || client.open.ContainerName != "panel-app" {
		t.Fatalf("tunnel open request = %+v", client.open)
	}
	sent := string(tunnel.sentBytes())
	if !strings.HasPrefix(sent, "GET /hello?x=1 HTTP/1.1\r\n") || !strings.Contains(sent, "Connection: close") {
		t.Fatalf("unexpected tunneled request:\n%s", sent)
	}
	if !tunnel.closedSend {
		t.Fatal("transport must half-close the request side after writing the request")
	}
}

type fakeTunnelClient struct {
	tunnel *fakeHTTPTunnel
	opened bool
	open   agentcontract.RuntimeHTTPTunnelOpen
}

func (c *fakeTunnelClient) OpenHTTPTunnel(_ context.Context, _ string, open agentcontract.RuntimeHTTPTunnelOpen) (agentcontract.RuntimeHTTPTunnel, error) {
	c.opened = true
	c.open = open
	return c.tunnel, nil
}

type fakeHTTPTunnel struct {
	mu         sync.Mutex
	buf        bytes.Buffer
	response   string
	sendDone   chan struct{}
	sendOnce   sync.Once
	recvCount  int
	closedSend bool
}

func (t *fakeHTTPTunnel) Send(data []byte) error {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf.Write(data)
	return nil
}

func (t *fakeHTTPTunnel) Recv() ([]byte, error) {
	<-t.sendDone
	t.mu.Lock()
	defer t.mu.Unlock()
	t.recvCount++
	if t.recvCount > 1 {
		return nil, io.EOF
	}
	return []byte(t.response), nil
}

func (t *fakeHTTPTunnel) CloseSend() error {
	t.sendOnce.Do(func() { close(t.sendDone) })
	t.mu.Lock()
	t.closedSend = true
	t.mu.Unlock()
	return nil
}

func (t *fakeHTTPTunnel) Close() error { return nil }

func (t *fakeHTTPTunnel) sentBytes() []byte {
	t.mu.Lock()
	defer t.mu.Unlock()
	return append([]byte(nil), t.buf.Bytes()...)
}
