package client

import (
	"context"
	"net"
	"sync"
	"testing"
	"time"

	agentpb "panel/internal/agent/pb"

	"google.golang.org/grpc"
	"google.golang.org/protobuf/types/known/timestamppb"
)

type gatewayAuthReportServerStub struct {
	agentpb.UnimplementedAgentReportServiceServer
	mu           sync.Mutex
	controls     []*agentpb.AgentReportControl
	responses    chan *agentpb.AgentGatewayAuthResponse
	firstControl chan struct{}
	mode         string
}

func (s *gatewayAuthReportServerStub) record(control *agentpb.AgentReportControl) {
	s.mu.Lock()
	s.controls = append(s.controls, control)
	s.mu.Unlock()
	if control.GatewayAuth != nil {
		select {
		case s.firstControl <- struct{}{}:
		default:
		}
	}
}

func (s *gatewayAuthReportServerStub) snapshotControls() []*agentpb.AgentReportControl {
	s.mu.Lock()
	defer s.mu.Unlock()
	return append([]*agentpb.AgentReportControl(nil), s.controls...)
}

func (s *gatewayAuthReportServerStub) Report(stream agentpb.AgentReportService_ReportServer) error {
	first, err := stream.Recv()
	if err != nil {
		return err
	}
	s.record(first)
	switch s.mode {
	case "quiet":
		<-stream.Context().Done()
		return nil
	case "old":
		if err := stream.Send(&agentpb.AgentReport{
			SampleAt: timestamppb.New(time.Now().UTC()),
			Reason:   "gateway_auth",
			GatewayAuth: &agentpb.AgentGatewayAuthReport{Requests: []*agentpb.AgentGatewayAuthRequest{{
				RequestId: "req-old", Kind: "create_transaction", ServerId: "server-1", Domain: "ops.example.com",
				OriginalUri: "/d/42", State: "state-old", CodeChallenge: "challenge-old",
			}}},
		}); err != nil {
			return err
		}
		for {
			msg, err := stream.Recv()
			if err != nil {
				return nil
			}
			s.record(msg)
			if msg.GatewayAuthResponse != nil {
				s.responses <- msg.GatewayAuthResponse
				<-stream.Context().Done()
				return nil
			}
		}
	default:
		if err := stream.Send(&agentpb.AgentReport{
			SampleAt: timestamppb.New(time.Now().UTC()),
			Reason:   "gateway_auth",
			GatewayAuth: &agentpb.AgentGatewayAuthReport{Requests: []*agentpb.AgentGatewayAuthRequest{
				{
					RequestId: "req-1", Kind: "create_transaction", ServerId: "server-1", Domain: "ops.example.com",
					OriginalUri: "/d/42?range=1h", State: "state-1", CodeChallenge: "challenge-1",
				},
				{
					RequestId: "req-2", Kind: "redeem_code", ServerId: "server-1", Domain: "ops.example.com",
					TxId: "tx-2", State: "state-2", Code: "code-2", CodeVerifier: "verifier-2",
				},
			}},
		}); err != nil {
			return err
		}
		received := 0
		for received < 2 {
			msg, err := stream.Recv()
			if err != nil {
				return nil
			}
			s.record(msg)
			if msg.GatewayAuthResponse != nil {
				s.responses <- msg.GatewayAuthResponse
				received++
			}
		}
		if err := stream.Send(&agentpb.AgentReport{
			SampleAt: timestamppb.New(time.Now().UTC()),
			Reason:   "gateway_auth",
			GatewayAuth: &agentpb.AgentGatewayAuthReport{Ack: &agentpb.AgentGatewayAuthAck{
				PolicyHash: "policy-1",
				Applied:    []*agentpb.AgentGatewayAuthAppliedVersion{{Domain: "ops.example.com", AuthVer: 3}},
				Error:      "",
			}},
		}); err != nil {
			return err
		}
		<-stream.Context().Done()
		return nil
	}
}

func startGatewayAuthReportServer(t *testing.T, stub *gatewayAuthReportServerStub) (string, func()) {
	t.Helper()
	listener, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	server := grpc.NewServer()
	agentpb.RegisterAgentReportServiceServer(server, stub)
	go func() { _ = server.Serve(listener) }()
	stop := func() {
		server.Stop()
		_ = listener.Close()
	}
	return "http://" + listener.Addr().String(), stop
}

func testGatewayAuthReportConfig() *GatewayAuthReportConfig {
	return &GatewayAuthReportConfig{
		PolicyHash: "policy-1",
		Routes: []GatewayAuthRouteConfig{
			{Domain: "ops.example.com", AuthVer: 3, StrictOffline: true, CookieName: "__Host-PGW-0123456789ab"},
		},
		Keys: []GatewayAuthKey{
			{KID: "kid-1", PublicKeyPEM: "-----BEGIN PUBLIC KEY-----\nMIIB\n-----END PUBLIC KEY-----\n"},
		},
		RevokedJTIs:       []string{"jti-revoked"},
		PanelAuthorizeURL: "https://panel.example.com/api/v1/gateway-auth/authorize",
	}
}

func TestStreamReportsWithGatewayAuthSendsResponsesAndDecodesAck(t *testing.T) {
	stub := &gatewayAuthReportServerStub{
		mode:         "gateway",
		responses:    make(chan *agentpb.AgentGatewayAuthResponse, 4),
		firstControl: make(chan struct{}, 4),
	}
	endpoint, stop := startGatewayAuthReportServer(t, stub)
	defer stop()
	client := &GRPCClient{timeout: 2 * time.Second}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	gatewayRequests := make(chan []GatewayAuthRequest, 1)
	ackCh := make(chan *GatewayAuthAck, 1)
	var handleReports []AgentReport
	var handleMu sync.Mutex
	handle := func(_ context.Context, report AgentReport) error {
		handleMu.Lock()
		handleReports = append(handleReports, report)
		handleMu.Unlock()
		if report.GatewayAuth != nil && report.GatewayAuth.Ack != nil {
			select {
			case ackCh <- report.GatewayAuth.Ack:
			default:
			}
		}
		return nil
	}
	gatewayHandle := func(_ context.Context, requests []GatewayAuthRequest) []GatewayAuthResponse {
		copied := append([]GatewayAuthRequest(nil), requests...)
		select {
		case gatewayRequests <- copied:
		default:
		}
		responses := make([]GatewayAuthResponse, 0, len(requests))
		for _, request := range requests {
			responses = append(responses, GatewayAuthResponse{
				RequestID:     request.RequestID,
				OK:            true,
				TxID:          "tx-" + request.RequestID,
				AccessToken:   "token-" + request.RequestID,
				ExpiresAtUnix: 1_800_001_800,
				AuthVer:       3,
				CookieName:    "__Host-PGW-0123456789ab",
				MaxAgeSeconds: 1800,
				RedirectURI:   "/d/42?range=1h",
			})
		}
		return responses
	}
	cfg := ReportConfig{ServerID: "server-1", MetricsIntervalSeconds: 15, GatewayAuth: testGatewayAuthReportConfig()}
	startedAt := time.Now()
	errCh := make(chan error, 1)
	go func() {
		errCh <- client.StreamReportsWithGatewayAuth(ctx, endpoint, func() ReportConfig { return cfg }, handle, gatewayHandle)
	}()

	var requests []GatewayAuthRequest
	select {
	case requests = <-gatewayRequests:
	case <-time.After(3 * time.Second):
		t.Fatal("gatewayHandle was not invoked")
	}
	if len(requests) != 2 || requests[0].RequestID != "req-1" || requests[1].RequestID != "req-2" {
		t.Fatalf("gateway requests = %#v", requests)
	}
	if requests[0].OriginalURI != "/d/42?range=1h" || requests[0].CodeChallenge != "challenge-1" {
		t.Fatalf("create transaction request = %#v", requests[0])
	}
	if requests[1].TxID != "tx-2" || requests[1].Code != "code-2" || requests[1].CodeVerifier != "verifier-2" || requests[1].Kind != "redeem_code" {
		t.Fatalf("redeem request = %#v", requests[1])
	}

	responses := map[string]*agentpb.AgentGatewayAuthResponse{}
	for index := 0; index < 2; index++ {
		select {
		case response := <-stub.responses:
			responses[response.RequestId] = response
		case <-time.After(2 * time.Second):
			t.Fatal("timed out waiting for gateway auth response")
		}
	}
	for _, requestID := range []string{"req-1", "req-2"} {
		response := responses[requestID]
		if response == nil || !response.Ok || response.TxId != "tx-"+requestID || response.AccessToken != "token-"+requestID ||
			response.ExpiresAtUnix != 1_800_001_800 || response.AuthVer != 3 ||
			response.CookieName != "__Host-PGW-0123456789ab" || response.MaxAgeSeconds != 1800 || response.RedirectUri != "/d/42?range=1h" {
			t.Fatalf("response %s = %#v", requestID, response)
		}
	}

	select {
	case ack := <-ackCh:
		if ack.PolicyHash != "policy-1" || ack.Error != "" || len(ack.Applied) != 1 ||
			ack.Applied[0].Domain != "ops.example.com" || ack.Applied[0].AuthVer != 3 {
			t.Fatalf("decoded ack = %#v", ack)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("timed out waiting for decoded ack")
	}

	controls := stub.snapshotControls()
	if len(controls) == 0 || controls[0].GatewayAuth == nil {
		t.Fatalf("first control missing gateway auth config: %#v", controls)
	}
	config := controls[0].GatewayAuth
	if config.PolicyHash != "policy-1" || len(config.Routes) != 1 || config.Routes[0].Domain != "ops.example.com" ||
		config.Routes[0].AuthVer != 3 || !config.Routes[0].StrictOffline ||
		config.Routes[0].CookieName != "__Host-PGW-0123456789ab" ||
		len(config.Keys) != 1 || config.Keys[0].Kid != "kid-1" || config.Keys[0].PublicKeyPem == "" ||
		len(config.RevokedJtis) != 1 || config.RevokedJtis[0] != "jti-revoked" ||
		config.PanelAuthorizeUrl != "https://panel.example.com/api/v1/gateway-auth/authorize" {
		t.Fatalf("gateway auth config = %#v", config)
	}
	if config.PanelTimeUnix < startedAt.Unix() || config.PanelTimeUnix > time.Now().Unix() {
		t.Fatalf("panel_time_unix = %d, want current time between %d and %d", config.PanelTimeUnix, startedAt.Unix(), time.Now().Unix())
	}

	handleMu.Lock()
	sawGatewayReport := false
	for _, report := range handleReports {
		if report.HasGatewayAuth && report.GatewayAuth != nil && len(report.GatewayAuth.Requests) == 2 {
			sawGatewayReport = true
		}
	}
	handleMu.Unlock()
	if !sawGatewayReport {
		t.Fatal("handle did not receive the decoded gateway auth report")
	}
	cancel()
	select {
	case <-errCh:
	case <-time.After(3 * time.Second):
		t.Fatal("StreamReportsWithGatewayAuth did not return after cancel")
	}
}

func TestStreamReportsWithoutGatewayHandleAnswersUnavailable(t *testing.T) {
	stub := &gatewayAuthReportServerStub{
		mode:         "old",
		responses:    make(chan *agentpb.AgentGatewayAuthResponse, 2),
		firstControl: make(chan struct{}, 2),
	}
	endpoint, stop := startGatewayAuthReportServer(t, stub)
	defer stop()
	client := &GRPCClient{timeout: 2 * time.Second}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	reportCh := make(chan AgentReport, 1)
	handle := func(_ context.Context, report AgentReport) error {
		if report.HasGatewayAuth && report.GatewayAuth != nil {
			select {
			case reportCh <- report:
			default:
			}
		}
		return nil
	}
	errCh := make(chan error, 1)
	go func() {
		errCh <- client.StreamReports(ctx, endpoint, func() ReportConfig { return ReportConfig{ServerID: "server-1"} }, handle)
	}()
	select {
	case report := <-reportCh:
		if len(report.GatewayAuth.Requests) != 1 || report.GatewayAuth.Requests[0].RequestID != "req-old" {
			t.Fatalf("decoded report = %#v", report.GatewayAuth)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("old StreamReports did not deliver the gateway auth report")
	}
	select {
	case response := <-stub.responses:
		if response.RequestId != "req-old" || response.Ok || response.Error != "gateway_auth_unavailable" {
			t.Fatalf("unavailable response = %#v", response)
		}
	case <-time.After(3 * time.Second):
		t.Fatal("old StreamReports did not answer the gateway auth request")
	}
	cancel()
	select {
	case <-errCh:
	case <-time.After(3 * time.Second):
		t.Fatal("old StreamReports did not return after cancel")
	}
}

func TestStreamReportsWithGatewayAuthDoesNotResendUnchangedConfig(t *testing.T) {
	stub := &gatewayAuthReportServerStub{
		mode:         "quiet",
		responses:    make(chan *agentpb.AgentGatewayAuthResponse, 1),
		firstControl: make(chan struct{}, 4),
	}
	endpoint, stop := startGatewayAuthReportServer(t, stub)
	defer stop()
	client := &GRPCClient{timeout: 2 * time.Second}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	cfg := ReportConfig{ServerID: "server-1", GatewayAuth: testGatewayAuthReportConfig()}
	errCh := make(chan error, 1)
	go func() {
		errCh <- client.StreamReportsWithGatewayAuth(ctx, endpoint, func() ReportConfig { return cfg }, nil, nil)
	}()
	select {
	case <-stub.firstControl:
	case <-time.After(3 * time.Second):
		t.Fatal("initial gateway auth config was not sent")
	}
	time.Sleep(1200 * time.Millisecond)
	var configControls int
	for _, control := range stub.snapshotControls() {
		if control.GatewayAuth != nil {
			configControls++
		}
	}
	if configControls != 1 {
		t.Fatalf("unchanged config was sent %d times, want 1", configControls)
	}
	cancel()
	select {
	case <-errCh:
	case <-time.After(3 * time.Second):
		t.Fatal("StreamReportsWithGatewayAuth did not return after cancel")
	}
}
