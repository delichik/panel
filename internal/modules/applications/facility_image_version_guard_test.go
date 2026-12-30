package applications

import (
	"context"
	"testing"

	agentcontract "panel/internal/agent/contract"
	"panel/internal/agent/executionevents"
	appruntime "panel/internal/modules/applications/runtime"
	controlplane "panel/internal/orchestrator"
	"panel/internal/platform/events"
	"panel/internal/platform/logging"
)

// 入口代理镜像版本线守卫：期望 minor 从受管标签解析，实际 minor 从 Agent
// `nginx -v` 输出解析；空输出只告警不阻断（旧 Agent 升级窗口）。
func TestProxyImageVersionGuard(t *testing.T) {
	cases := []struct {
		name      string
		reference string
		version   string
		wantCode  string
	}{
		{name: "match", reference: "nginx:1.28-alpine", version: "nginx version: nginx/1.28.3", wantCode: ""},
		{name: "cross minor", reference: "nginx:1.28-alpine", version: "nginx version: nginx/1.29.0", wantCode: "image_version_line_invalid"},
		{name: "empty version unverified", reference: "nginx:1.28-alpine", version: "", wantCode: ""},
		{name: "unparsable reference", reference: "custom-image", version: "nginx version: nginx/1.28.0", wantCode: ""},
		{name: "openresty match", reference: "openresty/openresty:1.27.1.2-alpine", version: "nginx version: openresty/1.27.1.2", wantCode: ""},
		{name: "openresty cross minor", reference: "openresty/openresty:1.27.1.2-alpine", version: "nginx version: openresty/1.29.1.1", wantCode: "image_version_line_invalid"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			input := agentcontract.RuntimeReconcileRequest{
				Spec:                appruntime.Spec{Image: tc.reference},
				ImageVersionCommand: []string{"nginx", "-v"},
			}
			response := agentcontract.RuntimeReconcileResponse{ImageVersion: tc.version}
			out := applyFacilityProxyImageVersionGuard(controlplane.ReconcileResponse{}, input, response)
			if out.ErrorCode != tc.wantCode {
				t.Fatalf("ErrorCode = %q, want %q", out.ErrorCode, tc.wantCode)
			}
		})
	}
}

func TestProxyImageMinorParsers(t *testing.T) {
	if got := proxyImageMinorFromReference("nginx:1.28-alpine"); got != "1.28" {
		t.Fatalf("reference minor = %q", got)
	}
	if got := proxyImageMinorFromReference("nginx:1.28.1-alpine"); got != "1.28" {
		t.Fatalf("reference patch minor = %q", got)
	}
	if got := proxyImageMinorFromVersionOutput("nginx version: nginx/1.28.1"); got != "1.28" {
		t.Fatalf("version minor = %q", got)
	}
	if got := proxyImageMinorFromVersionOutput("unexpected"); got != "" {
		t.Fatalf("unexpected version parsed = %q", got)
	}
	if got := proxyImageMinorFromReference("openresty/openresty:1.27.1.2-alpine"); got != "1.27" {
		t.Fatalf("openresty reference minor = %q", got)
	}
	if got := proxyImageMinorFromVersionOutput("nginx version: openresty/1.27.1.2"); got != "1.27" {
		t.Fatalf("openresty version minor = %q", got)
	}
}

func TestResolveExecutionAppliesFacilityProxyImageVersionGuard(t *testing.T) {
	ctx := context.Background()
	svc, base, _, closeStore := newTestService(t)
	defer closeStore()
	logging.SetContextStore(events.NewStore(svc.eventsStoreDB()))
	defer logging.SetContextStore(nil)

	spool, err := executionevents.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer spool.Close()

	req := controlplane.ReconcileRequestRPC{
		OperationID:         "op-proxy-guard",
		RunID:               "op-proxy-guard",
		JobID:               "job-proxy-guard",
		ExecutionID:         "exec-proxy-guard",
		ApplicationID:       FacilityProxyApplicationID,
		InstanceID:          FacilityProxyApplicationID + "-srv-a",
		ServerID:            "srv-a",
		Action:              controlplane.ActionApply,
		DesiredGeneration:   2,
		DesiredSpecHash:     "proxy-hash",
		RenderedRuntimeSpec: []byte(`{"image":"nginx:1.27-alpine"}`),
	}
	client := &activityTransportClient{fakeRuntimeClient: base, spool: spool, db: svc.eventsStoreDB(), serverID: req.ServerID}
	svc.runtimeClient = client

	session, _, err := spool.Begin(ctx, agentcontract.RuntimeReconcileRequest{
		OperationID:       req.OperationID,
		RunID:             req.RunID,
		JobID:             req.JobID,
		ExecutionID:       req.ExecutionID,
		ApplicationID:     req.ApplicationID,
		InstanceID:        req.InstanceID,
		ServerID:          req.ServerID,
		Action:            req.Action,
		DesiredGeneration: req.DesiredGeneration,
		DesiredSpecHash:   req.DesiredSpecHash,
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := session.Finish(ctx, agentcontract.RuntimeReconcileResponse{
		ObservedState: "running",
		ImageVersion:  "nginx version: nginx/1.29.0",
	}, nil); err != nil {
		t.Fatal(err)
	}

	reconciler := &serviceRuntimeReconciler{service: svc}
	out, finished, err := reconciler.ResolveExecution(ctx, req)
	if err != nil || !finished {
		t.Fatalf("ResolveExecution finished=%v err=%v", finished, err)
	}
	if out.ErrorCode != "image_version_line_invalid" || out.ErrorClass != "image_preflight" || out.Retryable {
		t.Fatalf("expected facility proxy version guard rejection, got %#v", out)
	}
}
