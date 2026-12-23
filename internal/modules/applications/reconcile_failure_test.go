package applications

import (
	"context"
	"testing"

	controlplane "panel/internal/orchestrator"
)

// TestOnOrchestratorJobFailedRecordsReconcileFailure verifies that every Job
// failure is recorded against the application reconcile failure counter and
// that ReconcileStopAfterFailures consecutive failures terminate automatic
// reconciliation via reconcile_stopped.
func TestOnOrchestratorJobFailedRecordsReconcileFailure(t *testing.T) {
	svc, _, _, closeStore := newTestService(t)
	defer closeStore()
	ctx := context.Background()

	app, err := svc.Create(ctx, SaveInput{
		Name:              "web",
		Enabled:           true,
		SpecYAML:          "name: web\nimage: nginx\n",
		DeploymentMode:    DeploymentModeSelected,
		DeploymentServers: []string{"srv-a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	// Ensure at least one instance row so reconcile state rows can be created.
	if _, err := svc.PlanApplicationDeployment(ctx, DeploymentPlanRequest{ApplicationID: app.ID, Force: true, TriggerType: "test"}); err != nil {
		t.Fatal(err)
	}
	job := controlplane.Job{ApplicationID: app.ID}

	for i := 0; i < ReconcileStopAfterFailures-1; i++ {
		svc.onOrchestratorJobFailed(ctx, job, controlplane.ReconcileResponse{})
	}
	got, err := svc.Get(ctx, app.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.ReconcileStopped {
		t.Fatalf("reconcile_stopped set before %d failures", ReconcileStopAfterFailures)
	}
	var failures int
	if err := svc.db.QueryRow(`SELECT MAX(reconcile_failures) FROM application_reconcile_states WHERE application_id=?`, app.ID).Scan(&failures); err != nil {
		t.Fatal(err)
	}
	if failures != ReconcileStopAfterFailures-1 {
		t.Fatalf("reconcile_failures = %d, want %d", failures, ReconcileStopAfterFailures-1)
	}

	svc.onOrchestratorJobFailed(ctx, job, controlplane.ReconcileResponse{})
	got, err = svc.Get(ctx, app.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !got.ReconcileStopped {
		t.Fatalf("reconcile_stopped = false after %d failures", ReconcileStopAfterFailures)
	}
	if err := svc.db.QueryRow(`SELECT MAX(reconcile_failures) FROM application_reconcile_states WHERE application_id=?`, app.ID).Scan(&failures); err != nil {
		t.Fatal(err)
	}
	if failures != ReconcileStopAfterFailures {
		t.Fatalf("reconcile_failures = %d, want %d", failures, ReconcileStopAfterFailures)
	}
}

func TestOnOrchestratorJobFailedDoesNotStopOnNodeUnreachable(t *testing.T) {
	cases := []struct {
		name     string
		response controlplane.ReconcileResponse
	}{
		{
			name: "agent_unavailable",
			response: controlplane.ReconcileResponse{
				ErrorCode:  "agent_health_failed",
				ErrorClass: "agent_unavailable",
			},
		},
		{
			name: "firewall_channel_ssh_host_key",
			response: controlplane.ReconcileResponse{
				ErrorCode:  "firewall_channel_preflight_failed",
				ErrorClass: "agent_unavailable",
			},
		},
		{
			name: "ssh_host_key_mismatch_code",
			response: controlplane.ReconcileResponse{
				ErrorCode: "ssh_host_key_mismatch",
			},
		},
		{
			name: "execution_evidence_unreachable",
			response: controlplane.ReconcileResponse{
				ErrorCode:  "execution_evidence_unreachable",
				ErrorClass: "evidence",
			},
		},
		{
			name: "retry_exhausted_wrapping_agent_unavailable",
			response: controlplane.ReconcileResponse{
				ErrorCode:   "max_attempts_exceeded",
				ErrorClass:  "retry_exhausted",
				ErrorDetail: "retry limit reached after 10 attempts; last error code=firewall_channel_preflight_failed class=agent_unavailable: ssh host key mismatch",
			},
		},
	}

	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			svc, _, _, closeStore := newTestService(t)
			defer closeStore()
			ctx := context.Background()

			app, err := svc.Create(ctx, SaveInput{
				Name:              "web",
				Enabled:           true,
				SpecYAML:          "name: web\nimage: nginx\n",
				DeploymentMode:    DeploymentModeSelected,
				DeploymentServers: []string{"srv-a"},
			})
			if err != nil {
				t.Fatal(err)
			}
			if _, err := svc.PlanApplicationDeployment(ctx, DeploymentPlanRequest{ApplicationID: app.ID, Force: true, TriggerType: "test"}); err != nil {
				t.Fatal(err)
			}
			job := controlplane.Job{ApplicationID: app.ID}

			for i := 0; i < ReconcileStopAfterFailures+2; i++ {
				svc.onOrchestratorJobFailed(ctx, job, tc.response)
			}
			got, err := svc.Get(ctx, app.ID)
			if err != nil {
				t.Fatal(err)
			}
			if got.ReconcileStopped {
				t.Fatalf("expected reconcile_stopped=false for node unreachable error %s", tc.name)
			}
			var failures int
			var nextRunAt string
			if err := svc.db.QueryRow(`SELECT MAX(reconcile_failures), MAX(reconcile_next_run_at) FROM application_reconcile_states WHERE application_id=?`, app.ID).Scan(&failures, &nextRunAt); err != nil {
				t.Fatal(err)
			}
			if failures != ReconcileStopAfterFailures+2 {
				t.Fatalf("reconcile_failures = %d, want %d", failures, ReconcileStopAfterFailures+2)
			}
			if nextRunAt == "" {
				t.Fatalf("expected reconcile_next_run_at backoff to be set")
			}
		})
	}
}

func TestOnOrchestratorJobFailedStopsOnAgentCapabilityMissing(t *testing.T) {
	svc, _, _, closeStore := newTestService(t)
	defer closeStore()
	ctx := context.Background()

	app, err := svc.Create(ctx, SaveInput{
		Name:              "web",
		Enabled:           true,
		SpecYAML:          "name: web\nimage: nginx\n",
		DeploymentMode:    DeploymentModeSelected,
		DeploymentServers: []string{"srv-a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.PlanApplicationDeployment(ctx, DeploymentPlanRequest{ApplicationID: app.ID, Force: true, TriggerType: "test"}); err != nil {
		t.Fatal(err)
	}
	job := controlplane.Job{ApplicationID: app.ID}
	response := controlplane.ReconcileResponse{
		ErrorCode:  "agent_capability_missing",
		ErrorClass: "agent_unavailable",
	}
	for i := 0; i < ReconcileStopAfterFailures; i++ {
		svc.onOrchestratorJobFailed(ctx, job, response)
	}
	got, err := svc.Get(ctx, app.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !got.ReconcileStopped {
		t.Fatalf("expected reconcile_stopped=true for persistent agent_capability_missing")
	}
}

