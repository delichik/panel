package orchestrator

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"time"

	"panel/internal/platform/activitylog"
	id "panel/internal/platform/identity"
	"panel/internal/platform/events"
	"panel/internal/platform/logging"

	"go.uber.org/zap"
)

type Planner struct {
	store *Store
}

func NewPlanner(store *Store) *Planner { return &Planner{store: store} }

func (p *Planner) EnsureRevision(ctx context.Context, in RevisionInput) (Revision, error) {
	if p == nil || p.store == nil {
		return Revision{}, ErrStoreUnavailable
	}
	if in.ApplicationID == "" || in.Generation <= 0 {
		return Revision{}, &ValidationError{Message: "application and generation are required"}
	}
	runtimeSpec := in.RenderedRuntimeSpec
	if len(runtimeSpec) == 0 {
		runtimeSpec = json.RawMessage(`{}`)
	}
	manifest, _ := json.Marshal(in.ManagedFileManifest)
	if len(manifest) == 0 {
		manifest = []byte(`[]`)
	}
	now := p.store.now().UTC().Format(time.RFC3339Nano)
	revisionID := id.New("arev")
	_, err := p.store.db.ExecContext(ctx, `INSERT INTO application_revisions(id,application_id,generation,spec_hash,rendered_runtime_spec,managed_file_manifest,image_reference,resolved_image_digest,spec_yaml,job_json,created_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(application_id,generation) DO NOTHING`,
		revisionID, in.ApplicationID, in.Generation, in.SpecHash, string(runtimeSpec), string(manifest), in.ImageReference, in.ResolvedImageDigest, in.SpecYAML, string(runtimeSpec), now)
	if err != nil {
		return Revision{}, err
	}
	return p.store.GetRevision(ctx, in.ApplicationID, in.Generation)
}

// EnsureRevisionAndPlanBatch commits the immutable revision, all desired
// instance updates and all Job merges in one AppDB transaction. It is the
// application-save path; callers should use it whenever a new generation is
// being planned.
func (p *Planner) EnsureRevisionAndPlanBatch(ctx context.Context, revisionInput RevisionInput, inputs []PlanInput) (Revision, []PlanResult, error) {
	if p == nil || p.store == nil || p.store.db == nil {
		return Revision{}, nil, ErrStoreUnavailable
	}
	if revisionInput.ApplicationID == "" || revisionInput.Generation <= 0 {
		return Revision{}, nil, &ValidationError{Message: "application and generation are required"}
	}
	for _, in := range inputs {
		if err := validatePlanInput(in); err != nil {
			return Revision{}, nil, err
		}
	}
	tx, err := p.store.db.BeginTx(ctx, nil)
	if err != nil {
		return Revision{}, nil, err
	}
	defer func() { _ = tx.Rollback() }()
	if err := insertRevisionTx(ctx, tx, p.store.now, revisionInput); err != nil {
		return Revision{}, nil, err
	}
	revision, err := getRevisionTx(ctx, tx, revisionInput.ApplicationID, revisionInput.Generation)
	if err != nil {
		return Revision{}, nil, err
	}
	results := make([]PlanResult, 0, len(inputs))
	var effects planEffects
	for _, in := range inputs {
		if in.DesiredRevisionID == "" {
			in.DesiredRevisionID = revision.ID
		}
		result, ev, err := p.planTx(ctx, tx, in)
		if err != nil {
			return Revision{}, nil, err
		}
		results = append(results, result)
		effects.merge(ev)
	}
	if err := tx.Commit(); err != nil {
		return Revision{}, nil, err
	}
	effects.emit(ctx)
	return revision, results, nil
}

func insertRevisionTx(ctx context.Context, tx *sql.Tx, nowFunc func() time.Time, in RevisionInput) error {
	runtimeSpec := in.RenderedRuntimeSpec
	if len(runtimeSpec) == 0 {
		runtimeSpec = json.RawMessage(`{}`)
	}
	manifest, _ := json.Marshal(in.ManagedFileManifest)
	if len(manifest) == 0 {
		manifest = []byte(`[]`)
	}
	now := time.Now().UTC()
	if nowFunc != nil {
		now = nowFunc().UTC()
	}
	_, err := tx.ExecContext(ctx, `INSERT INTO application_revisions(id,application_id,generation,spec_hash,rendered_runtime_spec,managed_file_manifest,image_reference,resolved_image_digest,spec_yaml,job_json,created_at)
		VALUES(?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(application_id,generation) DO NOTHING`,
		id.New("arev"), in.ApplicationID, in.Generation, in.SpecHash, string(runtimeSpec), string(manifest), in.ImageReference, in.ResolvedImageDigest, in.SpecYAML, string(runtimeSpec), now.Format(time.RFC3339Nano))
	return err
}

func (p *Planner) Plan(ctx context.Context, in PlanInput) (PlanResult, error) {
	results, err := p.PlanBatch(ctx, []PlanInput{in})
	if err != nil {
		return PlanResult{}, err
	}
	return results[0], nil
}

// PlanBatch applies a set of desired instance updates and Job merges in one
// short AppDB transaction. The caller may send a wake signal only after this
// method returns successfully; a partial target set is never visible to the
// controller.
func (p *Planner) PlanBatch(ctx context.Context, inputs []PlanInput) ([]PlanResult, error) {
	if p == nil || p.store == nil || p.store.db == nil {
		return nil, ErrStoreUnavailable
	}
	if len(inputs) == 0 {
		return []PlanResult{}, nil
	}
	for _, in := range inputs {
		if err := validatePlanInput(in); err != nil {
			return nil, err
		}
	}
	tx, err := p.store.db.BeginTx(ctx, nil)
	if err != nil {
		return nil, err
	}
	defer func() { _ = tx.Rollback() }()
	results := make([]PlanResult, 0, len(inputs))
	var effects planEffects
	for _, in := range inputs {
		result, ev, err := p.planTx(ctx, tx, in)
		if err != nil {
			return nil, err
		}
		results = append(results, result)
		effects.merge(ev)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	effects.emit(ctx)
	return results, nil
}

type pendingTraceEvent struct {
	event  string
	job    Job
	fields []zap.Field
}

type planEffects struct {
	processes []logging.ProcessSpec
	traces    []pendingTraceEvent
}

func (e *planEffects) merge(other planEffects) {
	e.processes = append(e.processes, other.processes...)
	e.traces = append(e.traces, other.traces...)
}

func (e planEffects) emit(ctx context.Context) {
	for _, spec := range e.processes {
		if spec.EventKey == "" {
			spec.EventKey = "application_deploy"
		}
		_ = logging.EmitProcess(ctx, spec)
	}
	for _, tr := range e.traces {
		traceJobEvent(ctx, tr.event, tr.job, tr.fields...)
	}
}

func (p *Planner) planTx(ctx context.Context, tx *sql.Tx, in PlanInput) (PlanResult, planEffects, error) {
	var effects planEffects
	if in.IdempotencyKey != "" {
		if existing, found, err := scanExistingJob(ctx, tx, in.ApplicationID, in.IdempotencyKey); err != nil {
			return PlanResult{}, effects, err
		} else if found {
			effects.traces = append(effects.traces, pendingTraceEvent{
				event:  "job_merged",
				job:    existing,
				fields: []zap.Field{zap.String("reason", "idempotency_key_replay")},
			})
			return PlanResult{Job: existing, Merged: true}, effects, nil
		}
	}
	if in.IntentID == "" {
		in.IntentID = id.New("intent")
	}
	if in.InstanceID == "" {
		in.InstanceID = in.ApplicationID + "-" + in.ServerID
	}
	if in.Action == "" {
		in.Action = actionForDesired(in.DesiredState)
	}
	if in.DesiredState == "" {
		in.DesiredState = desiredForAction(in.Action)
	}
	if in.DesiredSpecJSON == nil {
		in.DesiredSpecJSON = json.RawMessage(`{}`)
	}
	in.Reason = activitylog.Redact(in.Reason)
	prevInstance, hasPrevInstance, err := scanInstanceDesiredSnapshot(ctx, tx, in.ApplicationID, in.ServerID)
	if err != nil {
		return PlanResult{}, effects, err
	}
	active, found, err := scanActiveJob(ctx, tx, in.ApplicationID, in.ServerID)
	if err != nil {
		return PlanResult{}, effects, err
	}
	if found && in.Automatic && sameRunningInstanceWork(prevInstance, hasPrevInstance, active, in) {
		return PlanResult{Job: active, Merged: true}, effects, nil
	}
	now := p.store.now().UTC().Format(time.RFC3339Nano)
	if _, err := tx.ExecContext(ctx, `INSERT INTO application_instances(id,application_id,server_id,container_name,container_id,desired_state,desired_generation,desired_spec_hash,desired_revision_id,desired_spec_json,status,runtime_spec_json,last_deployed_generation,last_error,created_at,updated_at)
		VALUES(?,?,?,?,?,?,?,?,?,?, 'pending','{}',0,'',?,?)
		ON CONFLICT(application_id,server_id) DO UPDATE SET
			id=excluded.id,container_name=CASE WHEN excluded.container_name<>'' THEN excluded.container_name ELSE application_instances.container_name END,
			desired_state=excluded.desired_state,desired_generation=excluded.desired_generation,desired_spec_hash=excluded.desired_spec_hash,
			desired_revision_id=excluded.desired_revision_id,desired_spec_json=excluded.desired_spec_json,updated_at=excluded.updated_at`,
		in.InstanceID, in.ApplicationID, in.ServerID, in.ContainerName, "", in.DesiredState, in.DesiredGeneration, in.DesiredSpecHash,
		in.DesiredRevisionID, string(in.DesiredSpecJSON), now, now); err != nil {
		return PlanResult{}, effects, err
	}
	// Periodic/report reconciliation may observe the same drift many times
	// while its single durable Job is pending, running, or backing off. Reuse
	// that work silently: creating a fresh intent and rewriting a retryable Job
	// here defeats its backoff/max-attempt boundary and floods the immutable
	// activity stream with linked/superseded relations.
	if found && in.Automatic && samePlannedWork(active, in) {
		return PlanResult{Job: active, Merged: true}, effects, nil
	}
	effects.processes = append(effects.processes, buildPlanRequestEvent(ctx, tx, in))
	if found {
		if active.State == JobRunning && active.IntentID != in.IntentID {
			effects.processes = append(effects.processes, buildRunningIntentEvent(ctx, tx, active, in))
		}
		if active.State == JobPending || active.State == JobFailedRetryable {
			if _, err := tx.ExecContext(ctx, `UPDATE event_runs SET instance_id=?,action=?,desired_generation=?,desired_spec_hash=?,desired_revision_id=?,desired_spec_json=?,remove_data=?,force_nonce=?,priority=?,next_run_at=NULL,intent_id=?,operation_id=CASE WHEN TRIM(?)<>'' THEN ? ELSE id END,trigger_type=?,trigger_resource_type=?,trigger_resource_id=?,reason=?,summary=?,error='',error_code='',error_class='',error_message='',error_detail='',finished_at=NULL,updated_at=? WHERE type=? AND id=? AND status IN ('queued','failed_retryable')`,
				in.InstanceID, in.Action, in.DesiredGeneration, in.DesiredSpecHash, in.DesiredRevisionID, string(in.DesiredSpecJSON), boolInt(in.RemoveData), in.ForceNonce,
				in.Priority, in.IntentID, in.IntentID, in.IntentID, in.TriggerType, in.TriggerResourceType, in.TriggerResourceID, in.Reason, in.Reason, now, deployRunType, active.ID); err != nil {
				return PlanResult{}, effects, err
			}
			active, err = scanJobTx(ctx, tx, active.ID)
			if err != nil {
				return PlanResult{}, effects, err
			}
			effects.traces = append(effects.traces, pendingTraceEvent{
				event:  "job_merged",
				job:    active,
				fields: []zap.Field{zap.String("reason", "active_pending_or_retryable_reused")},
			})
		} else if active.State == JobRunning && (in.ForceNonce > active.ForceNonce || active.IntentID != in.IntentID) {
			// Keep the in-flight execution fenced by its original snapshot/lease,
			// but adopt the newer intent (and force nonce) on the same conflict-
			// domain row so Requeue/ORCH-REC-001 do not depend on activity_events.
			// The worker observes nonce/desired mismatch after its RPC and requeues.
			forceNonce := active.ForceNonce
			if in.ForceNonce > forceNonce {
				forceNonce = in.ForceNonce
			}
			if _, err := tx.ExecContext(ctx, `UPDATE event_runs SET intent_id=?,operation_id=CASE WHEN TRIM(?)<>'' THEN ? ELSE id END,force_nonce=?,updated_at=CASE WHEN error_class='uncertainty' THEN updated_at ELSE ? END WHERE type=? AND id=? AND status='running'`, in.IntentID, in.IntentID, in.IntentID, forceNonce, now, deployRunType, active.ID); err != nil {
				return PlanResult{}, effects, err
			}
			active.IntentID = in.IntentID
			active.ForceNonce = forceNonce
			effects.traces = append(effects.traces, pendingTraceEvent{
				event:  "job_merged",
				job:    active,
				fields: []zap.Field{zap.String("reason", "running_intent_adopted")},
			})
		}
		return PlanResult{Job: active, Merged: true}, effects, nil
	}
	job := Job{ID: id.New("job"), ApplicationID: in.ApplicationID, ServerID: in.ServerID, InstanceID: in.InstanceID,
		Action: in.Action, DesiredGeneration: in.DesiredGeneration, DesiredSpecHash: in.DesiredSpecHash, DesiredRevisionID: in.DesiredRevisionID,
		DesiredSpecJSON: in.DesiredSpecJSON, RemoveData: in.RemoveData, ForceNonce: in.ForceNonce, State: JobPending, Priority: in.Priority,
		IntentID: in.IntentID, TriggerType: in.TriggerType, TriggerResourceType: in.TriggerResourceType, TriggerResourceID: in.TriggerResourceID,
		Reason: in.Reason, IdempotencyKey: in.IdempotencyKey, CreatedAt: p.store.now().UTC(), UpdatedAt: p.store.now().UTC()}
	if _, err := tx.ExecContext(ctx, `INSERT INTO event_runs (
		id, operation_id, type, parent_task_id, child_index, child_count,
		execution_mode, concurrency_key, schedule_key, quiet,
		server_id, node_id, resource_type, resource_id,
		trigger_type, trigger_resource_type, trigger_resource_id,
		trigger_task_id, triggered_by, params_json, metadata_json,
		status, stage, percentage, summary, error,
		retry_count, max_retries, next_run_at, created_at, started_at, finished_at,
		application_id, instance_id, action,
		desired_generation, desired_spec_hash, desired_revision_id, desired_spec_json,
		remove_data, force_nonce, priority, attempts,
		lease_owner, lease_token, lease_expires_at, execution_id, intent_id,
		reason, idempotency_key, last_stage, last_steps_json,
		error_code, error_class, error_message, error_detail, updated_at
	) VALUES (
		?, CASE WHEN TRIM(?) <> '' THEN ? ELSE ? END, 'application_deploy', '', 0, 0,
		'single', ?, '', 0,
		?, ?, 'application', ?,
		?, ?, ?,
		'', '', '{}', '{}',
		'queued', '', NULL, ?, '',
		0, 0, NULL, ?, NULL, NULL,
		?, ?, ?,
		?, ?, ?, ?,
		?, ?, ?, 0,
		'', '', NULL, '', ?,
		?, ?, '', '[]',
		'', '', '', '', ?
	)`,
		job.ID, job.IntentID, job.IntentID, job.ID,
		deployConcurrencyKey(job.ApplicationID, job.ServerID),
		job.ServerID, job.ServerID, job.ApplicationID,
		job.TriggerType, job.TriggerResourceType, job.TriggerResourceID,
		job.Reason, now,
		job.ApplicationID, job.InstanceID, job.Action,
		job.DesiredGeneration, job.DesiredSpecHash, job.DesiredRevisionID, string(job.DesiredSpecJSON),
		boolInt(job.RemoveData), job.ForceNonce, job.Priority,
		job.IntentID, job.Reason, job.IdempotencyKey, now); err != nil {
		return PlanResult{}, effects, err
	}
	effects.traces = append(effects.traces, pendingTraceEvent{
		event:  "job_created",
		job:    job,
		fields: []zap.Field{zap.String("reason", "no_active_job")},
	})
	return PlanResult{Job: job, Created: true}, effects, nil
}

type instanceDesiredSnapshot struct {
	ID            string
	ContainerName string
	DesiredState  string
	Generation    int
	SpecHash      string
	RevisionID    string
	SpecJSON      string
}

func scanInstanceDesiredSnapshot(ctx context.Context, tx *sql.Tx, appID, serverID string) (instanceDesiredSnapshot, bool, error) {
	var snap instanceDesiredSnapshot
	err := tx.QueryRowContext(ctx,
		`SELECT COALESCE(id,''),COALESCE(container_name,''),COALESCE(desired_state,''),COALESCE(desired_generation,0),COALESCE(desired_spec_hash,''),COALESCE(desired_revision_id,''),COALESCE(desired_spec_json,'{}') FROM application_instances WHERE application_id=? AND server_id=?`,
		appID, serverID,
	).Scan(&snap.ID, &snap.ContainerName, &snap.DesiredState, &snap.Generation, &snap.SpecHash, &snap.RevisionID, &snap.SpecJSON)
	if errors.Is(err, sql.ErrNoRows) {
		return instanceDesiredSnapshot{}, false, nil
	}
	if err != nil {
		return instanceDesiredSnapshot{}, false, err
	}
	return snap, true, nil
}

func sameRunningInstanceWork(prev instanceDesiredSnapshot, hasPrev bool, active Job, in PlanInput) bool {
	return hasPrev &&
		active.State == JobRunning &&
		prev.ID == in.InstanceID &&
		prev.DesiredState == in.DesiredState &&
		prev.Generation == in.DesiredGeneration &&
		strings.TrimSpace(prev.SpecHash) == strings.TrimSpace(in.DesiredSpecHash) &&
		strings.TrimSpace(prev.RevisionID) == strings.TrimSpace(in.DesiredRevisionID) &&
		sameJSON(prev.SpecJSON, in.DesiredSpecJSON) &&
		(strings.TrimSpace(in.ContainerName) == "" || prev.ContainerName == in.ContainerName) &&
		(in.Action != ActionPurge || active.RemoveData == in.RemoveData) &&
		(in.ForceNonce == 0 || active.ForceNonce == in.ForceNonce)
}

func samePlannedWork(job Job, in PlanInput) bool {
	return job.InstanceID == in.InstanceID &&
		job.Action == in.Action &&
		job.DesiredGeneration == in.DesiredGeneration &&
		job.DesiredSpecHash == in.DesiredSpecHash &&
		job.DesiredRevisionID == in.DesiredRevisionID &&
		job.RemoveData == in.RemoveData &&
		// An automatic scan without a new force intent must preserve the
		// existing forced Job, including its retry deadline and diagnostics.
		(in.ForceNonce == 0 || job.ForceNonce == in.ForceNonce)
}

func validatePlanInput(in PlanInput) error {
	if strings.TrimSpace(in.ApplicationID) == "" || strings.TrimSpace(in.ServerID) == "" {
		return &ValidationError{Message: "application and server are required"}
	}
	if in.Action != "" && in.Action != ActionApply && in.Action != ActionStop && in.Action != ActionPurge {
		return &ValidationError{Message: "unsupported reconcile action"}
	}
	return nil
}

func actionForDesired(desired string) string {
	if desired == DesiredPurged {
		return ActionPurge
	}
	if desired == DesiredStopped {
		return ActionStop
	}
	return ActionApply
}

func desiredForAction(action string) string {
	if action == ActionPurge {
		return DesiredPurged
	}
	if action == ActionStop {
		return DesiredStopped
	}
	return DesiredRunning
}

func boolInt(value bool) int {
	if value {
		return 1
	}
	return 0
}

// deployConcurrencyKey scopes one active deploy Run per application+server
// for Manager queue visibility; the partial unique index remains the hard lock.
func deployConcurrencyKey(applicationID, serverID string) string {
	return "application_deploy:" + strings.TrimSpace(applicationID) + ":" + strings.TrimSpace(serverID)
}

func scanActiveJob(ctx context.Context, tx *sql.Tx, appID, serverID string) (Job, bool, error) {
	return scanJobPredicate(ctx, tx, `application_id=? AND server_id=? AND status IN ('queued','running','failed_retryable')`, appID, serverID)
}

func scanExistingJob(ctx context.Context, tx *sql.Tx, appID, key string) (Job, bool, error) {
	return scanJobPredicate(ctx, tx, `application_id=? AND idempotency_key<>'' AND idempotency_key=?`, appID, key)
}

func scanJobPredicate(ctx context.Context, tx *sql.Tx, predicate string, args ...any) (Job, bool, error) {
	row := tx.QueryRowContext(ctx, `SELECT `+jobColumns+` FROM event_runs WHERE type=? AND `+predicate+` ORDER BY created_at DESC,id DESC LIMIT 1`, append([]any{deployRunType}, args...)...)
	job, err := scanJob(row)
	if errors.Is(err, sql.ErrNoRows) {
		return Job{}, false, nil
	}
	return job, err == nil, err
}

func scanJobTx(ctx context.Context, tx *sql.Tx, jobID string) (Job, error) {
	return scanJob(tx.QueryRowContext(ctx, `SELECT `+jobColumns+` FROM event_runs WHERE type=? AND id=?`, deployRunType, jobID))
}

var ErrStoreUnavailable = errors.New("orchestrator store unavailable")

type ValidationError struct{ Message string }

func (e *ValidationError) Error() string { return e.Message }

// An in-flight row keeps its original intent/execution fencing. New requests
// nevertheless get immutable identities and a relation to the shared work.
func buildRunningIntentEvent(ctx context.Context, tx *sql.Tx, active Job, in PlanInput) logging.ProcessSpec {
	resources := []activitylog.Resource{{Type: "application", ID: in.ApplicationID, Role: "target", RevisionID: in.DesiredRevisionID, Generation: in.DesiredGeneration}, {Type: "server", ID: in.ServerID, Role: "executor"}}
	for i := range resources {
		table := "applications"
		if resources[i].Type == "server" {
			table = "servers"
		}
		_ = tx.QueryRowContext(ctx, "SELECT name FROM "+table+" WHERE id=?", resources[i].ID).Scan(&resources[i].Name)
	}

	eventType := "execution.linked"
	operationID := in.IntentID
	phase := "waiting"
	result := ""
	related := active.IntentID
	if active.DesiredGeneration != in.DesiredGeneration || active.DesiredRevisionID != in.DesiredRevisionID || active.Action != in.Action || active.ForceNonce != in.ForceNonce {
		eventType = "intent.superseded"
		operationID = active.IntentID
		phase = "ended"
		result = "superseded"
		related = in.IntentID
	}
	appName, serverName := in.ApplicationID, in.ServerID
	for _, r := range resources {
		if r.Type == "application" && r.Name != "" {
			appName = r.Name
		}
		if r.Type == "server" && r.Name != "" {
			serverName = r.Name
		}
	}
	title := logging.DeployTitle(in.Action, appName, serverName)
	summary := "Linked execution to existing deploy job"
	state := logging.ProcessRunning
	finished := false
	if eventType == "intent.superseded" {
		summary = fmt.Sprintf("Superseded prior intent %s with updated desired state", related)
		state = logging.ProcessCancelled
		finished = true
	}
	return logging.ProcessSpec{
		EventID:     operationID,
		Module:      "orchestrator",
		Origin:      events.OriginProcess,
		OperationID: operationID,
		ExecutionID: active.ExecutionID,
		Title:       title,
		Summary:     summary,
		State:       state,
		Finished:    finished,
		EventType:   eventType,
		Resources:   resources,
		Fields: []zap.Field{
			zap.String("jobId", active.ID),
			zap.String("relatedOperationId", related),
			zap.String("phase", phase),
			zap.String("result", result),
		},
	}
}

func buildPlanRequestEvent(ctx context.Context, tx *sql.Tx, in PlanInput) logging.ProcessSpec {
	resources := []activitylog.Resource{{Type: "application", ID: in.ApplicationID, Role: "target", RevisionID: in.DesiredRevisionID, Generation: in.DesiredGeneration}, {Type: "server", ID: in.ServerID, Role: "executor"}}
	for i := range resources {
		table := "applications"
		if resources[i].Type == "server" {
			table = "servers"
		}
		_ = tx.QueryRowContext(ctx, "SELECT name FROM "+table+" WHERE id=?", resources[i].ID).Scan(&resources[i].Name)
	}
	actor := activitylog.ActorFromContext(ctx)
	if actor.Kind == "" {
		actor = activitylog.Actor{Kind: "controller", ID: "application"}
	}
	appName, serverName := in.ApplicationID, in.ServerID
	for _, r := range resources {
		if r.Type == "application" && r.Name != "" {
			appName = r.Name
		}
		if r.Type == "server" && r.Name != "" {
			serverName = r.Name
		}
	}
	summary := strings.TrimSpace(in.Reason)
	if summary == "" {
		summary = fmt.Sprintf("Deploy requested (trigger %s, generation %d)", firstNonEmpty(in.TriggerType, "manual"), in.DesiredGeneration)
	}
	return logging.ProcessSpec{
		EventID:     in.IntentID,
		Module:      "orchestrator",
		Origin:      events.OriginProcess,
		OperationID: in.IntentID,
		Title:       logging.DeployTitle(in.Action, appName, serverName),
		Summary:     summary,
		State:       logging.ProcessQueued,
		EventType:   "operation.requested",
		Actor:       map[string]string{"kind": actor.Kind, "id": actor.ID, "name": actor.Name},
		Resources:   resources,
		Fields: []zap.Field{
			zap.String("action", in.Action),
			zap.String("trigger", in.TriggerType),
			zap.Int("desiredGeneration", in.DesiredGeneration),
			zap.String("desiredRevisionId", in.DesiredRevisionID),
		},
	}
}
