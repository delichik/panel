package tasks

import (
	"context"
	"database/sql"
	"time"

	"panel/internal/platform/database/orm"
)

const (
	defaultGCBatchSize                  = 1000
	defaultDeployHistoryRetention       = 7 * 24 * time.Hour
	defaultDeployHistoryKeepPerInstance = 20
	defaultRevisionsKeepPerApp          = 5
)

// DeployCleanupOptions configures compaction and retention GC for terminal
// application_deploy rows in AppDB event_runs (ENG-RET-001 class 3).
type DeployCleanupOptions struct {
	Retention       time.Duration
	KeepPerInstance int
	BatchSize       int
}

// DeployCleanupResult reports how many terminal deploy rows were compacted or
// deleted in a single GC pass.
type DeployCleanupResult struct {
	Compacted int64
	Deleted   int64
}

// RevisionCleanupOptions configures compaction and GC for unreferenced rows in
// AppDB application_revisions.
type RevisionCleanupOptions struct {
	KeepPerApplication int
	BatchSize          int
}

// RevisionCleanupResult reports how many revision rows had redundant job_json
// cleared or were deleted in a single GC pass.
type RevisionCleanupResult struct {
	Compacted int64
	Deleted   int64
}

// CleanupDeployHistory compacts bulky desired_spec_json payloads on terminal
// application_deploy runs and prunes orphaned, expired, or excess terminal
// deploy history in bounded batches.
//
// Invariants:
//   - Never modifies or deletes active rows (queued, running, failed_retryable).
//   - Never deletes any row referenced by application_instances.last_reconcile_job_id.
//   - Always keeps at least the latest terminal deploy row per existing
//     (application_id, server_id) pair for instance diagnostics.
func (s *Service) CleanupDeployHistory(ctx context.Context, opts DeployCleanupOptions) (DeployCleanupResult, error) {
	if s == nil || s.db == nil {
		return DeployCleanupResult{}, nil
	}
	if opts.Retention <= 0 {
		opts.Retention = defaultDeployHistoryRetention
	}
	if opts.KeepPerInstance <= 0 {
		opts.KeepPerInstance = defaultDeployHistoryKeepPerInstance
	}
	if opts.BatchSize <= 0 {
		opts.BatchSize = defaultGCBatchSize
	}

	var out DeployCleanupResult

	// 1. Compact desired_spec_json on terminal deploy runs. Terminal rows no
	//    longer execute, and desired_spec_json can embed base64 managed files
	//    or reverse-proxy static assets.
	compactSQL := `
UPDATE event_runs
SET desired_spec_json = '{}'
WHERE id IN (
  SELECT id FROM event_runs
  WHERE type = 'application_deploy'
    AND status IN (` + placeholders(len(terminalStatuses)) + `)
    AND desired_spec_json <> '{}'
  LIMIT ?
)`
	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		args := append([]any{}, stringArgs(terminalStatuses)...)
		args = append(args, opts.BatchSize)
		res, err := orm.RawExec(ctx, s.db, compactSQL, args...)
		if err != nil {
			return out, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return out, err
		}
		out.Compacted += n
		if n < int64(opts.BatchSize) {
			break
		}
	}

	// 2. Delete orphaned, excess, or expired terminal deploy runs in batches.
	hasApps, err := gcTableExists(ctx, s.db, "applications")
	if err != nil {
		return out, err
	}
	hasInstances, err := gcTableExists(ctx, s.db, "application_instances")
	if err != nil {
		return out, err
	}

	orphanClause := ""
	if hasApps {
		orphanClause = ` OR (ranked.application_id <> '' AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.id = ranked.application_id))`
	}
	protectedClause := ""
	if hasInstances {
		protectedClause = ` AND ranked.id NOT IN (SELECT last_reconcile_job_id FROM application_instances WHERE last_reconcile_job_id <> '')`
	}

	cutoff := time.Now().UTC().Add(-opts.Retention).Format(time.RFC3339Nano)
	deleteSQL := `
WITH ranked AS (
  SELECT
    id,
    application_id,
    COALESCE(NULLIF(finished_at, ''), NULLIF(updated_at, ''), created_at) AS effective_at,
    ROW_NUMBER() OVER (
      PARTITION BY application_id, server_id
      ORDER BY created_at DESC, id DESC
    ) AS rn
  FROM event_runs
  WHERE type = 'application_deploy'
    AND status IN (` + placeholders(len(terminalStatuses)) + `)
)
DELETE FROM event_runs
WHERE id IN (
  SELECT ranked.id FROM ranked
  WHERE (
    ranked.rn > ?
    OR (ranked.rn > 1 AND ranked.effective_at < ?)` + orphanClause + `
  )` + protectedClause + `
  LIMIT ?
)`

	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		args := append([]any{}, stringArgs(terminalStatuses)...)
		args = append(args, opts.KeepPerInstance, cutoff, opts.BatchSize)
		res, err := orm.RawExec(ctx, s.db, deleteSQL, args...)
		if err != nil {
			return out, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return out, err
		}
		out.Deleted += n
		if n < int64(opts.BatchSize) {
			break
		}
	}

	if out.Deleted > 0 {
		s.invalidateAllFirstActiveKeys()
	}
	return out, nil
}

// CleanupApplicationRevisions compacts the unused job_json column on existing
// application_revisions rows and prunes unreferenced old or orphaned revisions
// in bounded batches.
//
// Invariants:
//   - Never deletes revisions matching an existing application's current
//     (application_id, generation).
//   - Never deletes revisions referenced by application_instances.desired_revision_id.
//   - Never deletes revisions referenced by an active application_deploy run.
//   - Keeps at least KeepPerApplication latest revisions per existing application.
func (s *Service) CleanupApplicationRevisions(ctx context.Context, opts RevisionCleanupOptions) (RevisionCleanupResult, error) {
	if s == nil || s.db == nil {
		return RevisionCleanupResult{}, nil
	}
	hasRevisions, err := gcTableExists(ctx, s.db, "application_revisions")
	if err != nil || !hasRevisions {
		return RevisionCleanupResult{}, err
	}
	if opts.KeepPerApplication <= 0 {
		opts.KeepPerApplication = defaultRevisionsKeepPerApp
	}
	if opts.BatchSize <= 0 {
		opts.BatchSize = defaultGCBatchSize
	}

	var out RevisionCleanupResult

	// 1. Compact redundant job_json column (unused duplicate of rendered_runtime_spec).
	const compactSQL = `
UPDATE application_revisions
SET job_json = '{}'
WHERE id IN (
  SELECT id FROM application_revisions
  WHERE job_json <> '{}'
  LIMIT ?
)`
	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		res, err := orm.RawExec(ctx, s.db, compactSQL, opts.BatchSize)
		if err != nil {
			return out, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return out, err
		}
		out.Compacted += n
		if n < int64(opts.BatchSize) {
			break
		}
	}

	// 2. Prune orphaned and excess unreferenced revisions in batches.
	hasApps, err := gcTableExists(ctx, s.db, "applications")
	if err != nil {
		return out, err
	}
	hasInstances, err := gcTableExists(ctx, s.db, "application_instances")
	if err != nil {
		return out, err
	}
	hasRuns, err := gcTableExists(ctx, s.db, "event_runs")
	if err != nil {
		return out, err
	}

	orphanClause := ""
	currentGenClause := ""
	if hasApps {
		orphanClause = ` OR NOT EXISTS (SELECT 1 FROM applications a WHERE a.id = r.application_id)`
		currentGenClause = ` AND NOT EXISTS (SELECT 1 FROM applications a WHERE a.id = r.application_id AND a.generation = r.generation)`
	}
	instanceClause := ""
	if hasInstances {
		instanceClause = ` AND NOT EXISTS (SELECT 1 FROM application_instances i WHERE i.desired_revision_id = r.id)`
	}
	activeRunClause := ""
	if hasRuns {
		activeRunClause = ` AND NOT EXISTS (SELECT 1 FROM event_runs e WHERE e.type = 'application_deploy' AND e.status IN ('queued','running','failed_retryable') AND e.desired_revision_id = r.id)`
	}

	deleteSQL := `
WITH ranked AS (
  SELECT
    id,
    application_id,
    generation,
    ROW_NUMBER() OVER (
      PARTITION BY application_id
      ORDER BY generation DESC, created_at DESC, id DESC
    ) AS rn
  FROM application_revisions
)
DELETE FROM application_revisions
WHERE id IN (
  SELECT r.id FROM ranked r
  WHERE (
    r.rn > ?` + orphanClause + `
  )` + currentGenClause + instanceClause + activeRunClause + `
  LIMIT ?
)`

	for {
		if err := ctx.Err(); err != nil {
			return out, err
		}
		res, err := orm.RawExec(ctx, s.db, deleteSQL, opts.KeepPerApplication, opts.BatchSize)
		if err != nil {
			return out, err
		}
		n, err := res.RowsAffected()
		if err != nil {
			return out, err
		}
		out.Deleted += n
		if n < int64(opts.BatchSize) {
			break
		}
	}

	return out, nil
}

func gcTableExists(ctx context.Context, db *sql.DB, name string) (bool, error) {
	var n int
	if err := db.QueryRowContext(ctx, `SELECT COUNT(*) FROM sqlite_master WHERE type='table' AND name=?`, name).Scan(&n); err != nil {
		return false, err
	}
	return n > 0, nil
}
