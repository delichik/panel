package tasks

import (
	"context"
	"errors"
	"strings"
	"testing"
	"time"
)

func TestWorkerRunNowUsesManagerLifecycle(t *testing.T) {
	svc := newTestService(t)
	failureHookCalled := false
	svc.MustRegister(Definition{
		Type:        "worker_failure",
		AllowRunNow: true,
		AllowRetry:  true,
		Execute: func(TaskContext) error {
			return errors.New("worker failed")
		},
		OnFailure: func(_ context.Context, _ Task, cause error) error {
			failureHookCalled = cause != nil
			return nil
		},
	})
	task, err := svc.Create(context.Background(), CreateInput{Type: "worker_failure"})
	if err != nil {
		t.Fatal(err)
	}

	if err := NewWorker(svc).RunNow(context.Background(), task); err != nil {
		t.Fatal(err)
	}

	got, err := svc.Get(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusFailedRetryable || got.NextRunAt == nil || !strings.Contains(got.Error, "worker failed") || !failureHookCalled {
		t.Fatalf("expected manager failure lifecycle, task=%#v hook=%v", got, failureHookCalled)
	}
	if svc.HasRunningExecution(task.ID) {
		t.Fatal("finished task should not retain a running execution")
	}
}

func TestWorkerRunsDueTaskWithoutCreatingInternalTaskRecord(t *testing.T) {
	svc := newTestService(t)
	svc.MustRegister(Definition{
		Type: "due_task",
		Execute: func(tc TaskContext) error {
			return tc.Service.AppendLog(tc.Context, tc.Task.ID, "system", "ran due task")
		},
	})
	task, err := svc.Create(context.Background(), CreateInput{Type: "due_task"})
	if err != nil {
		t.Fatal(err)
	}
	worker := NewWorker(svc)

	worker.runDueTasks(context.Background())

	got, err := svc.Get(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusCompleted {
		t.Fatalf("expected due task to complete, got %#v", got)
	}
	result, err := svc.List(context.Background(), ListFilter{IncludeInternal: true, Limit: 50})
	if err != nil {
		t.Fatal(err)
	}
	if result.Total != 1 || len(result.Items) != 1 || result.Items[0].ID != task.ID {
		t.Fatalf("expected no internal queue-drain task record, got %#v", result.Items)
	}
	if _, exists := svc.Registry().Definition("task_queue_drain"); exists {
		t.Fatal("task_queue_drain must not be registered")
	}
}

func TestIdleDeployScanIntervalBacksOffOnlyForProductionCadence(t *testing.T) {
	if got := idleDeployScanInterval(250 * time.Millisecond); got != 2*time.Second {
		t.Fatalf("250ms active idle = %v, want 2s", got)
	}
	if got := idleDeployScanInterval(10 * time.Millisecond); got != 10*time.Millisecond {
		t.Fatalf("test cadence must not stretch idle, got %v", got)
	}
	if got := idleDeployScanInterval(3 * time.Second); got != 3*time.Second {
		t.Fatalf("active above idle floor must keep active, got %v", got)
	}
}

func TestDueTasksSkipsRemoteFenceDeployRuns(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	genericRan := false
	svc.MustRegister(Definition{
		Type: "due_generic",
		Execute: func(TaskContext) error {
			genericRan = true
			return nil
		},
	})
	svc.MustRegister(Definition{
		Type:           "application_deploy",
		Hidden:         true,
		RecoveryPolicy: RecoveryRemoteFence,
		Execute: func(TaskContext) error {
			t.Fatal("generic due loop must not Execute remote-fence deploy runs")
			return nil
		},
	})
	deploy, err := svc.Create(ctx, CreateInput{Type: "application_deploy", Summary: "deploy"})
	if err != nil {
		t.Fatal(err)
	}
	generic, err := svc.Create(ctx, CreateInput{Type: "due_generic", Summary: "generic"})
	if err != nil {
		t.Fatal(err)
	}

	NewWorker(svc).runDueTasks(ctx)

	gotDeploy, err := svc.Get(ctx, deploy.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotDeploy.Status != StatusQueued {
		t.Fatalf("remote-fence deploy must stay queued for deployLoop, got %#v", gotDeploy)
	}
	gotGeneric, err := svc.Get(ctx, generic.ID)
	if err != nil {
		t.Fatal(err)
	}
	if !genericRan || gotGeneric.Status != StatusCompleted {
		t.Fatalf("generic due task should still run, ran=%v task=%#v", genericRan, gotGeneric)
	}
}

func TestWorkerLeavesFutureRetryTaskQueued(t *testing.T) {
	svc := newTestService(t)
	svc.MustRegister(Definition{
		Type: "future_retry",
		Execute: func(TaskContext) error {
			return nil
		},
	})
	nextRun := time.Now().UTC().Add(time.Hour)
	task, err := svc.Create(context.Background(), CreateInput{
		Type:      "future_retry",
		Status:    StatusFailedRetryable,
		NextRunAt: &nextRun,
	})
	if err != nil {
		t.Fatal(err)
	}

	NewWorker(svc).runDueTasks(context.Background())

	got, err := svc.Get(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusFailedRetryable {
		t.Fatalf("future retry task should not run, got %#v", got)
	}
}

func TestWorkerRunNowDoesNotDuplicateActiveExecution(t *testing.T) {
	svc := newTestService(t)
	runs := 0
	svc.MustRegister(Definition{
		Type: "active_task",
		Execute: func(TaskContext) error {
			runs++
			return nil
		},
	})
	task, err := svc.Create(context.Background(), CreateInput{Type: "active_task"})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Start(context.Background(), task.ID); err != nil {
		t.Fatal(err)
	}

	if err := NewWorker(svc).RunNow(context.Background(), task); err != nil {
		t.Fatal(err)
	}

	if runs != 0 {
		t.Fatalf("active task executor ran %d times", runs)
	}
	got, err := svc.Get(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusRunning || !svc.HasRunningExecution(task.ID) {
		t.Fatalf("active execution should remain owned, got %#v", got)
	}
}

func TestWorkerExpiresRegisteredStaleQueuedTypes(t *testing.T) {
	svc := newTestService(t)
	svc.MustRegister(Definition{Type: "stale_worker", StaleQueuedAfter: time.Minute})
	task, err := svc.Create(context.Background(), CreateInput{Type: "stale_worker"})
	if err != nil {
		t.Fatal(err)
	}
	old := time.Now().UTC().Add(-time.Hour).Format(time.RFC3339Nano)
	if _, err := svc.db.Exec(`UPDATE event_runs SET created_at=? WHERE id=?`, old, task.ID); err != nil {
		t.Fatal(err)
	}

	NewWorker(svc).expireStaleQueued(context.Background())

	got, err := svc.Get(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusFailed || !strings.Contains(got.Error, "worker startup timeout") {
		t.Fatalf("expected stale queued task to fail, got %#v", got)
	}
}

func TestWorkerPreservesUncertainOrphanedTasks(t *testing.T) {
	svc := newTestService(t)
	task, err := svc.Create(context.Background(), CreateInput{Type: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.Exec(`UPDATE event_runs SET status=? WHERE id=?`, StatusRunning, task.ID); err != nil {
		t.Fatal(err)
	}

	NewWorker(svc).failOrphanedRunning(context.Background())

	got, err := svc.Get(context.Background(), task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusRunning || got.Stage != "uncertain" || !strings.Contains(got.Error, "automatic execution evidence") {
		t.Fatalf("expected orphaned task to await automatic verification, got %#v", got)
	}
}

func TestWorkerTaskRuntimeSummarizesRegistryAndExecutions(t *testing.T) {
	svc := newTestService(t)
	svc.MustRegister(Definition{
		Type:    "periodic_runtime",
		Execute: func(TaskContext) error { return nil },
		Periodic: &Periodic{
			CollectInputs: func(context.Context, PeriodicTrigger) (CreateBatchInput, bool, error) {
				return CreateBatchInput{}, false, nil
			},
		},
	})
	task, err := svc.Create(context.Background(), CreateInput{Type: "test"})
	if err != nil {
		t.Fatal(err)
	}
	if err := svc.Start(context.Background(), task.ID); err != nil {
		t.Fatal(err)
	}

	stats := NewWorker(svc).TaskRuntime()

	if stats.WorkerRunning {
		t.Fatal("new worker should not report running before Start")
	}
	if stats.RegisteredTypes < 2 || stats.ExecutableTypes < 1 || stats.PeriodicTypes != 1 || stats.RunningExecutions != 1 {
		t.Fatalf("unexpected task runtime stats: %#v", stats)
	}
	var periodic RuntimeDefinitionStats
	for _, definition := range stats.Definitions {
		if definition.Type == "periodic_runtime" {
			periodic = definition
			break
		}
	}
	if !periodic.Executable || !periodic.Periodic ||
		periodic.ConcurrencyPolicy != ConcurrencyResourceExclusive {
		t.Fatalf("unexpected periodic definition stats: %#v", periodic)
	}
}

func TestWorkerDoesNotRunTaskBehindAnotherActiveTask(t *testing.T) {
	svc := newTestService(t)
	svc.MustRegister(Definition{
		Type:              "serial_due",
		ConcurrencyPolicy: ConcurrencyResourceQueue,
		ConcurrencyKey: func(CreateInput) string {
			return "serial-due-key"
		},
		Execute: func(TaskContext) error { return nil },
	})
	ctx := context.Background()
	first, err := svc.Create(ctx, CreateInput{Type: "serial_due"})
	if err != nil {
		t.Fatal(err)
	}
	second, err := svc.Create(ctx, CreateInput{Type: "serial_due"})
	if err != nil {
		t.Fatal(err)
	}
	// Simulate the queue head still executing: first is running with an
	// in-process execution, so the worker must not start the second task
	// (which would block on waitForQueueTurn and wedge the whole loop).
	if err := svc.Start(ctx, first.ID); err != nil {
		t.Fatal(err)
	}

	NewWorker(svc).runDueTasks(ctx)

	gotFirst, err := svc.Get(ctx, first.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotFirst.Status != StatusRunning || !svc.HasRunningExecution(first.ID) {
		t.Fatalf("queue head should stay running, got %#v", gotFirst)
	}
	gotSecond, err := svc.Get(ctx, second.ID)
	if err != nil {
		t.Fatal(err)
	}
	if gotSecond.Status != StatusQueued {
		t.Fatalf("second task must not run while the queue head is active, got %#v", gotSecond)
	}
}

func TestWorkerRunDeployJobReleasesRemoteFenceLockWhenLeftRunning(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	calls := 0
	svc.MustRegister(Definition{
		Type:           "application_deploy",
		Hidden:         true,
		RecoveryPolicy: RecoveryRemoteFence,
		Execute: func(tc TaskContext) error {
			calls++
			if calls == 1 {
				if _, err := tc.Service.db.ExecContext(tc.Context,
					`UPDATE event_runs SET status=?, error_class='uncertainty', error_code='execution_monitoring', error='dispatch wait exceeded' WHERE id=?`,
					StatusRunning, tc.Task.ID,
				); err != nil {
					return err
				}
				return nil
			}
			_, err := tc.Service.db.ExecContext(tc.Context,
				`UPDATE event_runs SET status=?, error_class='', error_code='', error='', finished_at=? WHERE id=?`,
				StatusCompleted, time.Now().UTC().Format(time.RFC3339Nano), tc.Task.ID,
			)
			return err
		},
	})
	task, err := svc.Create(ctx, CreateInput{Type: "application_deploy", Summary: "deploy"})
	if err != nil {
		t.Fatal(err)
	}
	worker := NewWorker(svc)

	if err := worker.RunDeployJob(ctx, task.ID); err != nil {
		t.Fatalf("first RunDeployJob failed: %v", err)
	}
	if svc.HasRunningExecution(task.ID) || svc.RunningExecutionCount() != 0 {
		t.Fatalf("remote-fence monitor handoff must release in-process execution lock, count=%d", svc.RunningExecutionCount())
	}

	if err := worker.RunDeployJob(ctx, task.ID); err != nil {
		t.Fatalf("second RunDeployJob failed: %v", err)
	}
	if calls != 2 {
		t.Fatalf("expected second RunDeployJob to resolve uncertain execution, calls=%d", calls)
	}
	got, err := svc.Get(ctx, task.ID)
	if err != nil {
		t.Fatal(err)
	}
	if got.Status != StatusCompleted {
		t.Fatalf("expected uncertain deploy run to complete, got %#v", got)
	}
	if svc.HasRunningExecution(task.ID) || svc.RunningExecutionCount() != 0 {
		t.Fatalf("completed deploy run must not leak in-process execution lock, count=%d", svc.RunningExecutionCount())
	}
}
