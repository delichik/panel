package applications

import (
	"context"
	"database/sql"
	"errors"
	"sync"
	"testing"
	"time"

	contract "panel/internal/agent/contract"
	"panel/internal/agent/executionevents"
	"panel/internal/modules/tasks"
	controlplane "panel/internal/orchestrator"
	"panel/internal/platform/events"
	"panel/internal/platform/logging"
)

func TestBindRunEngineWorkerWiresExecuteAndJobRunner(t *testing.T) {
	svc, _, _, closeStore := newTestService(t)
	defer closeStore()

	def, ok := svc.tasks.Registry().Definition("application_deploy")
	if !ok || def.Execute == nil {
		t.Fatal("RegisterTasks must leave application_deploy Execute wired")
	}
	if def.RecoveryPolicy != tasks.RecoveryRemoteFence {
		t.Fatalf("recovery = %q, want remote_fence", def.RecoveryPolicy)
	}

	worker := tasks.NewWorker(svc.tasks)
	svc.BindRunEngineWorker(worker)
	if svc.orchestrator == nil || !svc.orchestrator.JobRunnerConfigured() {
		t.Fatal("BindRunEngineWorker must set Controller JobRunner")
	}
	if !svc.orchestrator.ExternalScanConfigured() {
		t.Fatal("BindRunEngineWorker must hand due/wake to the unified worker")
	}
}

type slowRunEngineClient struct {
	*fakeRuntimeClient
	spool       *executionevents.Store
	db          *sql.DB
	enteredOnce sync.Once
	entered     chan struct{}
	release     chan struct{}
	mu          sync.Mutex
	calls       int
	resultPolls int
	session     *executionevents.Session
	lastReq     contract.RuntimeReconcileRequest
}

func (c *slowRunEngineClient) ReadExecutionEvents(ctx context.Context, _ string, req contract.ExecutionEventsRequest) (contract.ExecutionEventsResponse, error) {
	return c.spool.Read(ctx, req)
}

func (c *slowRunEngineClient) AckExecutionEvents(ctx context.Context, _ string, req contract.ExecutionEventsAck) error {
	return c.spool.Ack(ctx, req)
}

func (c *slowRunEngineClient) GetExecutionResult(ctx context.Context, _ string, executionID string) (contract.ExecutionResult, error) {
	c.mu.Lock()
	c.resultPolls++
	c.mu.Unlock()
	return c.spool.Result(ctx, executionID)
}

func (c *slowRunEngineClient) RuntimeReconcile(ctx context.Context, _ string, req contract.RuntimeReconcileRequest) (contract.RuntimeReconcileResponse, error) {
	c.mu.Lock()
	c.calls++
	c.lastReq = req
	c.mu.Unlock()
	session, _, err := c.spool.Begin(ctx, req)
	if err != nil {
		return contract.RuntimeReconcileResponse{}, err
	}
	c.mu.Lock()
	c.session = session
	c.mu.Unlock()
	_ = events.NewStore(c.db).SetLastSourceSeq(ctx, req.ExecutionID, 0)
	_ = session.Append(ctx, contract.ExecutionEvent{EventType: "step.started", StepID: "step-ensure", StepName: "ensure_image", Status: "running"})
	c.enteredOnce.Do(func() { close(c.entered) })
	<-c.release
	return contract.RuntimeReconcileResponse{}, errors.New("rpc transport timeout")
}

func (c *slowRunEngineClient) finishExecution(ctx context.Context) error {
	c.mu.Lock()
	session := c.session
	req := c.lastReq
	c.mu.Unlock()
	steps := []contract.RuntimeReconcileStep{
		{StepID: "step-ensure", Name: "ensure_image", Status: "succeeded"},
		{StepID: "step-create", Name: "create_container", Status: "succeeded"},
		{StepID: "step-start", Name: "start_container", Status: "succeeded"},
		{StepID: "step-verify", Name: "verify_running", Status: "succeeded"},
	}
	resp := contract.RuntimeReconcileResponse{
		ContainerName:      "panel-app",
		ContainerID:        "cid-runengine-1",
		ObservedState:      "running",
		ObservedGeneration: req.DesiredGeneration,
		ObservedSpecHash:   req.DesiredSpecHash,
		ObservedAt:         time.Now().UTC(),
		Steps:              steps,
	}
	return session.Finish(ctx, resp, nil)
}

func TestBindRunEngineWorkerResolvesUncertainDeployAfterDispatchWait(t *testing.T) {
	svc, base, _, closeStore := newTestService(t)
	defer closeStore()
	logging.SetContextStore(events.NewStore(svc.eventsStoreDB()))
	defer logging.SetContextStore(nil)
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()

	spool, err := executionevents.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	defer spool.Close()

	client := &slowRunEngineClient{
		fakeRuntimeClient: base,
		spool:             spool,
		db:                svc.eventsStoreDB(),
		entered:           make(chan struct{}),
		release:           make(chan struct{}),
	}
	svc.runtimeClient = client
	svc.orchestrator = controlplane.NewController(
		controlplane.NewStore(svc.db),
		&serviceRuntimeReconciler{service: svc},
		controlplane.ControllerConfig{
			Owner:        "application-orchestrator",
			DispatchWait: 30 * time.Millisecond,
			ScanInterval: 20 * time.Millisecond,
			OnSucceeded:  svc.onOrchestratorJobSucceeded,
			OnFailed:     svc.onOrchestratorJobFailed,
		},
	)

	worker := tasks.NewWorker(svc.tasks)
	svc.BindRunEngineWorker(worker)
	if err := svc.StartOrchestrator(ctx); err != nil {
		t.Fatal(err)
	}
	worker.Start(ctx)
	defer worker.Stop()

	app, err := svc.Create(ctx, SaveInput{
		Name:              "slow-app",
		Enabled:           true,
		SpecYAML:          "name: slow-app\nimage: nginx:alpine\n",
		DeploymentMode:    DeploymentModeSelected,
		DeploymentServers: []string{"srv-a"},
	})
	if err != nil {
		t.Fatal(err)
	}
	jobs := jobsForApplication(t, svc, app.ID)
	if len(jobs) != 1 {
		t.Fatalf("expected 1 deploy job for selected server, got %d (%#v)", len(jobs), jobs)
	}
	jobID := jobs[0].ID

	select {
	case <-client.entered:
	case <-time.After(3 * time.Second):
		t.Fatal("RuntimeReconcile was not dispatched")
	}

	store := controlplane.NewStore(svc.db)
	deadline := time.Now().Add(3 * time.Second)
	enteredMonitor := false
	for time.Now().Before(deadline) {
		job, getErr := store.GetJob(ctx, jobID)
		if getErr == nil && job.State == controlplane.JobRunning && job.ErrorClass == "uncertainty" {
			enteredMonitor = true
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if !enteredMonitor {
		job, _ := store.GetJob(ctx, jobID)
		t.Fatalf("expected job to enter uncertainty after DispatchWait, got %#v", job)
	}

	// Ensure the per-call in-process execution lock is released when RunDeployJob
	// hands off to monitor mode so subsequent deployLoop scans resolve it.
	releasedLock := false
	lockDeadline := time.Now().Add(2 * time.Second)
	for time.Now().Before(lockDeadline) {
		if !svc.tasks.HasRunningExecution(jobID) && svc.tasks.RunningExecutionCount() == 0 {
			releasedLock = true
			break
		}
		time.Sleep(15 * time.Millisecond)
	}
	if !releasedLock {
		t.Fatalf("expected running execution lock to clear during monitor handoff, count=%d", svc.tasks.RunningExecutionCount())
	}

	// Simulate callTracked hitting its 30s transport timeout while the Agent is
	// still working; resolveUncertain polls Agent evidence until Finish().
	close(client.release)
	time.Sleep(80 * time.Millisecond)
	if err := client.finishExecution(ctx); err != nil {
		t.Fatal(err)
	}

	settleDeadline := time.Now().Add(5 * time.Second)
	var settled controlplane.Job
	for time.Now().Before(settleDeadline) {
		job, getErr := store.GetJob(ctx, jobID)
		if getErr == nil && job.State == controlplane.JobSucceeded {
			settled = job
			break
		}
		time.Sleep(20 * time.Millisecond)
	}
	if settled.State != controlplane.JobSucceeded {
		job, _ := store.GetJob(ctx, jobID)
		t.Fatalf("expected uncertain job to resolve via RunEngine deployLoop, got %#v", job)
	}
	client.mu.Lock()
	calls := client.calls
	polls := client.resultPolls
	client.mu.Unlock()
	if calls != 1 {
		t.Fatalf("expected single remote execution settled by ResolveExecution, calls=%d", calls)
	}
	if polls == 0 {
		t.Fatal("expected resolveUncertain to poll GetExecutionResult via deployLoop")
	}
}
