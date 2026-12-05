package tasks

import (
	"context"
	"fmt"
	"testing"
	"time"

	platformevents "panel/internal/platform/events"
)

func seedGCAppAndServer(t *testing.T, svc *Service, appID string, generation int, serverID string) {
	t.Helper()
	now := time.Now().UTC().Format(time.RFC3339Nano)
	if _, err := svc.db.Exec(`INSERT OR IGNORE INTO credentials(id,name,type,username,created_at,updated_at) VALUES('cred-gc','gc','password','root',?,?)`, now, now); err != nil {
		t.Fatalf("seed credential: %v", err)
	}
	if _, err := svc.db.Exec(`INSERT OR IGNORE INTO servers(id,name,host,port,credential_id,created_at,updated_at) VALUES(?,?,?,22,'cred-gc',?,?)`, serverID, serverID, "127.0.0.1", now, now); err != nil {
		t.Fatalf("seed server %s: %v", serverID, err)
	}
	if _, err := svc.db.Exec(`INSERT OR IGNORE INTO applications(id,name,generation,spec_yaml,job_id,created_at,updated_at) VALUES(?,?,?,'','',?,?)`, appID, appID, generation, now, now); err != nil {
		t.Fatalf("seed application %s: %v", appID, err)
	}
}

func TestCleanupDeployHistoryCompactsAndPrunesSafely(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	seedGCAppAndServer(t, svc, "app-1", 10, "srv-1")

	now := time.Now().UTC()
	insertDeploy := func(id, appID, serverID, status, specJSON string, createdAt, finishedAt time.Time) {
		t.Helper()
		var fin any
		if !finishedAt.IsZero() {
			fin = finishedAt.Format(time.RFC3339Nano)
		}
		if _, err := svc.db.ExecContext(ctx, `INSERT INTO event_runs(
			id, operation_id, type, status, application_id, server_id, node_id, resource_type, resource_id,
			desired_spec_json, created_at, finished_at, updated_at
		) VALUES(?, ?, 'application_deploy', ?, ?, ?, ?, 'application', ?, ?, ?, ?, ?)`,
			id, id, status, appID, serverID, serverID, appID, specJSON,
			createdAt.Format(time.RFC3339Nano), fin, createdAt.Format(time.RFC3339Nano)); err != nil {
			t.Fatalf("insert deploy %s: %v", id, err)
		}
		if _, err := svc.db.ExecContext(ctx, `INSERT INTO event_run_steps(id, task_id, step, status) VALUES(?, ?, 'apply', ?)`, "step-"+id, id, status); err != nil {
			t.Fatalf("insert step %s: %v", id, err)
		}
	}

	// 1. Active deploy run must NEVER be compacted or deleted, even if old.
	insertDeploy("dep-active", "app-1", "srv-1", StatusRunning, `{"image":"keep-me"}`, now.Add(-20*24*time.Hour), time.Time{})

	// 2. Old terminal deploy row referenced by application_instances.last_reconcile_job_id
	//    must be compacted, NEVER deleted.
	insertDeploy("dep-referenced", "app-1", "srv-1", StatusCompleted, `{"image":"big-payload-ref"}`, now.Add(-30*24*time.Hour), now.Add(-30*24*time.Hour))
	if _, err := svc.db.ExecContext(ctx, `INSERT INTO application_instances(
		id, application_id, server_id, container_name, last_reconcile_job_id, created_at, updated_at
	) VALUES('inst-1', 'app-1', 'srv-1', 'c-1', 'dep-referenced', ?, ?)`, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("insert instance: %v", err)
	}

	// 3. Five recent terminal rows for (app-1, srv-1); KeepPerInstance=3 should keep top 3 + dep-referenced.
	for i := 1; i <= 5; i++ {
		ts := now.Add(-time.Duration(6-i) * time.Hour)
		insertDeploy(fmt.Sprintf("dep-recent-%d", i), "app-1", "srv-1", StatusCompleted, `{"image":"big-payload"}`, ts, ts)
	}

	// 4. Single very old terminal row for (app-1, srv-2) (rn=1): must be compacted and KEPT.
	seedGCAppAndServer(t, svc, "app-1", 10, "srv-2")
	insertDeploy("dep-srv2-latest-old", "app-1", "srv-2", StatusFailed, `{"image":"old-latest"}`, now.Add(-20*24*time.Hour), now.Add(-20*24*time.Hour))
	// And an even older row on (app-1, srv-2) (rn=2): must be deleted by retention.
	insertDeploy("dep-srv2-older", "app-1", "srv-2", StatusCompleted, `{"image":"older"}`, now.Add(-25*24*time.Hour), now.Add(-25*24*time.Hour))

	// 5. Orphaned terminal deploy row for a deleted app: must be deleted even though rn=1.
	insertDeploy("dep-orphan", "app-deleted", "srv-1", StatusCompleted, `{"image":"orphan"}`, now.Add(-time.Hour), now.Add(-time.Hour))

	res, err := svc.CleanupDeployHistory(ctx, DeployCleanupOptions{
		Retention:       7 * 24 * time.Hour,
		KeepPerInstance: 3,
		BatchSize:       2,
	})
	if err != nil {
		t.Fatalf("CleanupDeployHistory: %v", err)
	}
	if res.Compacted != 9 {
		t.Fatalf("compacted = %d, want 9 (all terminal deploy rows)", res.Compacted)
	}
	if res.Deleted != 4 {
		t.Fatalf("deleted = %d, want 4 (dep-recent-1, dep-recent-2, dep-srv2-older, dep-orphan)", res.Deleted)
	}

	// Active row kept intact (not compacted).
	var activeSpec string
	if err := svc.db.QueryRow(`SELECT desired_spec_json FROM event_runs WHERE id='dep-active'`).Scan(&activeSpec); err != nil {
		t.Fatalf("active deploy missing: %v", err)
	}
	if activeSpec != `{"image":"keep-me"}` {
		t.Fatalf("active deploy desired_spec_json mutated: %q", activeSpec)
	}

	// Retained terminal rows must exist and be compacted to '{}'.
	for _, kept := range []string{"dep-referenced", "dep-recent-3", "dep-recent-4", "dep-recent-5", "dep-srv2-latest-old"} {
		var spec string
		if err := svc.db.QueryRow(`SELECT desired_spec_json FROM event_runs WHERE id=?`, kept).Scan(&spec); err != nil {
			t.Fatalf("expected kept deploy %s to exist: %v", kept, err)
		}
		if spec != "{}" {
			t.Fatalf("kept terminal deploy %s desired_spec_json = %q, want {}", kept, spec)
		}
	}

	// Deleted rows and their cascaded steps must be gone.
	for _, gone := range []string{"dep-recent-1", "dep-recent-2", "dep-srv2-older", "dep-orphan"} {
		var cnt int
		if err := svc.db.QueryRow(`SELECT COUNT(*) FROM event_runs WHERE id=?`, gone).Scan(&cnt); err != nil || cnt != 0 {
			t.Fatalf("expected deploy %s deleted, count=%d err=%v", gone, cnt, err)
		}
		if err := svc.db.QueryRow(`SELECT COUNT(*) FROM event_run_steps WHERE task_id=?`, gone).Scan(&cnt); err != nil || cnt != 0 {
			t.Fatalf("expected cascaded steps for %s deleted, count=%d err=%v", gone, cnt, err)
		}
	}
}

func TestCleanupApplicationRevisionsCompactsAndPreservesReferences(t *testing.T) {
	svc := newTestService(t)
	ctx := context.Background()
	seedGCAppAndServer(t, svc, "app-1", 2, "srv-1")

	now := time.Now().UTC()
	insertRev := func(id, appID string, gen int, jobJSON string) {
		t.Helper()
		if _, err := svc.db.ExecContext(ctx, `INSERT INTO application_revisions(
			id, application_id, generation, spec_hash, rendered_runtime_spec, job_json, created_at
		) VALUES(?, ?, ?, ?, '{"image":"nginx"}', ?, ?)`,
			id, appID, gen, fmt.Sprintf("hash-%d", gen), jobJSON, now.Add(time.Duration(gen)*time.Minute).Format(time.RFC3339Nano)); err != nil {
			t.Fatalf("insert rev %s: %v", id, err)
		}
	}

	// Generations 1..8 for app-1 (current applications.generation = 2).
	for g := 1; g <= 8; g++ {
		insertRev(fmt.Sprintf("rev-g%d", g), "app-1", g, `{"duplicate":"big"}`)
	}
	// Reference rev-g1 from application_instances.desired_revision_id.
	if _, err := svc.db.ExecContext(ctx, `INSERT INTO application_instances(
		id, application_id, server_id, container_name, desired_revision_id, created_at, updated_at
	) VALUES('inst-1', 'app-1', 'srv-1', 'c-1', 'rev-g1', ?, ?)`, now.Format(time.RFC3339Nano), now.Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("insert instance: %v", err)
	}
	// Reference rev-g3 from an active deploy run.
	if _, err := svc.db.ExecContext(ctx, `INSERT INTO event_runs(
		id, operation_id, type, status, application_id, server_id, desired_revision_id, created_at
	) VALUES('run-active', 'op-1', 'application_deploy', 'queued', 'app-1', 'srv-1', 'rev-g3', ?)`, now.Format(time.RFC3339Nano)); err != nil {
		t.Fatalf("insert active run: %v", err)
	}
	// Orphan revision for a deleted app.
	insertRev("rev-orphan", "app-gone", 1, `{"duplicate":"orphan"}`)

	// KeepPerApplication=3 keeps top 3 (g8, g7, g6) + g1 (instance ref) + g2 (app current gen) + g3 (active run ref).
	// Deletable: g4, g5, rev-orphan => 3 rows.
	res, err := svc.CleanupApplicationRevisions(ctx, RevisionCleanupOptions{
		KeepPerApplication: 3,
		BatchSize:          2,
	})
	if err != nil {
		t.Fatalf("CleanupApplicationRevisions: %v", err)
	}
	if res.Compacted != 9 {
		t.Fatalf("compacted = %d, want 9", res.Compacted)
	}
	if res.Deleted != 3 {
		t.Fatalf("deleted = %d, want 3 (rev-g4, rev-g5, rev-orphan)", res.Deleted)
	}

	for _, kept := range []string{"rev-g1", "rev-g2", "rev-g3", "rev-g6", "rev-g7", "rev-g8"} {
		var jobJSON string
		if err := svc.db.QueryRow(`SELECT job_json FROM application_revisions WHERE id=?`, kept).Scan(&jobJSON); err != nil {
			t.Fatalf("expected revision %s kept: %v", kept, err)
		}
		if jobJSON != "{}" {
			t.Fatalf("kept revision %s job_json = %q, want {}", kept, jobJSON)
		}
	}
	for _, gone := range []string{"rev-g4", "rev-g5", "rev-orphan"} {
		var cnt int
		if err := svc.db.QueryRow(`SELECT COUNT(*) FROM application_revisions WHERE id=?`, gone).Scan(&cnt); err != nil || cnt != 0 {
			t.Fatalf("expected revision %s deleted, count=%d err=%v", gone, cnt, err)
		}
	}
}

func TestCleanupWorkerRunsAllGCStagesAndTracksRunningState(t *testing.T) {
	svc := newTestService(t)
	logDB := testLogDB(t, svc)
	ctx := context.Background()
	now := time.Now().UTC()

	// Seed 1 old generic run, 1 orphan deploy run, 1 orphan revision, 1 old LogDB event.
	oldGeneric, err := svc.Create(ctx, CreateInput{Type: "test", Summary: "old", Status: StatusCompleted})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.ExecContext(ctx, `UPDATE event_runs SET finished_at=? WHERE id=?`, now.Add(-48*time.Hour).Format(time.RFC3339Nano), oldGeneric.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.ExecContext(ctx, `INSERT INTO event_runs(id, operation_id, type, status, application_id, server_id, desired_spec_json, created_at, finished_at)
		VALUES('dep-orphan-w', 'op', 'application_deploy', 'completed', 'app-missing', 'srv-1', '{"big":true}', ?, ?)`,
		now.Add(-time.Hour).Format(time.RFC3339Nano), now.Add(-time.Hour).Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	if _, err := svc.db.ExecContext(ctx, `INSERT INTO application_revisions(id, application_id, generation, spec_hash, job_json, created_at)
		VALUES('rev-orphan-w', 'app-missing', 1, 'h', '{"big":true}', ?)`, now.Format(time.RFC3339Nano)); err != nil {
		t.Fatal(err)
	}
	oldTS := now.Add(-45 * 24 * time.Hour).Format(time.RFC3339Nano)
	if _, err := logDB.ExecContext(ctx, `INSERT INTO events(id, module, level, origin, state, started_at, updated_at, finished_at)
		VALUES('evt-old-w', 'http', 'info', 'user', 'succeeded', ?, ?, ?)`, oldTS, oldTS, oldTS); err != nil {
		t.Fatal(err)
	}

	worker := NewCleanupWorker(svc, WithEventsStore(platformevents.NewStore(logDB)))
	if worker.Running() {
		t.Fatal("worker should not report Running before Start")
	}
	worker.run(ctx)

	var cnt int
	for _, check := range []struct {
		name string
		sql  string
		log  bool
	}{
		{"old generic run", `SELECT COUNT(*) FROM event_runs WHERE id='` + oldGeneric.ID + `'`, false},
		{"orphan deploy run", `SELECT COUNT(*) FROM event_runs WHERE id='dep-orphan-w'`, false},
		{"orphan revision", `SELECT COUNT(*) FROM application_revisions WHERE id='rev-orphan-w'`, false},
		{"old log event", `SELECT COUNT(*) FROM events WHERE id='evt-old-w'`, true},
	} {
		db := svc.db
		if check.log {
			db = logDB
		}
		if err := db.QueryRow(check.sql).Scan(&cnt); err != nil || cnt != 0 {
			t.Fatalf("%s not cleaned by CleanupWorker.run: count=%d err=%v", check.name, cnt, err)
		}
	}

	worker.Start(ctx)
	if !worker.Running() {
		t.Fatal("worker should report Running after Start")
	}
	worker.Stop()
	if worker.Running() {
		t.Fatal("worker should not report Running after Stop")
	}
}
