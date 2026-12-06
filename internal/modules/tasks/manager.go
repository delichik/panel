package tasks

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"sync"
	"time"

	"panel/internal/modules/runtimeevents"
	panelerr "panel/internal/platform/errors"
	id "panel/internal/platform/identity"
	"panel/internal/platform/logging"

	"go.uber.org/zap"
)

// defaultQueueTurnWait 是并发队列轮次的等待上限。超过后任务留在原状态，
// 由 worker 的过期清理回收，避免等待 goroutine 无限堆积。
const defaultQueueTurnWait = 5 * time.Minute

var errQueueTurnTimeout = errors.New("task waited too long for its concurrency queue turn")

type Manager struct {
	service *Service
}

func NewManager(service *Service) *Manager {
	return &Manager{service: service}
}

func (m *Manager) Create(ctx context.Context, in CreateInput, trigger Trigger) (Task, bool, error) {
	if m == nil || m.service == nil {
		return Task{}, false, panelerr.Validation("task_service_unavailable", "Task service is unavailable")
	}
	def, ok := m.service.Registry().Definition(in.Type)
	if !ok {
		return Task{}, false, panelerr.Validation("task_type_unregistered", "Task type is not registered")
	}
	in.ConcurrencyKey = ConcurrencyKeyFor(def, in)
	if in.ConcurrencyKey != "" && def.ConcurrencyPolicy != ConcurrencyParallelAllowed && def.ConcurrencyPolicy != ConcurrencyResourceQueue {
		if existing, ok, err := m.service.ExistingActiveByConcurrencyKey(ctx, in.ConcurrencyKey); err != nil {
			return Task{}, false, err
		} else if ok {
			if err := recordTaskReceipt(ctx, m.service.db, existing); err != nil {
				return Task{}, false, err
			}
			return existing, false, nil
		}
	}
	task, err := m.service.Create(ctx, in)
	return task, true, err
}

func (m *Manager) CreateBatch(ctx context.Context, batch CreateBatchInput, trigger Trigger) (Task, []Task, bool, error) {
	if m == nil || m.service == nil {
		return Task{}, nil, false, panelerr.Validation("task_service_unavailable", "Task service is unavailable")
	}
	done, admitted := m.service.maintenance.Enter()
	if !admitted {
		return Task{}, nil, false, panelerr.Conflict("runtime_data_maintenance", "Runtime data is being cleared; retry after it finishes")
	}
	defer done()
	inputs := normalizeBatchInputs(batch)
	if len(inputs) == 0 {
		return Task{}, nil, false, nil
	}
	if len(inputs) == 1 && !batch.ForceParent {
		task, created, err := m.Create(ctx, inputs[0], trigger)
		return task, nil, created, err
	}
	inputs, existing, err := m.filterBatchInputs(ctx, inputs, trigger)
	if err != nil {
		return Task{}, nil, false, err
	}
	if len(inputs) == 0 {
		return existing, nil, false, nil
	}
	if len(inputs) == 1 && !batch.ForceParent {
		task, created, err := m.createSingle(ctx, inputs[0])
		return task, nil, created, err
	}
	parentType := firstNonEmpty(batch.Type, inputs[0].Type)
	def, ok := m.service.Registry().Definition(parentType)
	if !ok {
		return Task{}, nil, false, panelerr.Validation("task_type_unregistered", "Task type is not registered")
	}
	operationID := firstNonEmpty(batch.OperationID, inputs[0].OperationID, id.New("op"))
	executionMode := batch.ExecutionMode
	if executionMode == "" {
		executionMode = ExecutionModeParallel
	}
	parentInput := CreateInput{
		OperationID:    operationID,
		Type:           parentType,
		ExecutionMode:  executionMode,
		ResourceType:   "task_batch",
		ResourceID:     operationID,
		TriggerType:    firstNonEmpty(batch.TriggerType, inputs[0].TriggerType),
		TriggeredBy:    firstNonEmpty(batch.TriggeredBy, inputs[0].TriggeredBy),
		Summary:        firstNonEmpty(batch.Summary, def.Summary, "Running "+inputs[0].Type+" batch"),
		ParamsJSON:     batchParamsJSON(inputs),
		ChildCount:     len(inputs),
		ConcurrencyKey: "batch:" + operationID,
		MetadataJSON:   firstNonEmpty(inputs[0].MetadataJSON, "{}"),
	}
	if parentInput.TriggerType == "" {
		parentInput.TriggerType = trigger.Type
	}
	if parentInput.TriggerType == "" && trigger.Periodic {
		parentInput.TriggerType = "scheduler"
	}
	if existing, ok, err := m.service.ExistingActiveByConcurrencyKey(ctx, parentInput.ConcurrencyKey); err != nil {
		return Task{}, nil, false, err
	} else if ok {
		return existing, nil, false, nil
	}
	tx, err := m.service.db.BeginTx(ctx, nil)
	if err != nil {
		return Task{}, nil, false, err
	}
	defer tx.Rollback()
	parent, err := m.service.createTx(ctx, tx, parentInput)
	if err != nil {
		return Task{}, nil, false, err
	}
	children := make([]Task, 0, len(inputs))
	for idx, childInput := range inputs {
		childInput.OperationID = operationID
		childInput.ParentTaskID = parent.ID
		childInput.ChildIndex = idx + 1
		childInput.ChildCount = len(inputs)
		childInput.ExecutionMode = ExecutionModeSingle
		if childInput.TriggerType == "" {
			childInput.TriggerType = parent.TriggerType
		}
		if childInput.TriggeredBy == "" {
			childInput.TriggeredBy = parent.TriggeredBy
		}
		childDef, ok := m.service.Registry().Definition(childInput.Type)
		if !ok {
			return Task{}, nil, false, panelerr.Validation("task_type_unregistered", "Task type is not registered")
		}
		childInput.ConcurrencyKey = ConcurrencyKeyFor(childDef, childInput)
		child, err := m.service.createTx(ctx, tx, childInput)
		if err != nil {
			return Task{}, nil, false, err
		}
		children = append(children, child)
	}
	if err := tx.Commit(); err != nil {
		return Task{}, nil, false, err
	}
	if err := m.service.writeTaskEvent(ctx, runtimeevents.EventTaskCreated, parent, parent.Summary, runtimeevents.SeverityInfo); err != nil {
		return Task{}, nil, false, err
	}
	for _, child := range children {
		if err := m.service.writeTaskEvent(ctx, runtimeevents.EventTaskCreated, child, child.Summary, runtimeevents.SeverityInfo); err != nil {
			return Task{}, nil, false, err
		}
	}
	return parent, children, true, nil
}

func (m *Manager) createSingle(ctx context.Context, in CreateInput) (Task, bool, error) {
	def, ok := m.service.Registry().Definition(in.Type)
	if !ok {
		return Task{}, false, panelerr.Validation("task_type_unregistered", "Task type is not registered")
	}
	in.ConcurrencyKey = ConcurrencyKeyFor(def, in)
	if in.ConcurrencyKey != "" && def.ConcurrencyPolicy != ConcurrencyParallelAllowed && def.ConcurrencyPolicy != ConcurrencyResourceQueue {
		if existing, ok, err := m.service.ExistingActiveByConcurrencyKey(ctx, in.ConcurrencyKey); err != nil {
			return Task{}, false, err
		} else if ok {
			return existing, false, nil
		}
	}
	task, err := m.service.Create(ctx, in)
	return task, true, err
}

func (m *Manager) filterBatchInputs(ctx context.Context, inputs []CreateInput, trigger Trigger) ([]CreateInput, Task, error) {
	out := make([]CreateInput, 0, len(inputs))
	var firstExisting Task
	for _, in := range inputs {
		def, ok := m.service.Registry().Definition(in.Type)
		if !ok {
			return nil, Task{}, panelerr.Validation("task_type_unregistered", "Task type is not registered")
		}
		in.ConcurrencyKey = ConcurrencyKeyFor(def, in)
		if in.ConcurrencyKey != "" && def.ConcurrencyPolicy != ConcurrencyParallelAllowed && def.ConcurrencyPolicy != ConcurrencyResourceQueue {
			existing, ok, err := m.service.ExistingActiveByConcurrencyKey(ctx, in.ConcurrencyKey)
			if err != nil {
				return nil, Task{}, err
			}
			if ok {
				if firstExisting.ID == "" {
					firstExisting = existing
				}
				continue
			}
		}
		out = append(out, in)
	}
	return out, firstExisting, nil
}

func (m *Manager) Run(ctx context.Context, task Task) error {
	if m == nil || m.service == nil {
		return panelerr.Validation("task_service_unavailable", "Task service is unavailable")
	}
	done, admitted := m.service.maintenance.Enter()
	if !admitted {
		return panelerr.Conflict("runtime_data_maintenance", "Runtime data is being cleared; retry after it finishes")
	}
	defer done()
	def, ok := m.service.Registry().Definition(task.Type)
	if !ok {
		return panelerr.Validation("task_type_unregistered", "Task type is not registered")
	}
	if def.Execute == nil {
		return panelerr.Validation("task_executor_unregistered", "Task executor is not registered")
	}
	if def.ConcurrencyPolicy == ConcurrencyResourceQueue {
		if err := m.waitForQueueTurn(ctx, task); err != nil {
			if errors.Is(err, errQueueTurnTimeout) {
				return nil
			}
			return err
		}
	}
	if m.service.HasRunningExecution(task.ID) {
		return nil
	}
	claimed, err := m.service.claimExecution(ctx, task.ID)
	if err != nil {
		if latest, latestErr := m.service.Get(ctx, task.ID); latestErr == nil && isTerminalStatus(latest.Status) {
			return nil
		}
		return err
	}
	if !claimed {
		return nil
	}
	defer m.service.releaseExecution(task.ID)
	if task.ChildCount > 0 && task.ParentTaskID == "" {
		return m.RunParent(ctx, task)
	}
	runCtx := m.service.ExecutionContext(task.ID)
	if ctx != nil {
		if deadline, ok := ctx.Deadline(); ok {
			var cancel context.CancelFunc
			runCtx, cancel = context.WithDeadline(runCtx, deadline)
			defer cancel()
		}
	}
	err = def.Execute(TaskContext{Context: runCtx, Task: task, Service: m.service})
	if normalizeRecoveryPolicy(def.RecoveryPolicy) == RecoveryRemoteFence {
		// Deploy Execute (Controller.RunJob / Store.Claim) owns every status
		// transition, including uncertain hold and retryable backoff. Manager
		// must not Complete/Fail around a still-running remote-fence row.
		return err
	}
	settleCtx, settleCancel := settlementContext(ctx)
	defer settleCancel()
	if err != nil {
		latest, latestErr := m.service.Get(settleCtx, task.ID)
		if latestErr == nil && (isTerminalStatus(latest.Status) || latest.Status == StatusFailedRetryable) {
			return nil
		}
		if def.OnFailure != nil {
			_ = def.OnFailure(settleCtx, task, err)
		}
		if task.MaxRetries > 0 {
			return m.service.FailRetryable(settleCtx, task.ID, err)
		}
		return m.service.Fail(settleCtx, task.ID, err)
	}
	latest, latestErr := m.service.Get(settleCtx, task.ID)
	// Execute may have already settled the run (complete/fail/retryable/block/cancel).
	if latestErr == nil && (isTerminalStatus(latest.Status) || latest.Status == StatusFailedRetryable) {
		return nil
	}
	summary := task.Summary
	if def.Summary != "" {
		summary = def.Summary
	}
	return m.service.Complete(settleCtx, task.ID, summary)
}

func settlementContext(ctx context.Context) (context.Context, context.CancelFunc) {
	base := context.Background()
	if ctx != nil {
		base = context.WithoutCancel(ctx)
	}
	return context.WithTimeout(base, 10*time.Second)
}

func (m *Manager) waitForQueueTurn(ctx context.Context, task Task) error {
	if strings.TrimSpace(task.ConcurrencyKey) == "" {
		return nil
	}
	ticker := time.NewTicker(250 * time.Millisecond)
	defer ticker.Stop()
	timeout := time.NewTimer(defaultQueueTurnWait)
	defer timeout.Stop()
	for {
		first, ok, err := m.service.FirstActiveByConcurrencyKey(ctx, task.ConcurrencyKey)
		if err != nil {
			return err
		}
		if !ok {
			// No active task holds this key, which means the waiting task
			// itself is no longer active (for example it was cancelled).
			// Stop waiting instead of spinning forever.
			return nil
		}
		if first.ID == task.ID {
			return nil
		}
		select {
		case <-ctx.Done():
			return ctx.Err()
		case <-ticker.C:
		case <-timeout.C:
			return errQueueTurnTimeout
		}
	}
}

func (m *Manager) CreateAndRun(ctx context.Context, in CreateInput, trigger Trigger) (Task, bool, error) {
	task, created, err := m.Create(ctx, in, trigger)
	if err != nil || !created {
		return task, created, err
	}
	go func() {
		defer m.service.FinishExecution(task.ID)
		_ = m.runRecover(context.Background(), task)
	}()
	return task, true, nil
}

func (m *Manager) CreateBatchAndRun(ctx context.Context, batch CreateBatchInput, trigger Trigger) (Task, bool, error) {
	parent, _, created, err := m.CreateBatch(ctx, batch, trigger)
	if err != nil || !created {
		return parent, created, err
	}
	go func() {
		defer m.service.FinishExecution(parent.ID)
		_ = m.runRecover(context.Background(), parent)
	}()
	return parent, true, nil
}

func (m *Manager) TriggerPeriodicNow(ctx context.Context, taskType string, trigger PeriodicTrigger) (Task, bool, error) {
	if m == nil || m.service == nil {
		return Task{}, false, panelerr.Validation("task_service_unavailable", "Task service is unavailable")
	}
	done, admitted := m.service.maintenance.Enter()
	if !admitted {
		return Task{}, false, panelerr.Conflict("runtime_data_maintenance", "Runtime data is being cleared; retry after it finishes")
	}
	defer done()
	def, ok := m.service.Registry().Definition(taskType)
	if !ok {
		return Task{}, false, panelerr.Validation("task_type_unregistered", "Task type is not registered")
	}
	if def.Periodic == nil || def.Periodic.CollectInputs == nil {
		return Task{}, false, panelerr.Validation("task_periodic_unavailable", "Periodic task trigger is unavailable")
	}
	if trigger.Type == "" {
		trigger.Type = "manual"
	}
	batch, shouldRun, err := def.Periodic.CollectInputs(ctx, trigger)
	if err != nil || !shouldRun {
		return Task{}, false, err
	}
	if batch.Type == "" {
		if def.Execute != nil {
			batch.Type = def.Type
		} else if len(batch.Inputs) > 0 {
			batch.Type = batch.Inputs[0].Type
		}
	}
	if batch.TriggerType == "" {
		batch.TriggerType = trigger.Type
	}
	taskTrigger := Trigger{Type: batch.TriggerType, Manual: trigger.Manual, Periodic: true}
	return m.CreateBatchAndRun(ctx, batch, taskTrigger)
}

func (m *Manager) RunParent(ctx context.Context, parent Task) error {
	children, err := m.service.Children(ctx, parent.ID)
	if err != nil {
		return err
	}
	settleCtx, settleCancel := settlementContext(ctx)
	defer settleCancel()
	if len(children) == 0 {
		return m.service.Complete(settleCtx, parent.ID, parent.Summary)
	}
	if err := m.service.Start(ctx, parent.ID); err != nil {
		return err
	}
	err = m.RunChildren(ctx, parent, children)
	if err != nil {
		return m.service.Fail(settleCtx, parent.ID, err)
	}
	return m.service.Complete(settleCtx, parent.ID, parent.Summary)
}

func (m *Manager) RunChildren(ctx context.Context, parent Task, children []Task) error {
	if parent.ExecutionMode == ExecutionModeParallel {
		return m.runChildrenParallel(ctx, children)
	}
	var joined error
	for _, child := range children {
		if err := m.Run(ctx, child); err != nil {
			joined = errors.Join(joined, err)
		}
		if err := m.childFailure(ctx, child.ID); err != nil {
			joined = errors.Join(joined, err)
		}
		m.service.FinishExecution(child.ID)
	}
	return joined
}

func normalizeBatchInputs(batch CreateBatchInput) []CreateInput {
	out := make([]CreateInput, 0, len(batch.Inputs))
	for _, in := range batch.Inputs {
		if in.Type == "" {
			in.Type = batch.Type
		}
		if in.OperationID == "" {
			in.OperationID = batch.OperationID
		}
		if in.TriggerType == "" {
			in.TriggerType = batch.TriggerType
		}
		if in.TriggeredBy == "" {
			in.TriggeredBy = batch.TriggeredBy
		}
		if in.Summary == "" {
			in.Summary = batch.Summary
		}
		out = append(out, in)
	}
	return out
}

func batchParamsJSON(inputs []CreateInput) string {
	type child struct {
		ServerID     string `json:"serverId,omitempty"`
		ResourceType string `json:"resourceType,omitempty"`
		ResourceID   string `json:"resourceId,omitempty"`
		ParamsJSON   string `json:"paramsJson,omitempty"`
		Summary      string `json:"summary,omitempty"`
	}
	children := make([]child, 0, len(inputs))
	for _, in := range inputs {
		children = append(children, child{ServerID: in.ServerID, ResourceType: in.ResourceType, ResourceID: in.ResourceID, ParamsJSON: in.ParamsJSON, Summary: in.Summary})
	}
	data, err := json.Marshal(map[string]any{"children": children})
	if err != nil {
		return "{}"
	}
	return string(data)
}

func (m *Manager) runChildrenParallel(ctx context.Context, children []Task) error {
	var wg sync.WaitGroup
	// 每个 goroutine 最多发送 2 条错误，容量必须能容纳全部发送，否则会死锁。
	errs := make(chan error, 2*len(children))
	for _, child := range children {
		child := child
		wg.Add(1)
		go func() {
			defer wg.Done()
			defer m.service.FinishExecution(child.ID)
			if err := m.runRecover(ctx, child); err != nil {
				sendErrNonBlocking(errs, err)
			}
			if err := m.childFailure(ctx, child.ID); err != nil {
				sendErrNonBlocking(errs, err)
			}
		}()
	}
	wg.Wait()
	close(errs)
	var joined error
	for err := range errs {
		joined = errors.Join(joined, err)
	}
	return joined
}

// runRecover 在任务执行边界捕获 panic，把 panic 转为 Fail(taskID, ...) 并记录
// 日志，避免单个任务 panic 拖垮整个进程。返回的 error 供调用方决定是否继续
// 收集错误。
func (m *Manager) runRecover(ctx context.Context, task Task) (err error) {
	defer func() {
		if recovered := recover(); recovered != nil {
			err = fmt.Errorf("task %s panicked: %v", task.ID, recovered)
			logging.From(logging.With(ctx, logging.Context{Module: "tasks"})).Error("task worker recovered from panic while running task", zap.String("task_id", task.ID), zap.Any("panic", recovered))
			if m != nil && m.service != nil {
				settleCtx, settleCancel := settlementContext(ctx)
				defer settleCancel()
				_ = m.service.Fail(settleCtx, task.ID, err)
			}
		}
	}()
	return m.Run(ctx, task)
}

// sendErrNonBlocking 向错误通道发送错误；通道已满时丢弃并记录日志，避免并发
// 子任务收集路径再次死锁。
func sendErrNonBlocking(errs chan<- error, err error) {
	if err == nil {
		return
	}
	select {
	case errs <- err:
	default:
		logging.From(logging.Background("tasks")).Warn("task worker dropped child error because the error channel is full", zap.Error(err))
	}
}

func (m *Manager) childFailure(ctx context.Context, taskID string) error {
	latest, err := m.service.Get(ctx, taskID)
	if err != nil {
		return err
	}
	switch latest.Status {
	case StatusFailed, StatusFailedRetryable, StatusBlocked, StatusCancelled:
		if latest.Error != "" {
			return errors.New(latest.Error)
		}
		return errors.New("child task " + taskID + " ended with status " + latest.Status)
	default:
		return nil
	}
}
