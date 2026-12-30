package rpc

import (
	"context"
	"crypto/rand"
	"crypto/rsa"
	"crypto/x509"
	"encoding/pem"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	agentgatewayauth "panel/internal/agent/gatewayauth"
	agentpb "panel/internal/agent/pb"

	"google.golang.org/grpc"
)

type gatewayReportTestStream struct {
	grpc.ServerStream
	ctx    context.Context
	recvCh chan *agentpb.AgentReportControl
	sendCh chan *agentpb.AgentReport
}

func (s *gatewayReportTestStream) Context() context.Context {
	return s.ctx
}

func (s *gatewayReportTestStream) Recv() (*agentpb.AgentReportControl, error) {
	select {
	case msg := <-s.recvCh:
		return msg, nil
	case <-s.ctx.Done():
		return nil, s.ctx.Err()
	}
}

func (s *gatewayReportTestStream) Send(report *agentpb.AgentReport) error {
	select {
	case s.sendCh <- report:
		return nil
	case <-s.ctx.Done():
		return s.ctx.Err()
	}
}

func testGatewayAuthPBConfig(t *testing.T) *agentpb.AgentGatewayAuthConfig {
	t.Helper()
	key, err := rsa.GenerateKey(rand.Reader, 2048)
	if err != nil {
		t.Fatal(err)
	}
	der, err := x509.MarshalPKIXPublicKey(&key.PublicKey)
	if err != nil {
		t.Fatal(err)
	}
	publicPEM := string(pem.EncodeToMemory(&pem.Block{Type: "PUBLIC KEY", Bytes: der}))
	return &agentpb.AgentGatewayAuthConfig{
		PolicyHash: "policy-1",
		Routes: []*agentpb.AgentGatewayAuthRoute{{
			Domain:        "ops.example.com",
			AuthVer:       2,
			StrictOffline: false,
			CookieName:    "__Host-PGW-0123456789ab",
		}},
		Keys:              []*agentpb.AgentGatewayAuthKey{{Kid: "kid-1", PublicKeyPem: publicPEM}},
		RevokedJtis:       []string{"jti-revoked"},
		PanelTimeUnix:     time.Now().Unix(),
		PanelAuthorizeUrl: "https://panel.example.com/api/v1/gateway-auth/authorize",
	}
}

func TestHandlerReportAppliesGatewayConfigAndAnswersRequests(t *testing.T) {
	service := agentgatewayauth.NewService()
	handler := &Handler{reports: newIsolatedReportHub(t, okReportCollector{}, nil), gatewayAuth: service}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	stream := &gatewayReportTestStream{
		ctx:    ctx,
		recvCh: make(chan *agentpb.AgentReportControl, 8),
		sendCh: make(chan *agentpb.AgentReport, 16),
	}
	stream.recvCh <- &agentpb.AgentReportControl{
		ServerId:    "server-1",
		GatewayAuth: testGatewayAuthPBConfig(t),
	}
	reportDone := make(chan error, 1)
	go func() { reportDone <- handler.Report(stream) }()

	// The first ApplyConfig must produce an ACK carrying the applied route
	// version and policy hash.
	ack := waitForGatewayReport(t, stream.sendCh, func(report *agentpb.AgentReport) bool {
		return report.GatewayAuth != nil && report.GatewayAuth.Ack != nil
	})
	if ack.GatewayAuth.Ack.PolicyHash != "policy-1" || ack.GatewayAuth.Ack.Error != "" ||
		len(ack.GatewayAuth.Ack.Applied) != 1 ||
		ack.GatewayAuth.Ack.Applied[0].Domain != "ops.example.com" || ack.GatewayAuth.Ack.Applied[0].AuthVer != 2 {
		t.Fatalf("ack = %#v", ack.GatewayAuth.Ack)
	}

	// Trigger a create_transaction request through the local Unix socket HTTP
	// handler; the Handler.Report loop must send it on the stream and deliver
	// the Panel response back to the waiting HTTP request.
	request := httptest.NewRequest(http.MethodGet, "http://ops.example.com/begin-login", nil)
	request.Host = "ops.example.com"
	request.Header.Set("Accept", "text/html")
	request.Header.Set("Sec-Fetch-Mode", "navigate")
	request.Header.Set("X-Original-URI", "/d/42?range=1h")
	request.Header.Set("X-Original-Method", "GET")
	recorder := httptest.NewRecorder()
	httpDone := make(chan struct{})
	go func() {
		agentgatewayauth.NewServer(service, "").Handler().ServeHTTP(recorder, request)
		close(httpDone)
	}()

	requestReport := waitForGatewayReport(t, stream.sendCh, func(report *agentpb.AgentReport) bool {
		return report.GatewayAuth != nil && len(report.GatewayAuth.Requests) > 0
	})
	if len(requestReport.GatewayAuth.Requests) != 1 {
		t.Fatalf("requests = %#v", requestReport.GatewayAuth.Requests)
	}
	authRequest := requestReport.GatewayAuth.Requests[0]
	if authRequest.RequestId == "" || authRequest.Kind != "create_transaction" || authRequest.ServerId != "server-1" ||
		authRequest.Domain != "ops.example.com" || authRequest.OriginalUri != "/d/42?range=1h" ||
		authRequest.State == "" || authRequest.CodeChallenge == "" {
		t.Fatalf("create transaction request = %#v", authRequest)
	}
	stream.recvCh <- &agentpb.AgentReportControl{GatewayAuthResponse: &agentpb.AgentGatewayAuthResponse{
		RequestId: authRequest.RequestId,
		Ok:        true,
		TxId:      "tx-1",
	}}
	select {
	case <-httpDone:
	case <-time.After(3 * time.Second):
		t.Fatal("HTTP begin-login handler did not finish after Panel response")
	}
	if recorder.Code != http.StatusFound {
		t.Fatalf("begin-login status = %d, body = %q", recorder.Code, recorder.Body.String())
	}
	if location := recorder.Header().Get("Location"); location != "https://panel.example.com/api/v1/gateway-auth/authorize?tx_id=tx-1" {
		t.Fatalf("location = %q", location)
	}
	if !strings.Contains(strings.Join(recorder.Header().Values("Set-Cookie"), "\n"), "__Host-PGW-Txn=") {
		t.Fatalf("missing transaction cookie: %v", recorder.Header().Values("Set-Cookie"))
	}
	cancel()
	select {
	case <-reportDone:
	case <-time.After(3 * time.Second):
		t.Fatal("Handler.Report did not return after stream cancellation")
	}
}

func TestHandlerReportFailsPendingGatewayRequestOnDisconnect(t *testing.T) {
	service := agentgatewayauth.NewService()
	handler := &Handler{reports: newIsolatedReportHub(t, okReportCollector{}, nil), gatewayAuth: service}
	ctx, cancel := context.WithCancel(context.Background())
	stream := &gatewayReportTestStream{
		ctx:    ctx,
		recvCh: make(chan *agentpb.AgentReportControl, 8),
		sendCh: make(chan *agentpb.AgentReport, 16),
	}
	stream.recvCh <- &agentpb.AgentReportControl{
		ServerId:    "server-1",
		GatewayAuth: testGatewayAuthPBConfig(t),
	}
	reportDone := make(chan error, 1)
	go func() { reportDone <- handler.Report(stream) }()
	waitForGatewayReport(t, stream.sendCh, func(report *agentpb.AgentReport) bool {
		return report.GatewayAuth != nil && report.GatewayAuth.Ack != nil
	})

	request := httptest.NewRequest(http.MethodGet, "http://ops.example.com/begin-login", nil)
	request.Host = "ops.example.com"
	request.Header.Set("Accept", "text/html")
	request.Header.Set("Sec-Fetch-Mode", "navigate")
	request.Header.Set("X-Original-URI", "/d/42")
	request.Header.Set("X-Original-Method", "GET")
	recorder := httptest.NewRecorder()
	httpDone := make(chan struct{})
	go func() {
		agentgatewayauth.NewServer(service, "").Handler().ServeHTTP(recorder, request)
		close(httpDone)
	}()
	waitForGatewayReport(t, stream.sendCh, func(report *agentpb.AgentReport) bool {
		return report.GatewayAuth != nil && len(report.GatewayAuth.Requests) > 0
	})
	// Disconnect the report stream without answering the pending request.
	cancel()
	select {
	case <-reportDone:
	case <-time.After(3 * time.Second):
		t.Fatal("Handler.Report did not return after disconnect")
	}
	select {
	case <-httpDone:
	case <-time.After(3 * time.Second):
		t.Fatal("pending gateway request was not failed on stream disconnect")
	}
	if recorder.Code != http.StatusServiceUnavailable {
		t.Fatalf("begin-login after disconnect status = %d, want 503", recorder.Code)
	}
}

func waitForGatewayReport(t *testing.T, reports <-chan *agentpb.AgentReport, match func(*agentpb.AgentReport) bool) *agentpb.AgentReport {
	t.Helper()
	timeout := time.After(3 * time.Second)
	for {
		select {
		case report := <-reports:
			if match(report) {
				return report
			}
		case <-timeout:
			t.Fatal("timed out waiting for gateway auth report")
		}
	}
}
