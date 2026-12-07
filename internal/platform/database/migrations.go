package database

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"
	"time"

	"panel/internal/platform/activitylog"
	"panel/internal/platform/database/models"
	"panel/internal/platform/database/orm"
)

func (s *Store) Migrate(ctx context.Context) error {
	// 0. Compact every database before schema/data migrations touch it. Best
	//    effort: VACUUM failure (busy/locked/timeout) must not block startup.
	for _, db := range []*sql.DB{s.appDB, s.logDB, s.coordDB, s.metricsDB, s.securityDB} {
		vacuumCtx, cancel := context.WithTimeout(ctx, 60*time.Second)
		_, _ = db.ExecContext(vacuumCtx, `VACUUM`)
		cancel()
	}
	// 1. Drop legacy task tables before the ORM takes over the log DB: their
	//    schema predates the task state machine and cannot be upgraded in
	//    place.
	if err := orm.RunSteps(ctx, s.logDB, []orm.Step{legacyResetTaskTablesStep}); err != nil {
		return fmt.Errorf("reset legacy task tables: %w", err)
	}
	// 1.5. AppDB pre-destructive migration: reverse proxy routes must be
	//      backfilled before the destructive schema sync drops the legacy
	//      applications.reverse_proxy_json / facility_app_configs.domains_json
	//      columns that the unified reverse_proxy_routes table replaces.
	if err := orm.RunSteps(ctx, s.appDB, preAppMigrationSteps()); err != nil {
		return fmt.Errorf("pre-migrate reverse proxy routes: %w", err)
	}
	// 2. Per-database schema management: each library is migrated with the
	//    model list of that library only, with destructive mode enabled.
	dbs := []struct {
		db     *sql.DB
		models []any
	}{
		{s.appDB, models.AppModels()},
		{s.logDB, models.LogModels()},
		{s.coordDB, models.CoordinationModels()},
		{s.metricsDB, models.MetricsModels()},
		{s.securityDB, models.SecurityModels()},
	}
	for _, pass := range dbs {
		if _, err := orm.AutoMigrateModels(ctx, pass.db, pass.models, orm.WithDestructive(true), orm.WithSkipDropTables(true)); err != nil {
			return fmt.Errorf("auto migrate schema: %w", err)
		}
	}
	// 2.5. Generic blank-time cleanup (global): every nullable time column of
	//      every registered model is normalized so '' becomes NULL. Runs on
	//      every start so legacy writers (and future regressions) can never
	//      leave rows that break scans with "orm: cannot parse time \"\"".
	for _, pass := range dbs {
		if err := orm.NormalizeBlankTimeColumns(ctx, pass.db, pass.models); err != nil {
			return fmt.Errorf("normalize blank time columns: %w", err)
		}
	}
	// application_revisions used to be written to LogDB. Copy the immutable
	// snapshots forward before unknown-table pruning drops the retired LogDB
	// table at the end of Migrate.
	if err := s.migrateApplicationRevisionsToAppDB(ctx); err != nil {
		return fmt.Errorf("migrate application revisions: %w", err)
	}
	// Legacy AppDB events / log_contexts rows are ephemeral diagnostic logs and
	// are intentionally discarded when Step 8 prunes unknown tables.
	// 3. Cheap idempotent normalization that must re-run on every start so
	//    rows inserted between restarts stay normalized.
	if err := normalizeAppDefaultsOn(ctx, s.appDB); err != nil {
		return err
	}
	// 4. One-time data migrations (recorded in orm_migrations; each step
	//    keeps its original guard so it is a no-op on fresh databases).
	if err := orm.RunSteps(ctx, s.appDB, appMigrationSteps()); err != nil {
		return fmt.Errorf("app migration steps: %w", err)
	}
	if err := orm.RunSteps(ctx, s.logDB, logMigrationSteps()); err != nil {
		return fmt.Errorf("log migration steps: %w", err)
	}
	if err := orm.RunSteps(ctx, s.coordDB, coordMigrationSteps()); err != nil {
		return fmt.Errorf("coordination migration steps: %w", err)
	}
	// 5. Certificate scope constraint rebuild: it needs PRAGMA foreign_keys
	//    toggled off around the table rebuild (legacy rows can carry a
	//    dangling domain_id), which is not possible inside the RunSteps
	//    transaction. Its guard makes it a no-op once applied.
	if err := s.migrateCertificateScopeConstraint(ctx); err != nil {
		return fmt.Errorf("migrate certificate scope constraint: %w", err)
	}
	// 6. Idempotent extra index creation (composite/partial/composite UNIQUE
	//    indexes that orm tags cannot express). Runs after the steps so
	//    unique indexes only see deduplicated data.
	for _, pass := range dbs {
		if err := createExtraIndexes(ctx, pass.db, models.ExtraIndexDDLFor(pass.models)); err != nil {
			return err
		}
	}
	// 7. Second AutoMigrateModels pass (non-destructive): recreates model
	//    indexes lost by step table rebuilds and refreshes the orm_meta
	//    snapshots those rebuilds invalidated. It must not drop columns:
	//    legacy columns (e.g. dns_domains.api_token_secret) are consumed by
	//    module-level one-time migrations that run after Open, and the ORM
	//    would otherwise drop them before those migrations can read them.
	for _, pass := range dbs {
		if _, err := orm.AutoMigrateModels(ctx, pass.db, pass.models, orm.WithSkipDropTables(true)); err != nil {
			return fmt.Errorf("auto migrate refresh: %w", err)
		}
	}
	// Drop any legacy activity_* control triggers left on event_runs /
	// application_instances before unknown-table pruning drops retired tables.
	if err := activitylog.InstallControlTriggers(ctx, s.appDB); err != nil {
		return err
	}
	// 8. Final step: enforce known-tables-only across all databases after every
	//    data migration has finished reading legacy tables. Keeps only declared
	//    models, ORM metadata tables, sqlite_* internals, and __tmp_* temp tables.
	for _, pass := range dbs {
		if _, err := orm.PruneUnknownTables(ctx, pass.db, pass.models, orm.WithDestructive(true)); err != nil {
			return fmt.Errorf("prune unknown tables: %w", err)
		}
	}
	return nil
}

// legacyResetTaskTablesStep drops task history tables whose schema predates
// the task state machine. It must run before AutoMigrateModels takes over
// the log database.
var legacyResetTaskTablesStep = orm.Step{
	ID: "legacy_reset_task_tables",
	Run: func(ctx context.Context, tx *sql.Tx) error {
		return resetLegacyTaskTablesOn(ctx, tx)
	},
}

// appMigrationSteps are the one-time data migrations for the app database.
// Each keeps its original guard so it is a no-op once applied or on fresh
// databases.
// preAppMigrationSteps run before the destructive ORM schema sync so the
// legacy reverse proxy columns still exist while their data moves into the
// unified reverse_proxy_routes table.
func preAppMigrationSteps() []orm.Step {
	return []orm.Step{
		{ID: "legacy_migrate_reverse_proxy_configuration", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateReverseProxyConfigurationOn(ctx, tx)
		}},
		{ID: "migrate_reverse_proxy_routes_table", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateReverseProxyRoutesTableOn(ctx, tx)
		}},
		{ID: "rename_tasks_to_event_runs", Run: func(ctx context.Context, tx *sql.Tx) error {
			return renameTasksToEventRunsOn(ctx, tx)
		}},
		{ID: "merge_jobs_into_event_runs", Run: func(ctx context.Context, tx *sql.Tx) error {
			return mergeJobsIntoEventRunsOn(ctx, tx)
		}},
		{ID: "migrate_application_edit_session_file_blob_dir", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateApplicationEditSessionFileBlobDirOn(ctx, tx)
		}},
		{ID: "purge_removed_tailscale_state", Run: func(ctx context.Context, tx *sql.Tx) error {
			return purgeRemovedTailscaleStateOn(ctx, tx)
		}},
		{ID: "migrate_auth_accounts_to_users", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateAuthAccountsToUsersOn(ctx, tx)
		}},
		{ID: "migrate_access_credential_name_to_note", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateAccessCredentialNameToNoteOn(ctx, tx)
		}},
	}
}

func migrateAccessCredentialNameToNoteOn(ctx context.Context, q migrationExecutor) error {
	exists, err := tableExistsOn(ctx, q, "access_credentials")
	if err != nil || !exists {
		return err
	}
	cols, err := tableColumnsOn(ctx, q, "access_credentials")
	if err != nil || !cols["name"] {
		return err
	}
	if !cols["note"] {
		if _, err := q.ExecContext(ctx, `ALTER TABLE access_credentials ADD COLUMN note TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	_, err = q.ExecContext(ctx, `UPDATE access_credentials SET note = TRIM(COALESCE(name, '')) WHERE TRIM(COALESCE(note, '')) = '' AND TRIM(COALESCE(name, '')) <> ''`)
	return err
}

// migrateAuthAccountsToUsersOn 把旧版单管理员账户复制到 users，并创建内置
// administrator 角色与其关联。必须运行在破坏性 AutoMigrate 之前，否则旧
// auth_accounts 会先被删除。重复执行是 no-op。
func migrateAuthAccountsToUsersOn(ctx context.Context, q migrationExecutor) error {
	exists, err := tableExistsOn(ctx, q, "auth_accounts")
	if err != nil || !exists {
		return err
	}
	statements := []string{
		`CREATE TABLE IF NOT EXISTS users (
			id TEXT PRIMARY KEY,
			username TEXT NOT NULL,
			display_name TEXT NOT NULL DEFAULT '',
			password_hash TEXT NOT NULL,
			status TEXT NOT NULL DEFAULT 'active',
			builtin INTEGER NOT NULL DEFAULT 0,
			generation INTEGER NOT NULL DEFAULT 1,
			must_change_password INTEGER NOT NULL DEFAULT 0,
			last_login_at DATETIME,
			created_at DATETIME NOT NULL,
			updated_at DATETIME NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS roles (
			id TEXT PRIMARY KEY,
			key TEXT NOT NULL DEFAULT '',
			name TEXT NOT NULL,
			description TEXT NOT NULL DEFAULT '',
			builtin INTEGER NOT NULL DEFAULT 0,
			created_at DATETIME NOT NULL,
			updated_at DATETIME NOT NULL
		)`,
		`CREATE TABLE IF NOT EXISTS role_permissions (
			role_id TEXT NOT NULL,
			permission_key TEXT NOT NULL,
			PRIMARY KEY(role_id, permission_key)
		)`,
		`CREATE TABLE IF NOT EXISTS user_roles (
			user_id TEXT NOT NULL,
			role_id TEXT NOT NULL,
			PRIMARY KEY(user_id, role_id)
		)`,
		`CREATE TABLE IF NOT EXISTS access_credentials (
			id TEXT PRIMARY KEY,
			user_id TEXT NOT NULL,
			name TEXT NOT NULL,
			token_hash TEXT NOT NULL,
			token_prefix TEXT NOT NULL,
			scope TEXT NOT NULL DEFAULT 'readwrite',
			allow_management INTEGER NOT NULL DEFAULT 0,
			user_generation INTEGER NOT NULL DEFAULT 1,
			expires_at DATETIME NOT NULL,
			revoked_at DATETIME,
			revoked_by TEXT NOT NULL DEFAULT '',
			last_used_at DATETIME,
			created_at DATETIME NOT NULL
		)`,
		`INSERT INTO users (id, username, display_name, password_hash, status, builtin, generation, must_change_password, last_login_at, created_at, updated_at)
		 SELECT id, username, 'Administrator', password_hash, 'active', 1, 1, COALESCE(password_change_required, 0), NULL, created_at, updated_at
		 FROM auth_accounts
		 WHERE id NOT IN (SELECT id FROM users)
		 LIMIT 1`,
		`INSERT INTO roles (id, key, name, description, builtin, created_at, updated_at)
		 SELECT 'role_administrator', 'administrator', 'Administrator', 'Built-in administrator with all permissions', 1, COALESCE((SELECT created_at FROM users LIMIT 1), strftime('%Y-%m-%dT%H:%M:%SZ','now')), COALESCE((SELECT updated_at FROM users LIMIT 1), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		 WHERE NOT EXISTS (SELECT 1 FROM roles WHERE key = 'administrator')`,
		`INSERT INTO user_roles (user_id, role_id)
		 SELECT u.id, 'role_administrator'
		 FROM users u
		 WHERE u.builtin = 1 AND NOT EXISTS (SELECT 1 FROM user_roles ur WHERE ur.user_id = u.id)`,
	}
	for _, stmt := range statements {
		if _, err := q.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

// purgeRemovedTailscaleStateOn 清理 Tailscale 功能移除后遗留的持久化状态。
//
// 一次性：runtime_settings 里的 tailscale.authKey / tailscale.tags 已无消费者，
// 其中认证密钥属于机密，必须随功能移除一起从数据库删除；servers.traits 里的
// tailscale.* 观测键与 agent.certificate.hosts（只为 tailnet 地址维护的 SAN
// 记录）同样不再有写入方，保留只会让界面与诊断看到已不存在的功能状态。
//
// 三个 tailscale_* 意图列不在此处理：紧随本步骤的破坏性 AutoMigrate 会按模型
// 定义自动删除它们。本步骤必须排在破坏性 schema 同步之前，因此放在
// preAppMigrationSteps 中；对新库而言两张表都还不存在，清理退化为 no-op。
func purgeRemovedTailscaleStateOn(ctx context.Context, q migrationExecutor) error {
	if exists, err := tableExistsOn(ctx, q, "runtime_settings"); err != nil {
		return err
	} else if exists {
		if _, err := q.ExecContext(ctx, `DELETE FROM runtime_settings WHERE key IN (?,?)`, "tailscale.authKey", "tailscale.tags"); err != nil {
			return err
		}
	}
	exists, err := tableExistsOn(ctx, q, "servers")
	if err != nil || !exists {
		return err
	}
	columns, err := databaseTableColumnsOn(ctx, q, "servers")
	if err != nil {
		return err
	}
	if !columns["id"] || !columns["traits"] {
		return nil
	}
	rows, err := q.QueryContext(ctx, `SELECT id, COALESCE(traits, '') FROM servers`)
	if err != nil {
		return err
	}
	type traitsUpdate struct{ id, traits string }
	updates := []traitsUpdate{}
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return err
		}
		if cleaned, changed := stripRemovedTailscaleTraits(raw); changed {
			updates = append(updates, traitsUpdate{id: id, traits: cleaned})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, item := range updates {
		if _, err := q.ExecContext(ctx, `UPDATE servers SET traits=? WHERE id=?`, item.traits, item.id); err != nil {
			return err
		}
	}
	return nil
}

// stripRemovedTailscaleTraits 从 traits JSON 对象中移除已随功能删除的键。
// 空值或非法 JSON 原样保留：本迁移只清理已知键，不修复其它数据问题。
func stripRemovedTailscaleTraits(raw string) (string, bool) {
	if strings.TrimSpace(raw) == "" {
		return raw, false
	}
	var traits map[string]any
	if err := json.Unmarshal([]byte(raw), &traits); err != nil {
		return raw, false
	}
	changed := false
	for key := range traits {
		if strings.HasPrefix(key, "tailscale.") || key == "agent.certificate.hosts" {
			delete(traits, key)
			changed = true
		}
	}
	if !changed {
		return raw, false
	}
	encoded, err := json.Marshal(traits)
	if err != nil {
		return raw, false
	}
	return string(encoded), true
}

// migrateApplicationEditSessionFileBlobDirOn renames blob_path → blob_dir and
// adds source_file_id / filename before destructive AutoMigrate drops the old
// column. Disk wrapping of legacy flat blobs happens at module backfill time.
func migrateApplicationEditSessionFileBlobDirOn(ctx context.Context, q migrationExecutor) error {
	exists, err := tableExistsOn(ctx, q, "application_edit_session_files")
	if err != nil || !exists {
		return err
	}
	cols, err := tableColumnsOn(ctx, q, "application_edit_session_files")
	if err != nil {
		return err
	}
	if cols["blob_path"] && !cols["blob_dir"] {
		if _, err := q.ExecContext(ctx, `ALTER TABLE application_edit_session_files RENAME COLUMN blob_path TO blob_dir`); err != nil {
			return err
		}
		cols["blob_dir"] = true
		delete(cols, "blob_path")
	}
	if !cols["source_file_id"] {
		if _, err := q.ExecContext(ctx, `ALTER TABLE application_edit_session_files ADD COLUMN source_file_id TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	if !cols["filename"] {
		if _, err := q.ExecContext(ctx, `ALTER TABLE application_edit_session_files ADD COLUMN filename TEXT NOT NULL DEFAULT ''`); err != nil {
			return err
		}
	}
	if _, err := q.ExecContext(ctx, `UPDATE application_edit_session_files SET filename=name WHERE TRIM(COALESCE(filename,''))=''`); err != nil {
		return err
	}
	return nil
}

func tableExistsOn(ctx context.Context, q migrationExecutor, name string) (bool, error) {
	var n int
	err := q.QueryRowContext(ctx, `SELECT COUNT(1) FROM sqlite_master WHERE type='table' AND name=?`, name).Scan(&n)
	return n > 0, err
}

func renameTasksToEventRunsOn(ctx context.Context, q migrationExecutor) error {
	hasTasks, err := tableExistsOn(ctx, q, "tasks")
	if err != nil {
		return err
	}
	if hasTasks {
		hasRuns, err := tableExistsOn(ctx, q, "event_runs")
		if err != nil {
			return err
		}
		if !hasRuns {
			if _, err := q.ExecContext(ctx, `ALTER TABLE tasks RENAME TO event_runs`); err != nil {
				return err
			}
		} else if _, err := q.ExecContext(ctx, `DROP TABLE IF EXISTS tasks`); err != nil {
			return err
		}
	}
	hasSteps, err := tableExistsOn(ctx, q, "task_steps")
	if err != nil {
		return err
	}
	if hasSteps {
		hasRunSteps, err := tableExistsOn(ctx, q, "event_run_steps")
		if err != nil {
			return err
		}
		if !hasRunSteps {
			if _, err := q.ExecContext(ctx, `ALTER TABLE task_steps RENAME TO event_run_steps`); err != nil {
				return err
			}
		} else if _, err := q.ExecContext(ctx, `DROP TABLE IF EXISTS task_steps`); err != nil {
			return err
		}
	}
	return nil
}

// mergeJobsIntoEventRunsOn copies legacy AppDB jobs into event_runs before
// the destructive schema sync drops the jobs model. The jobs table is left
// in place; AutoMigrate removes it only after this step commits. Fresh
// databases have no jobs table and no-op. Diagnostic events are not touched.
func mergeJobsIntoEventRunsOn(ctx context.Context, q migrationExecutor) error {
	hasJobs, err := tableExistsOn(ctx, q, "jobs")
	if err != nil || !hasJobs {
		return err
	}
	hasRuns, err := tableExistsOn(ctx, q, "event_runs")
	if err != nil {
		return err
	}
	if !hasRuns {
		return fmt.Errorf("merge_jobs_into_event_runs: jobs exists but event_runs is missing")
	}
	if err := ensureColumnsOn(ctx, q, "event_runs", deployEventRunColumns()); err != nil {
		return err
	}
	_, err = q.ExecContext(ctx, mergeJobsIntoEventRunsSQL)
	return err
}

func deployEventRunColumns() map[string]string {
	return map[string]string{
		"application_id":      "TEXT NOT NULL DEFAULT ''",
		"instance_id":         "TEXT NOT NULL DEFAULT ''",
		"action":              "TEXT NOT NULL DEFAULT ''",
		"desired_generation":  "INTEGER NOT NULL DEFAULT 0",
		"desired_spec_hash":   "TEXT NOT NULL DEFAULT ''",
		"desired_revision_id": "TEXT NOT NULL DEFAULT ''",
		"desired_spec_json":   "TEXT NOT NULL DEFAULT '{}'",
		"remove_data":         "INTEGER NOT NULL DEFAULT 0",
		"force_nonce":         "INTEGER NOT NULL DEFAULT 0",
		"priority":            "INTEGER NOT NULL DEFAULT 0",
		"attempts":            "INTEGER NOT NULL DEFAULT 0",
		"lease_owner":         "TEXT NOT NULL DEFAULT ''",
		"lease_token":         "TEXT NOT NULL DEFAULT ''",
		"lease_expires_at":    "TEXT",
		"execution_id":        "TEXT NOT NULL DEFAULT ''",
		"intent_id":           "TEXT NOT NULL DEFAULT ''",
		"reason":              "TEXT NOT NULL DEFAULT ''",
		"idempotency_key":     "TEXT NOT NULL DEFAULT ''",
		"last_stage":          "TEXT NOT NULL DEFAULT ''",
		"last_steps_json":     "TEXT NOT NULL DEFAULT '[]'",
		"error_code":          "TEXT NOT NULL DEFAULT ''",
		"error_class":         "TEXT NOT NULL DEFAULT ''",
		"error_message":       "TEXT NOT NULL DEFAULT ''",
		"error_detail":        "TEXT NOT NULL DEFAULT ''",
		"updated_at":          "TEXT",
	}
}

const mergeJobsIntoEventRunsSQL = `
INSERT INTO event_runs (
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
)
SELECT
  j.id,
  CASE WHEN TRIM(j.intent_id) <> '' THEN j.intent_id ELSE j.id END,
  'application_deploy', '', 0, 0,
  'single', '', '', 0,
  j.server_id, j.server_id, 'application', j.application_id,
  j.trigger_type, j.trigger_resource_type, j.trigger_resource_id,
  '', '', '{}', '{}',
  CASE j.state
    WHEN 'pending' THEN 'queued'
    WHEN 'running' THEN 'running'
    WHEN 'failed_retryable' THEN 'failed_retryable'
    WHEN 'succeeded' THEN 'completed'
    WHEN 'failed' THEN 'failed'
    WHEN 'cancelled' THEN 'cancelled'
    ELSE 'failed' END,
  CASE
    WHEN j.state = 'succeeded' AND TRIM(COALESCE(j.last_stage,'')) = '' THEN 'completed'
    WHEN j.state = 'failed' AND TRIM(COALESCE(j.last_stage,'')) = '' THEN 'failed'
    WHEN j.state = 'cancelled' AND TRIM(COALESCE(j.last_stage,'')) = '' THEN 'cancelled'
    ELSE COALESCE(j.last_stage, '') END,
  CASE WHEN j.state = 'succeeded' THEN 100 ELSE NULL END,
  j.reason,
  j.error_message,
  0, 0,
  NULLIF(TRIM(j.next_run_at), ''),
  j.created_at,
  NULLIF(TRIM(j.started_at), ''),
  NULLIF(TRIM(j.finished_at), ''),
  j.application_id, j.instance_id, j.action,
  j.desired_generation, j.desired_spec_hash, j.desired_revision_id,
  COALESCE(NULLIF(TRIM(j.desired_spec_json), ''), '{}'),
  j.remove_data, j.force_nonce, j.priority, j.attempts,
  j.lease_owner, j.lease_token,
  NULLIF(TRIM(j.lease_expires_at), ''),
  j.execution_id, j.intent_id,
  j.reason, j.idempotency_key, j.last_stage,
  COALESCE(NULLIF(TRIM(j.last_steps_json), ''), '[]'),
  j.error_code, j.error_class, j.error_message, j.error_detail,
  COALESCE(NULLIF(TRIM(j.updated_at), ''), j.created_at)
FROM jobs j
WHERE NOT EXISTS (SELECT 1 FROM event_runs e WHERE e.id = j.id);
`

func tableColumnsOn(ctx context.Context, q migrationExecutor, table string) (map[string]bool, error) {
	rows, err := q.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, ctype string
		var notnull, pk int
		var dflt any
		if err := rows.Scan(&cid, &name, &ctype, &notnull, &dflt, &pk); err != nil {
			return nil, err
		}
		out[name] = true
	}
	return out, rows.Err()
}
func appMigrationSteps() []orm.Step {
	return []orm.Step{
		{ID: "legacy_backfill_server_privilege_mode", Run: func(ctx context.Context, tx *sql.Tx) error {
			return backfillServerPrivilegeModeOn(ctx, tx)
		}},
		{ID: "legacy_migrate_application_file_names", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateApplicationFileNamesOn(ctx, tx)
		}},

		{ID: "legacy_migrate_facility_asset_names", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateFacilityAssetNamesOn(ctx, tx)
		}},
		{ID: "migrate_storage_share_servers", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateStorageShareServersOn(ctx, tx)
		}},
		{ID: "fix_reverse_proxy_routes_facility_app_id", Run: func(ctx context.Context, tx *sql.Tx) error {
			return fixReverseProxyRoutesFacilityAppIDOn(ctx, tx)
		}},
		{ID: "canonicalize_reverse_proxy_websocket_mode", Run: func(ctx context.Context, tx *sql.Tx) error {
			return canonicalizeReverseProxyWebSocketModeOn(ctx, tx)
		}},
		{ID: "purge_orphan_application_reconcile_states", Run: func(ctx context.Context, tx *sql.Tx) error {
			return purgeOrphanApplicationReconcileStatesOn(ctx, tx)
		}},
		{ID: "cancel_application_reconcile_monitoring_shells", Run: func(ctx context.Context, tx *sql.Tx) error {
			return cancelApplicationReconcileMonitoringShellsOn(ctx, tx)
		}},
		{ID: "remove_application_network_mode_and_proxy_target_type", Run: func(ctx context.Context, tx *sql.Tx) error {
			return removeDeprecatedApplicationNetworkingOn(ctx, tx)
		}},
		{ID: "backfill_application_persistent_locations", Run: func(ctx context.Context, tx *sql.Tx) error {
			return backfillApplicationPersistentLocationsOn(ctx, tx)
		}},
		{ID: "facility_independent_config_records", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateFacilityIndependentConfigRecordsOn(ctx, tx)
		}},
		{ID: "backfill_application_image_reference", Run: func(ctx context.Context, tx *sql.Tx) error {
			return backfillApplicationImageReferenceOn(ctx, tx)
		}},
		{ID: "drop_legacy_fail2ban_configs", Run: func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS fail2ban_configs`)
			return err
		}},
		{ID: "drop_legacy_overview_card_configurations", Run: func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS overview_card_configurations`)
			return err
		}},
		{ID: "cleanup_legacy_runtime_event_detail_retention", Run: func(ctx context.Context, tx *sql.Tx) error {
			exists, err := tableExistsOn(ctx, tx, "runtime_settings")
			if err != nil || !exists {
				return err
			}
			_, err = tx.ExecContext(ctx, `DELETE FROM runtime_settings WHERE key = 'runtimeEventDetailRetentionDays'`)
			return err
		}},
		{ID: "migrate_credential_permissions", Run: func(ctx context.Context, tx *sql.Tx) error {
			exists, err := tableExistsOn(ctx, tx, "role_permissions")
			if err != nil || !exists {
				return err
			}
			stmts := []string{
				`INSERT OR IGNORE INTO role_permissions(role_id, permission_key)
				 SELECT role_id, 'credentials.manage' FROM role_permissions WHERE permission_key = 'servers.credentials.manage'`,
				`INSERT OR IGNORE INTO role_permissions(role_id, permission_key)
				 SELECT role_id, 'credentials.view' FROM role_permissions WHERE permission_key IN ('servers.credentials.manage', 'servers.manage', 'servers.view')`,
				`DELETE FROM role_permissions WHERE permission_key = 'servers.credentials.manage'`,
			}
			for _, stmt := range stmts {
				if _, err := tx.ExecContext(ctx, stmt); err != nil {
					return err
				}
			}
			return nil
		}},
		{ID: "migrate_image_registries", Run: func(ctx context.Context, tx *sql.Tx) error {
			return migrateImageRegistriesOn(ctx, tx)
		}},
	}
}

func migrateImageRegistriesOn(ctx context.Context, q migrationExecutor) error {
	exists, err := tableExistsOn(ctx, q, "image_registries")
	if err != nil || !exists {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	var mirrorEndpoint string
	mirrorScheme := "https"
	if rtExists, rtErr := tableExistsOn(ctx, q, "runtime_settings"); rtErr == nil && rtExists {
		var rawEndpoint string
		if err := q.QueryRowContext(ctx, `SELECT value FROM runtime_settings WHERE key = 'imageRegistry.endpoint'`).Scan(&rawEndpoint); err == nil {
			cleaned := strings.TrimSpace(rawEndpoint)
			if cleaned != "" && !strings.ContainsAny(cleaned, "/?#@\\ \t\r\n") {
				mirrorEndpoint = strings.ToLower(cleaned)
			}
		}
		var rawScheme string
		if err := q.QueryRowContext(ctx, `SELECT value FROM runtime_settings WHERE key = 'imageRegistry.scheme'`).Scan(&rawScheme); err == nil {
			switch strings.ToLower(strings.TrimSpace(rawScheme)) {
			case "http":
				mirrorScheme = "http"
			case "https":
				mirrorScheme = "https"
			}
		}
		if _, err := q.ExecContext(ctx, `DELETE FROM runtime_settings WHERE key IN ('imageRegistry.endpoint', 'imageRegistry.scheme')`); err != nil {
			return err
		}
	}
	if _, err := q.ExecContext(ctx, `INSERT OR IGNORE INTO image_registries(
		id, name, prefix, is_default, scheme, insecure_skip_verify, ca_cert_pem, credential_id,
		mirror_endpoint, mirror_scheme, mirror_insecure_skip_verify, mirror_ca_cert_pem, mirror_credential_id,
		created_at, updated_at
	) VALUES('reg_docker_io', 'Docker Hub', 'docker.io', 1, 'https', 0, '', NULL, ?, ?, 0, '', NULL, ?, ?)`,
		mirrorEndpoint, mirrorScheme, now, now); err != nil {
		return err
	}
	if mirrorEndpoint != "" {
		if _, err := q.ExecContext(ctx, `UPDATE image_registries SET mirror_endpoint = ?, mirror_scheme = ?, updated_at = ? WHERE prefix = 'docker.io' AND TRIM(COALESCE(mirror_endpoint, '')) = ''`,
			mirrorEndpoint, mirrorScheme, now); err != nil {
			return err
		}
	}
	if rpExists, rpErr := tableExistsOn(ctx, q, "role_permissions"); rpErr == nil && rpExists {
		for _, stmt := range []string{
			`INSERT OR IGNORE INTO role_permissions(role_id, permission_key)
			 SELECT role_id, 'registries.view' FROM role_permissions WHERE permission_key IN ('applications.view', 'settings.view', 'settings.manage')`,
			`INSERT OR IGNORE INTO role_permissions(role_id, permission_key)
			 SELECT role_id, 'registries.manage' FROM role_permissions WHERE permission_key IN ('applications.edit', 'settings.manage')`,
		} {
			if _, err := q.ExecContext(ctx, stmt); err != nil {
				return err
			}
		}
	}
	return nil
}

// backfillApplicationImageReferenceOn fills empty applications.image_reference
// from instance runtime specs first, then from top-level AppSpec `image:` lines.
// List summaries must not parse YAML, so the column has to be populated.
func backfillApplicationImageReferenceOn(ctx context.Context, q migrationExecutor) error {
	exists, err := tableExistsOn(ctx, q, "applications")
	if err != nil || !exists {
		return err
	}
	if _, err := q.ExecContext(ctx, `UPDATE applications
		SET image_reference = (
			SELECT trim(json_extract(ai.runtime_spec_json, '$.image'))
			FROM application_instances ai
			WHERE ai.application_id = applications.id
			  AND trim(COALESCE(json_extract(ai.runtime_spec_json, '$.image'), '')) <> ''
			ORDER BY COALESCE(NULLIF(ai.updated_at, ''), ai.created_at) DESC
			LIMIT 1
		)
		WHERE trim(COALESCE(image_reference, '')) = ''
		  AND EXISTS (
			SELECT 1 FROM application_instances ai
			WHERE ai.application_id = applications.id
			  AND trim(COALESCE(json_extract(ai.runtime_spec_json, '$.image'), '')) <> ''
		  )`); err != nil {
		return err
	}
	rows, err := q.QueryContext(ctx, `SELECT id, COALESCE(spec_yaml, '') FROM applications WHERE trim(COALESCE(image_reference, '')) = ''`)
	if err != nil {
		return err
	}
	defer rows.Close()
	type item struct {
		id    string
		image string
	}
	updates := make([]item, 0)
	for rows.Next() {
		var id, specYAML string
		if err := rows.Scan(&id, &specYAML); err != nil {
			return err
		}
		if image := imageReferenceFromSpecYAML(specYAML); image != "" {
			updates = append(updates, item{id: id, image: image})
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, update := range updates {
		if _, err := q.ExecContext(ctx, `UPDATE applications SET image_reference=? WHERE id=? AND trim(COALESCE(image_reference, '')) = ''`, update.image, update.id); err != nil {
			return err
		}
	}
	return nil
}

func imageReferenceFromSpecYAML(raw string) string {
	for _, line := range strings.Split(raw, "\n") {
		content := strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		if content == "" || content[0] == ' ' || content[0] == '\t' || content[0] == '#' {
			continue
		}
		key, value, found := strings.Cut(content, ":")
		if !found {
			continue
		}
		key = strings.TrimSpace(key)
		if len(key) >= 2 && (key[0] == '"' && key[len(key)-1] == '"' || key[0] == '\'' && key[len(key)-1] == '\'') {
			key = key[1 : len(key)-1]
		}
		if key != "image" {
			continue
		}
		return strings.Trim(strings.TrimSpace(value), `"'`)
	}
	return ""
}

// backfillApplicationPersistentLocationsOn preserves the nodes that can hold
// data for applications created before location history was introduced. The
// YAML predicate limits the conservative instance/job union to applications
// that currently declare a persistent mount.
func backfillApplicationPersistentLocationsOn(ctx context.Context, q migrationExecutor) error {
	persistentApps := `SELECT id FROM applications
		WHERE instr(lower(spec_yaml), 'type: persistent') > 0
		   OR instr(lower(spec_yaml), 'type: "persistent"') > 0
		   OR instr(lower(spec_yaml), 'type: ''persistent''') > 0`
	statements := []string{
		`INSERT OR IGNORE INTO application_persistent_locations(application_id,server_id,created_at)
		 SELECT applications.id, json_each.value, COALESCE(NULLIF(applications.created_at,''), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		 FROM applications, json_each(applications.deployment_server_ids_json)
		 WHERE applications.id IN (` + persistentApps + `) AND trim(json_each.value) <> ''`,
		`INSERT OR IGNORE INTO application_persistent_locations(application_id,server_id,created_at)
		 SELECT application_id, server_id, COALESCE(NULLIF(created_at,''), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		 FROM application_instances
		 WHERE trim(server_id) <> '' AND application_id IN (SELECT id FROM applications)
		   AND (application_id IN (` + persistentApps + `)
		     OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(desired_spec_json) THEN desired_spec_json ELSE '{}' END, '$.mounts') WHERE json_extract(value, '$.type')='persistent')
		     OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(runtime_spec_json) THEN runtime_spec_json ELSE '{}' END, '$.mounts') WHERE json_extract(value, '$.type')='persistent'))`,
	}
	for _, statement := range statements {
		if _, err := q.ExecContext(ctx, statement); err != nil {
			return err
		}
	}
	hasJobs, err := tableExistsOn(ctx, q, "jobs")
	if err != nil {
		return err
	}
	if hasJobs {
		if _, err := q.ExecContext(ctx, `INSERT OR IGNORE INTO application_persistent_locations(application_id,server_id,created_at)
		 SELECT application_id, server_id, COALESCE(NULLIF(created_at,''), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		 FROM jobs
		 WHERE trim(server_id) <> '' AND application_id IN (SELECT id FROM applications)
		   AND (application_id IN (`+persistentApps+`)
		     OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(desired_spec_json) THEN desired_spec_json ELSE '{}' END, '$.mounts') WHERE json_extract(value, '$.type')='persistent'))`); err != nil {
			return err
		}
	}
	hasRuns, err := tableExistsOn(ctx, q, "event_runs")
	if err != nil {
		return err
	}
	if !hasRuns {
		return nil
	}
	columns, err := tableColumnsOn(ctx, q, "event_runs")
	if err != nil {
		return err
	}
	if !columns["application_id"] || !columns["server_id"] || !columns["desired_spec_json"] || !columns["type"] {
		return nil
	}
	_, err = q.ExecContext(ctx, `INSERT OR IGNORE INTO application_persistent_locations(application_id,server_id,created_at)
		 SELECT application_id, server_id, COALESCE(NULLIF(created_at,''), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		 FROM event_runs
		 WHERE type='application_deploy' AND trim(server_id) <> '' AND application_id IN (SELECT id FROM applications)
		   AND (application_id IN (`+persistentApps+`)
		     OR EXISTS (SELECT 1 FROM json_each(CASE WHEN json_valid(desired_spec_json) THEN desired_spec_json ELSE '{}' END, '$.mounts') WHERE json_extract(value, '$.type')='persistent'))`)
	return err
}

// purgeOrphanApplicationReconcileStatesOn 删除 application_reconcile_states 中
// application_id 已不在 applications 表里的孤儿行（应用删除后残留的托管容器
// 仍可能保留旧标签）。这些行会让 SaveReportedContainers 在
// application_reconcile_states.application_id 外键上失败，回滚整笔观测事务，
// 导致该服务器全部容器观测无法落库、协调巡检按过期观测反复重建容器。
func purgeOrphanApplicationReconcileStatesOn(ctx context.Context, q migrationExecutor) error {
	_, err := q.ExecContext(ctx, `DELETE FROM application_reconcile_states
		WHERE application_id NOT IN (SELECT id FROM applications)`)
	return err
}

// cancelApplicationReconcileMonitoringShellsOn retires leftover event runs
// created when application reconcile was a noop batch. Jobs are not touched.
func cancelApplicationReconcileMonitoringShellsOn(ctx context.Context, q migrationExecutor) error {
	ok, err := tableExistsOn(ctx, q, "event_runs")
	if err != nil || !ok {
		return err
	}
	_, err = q.ExecContext(ctx, `UPDATE event_runs
		SET status='cancelled', stage='cancelled',
		    error='application reconcile no longer creates event runs',
		    next_run_at=NULL,
		    finished_at=COALESCE(NULLIF(finished_at, ''), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		WHERE type IN ('application_reconcile', 'application_reconcile_batch')
		  AND status IN ('queued', 'scheduled', 'running', 'failed_retryable')`)
	return err
}

// backfillServerPrivilegeModeOn fixes servers that were inherited from older
// versions with sudo_passwordless=1 but privilege_mode left at 'none'. The
// mode is the source of truth for privileged operations, so these rows must
// be promoted to passwordless_sudo.
func backfillServerPrivilegeModeOn(ctx context.Context, q migrationExecutor) error {
	_, err := q.ExecContext(ctx, `UPDATE servers
		SET privilege_mode='passwordless_sudo',
			privilege_last_checked_at=COALESCE(privilege_last_checked_at, sudo_last_checked_at, last_checked_at),
			updated_at=COALESCE(NULLIF(updated_at, ''), strftime('%Y-%m-%dT%H:%M:%SZ','now'))
		WHERE sudo_passwordless=1
		  AND (privilege_mode IS NULL OR privilege_mode='' OR privilege_mode='none')`)
	return err
}

// logMigrationSteps are the one-time data migrations for the log database.
func logMigrationSteps() []orm.Step {
	return []orm.Step{
		{ID: "remove_application_network_mode_and_proxy_target_type", Run: func(ctx context.Context, tx *sql.Tx) error {
			return removeDeprecatedApplicationNetworkingOn(ctx, tx)
		}},
		{ID: "drop_legacy_runtime_event_details", Run: func(ctx context.Context, tx *sql.Tx) error {
			_, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS runtime_event_details`)
			return err
		}},
	}
}

// removeDeprecatedApplicationNetworkingOn clears fields that were retired
// when application containers became bridge-only. Revisions are rewritten as
// part of this schema migration so obsolete runtime fields cannot be replayed.
func removeDeprecatedApplicationNetworkingOn(ctx context.Context, q migrationExecutor) error {
	if err := stripNetworkModeFromYAMLColumnOn(ctx, q, "applications", "spec_yaml"); err != nil {
		return err
	}
	if err := stripNetworkModeFromYAMLColumnOn(ctx, q, "application_revisions", "spec_yaml"); err != nil {
		return err
	}
	for _, column := range []string{"draft_json", "commit_result_json", "conflict_json"} {
		if err := stripDeprecatedApplicationDraftColumnOn(ctx, q, "application_edit_sessions", column); err != nil {
			return err
		}
	}
	for _, item := range []struct {
		table  string
		column string
	}{
		{table: "jobs", column: "desired_spec_json"},
		{table: "event_runs", column: "desired_spec_json"},
		{table: "application_instances", column: "desired_spec_json"},
		{table: "application_instances", column: "runtime_spec_json"},
		{table: "application_revisions", column: "rendered_runtime_spec"},
		{table: "application_revisions", column: "job_json"},
	} {
		if err := stripNetworkModeFromRuntimeSpecColumnOn(ctx, q, item.table, item.column); err != nil {
			return err
		}
	}
	return nil
}

func stripNetworkModeFromYAMLColumnOn(ctx context.Context, q migrationExecutor, table, column string) error {
	columns, err := databaseTableColumnsOn(ctx, q, table)
	if err != nil {
		return err
	}
	if !columns["id"] || !columns[column] {
		return nil
	}
	rows, err := q.QueryContext(ctx, `SELECT id, `+column+` FROM `+table)
	if err != nil {
		return err
	}
	type update struct{ id, value string }
	updates := []update{}
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return err
		}
		if cleaned := stripDeprecatedNetworkModeYAML(raw); cleaned != raw {
			updates = append(updates, update{id: id, value: cleaned})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, item := range updates {
		if _, err := q.ExecContext(ctx, `UPDATE `+table+` SET `+column+`=? WHERE id=?`, item.value, item.id); err != nil {
			return err
		}
	}
	return nil
}

func stripDeprecatedApplicationDraftColumnOn(ctx context.Context, q migrationExecutor, table, column string) error {
	columns, err := databaseTableColumnsOn(ctx, q, table)
	if err != nil {
		return err
	}
	if !columns["id"] || !columns[column] {
		return nil
	}
	rows, err := q.QueryContext(ctx, `SELECT id, `+column+` FROM `+table)
	if err != nil {
		return err
	}
	type update struct{ id, value string }
	updates := []update{}
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return err
		}
		cleaned, changed := stripDeprecatedApplicationDraftJSON(raw)
		if changed {
			updates = append(updates, update{id: id, value: cleaned})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, item := range updates {
		if _, err := q.ExecContext(ctx, `UPDATE `+table+` SET `+column+`=? WHERE id=?`, item.value, item.id); err != nil {
			return err
		}
	}
	return nil
}

func stripNetworkModeFromRuntimeSpecColumnOn(ctx context.Context, q migrationExecutor, table, column string) error {
	columns, err := databaseTableColumnsOn(ctx, q, table)
	if err != nil {
		return err
	}
	if !columns["id"] || !columns[column] {
		return nil
	}
	rows, err := q.QueryContext(ctx, `SELECT id, `+column+` FROM `+table)
	if err != nil {
		return err
	}
	type update struct{ id, value string }
	updates := []update{}
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			_ = rows.Close()
			return err
		}
		cleaned, changed := stripDeprecatedRuntimeSpecJSON(raw)
		if changed {
			updates = append(updates, update{id: id, value: cleaned})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, item := range updates {
		if _, err := q.ExecContext(ctx, `UPDATE `+table+` SET `+column+`=? WHERE id=?`, item.value, item.id); err != nil {
			return err
		}
	}
	return nil
}

func stripDeprecatedNetworkModeYAML(raw string) string {
	lines := strings.SplitAfter(raw, "\n")
	filtered := make([]string, 0, len(lines))
	for _, line := range lines {
		content := strings.TrimSuffix(strings.TrimSuffix(line, "\n"), "\r")
		if content != "" && content[0] != ' ' && content[0] != '\t' {
			if key, _, found := strings.Cut(content, ":"); found && isDeprecatedNetworkModeYAMLKey(key) {
				continue
			}
		}
		filtered = append(filtered, line)
	}
	return strings.Join(filtered, "")
}

func isDeprecatedNetworkModeYAMLKey(key string) bool {
	key = strings.TrimSpace(key)
	if key == "networkMode" {
		return true
	}
	if len(key) < 2 {
		return false
	}
	return (key[0] == '"' && key[len(key)-1] == '"' || key[0] == '\'' && key[len(key)-1] == '\'') && key[1:len(key)-1] == "networkMode"
}

func stripDeprecatedApplicationDraftJSON(raw string) (string, bool) {
	var value any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return raw, false
	}
	if !stripDeprecatedApplicationDraftValue(value) {
		return raw, false
	}
	encoded, err := json.Marshal(value)
	if err != nil {
		return raw, false
	}
	return string(encoded), true
}

func stripDeprecatedApplicationDraftValue(value any) bool {
	switch item := value.(type) {
	case map[string]any:
		changed := false
		if specYAML, ok := item["specYaml"].(string); ok {
			if cleaned := stripDeprecatedNetworkModeYAML(specYAML); cleaned != specYAML {
				item["specYaml"] = cleaned
				changed = true
			}
		}
		if rules, ok := item["reverseProxy"].([]any); ok {
			for _, rule := range rules {
				if ruleMap, ok := rule.(map[string]any); ok {
					if _, found := ruleMap["targetType"]; found {
						delete(ruleMap, "targetType")
						changed = true
					}
				}
			}
		}
		for _, child := range item {
			if stripDeprecatedApplicationDraftValue(child) {
				changed = true
			}
		}
		return changed
	case []any:
		changed := false
		for _, child := range item {
			if stripDeprecatedApplicationDraftValue(child) {
				changed = true
			}
		}
		return changed
	default:
		return false
	}
}

func stripDeprecatedRuntimeSpecJSON(raw string) (string, bool) {
	var value map[string]any
	if err := json.Unmarshal([]byte(raw), &value); err != nil {
		return raw, false
	}
	if _, found := value["networkMode"]; !found {
		return raw, false
	}
	delete(value, "networkMode")
	encoded, err := json.Marshal(value)
	if err != nil {
		return raw, false
	}
	return string(encoded), true
}

// coordMigrationSteps are the one-time data migrations for the coordination
// database. The legacy lifecycle tables are dropped here; the application
// deployment control plane now lives entirely in AppDB (jobs/instances).
func coordMigrationSteps() []orm.Step {
	return []orm.Step{
		{ID: "drop_legacy_lifecycle_tables", Run: func(ctx context.Context, tx *sql.Tx) error {
			for _, table := range []string{"application_target_stages", "application_lifecycle_targets", "application_lifecycle_operations"} {
				if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS `+table); err != nil {
					return err
				}
			}
			return nil
		}},
	}
}

// migrationExecutor is satisfied by both *sql.DB and *sql.Tx so legacy
// migration bodies can run against a database or inside a migration step.
type migrationExecutor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
	QueryContext(ctx context.Context, query string, args ...any) (*sql.Rows, error)
	QueryRowContext(ctx context.Context, query string, args ...any) *sql.Row
}

// createExtraIndexes idempotently creates the composite/partial/composite
// UNIQUE indexes declared by models through ExtraIndexDDL (CREATE [UNIQUE]
// INDEX IF NOT EXISTS). It runs after the data migration steps so unique
// indexes only see deduplicated/normalized data.
func createExtraIndexes(ctx context.Context, db *sql.DB, ddlByTable map[string][]string) error {
	for table, ddlList := range ddlByTable {
		for _, ddl := range ddlList {
			if _, err := db.ExecContext(ctx, ddl); err != nil {
				return fmt.Errorf("create extra index on %s: %w", table, err)
			}
		}
	}
	return nil
}

func resetLegacyTaskTablesOn(ctx context.Context, q migrationExecutor) error {
	rows, err := q.QueryContext(ctx, `PRAGMA table_info(tasks)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	hasTaskTable := false
	requiredColumns := map[string]bool{
		"parent_task_id":  false,
		"child_index":     false,
		"child_count":     false,
		"execution_mode":  false,
		"concurrency_key": false,
		"schedule_key":    false,
		"triggered_by":    false,
		"params_json":     false,
	}
	for rows.Next() {
		hasTaskTable = true
		var cid int
		var name, typ string
		var notNull, pk int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &defaultValue, &pk); err != nil {
			return err
		}
		if _, ok := requiredColumns[name]; ok {
			requiredColumns[name] = true
		}
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if !hasTaskTable {
		return nil
	}
	for _, found := range requiredColumns {
		if !found {
			return dropTaskTablesOn(ctx, q)
		}
	}
	return nil
}

func dropTaskTablesOn(ctx context.Context, q migrationExecutor) error {
	for _, stmt := range []string{
		`DROP TABLE IF EXISTS task_logs`,
		`DROP TABLE IF EXISTS task_steps`,
		`DROP TABLE IF EXISTS tasks`,
	} {
		if _, err := q.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func normalizeAppDefaultsOn(ctx context.Context, q migrationExecutor) error {
	nowExpr := `strftime('%Y-%m-%dT%H:%M:%SZ','now')`
	statements := []string{
		`UPDATE credentials SET
			name=COALESCE(name, ''),
			type=CASE WHEN type IN ('password','private_key') THEN type ELSE 'password' END,
			username=COALESCE(username, ''),
			usages_json=CASE WHEN TRIM(COALESCE(usages_json, '')) IN ('', '[]', 'null') THEN '["ssh"]' ELSE usages_json END,
			secret_ciphertext=COALESCE(secret_ciphertext, ''),
			password_secret=COALESCE(password_secret, ''),
			private_key_path=COALESCE(private_key_path, ''),
			passphrase_secret=COALESCE(passphrase_secret, ''),
			created_at=COALESCE(NULLIF(created_at, ''), ` + nowExpr + `),
			updated_at=COALESCE(NULLIF(updated_at, ''), NULLIF(created_at, ''), ` + nowExpr + `)`,
		`UPDATE servers SET credential_id=(SELECT id FROM credentials WHERE id IS NOT NULL AND id != '' ORDER BY created_at DESC LIMIT 1)
			WHERE (credential_id IS NULL OR credential_id = '')
			  AND EXISTS (SELECT 1 FROM credentials WHERE id IS NOT NULL AND id != '')`,
		`UPDATE servers SET
			name=COALESCE(name, ''),
			host=COALESCE(host, ''),
			port=COALESCE(port, 22),
			ssh_username=COALESCE(ssh_username, ''),
			traits=COALESCE(traits, '{}'),
			docker_host=COALESCE(NULLIF(docker_host, ''), 'unix:///var/run/docker.sock'),
			variables_json=COALESCE(variables_json, '{}'),
			notes=COALESCE(notes, ''),
			os_id=COALESCE(os_id, ''),
			os_version_id=COALESCE(os_version_id, ''),
			os_pretty_name=COALESCE(os_pretty_name, ''),
			os_supported=COALESCE(os_supported, 0),
			architecture_os=COALESCE(NULLIF(architecture_os, ''), CASE WHEN json_extract(traits, '$.sys.architecture') IS NOT NULL THEN 'linux' ELSE '' END),
			architecture_arch=COALESCE(NULLIF(architecture_arch, ''), CASE
				WHEN lower(json_extract(traits, '$.sys.architecture')) IN ('amd64','x86_64') THEN 'amd64'
				WHEN lower(json_extract(traits, '$.sys.architecture')) IN ('arm64','aarch64') THEN 'arm64'
				ELSE '' END),
			architecture_machine=COALESCE(NULLIF(architecture_machine, ''), json_extract(traits, '$.sys.architecture'), ''),
			reachable=COALESCE(reachable, 0),
			sudo_passwordless=COALESCE(sudo_passwordless, 0),
			privilege_mode=CASE
				WHEN privilege_mode IN ('root','passwordless_sudo','none') THEN privilege_mode
				WHEN lower(trim(COALESCE(ssh_username, ''))) = 'root' THEN 'root'
				WHEN trim(COALESCE(ssh_username, '')) = '' AND EXISTS (
					SELECT 1 FROM credentials
					WHERE credentials.id = servers.credential_id
					  AND lower(trim(COALESCE(credentials.username, ''))) = 'root'
				) THEN 'root'
				WHEN COALESCE(sudo_passwordless, 0) = 1 THEN 'passwordless_sudo'
				ELSE 'none' END,
			privilege_last_checked_at=COALESCE(privilege_last_checked_at, sudo_last_checked_at, last_checked_at),
			last_error=COALESCE(last_error, ''),
			created_at=COALESCE(NULLIF(created_at, ''), ` + nowExpr + `),
			updated_at=COALESCE(NULLIF(updated_at, ''), NULLIF(created_at, ''), ` + nowExpr + `)`,
		`UPDATE application_instances SET
			desired_state=CASE WHEN desired_state IN ('running','stopped','purged') THEN desired_state ELSE 'running' END,
			desired_generation=CASE WHEN desired_generation > 0 THEN desired_generation ELSE COALESCE(last_deployed_generation, 0) END,
			desired_spec_hash=COALESCE(NULLIF(desired_spec_hash, ''), json_extract(runtime_spec_json, '$.specHash'), ''),
			desired_spec_json=CASE WHEN trim(COALESCE(desired_spec_json, '')) IN ('', 'null') THEN COALESCE(NULLIF(runtime_spec_json, ''), '{}') ELSE desired_spec_json END,
			observed_state=CASE
				WHEN observed_state IN ('running','stopped','missing','failed','unknown') THEN observed_state
				WHEN status IN ('running','stopped','missing','failed','unknown') THEN status
				ELSE 'unknown' END,
			observed_container_name=COALESCE(NULLIF(observed_container_name, ''), container_name, ''),
			observed_container_id=COALESCE(NULLIF(observed_container_id, ''), container_id, ''),
			observed_generation=CASE WHEN observed_generation > 0 THEN observed_generation ELSE COALESCE(last_deployed_generation, 0) END,
			observed_spec_hash=COALESCE(NULLIF(observed_spec_hash, ''), desired_spec_hash, ''),
			observed_source=COALESCE(NULLIF(observed_source, ''), 'legacy'),
			observed_sequence=COALESCE(observed_sequence, 0),
			last_reconcile_job_id=COALESCE(last_reconcile_job_id, ''),
			last_error_code=COALESCE(last_error_code, ''),
			last_error_class=COALESCE(last_error_class, ''),
			last_error_message=COALESCE(last_error_message, ''),
			last_error_detail=COALESCE(last_error_detail, ''),
			last_error=COALESCE(last_error, ''),
			updated_at=COALESCE(NULLIF(updated_at, ''), ` + nowExpr + `)`,
	}
	for _, stmt := range statements {
		if _, err := q.ExecContext(ctx, stmt); err != nil {
			return err
		}
	}
	return nil
}

func (s *Store) migrateApplicationRevisionsToAppDB(ctx context.Context) error {
	if s == nil || s.appDB == nil || s.logDB == nil {
		return nil
	}
	rows, err := s.logDB.QueryContext(ctx, `SELECT id,application_id,generation,spec_hash,rendered_runtime_spec,managed_file_manifest,image_reference,resolved_image_digest,spec_yaml,job_json,created_at FROM application_revisions`)
	if err != nil {
		// A fresh/older LogDB can legitimately have no legacy revision table.
		if strings.Contains(strings.ToLower(err.Error()), "no such table") {
			return nil
		}
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var id, applicationID, specHash, runtimeSpec, manifest, imageReference, digest, specYAML, jobJSON, createdAt string
		var generation int
		if err := rows.Scan(&id, &applicationID, &generation, &specHash, &runtimeSpec, &manifest, &imageReference, &digest, &specYAML, &jobJSON, &createdAt); err != nil {
			return err
		}
		if _, err := s.appDB.ExecContext(ctx, `INSERT OR IGNORE INTO application_revisions(id,application_id,generation,spec_hash,rendered_runtime_spec,managed_file_manifest,image_reference,resolved_image_digest,spec_yaml,job_json,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
			id, applicationID, generation, specHash, runtimeSpec, manifest, imageReference, digest, specYAML, jobJSON, createdAt); err != nil {
			// A deleted application may still have a legacy revision row. It is
			// safe to skip that orphan because AppDB enforces the new FK.
			if strings.Contains(strings.ToLower(err.Error()), "foreign key") {
				continue
			}
			return err
		}
	}
	return rows.Err()
}

type legacyFacilityRoutePath struct {
	Domain            string         `json:"domain"`
	Path              string         `json:"path"`
	RuleType          string         `json:"ruleType,omitempty"`
	RootPath          string         `json:"rootPath,omitempty"`
	SourceType        string         `json:"sourceType"`
	AssetID           string         `json:"assetId,omitempty"`
	RedirectURL       string         `json:"redirectUrl,omitempty"`
	RedirectCode      int            `json:"redirectCode,omitempty"`
	ProxyURL          string         `json:"proxyUrl,omitempty"`
	ProxySourceMode   string         `json:"proxySourceMode,omitempty"`
	DeploymentServers []string       `json:"deploymentServers,omitempty"`
	Options           map[string]any `json:"options,omitempty"`
}

type legacyFacilityDomainPolicy struct {
	Domain          string   `json:"domain"`
	EntryServerIDs  []string `json:"entryServerIds"`
	UpstreamMode    bool     `json:"upstreamMode"`
	Strategy        string   `json:"strategy"`
	PrimaryServerID string   `json:"primaryServerId"`
}

type migratedFacilityDomain struct {
	Domain          string                    `json:"domain"`
	OriginServerIDs []string                  `json:"originServerIds"`
	AnyAccess       migratedAnyAccess         `json:"anyAccess"`
	Paths           []legacyFacilityRoutePath `json:"paths"`
}

type migratedAnyAccess struct {
	Enabled               bool   `json:"enabled"`
	Strategy              string `json:"strategy"`
	PrimaryOriginServerID string `json:"primaryOriginServerId,omitempty"`
}

func migrateReverseProxyConfigurationOn(ctx context.Context, tx *sql.Tx) error {
	columns, err := databaseTableColumnsOn(ctx, tx, "facility_app_configs")
	if err != nil {
		return err
	}
	if !columns["image"] && !columns["static_sites_json"] && !columns["domain_policies_json"] {
		return nil
	}

	type facilityRow struct {
		ID, ServersRaw, StaticRaw, PoliciesRaw, LastError, UpdatedAt string
		Domains                                                      []migratedFacilityDomain
	}
	staticColumn := `'[]'`
	if columns["static_sites_json"] {
		staticColumn = "static_sites_json"
	}
	policiesColumn := `'[]'`
	if columns["domain_policies_json"] {
		policiesColumn = "domain_policies_json"
	}
	rows, err := tx.QueryContext(ctx, fmt.Sprintf(`SELECT id,deployment_server_ids_json,%s,%s,last_error,updated_at FROM facility_app_configs`, staticColumn, policiesColumn))
	if err != nil {
		return err
	}
	facilities := []facilityRow{}
	globalGateways := []string{}
	owners := map[string]string{}
	for rows.Next() {
		var row facilityRow
		if err := rows.Scan(&row.ID, &row.ServersRaw, &row.StaticRaw, &row.PoliciesRaw, &row.LastError, &row.UpdatedAt); err != nil {
			rows.Close()
			return err
		}
		var gateways []string
		_ = json.Unmarshal([]byte(row.ServersRaw), &gateways)
		gateways = uniqueSortedDatabaseStrings(gateways)
		if row.ID == "reverse_proxy" {
			globalGateways = gateways
		}
		var sites []legacyFacilityRoutePath
		var policies []legacyFacilityDomainPolicy
		_ = json.Unmarshal([]byte(row.StaticRaw), &sites)
		_ = json.Unmarshal([]byte(row.PoliciesRaw), &policies)
		policyByDomain := map[string]legacyFacilityDomainPolicy{}
		for _, policy := range policies {
			domain := normalizeProxyDomain(policy.Domain)
			if domain != "" {
				policyByDomain[domain] = policy
			}
		}
		domainIndex := map[string]int{}
		originSets := map[string]map[string]struct{}{}
		for _, site := range sites {
			domain := normalizeProxyDomain(site.Domain)
			if domain == "" {
				continue
			}
			index, exists := domainIndex[domain]
			if !exists {
				origins := uniqueSortedDatabaseStrings(policyByDomain[domain].EntryServerIDs)
				if len(origins) == 0 {
					origins = uniqueSortedDatabaseStrings(site.DeploymentServers)
				}
				if len(origins) == 0 {
					origins = append([]string(nil), gateways...)
				}
				policy := policyByDomain[domain]
				strategy := normalizeMigratedStrategy(policy.Strategy)
				primary := strings.TrimSpace(policy.PrimaryServerID)
				if !policy.UpstreamMode || strategy != "primary_backup" {
					primary = ""
				}
				row.Domains = append(row.Domains, migratedFacilityDomain{Domain: domain, OriginServerIDs: origins, AnyAccess: migratedAnyAccess{Enabled: policy.UpstreamMode, Strategy: strategy, PrimaryOriginServerID: primary}, Paths: []legacyFacilityRoutePath{}})
				index = len(row.Domains) - 1
				domainIndex[domain] = index
				originSets[domain] = stringSet(origins)
			}
			for _, id := range site.DeploymentServers {
				id = strings.TrimSpace(id)
				if id != "" && len(policyByDomain[domain].EntryServerIDs) == 0 {
					originSets[domain][id] = struct{}{}
				}
			}
			site.Domain = ""
			site.DeploymentServers = nil
			row.Domains[index].Paths = append(row.Domains[index].Paths, site)
		}
		for domain, index := range domainIndex {
			row.Domains[index].OriginServerIDs = sortedDatabaseSet(originSets[domain])
			if len(row.Domains[index].OriginServerIDs) == 0 {
				rows.Close()
				return fmt.Errorf("reverse proxy migration: facility domain %q has no valid origin server", domain)
			}
			if err := reserveProxyDomain(owners, domain, "facility route"); err != nil {
				rows.Close()
				return err
			}
		}
		sort.Slice(row.Domains, func(i, j int) bool { return row.Domains[i].Domain < row.Domains[j].Domain })
		facilities = append(facilities, row)
	}
	if err := rows.Close(); err != nil {
		return err
	}

	appColumns, err := databaseTableColumnsOn(ctx, tx, "applications")
	if err != nil {
		return err
	}
	if appColumns["reverse_proxy_json"] {
		appRows, err := tx.QueryContext(ctx, `SELECT id,name,deployment_mode,deployment_server_ids_json,reverse_proxy_json FROM applications WHERE kind <> 'facility'`)
		if err != nil {
			return err
		}
		type appUpdate struct{ ID, Raw string }
		updates := []appUpdate{}
		for appRows.Next() {
			var appID, appName, mode, deploymentsRaw, proxyRaw string
			if err := appRows.Scan(&appID, &appName, &mode, &deploymentsRaw, &proxyRaw); err != nil {
				appRows.Close()
				return err
			}
			var rules []map[string]any
			if err := json.Unmarshal([]byte(proxyRaw), &rules); err != nil {
				appRows.Close()
				return fmt.Errorf("reverse proxy migration: application %q has invalid proxy configuration: %w", appName, err)
			}
			var deployments []string
			_ = json.Unmarshal([]byte(deploymentsRaw), &deployments)
			validOrigins := globalGateways
			if strings.TrimSpace(mode) == "selected" {
				validOrigins = intersectDatabaseStrings(globalGateways, deployments)
			}
			merged := []map[string]any{}
			byDomain := map[string]int{}
			for _, rule := range rules {
				domain := normalizeProxyDomain(stringJSONValue(rule["domain"]))
				if domain == "" {
					continue
				}
				owner := "application " + appName
				if err := reserveProxyDomain(owners, domain, owner); err != nil {
					if existing, ok := byDomain[domain]; !ok || !strings.Contains(err.Error(), owner) {
						appRows.Close()
						return err
					} else if !sameMigratedProxyTarget(merged[existing], rule) {
						appRows.Close()
						return fmt.Errorf("reverse proxy migration: application %q has multiple targets for domain %q", appName, domain)
					}
				}
				origins := stringSliceJSONValue(rule["originServerIds"])
				if len(origins) == 0 {
					origins = append([]string(nil), validOrigins...)
				}
				origins = intersectDatabaseStrings(globalGateways, origins)
				if len(origins) == 0 {
					appRows.Close()
					return fmt.Errorf("reverse proxy migration: application %q domain %q has no valid origin server", appName, domain)
				}
				rule["domain"] = domain
				rule["originServerIds"] = origins
				if _, ok := rule["anyAccess"]; !ok {
					rule["anyAccess"] = map[string]any{"enabled": false, "strategy": "round_robin"}
				}
				delete(rule, "entryServerIds")
				delete(rule, "upstreamMode")
				delete(rule, "strategy")
				delete(rule, "targetType")
				delete(rule, "primaryServerId")
				if index, exists := byDomain[domain]; exists {
					merged[index]["paths"] = append(anySliceJSONValue(merged[index]["paths"]), anySliceJSONValue(rule["paths"])...)
					continue
				}
				byDomain[domain] = len(merged)
				merged = append(merged, rule)
			}
			raw, err := json.Marshal(merged)
			if err != nil {
				appRows.Close()
				return err
			}
			updates = append(updates, appUpdate{ID: appID, Raw: string(raw)})
		}
		if err := appRows.Close(); err != nil {
			return err
		}
		for _, update := range updates {
			if _, err := tx.ExecContext(ctx, `UPDATE applications SET reverse_proxy_json=? WHERE id=?`, update.Raw, update.ID); err != nil {
				return err
			}
		}
	}
	tmpTable := orm.TempTablePrefix + "facility_app_configs"
	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS `+tmpTable); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE TABLE `+tmpTable+` (
		id TEXT PRIMARY KEY,
		version INTEGER NOT NULL DEFAULT 1,
		deployment_server_ids_json TEXT NOT NULL DEFAULT '[]',
		domains_json TEXT NOT NULL DEFAULT '[]',
		last_error TEXT NOT NULL DEFAULT '',
		updated_at TEXT NOT NULL
	)`); err != nil {
		return err
	}
	for _, row := range facilities {
		domainsRaw, err := json.Marshal(row.Domains)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO `+tmpTable+`(id,version,deployment_server_ids_json,domains_json,last_error,updated_at) VALUES(?,?,?,?,?,?)`, row.ID, 1, row.ServersRaw, string(domainsRaw), row.LastError, row.UpdatedAt); err != nil {
			return err
		}
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE facility_app_configs`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE `+tmpTable+` RENAME TO facility_app_configs`); err != nil {
		return err
	}
	return nil
}

// migrateReverseProxyRoutesTableOn moves application reverse proxy rules and
// facility reverse proxy domains into the unified reverse_proxy_routes table,
// then drops the legacy JSON columns. It is guarded per table/column so it is
// a no-op on fresh databases.
// fixReverseProxyRoutesFacilityAppIDOn repairs rows written by the first
// release of the unified routes migration, which used the underscored
// facility_reverse_proxy placeholder instead of the facility application id
// facility-reverse-proxy.
func fixReverseProxyRoutesFacilityAppIDOn(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `UPDATE reverse_proxy_routes SET app_id='facility-reverse-proxy' WHERE app_id='facility_reverse_proxy'`); err != nil {
		return err
	}
	return nil
}

// canonicalizeReverseProxyWebSocketModeOn performs the one-time data upgrade
// from the removed paths[].webSocket field to options.webSocketMode. Runtime
// DTOs intentionally contain no fallback for the retired field.
func canonicalizeReverseProxyWebSocketModeOn(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT domain, paths_json FROM reverse_proxy_routes`)
	if err != nil {
		return err
	}
	type routePathsUpdate struct {
		domain string
		raw    string
	}
	updates := []routePathsUpdate{}
	for rows.Next() {
		var domain, raw string
		if err := rows.Scan(&domain, &raw); err != nil {
			rows.Close()
			return err
		}
		var paths []map[string]any
		if err := json.Unmarshal([]byte(raw), &paths); err != nil {
			rows.Close()
			return fmt.Errorf("canonicalize reverse proxy websocket mode for %q: %w", domain, err)
		}
		changed := false
		for _, path := range paths {
			changed = canonicalizeReverseProxyPathWebSocket(path) || changed
		}
		if changed {
			encoded, err := json.Marshal(paths)
			if err != nil {
				rows.Close()
				return err
			}
			updates = append(updates, routePathsUpdate{domain: domain, raw: string(encoded)})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, update := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE reverse_proxy_routes SET paths_json=? WHERE domain=?`, update.raw, update.domain); err != nil {
			return err
		}
	}
	return canonicalizeApplicationEditSessionWebSocketModeOn(ctx, tx)
}

func canonicalizeApplicationEditSessionWebSocketModeOn(ctx context.Context, tx *sql.Tx) error {
	rows, err := tx.QueryContext(ctx, `SELECT id, draft_json FROM application_edit_sessions`)
	if err != nil {
		return err
	}
	type sessionDraftUpdate struct {
		id  string
		raw string
	}
	updates := []sessionDraftUpdate{}
	for rows.Next() {
		var id, raw string
		if err := rows.Scan(&id, &raw); err != nil {
			rows.Close()
			return err
		}
		var draft map[string]any
		if err := json.Unmarshal([]byte(raw), &draft); err != nil {
			rows.Close()
			return fmt.Errorf("canonicalize application edit session websocket mode for %q: %w", id, err)
		}
		changed := false
		rules, _ := draft["reverseProxy"].([]any)
		for _, ruleValue := range rules {
			rule, _ := ruleValue.(map[string]any)
			paths, _ := rule["paths"].([]any)
			for _, pathValue := range paths {
				path, _ := pathValue.(map[string]any)
				changed = canonicalizeReverseProxyPathWebSocket(path) || changed
			}
		}
		if changed {
			encoded, err := json.Marshal(draft)
			if err != nil {
				rows.Close()
				return err
			}
			updates = append(updates, sessionDraftUpdate{id: id, raw: string(encoded)})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, update := range updates {
		if _, err := tx.ExecContext(ctx, `UPDATE application_edit_sessions SET draft_json=? WHERE id=?`, update.raw, update.id); err != nil {
			return err
		}
	}
	return nil
}

func canonicalizeReverseProxyPathWebSocket(path map[string]any) bool {
	legacy, exists := path["webSocket"]
	if !exists {
		return false
	}
	options, _ := path["options"].(map[string]any)
	if options == nil {
		options = map[string]any{}
	}
	if strings.TrimSpace(stringJSONValue(options["webSocketMode"])) == "" {
		options["webSocketMode"] = legacyWebSocketMode(legacy)
	}
	path["options"] = options
	delete(path, "webSocket")
	return true
}

func legacyWebSocketMode(value any) string {
	switch typed := value.(type) {
	case bool:
		if typed {
			return "on"
		}
	case string:
		switch strings.ToLower(strings.TrimSpace(typed)) {
		case "true", "on":
			return "on"
		case "auto":
			return "auto"
		}
	}
	return "off"
}
func migrateReverseProxyRoutesTableOn(ctx context.Context, tx *sql.Tx) error {
	if _, err := tx.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS reverse_proxy_routes (
		domain TEXT PRIMARY KEY,
		app_id TEXT NOT NULL,
		origin_server_ids TEXT NOT NULL DEFAULT '[]',
		any_access_json TEXT NOT NULL DEFAULT '{}',
		target_port INTEGER NOT NULL DEFAULT 0,
		paths_json TEXT NOT NULL DEFAULT '[]',
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE INDEX IF NOT EXISTS idx_reverse_proxy_routes_app_id ON reverse_proxy_routes(app_id)`); err != nil {
		return err
	}
	if err := backfillApplicationReverseProxyRoutesOn(ctx, tx); err != nil {
		return err
	}
	return backfillFacilityReverseProxyRoutesOn(ctx, tx)
}

func backfillApplicationReverseProxyRoutesOn(ctx context.Context, tx *sql.Tx) error {
	columns, err := databaseTableColumnsOn(ctx, tx, "applications")
	if err != nil {
		return err
	}
	if !columns["reverse_proxy_json"] {
		return nil
	}
	rows, err := tx.QueryContext(ctx, `SELECT id, reverse_proxy_json FROM applications WHERE kind <> 'facility'`)
	if err != nil {
		return err
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	type routeRow struct {
		Domain     string
		AppID      string
		Origins    string
		AnyAccess  string
		TargetPort int
		Paths      string
	}
	routes := []routeRow{}
	for rows.Next() {
		var appID, raw string
		if err := rows.Scan(&appID, &raw); err != nil {
			rows.Close()
			return err
		}
		var rules []map[string]any
		if err := json.Unmarshal([]byte(raw), &rules); err != nil {
			rows.Close()
			return fmt.Errorf("reverse proxy migration: application %q has invalid proxy configuration: %w", appID, err)
		}
		for _, rule := range rules {
			domain := normalizeProxyDomain(stringJSONValue(rule["domain"]))
			if domain == "" {
				continue
			}
			routes = append(routes, routeRow{
				Domain:     domain,
				AppID:      appID,
				Origins:    marshalProxyJSONList(rule["originServerIds"]),
				AnyAccess:  marshalProxyJSONObject(rule["anyAccess"]),
				TargetPort: intJSONValue(rule["targetPort"]),
				Paths:      marshalProxyJSONList(rule["paths"]),
			})
		}
	}
	if err := rows.Close(); err != nil {
		return err
	}
	for _, route := range routes {
		if _, err := tx.ExecContext(ctx, `INSERT INTO reverse_proxy_routes(domain,app_id,origin_server_ids,any_access_json,target_port,paths_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
			route.Domain, route.AppID, route.Origins, route.AnyAccess, route.TargetPort, route.Paths, now, now); err != nil {
			return fmt.Errorf("reverse proxy migration: insert application route %q for %q: %w", route.Domain, route.AppID, err)
		}
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE applications DROP COLUMN reverse_proxy_json`); err != nil {
		return fmt.Errorf("reverse proxy migration: drop applications.reverse_proxy_json: %w", err)
	}
	return nil
}

func backfillFacilityReverseProxyRoutesOn(ctx context.Context, tx *sql.Tx) error {
	columns, err := databaseTableColumnsOn(ctx, tx, "facility_app_configs")
	if err != nil {
		return err
	}
	if !columns["domains_json"] {
		return nil
	}
	var raw string
	err = tx.QueryRowContext(ctx, `SELECT domains_json FROM facility_app_configs WHERE id=?`, "reverse_proxy").Scan(&raw)
	if err == sql.ErrNoRows {
		if _, err := tx.ExecContext(ctx, `ALTER TABLE facility_app_configs DROP COLUMN domains_json`); err != nil {
			return fmt.Errorf("reverse proxy migration: drop facility_app_configs.domains_json: %w", err)
		}
		return nil
	}
	if err != nil {
		return err
	}
	var domains []map[string]any
	if err := json.Unmarshal([]byte(raw), &domains); err != nil {
		return fmt.Errorf("reverse proxy migration: facility configuration has invalid domains: %w", err)
	}
	now := time.Now().UTC().Format(time.RFC3339Nano)
	for _, domain := range domains {
		name := normalizeProxyDomain(stringJSONValue(domain["domain"]))
		if name == "" {
			continue
		}
		if _, err := tx.ExecContext(ctx, `INSERT INTO reverse_proxy_routes(domain,app_id,origin_server_ids,any_access_json,target_port,paths_json,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?)`,
			name, "facility-reverse-proxy", marshalProxyJSONList(domain["originServerIds"]), marshalProxyJSONObject(domain["anyAccess"]), 0, marshalProxyJSONList(domain["paths"]), now, now); err != nil {
			return fmt.Errorf("reverse proxy migration: insert facility route %q: %w", name, err)
		}
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE facility_app_configs DROP COLUMN domains_json`); err != nil {
		return fmt.Errorf("reverse proxy migration: drop facility_app_configs.domains_json: %w", err)
	}
	return nil
}

func marshalProxyJSONList(value any) string {
	if value == nil {
		return "[]"
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return "[]"
	}
	return string(raw)
}

func marshalProxyJSONObject(value any) string {
	if value == nil {
		return "{}"
	}
	raw, err := json.Marshal(value)
	if err != nil {
		return "{}"
	}
	return string(raw)
}

func intJSONValue(value any) int {
	if number, ok := value.(float64); ok {
		return int(number)
	}
	return 0
}
func migrateApplicationFileNamesOn(ctx context.Context, q migrationExecutor) error {
	for _, table := range []string{"application_files", "application_edit_session_files"} {
		columns, err := databaseTableColumnsOn(ctx, q, table)
		if err != nil {
			return err
		}
		if columns["name"] || !columns["path"] {
			continue
		}
		if _, err := q.ExecContext(ctx, `ALTER TABLE `+table+` RENAME COLUMN path TO name`); err != nil {
			return fmt.Errorf("rename %s.path to name: %w", table, err)
		}
	}
	return nil
}

func migrateFacilityAssetNamesOn(ctx context.Context, tx *sql.Tx) error {
	if err := makeFacilityAssetNamesUnique(ctx, tx, "facility_static_assets", "id", ""); err != nil {
		return err
	}
	if err := makeFacilityAssetNamesUnique(ctx, tx, "facility_edit_session_assets", "asset_key", "session_id"); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_facility_static_assets_name ON facility_static_assets(name)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE UNIQUE INDEX IF NOT EXISTS idx_facility_edit_session_assets_name ON facility_edit_session_assets(session_id,name)`); err != nil {
		return err
	}
	return nil
}

func makeFacilityAssetNamesUnique(ctx context.Context, tx *sql.Tx, table, idColumn, scopeColumn string) error {
	query := `SELECT ` + idColumn + `,name,filename`
	if scopeColumn != "" {
		query += `,` + scopeColumn
	}
	query += ` FROM ` + table + ` ORDER BY created_at,` + idColumn
	rows, err := tx.QueryContext(ctx, query)
	if err != nil {
		return err
	}
	type assetNameRow struct{ id, name, filename, scope string }
	items := []assetNameRow{}
	for rows.Next() {
		var item assetNameRow
		if scopeColumn == "" {
			err = rows.Scan(&item.id, &item.name, &item.filename)
		} else {
			err = rows.Scan(&item.id, &item.name, &item.filename, &item.scope)
		}
		if err != nil {
			rows.Close()
			return err
		}
		items = append(items, item)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	used := map[string]map[string]struct{}{}
	for _, item := range items {
		if used[item.scope] == nil {
			used[item.scope] = map[string]struct{}{}
		}
		base := strings.TrimSpace(item.name)
		if base == "" {
			base = strings.TrimSpace(item.filename)
		}
		if base == "" {
			base = item.id
		}
		name := base
		for suffix := 2; ; suffix++ {
			if _, exists := used[item.scope][name]; !exists {
				break
			}
			name = fmt.Sprintf("%s-%d", base, suffix)
		}
		used[item.scope][name] = struct{}{}
		if name != item.name {
			update := `UPDATE ` + table + ` SET name=? WHERE ` + idColumn + `=?`
			args := []any{name, item.id}
			if scopeColumn != "" {
				update += ` AND ` + scopeColumn + `=?`
				args = append(args, item.scope)
			}
			if _, err := tx.ExecContext(ctx, update, args...); err != nil {
				return err
			}
		}
	}
	return nil
}

func (s *Store) migrateCertificateScopeConstraint(ctx context.Context) error {
	// PRAGMA foreign_keys is a per-connection setting, so pin this migration to
	// one dedicated connection; otherwise the OFF toggle and the transaction
	// could run on different pooled connections, leaving FK enforcement off or
	// leaking an ON toggle on a shared connection.
	conn, err := s.appDB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()

	var createSQL string
	if err := conn.QueryRowContext(ctx, `SELECT sql FROM sqlite_master WHERE type='table' AND name='certificates'`).Scan(&createSQL); err != nil {
		if err == sql.ErrNoRows {
			return nil
		}
		return err
	}
	if strings.Contains(createSQL, "'prefixes'") {
		return nil
	}
	if _, err := conn.ExecContext(ctx, `PRAGMA foreign_keys = OFF`); err != nil {
		return err
	}
	defer func() {
		_, _ = conn.ExecContext(context.Background(), `PRAGMA foreign_keys = ON`)
	}()
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	defer tx.Rollback()
	if err := migrateCertificateScopeConstraintOn(ctx, tx); err != nil {
		return err
	}
	return tx.Commit()
}

func migrateCertificateScopeConstraintOn(ctx context.Context, tx *sql.Tx) error {
	var createSQL string
	if err := tx.QueryRowContext(ctx, `SELECT sql FROM sqlite_master WHERE type='table' AND name='certificates'`).Scan(&createSQL); err != nil {
		if err == sql.ErrNoRows {
			return nil
		}
		return err
	}
	if strings.Contains(createSQL, "'prefixes'") {
		return nil
	}
	tmpTable := orm.TempTablePrefix + "certificates"
	if _, err := tx.ExecContext(ctx, `DROP TABLE IF EXISTS `+tmpTable); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `CREATE TABLE `+tmpTable+` (
		id TEXT PRIMARY KEY,
		asset_id TEXT NOT NULL DEFAULT '',
		name TEXT NOT NULL,
		domain_id TEXT NOT NULL DEFAULT '',
		domain TEXT NOT NULL,
		prefix TEXT NOT NULL DEFAULT '@',
		scope TEXT NOT NULL CHECK(scope IN ('single','wildcard','prefixes')),
		domains_json TEXT NOT NULL DEFAULT '[]',
		variable_name TEXT NOT NULL UNIQUE,
		certificate_path TEXT NOT NULL,
		private_key_path TEXT NOT NULL,
		issuer TEXT NOT NULL DEFAULT '',
		status TEXT NOT NULL DEFAULT 'pending',
		last_error TEXT NOT NULL DEFAULT '',
		auto_renew INTEGER NOT NULL DEFAULT 1,
		next_renew_at TEXT NOT NULL DEFAULT '',
		not_before TEXT NOT NULL DEFAULT '',
		not_after TEXT NOT NULL DEFAULT '',
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL,
		FOREIGN KEY(domain_id) REFERENCES dns_domains(id)
	)`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `INSERT INTO `+tmpTable+`(id,asset_id,name,domain_id,domain,prefix,scope,domains_json,variable_name,certificate_path,private_key_path,issuer,status,last_error,auto_renew,next_renew_at,not_before,not_after,created_at,updated_at)
		SELECT id,COALESCE(asset_id,''),name,domain_id,domain,prefix,scope,domains_json,variable_name,certificate_path,private_key_path,issuer,status,last_error,auto_renew,next_renew_at,not_before,not_after,created_at,updated_at FROM certificates`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `DROP TABLE certificates`); err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, `ALTER TABLE `+tmpTable+` RENAME TO certificates`); err != nil {
		return err
	}
	return nil
}

func databaseTableColumnsOn(ctx context.Context, q migrationExecutor, table string) (map[string]bool, error) {
	rows, err := q.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]bool{}
	for rows.Next() {
		var cid, notNull, pk int
		var name, typ string
		var defaultValue any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &defaultValue, &pk); err != nil {
			return nil, err
		}
		out[name] = true
	}
	return out, rows.Err()
}

func reserveProxyDomain(owners map[string]string, domain, owner string) error {
	if domain == "" {
		return nil
	}
	if existing, ok := owners[domain]; ok {
		return fmt.Errorf("reverse proxy migration: domain %q is owned by both %s and %s", domain, existing, owner)
	}
	owners[domain] = owner
	return nil
}

func normalizeProxyDomain(value string) string { return strings.ToLower(strings.TrimSpace(value)) }

func normalizeMigratedStrategy(value string) string {
	switch strings.TrimSpace(value) {
	case "primary_backup", "ip_hash":
		return strings.TrimSpace(value)
	default:
		return "round_robin"
	}
}

func uniqueSortedDatabaseStrings(values []string) []string {
	return sortedDatabaseSet(stringSet(values))
}

func stringSet(values []string) map[string]struct{} {
	out := map[string]struct{}{}
	for _, value := range values {
		if value = strings.TrimSpace(value); value != "" {
			out[value] = struct{}{}
		}
	}
	return out
}

func sortedDatabaseSet(values map[string]struct{}) []string {
	out := make([]string, 0, len(values))
	for value := range values {
		out = append(out, value)
	}
	sort.Strings(out)
	return out
}

func intersectDatabaseStrings(left, right []string) []string {
	rightSet := stringSet(right)
	out := []string{}
	for _, value := range uniqueSortedDatabaseStrings(left) {
		if _, ok := rightSet[value]; ok {
			out = append(out, value)
		}
	}
	return out
}

func stringJSONValue(value any) string  { text, _ := value.(string); return text }
func boolJSONValue(value any) bool      { flag, _ := value.(bool); return flag }
func anySliceJSONValue(value any) []any { items, _ := value.([]any); return items }
func stringSliceJSONValue(value any) []string {
	items := anySliceJSONValue(value)
	out := make([]string, 0, len(items))
	for _, item := range items {
		if text, ok := item.(string); ok {
			out = append(out, text)
		}
	}
	return out
}

func sameMigratedProxyTarget(left, right map[string]any) bool {
	return fmt.Sprint(left["targetPort"]) == fmt.Sprint(right["targetPort"])
}

func ensureColumns(ctx context.Context, db *sql.DB, table string, columns map[string]string) error {
	return ensureColumnsOn(ctx, db, table, columns)
}

func ensureColumnsOn(ctx context.Context, q migrationExecutor, table string, columns map[string]string) error {
	rows, err := q.QueryContext(ctx, `PRAGMA table_info(`+table+`)`)
	if err != nil {
		return err
	}
	defer rows.Close()
	existing := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &defaultValue, &pk); err != nil {
			return err
		}
		existing[name] = true
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for name, definition := range columns {
		if existing[name] {
			continue
		}
		if _, err := q.ExecContext(ctx, `ALTER TABLE `+table+` ADD COLUMN `+name+` `+definition); err != nil {
			return err
		}
	}
	return nil
}

// migrateStorageShareServersOn 把存储共享设施的旧配置迁移为
// 「每台存储服务器各自根目录」的 servers_json 结构，并移除不允许同一
// 应用/节点使用多台存储服务器的旧唯一索引。
func migrateStorageShareServersOn(ctx context.Context, q migrationExecutor) error {
	if err := ensureColumnsOn(ctx, q, "storage_share_configs", map[string]string{"servers_json": "TEXT NOT NULL DEFAULT '[]'"}); err != nil {
		return err
	}
	if err := ensureColumnsOn(ctx, q, "storage_share_partitions", map[string]string{
		"target":      "TEXT NOT NULL DEFAULT ''",
		"volume_name": "TEXT NOT NULL DEFAULT ''",
	}); err != nil {
		return err
	}
	columns, err := databaseTableColumnsOn(ctx, q, "storage_share_configs")
	if err != nil {
		return err
	}
	hasServerIDs := columns["server_ids_json"]
	hasServerID := columns["server_id"]
	hasRoot := columns["root"]
	if hasServerIDs || hasServerID {
		query := `SELECT id`
		if hasServerIDs {
			query += `, server_ids_json`
		} else {
			query += `, ''`
		}
		if hasServerID {
			query += `, server_id`
		} else {
			query += `, ''`
		}
		if hasRoot {
			query += `, root`
		} else {
			query += `, ''`
		}
		query += `, servers_json FROM storage_share_configs`
		rows, err := q.QueryContext(ctx, query)
		if err != nil {
			return err
		}
		type pendingRow struct {
			id        string
			serverIDs []string
			serverID  string
			root      string
		}
		var pending []pendingRow
		for rows.Next() {
			var id, serverIDsRaw, serverID, root, serversJSON string
			if err := rows.Scan(&id, &serverIDsRaw, &serverID, &root, &serversJSON); err != nil {
				_ = rows.Close()
				return err
			}
			trimmed := strings.TrimSpace(serversJSON)
			if trimmed != "" && trimmed != "[]" && trimmed != "null" {
				continue
			}
			row := pendingRow{id: id, serverID: serverID, root: root}
			if hasServerIDs {
				_ = json.Unmarshal([]byte(serverIDsRaw), &row.serverIDs)
			}
			pending = append(pending, row)
		}
		if err := rows.Close(); err != nil {
			return err
		}
		if err := rows.Err(); err != nil {
			return err
		}
		for _, row := range pending {
			ids := row.serverIDs
			if len(ids) == 0 && row.serverID != "" {
				ids = []string{row.serverID}
			}
			if len(ids) == 0 {
				continue
			}
			entries := make([]map[string]any, 0, len(ids))
			for _, id := range ids {
				entries = append(entries, map[string]any{"serverId": id, "root": row.root})
			}
			raw, _ := json.Marshal(entries)
			if _, err := q.ExecContext(ctx, `UPDATE storage_share_configs SET servers_json=? WHERE id=?`, string(raw), row.id); err != nil {
				return err
			}
		}
	}
	if _, err := q.ExecContext(ctx, `DROP INDEX IF EXISTS uq_storage_share_partitions_application_server`); err != nil {
		return err
	}
	if _, err := q.ExecContext(ctx, `DROP INDEX IF EXISTS uq_storage_share_partitions_storage_application_server`); err != nil {
		return err
	}
	if err := backfillStorageSharePartitionServer(ctx, q); err != nil {
		return err
	}
	return nil
}

// backfillStorageSharePartitionServer 回填旧版本分区记录缺失的存储服务器，并把
// 旧路径格式 root/<node>/<app> 重写为 root/<storageServer>/<node>/<app>。
func backfillStorageSharePartitionServer(ctx context.Context, q migrationExecutor) error {
	columns, err := databaseTableColumnsOn(ctx, q, "storage_share_partitions")
	if err != nil {
		return err
	}
	if !columns["storage_server_id"] || !columns["path"] {
		return nil
	}
	configColumns, err := databaseTableColumnsOn(ctx, q, "storage_share_configs")
	if err != nil {
		return err
	}
	if !configColumns["servers_json"] {
		return nil
	}
	type configServer struct {
		ServerID string `json:"serverId"`
		Root     string `json:"root"`
	}
	rows, err := q.QueryContext(ctx, `SELECT servers_json FROM storage_share_configs WHERE id='storage-share'`)
	if err != nil {
		return err
	}
	var servers []configServer
	if rows.Next() {
		var raw string
		if err := rows.Scan(&raw); err != nil {
			_ = rows.Close()
			return err
		}
		_ = json.Unmarshal([]byte(raw), &servers)
	}
	if err := rows.Close(); err != nil {
		return err
	}
	if err := rows.Err(); err != nil {
		return err
	}
	if len(servers) != 1 {
		// 多服务器或未配置时无法安全推断旧分区归属，跳过回填。
		return nil
	}
	serverID := servers[0].ServerID
	root := servers[0].Root
	if serverID == "" || root == "" {
		return nil
	}
	partitionRows, err := q.QueryContext(ctx, `SELECT id, path FROM storage_share_partitions WHERE storage_server_id=''`)
	if err != nil {
		return err
	}
	type partitionRow struct {
		id   string
		path string
	}
	var pending []partitionRow
	for partitionRows.Next() {
		var id, pathValue string
		if err := partitionRows.Scan(&id, &pathValue); err != nil {
			_ = partitionRows.Close()
			return err
		}
		pending = append(pending, partitionRow{id: id, path: pathValue})
	}
	if err := partitionRows.Close(); err != nil {
		return err
	}
	if err := partitionRows.Err(); err != nil {
		return err
	}
	prefix := root + "/"
	for _, row := range pending {
		if !strings.HasPrefix(row.path, prefix) {
			continue
		}
		rest := strings.TrimPrefix(row.path, prefix)
		// 旧格式 root/<node>/<app> 恰好两段；新格式已含 storageServer 段则跳过。
		if strings.Count(rest, "/") != 1 {
			continue
		}
		newPath := prefix + serverID + "/" + rest
		if _, err := q.ExecContext(ctx, `UPDATE storage_share_partitions SET storage_server_id=?, path=? WHERE id=?`, serverID, newPath, row.id); err != nil {
			return err
		}
	}
	return nil
}
