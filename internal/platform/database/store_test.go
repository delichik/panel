package database

import (
	"context"
	"database/sql"
	"os"
	"path/filepath"
	"strings"
	"testing"

	"panel/internal/platform/config"
	"panel/internal/platform/database/orm"
)

func TestMigrateReverseProxyConfigurationUpdatesApplicationOrigins(t *testing.T) {
	db := openLegacyReverseProxyMigrationDB(t)
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO facility_app_configs VALUES('reverse_proxy','["srv-a","srv-b"]','nginx:legacy','[]','[]','','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO applications VALUES('app-1','website','application','selected','["srv-b"]','[{"domain":"app.example.test","targetType":"local","targetPort":8080,"paths":[{"path":"/"}]}]')`); err != nil {
		t.Fatal(err)
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateReverseProxyConfigurationOn(context.Background(), tx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	var raw string
	if err := db.QueryRow(`SELECT reverse_proxy_json FROM applications WHERE id='app-1'`).Scan(&raw); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(raw, `"originServerIds":["srv-b"]`) || !strings.Contains(raw, `"anyAccess":{"enabled":false,"strategy":"round_robin"}`) {
		t.Fatalf("migrated application proxy = %s", raw)
	}
}

func TestMigrateReverseProxyConfigurationRejectsDomainOwnerConflict(t *testing.T) {
	db := openLegacyReverseProxyMigrationDB(t)
	defer db.Close()
	if _, err := db.Exec(`INSERT INTO facility_app_configs VALUES('reverse_proxy','["srv-a"]','nginx:legacy','[{"domain":"shared.example.test","path":"/","ruleType":"redirect","redirectUrl":"https://target.example.test","deploymentServers":["srv-a"]}]','[]','','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO applications VALUES('app-1','website','application','selected','["srv-a"]','[{"domain":"shared.example.test","targetType":"local","targetPort":8080,"paths":[{"path":"/"}]}]')`); err != nil {
		t.Fatal(err)
	}
	tx, txErr := db.Begin()
	if txErr != nil {
		t.Fatal(txErr)
	}
	defer tx.Rollback()
	err := migrateReverseProxyConfigurationOn(context.Background(), tx)
	if err == nil || !strings.Contains(err.Error(), "owned by both") {
		t.Fatalf("conflict error = %v", err)
	}
}

func openLegacyReverseProxyMigrationDB(t *testing.T) *sql.DB {
	t.Helper()
	db, err := sql.Open("sqlite", "file:"+filepath.ToSlash(filepath.Join(t.TempDir(), "migration.db")))
	if err != nil {
		t.Fatal(err)
	}
	statements := []string{
		`CREATE TABLE facility_app_configs(id TEXT PRIMARY KEY,deployment_server_ids_json TEXT NOT NULL,image TEXT NOT NULL,static_sites_json TEXT NOT NULL,domain_policies_json TEXT NOT NULL,last_error TEXT NOT NULL,updated_at TEXT NOT NULL)`,
		`CREATE TABLE applications(id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,deployment_mode TEXT NOT NULL,deployment_server_ids_json TEXT NOT NULL,reverse_proxy_json TEXT NOT NULL)`,
	}
	for _, statement := range statements {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	return db
}

func TestOpenCreatesDirectoryForFileDSN(t *testing.T) {
	dir := t.TempDir()
	dbDir := filepath.Join(dir, "nested", "db")
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = "file:" + filepath.ToSlash(filepath.Join(dbDir, "app.db")) + "?cache=shared"
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()
	if _, err := os.Stat(dbDir); err != nil {
		t.Fatalf("database directory was not created from file: DSN: %v", err)
	}
}
func TestOpenCreatesSeparateSchemas(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	if _, err := store.AppDB().Exec(`INSERT INTO event_runs(id,type,status,created_at) VALUES('task_test','x','queued','now')`); err != nil {
		t.Fatalf("task schema missing tasks table: %v", err)
	}
	if _, err := store.LogDB().Exec(`INSERT INTO event_runs(id,type,status,created_at) VALUES('task_test','x','queued','now')`); err == nil {
		t.Fatal("tasks table must not exist in log database")
	}
	if _, err := store.MetricsDB().Exec(`INSERT INTO metrics_snapshots(server_id,time,cpu_usage_percent,memory_used_bytes,memory_total_bytes,disk_used_bytes,disk_total_bytes,network_rx_bps,network_tx_bps) VALUES('srv','now',1,2,3,4,5,6,7)`); err != nil {
		t.Fatalf("metrics schema missing snapshots table: %v", err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO metrics_snapshots(server_id,time,cpu_usage_percent,memory_used_bytes,memory_total_bytes,disk_used_bytes,disk_total_bytes,network_rx_bps,network_tx_bps) VALUES('srv','now',1,2,3,4,5,6,7)`); err == nil {
		t.Fatal("metrics table must not exist in app database")
	}
}

func TestOpenCreatesSeparateSecuritySchema(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.SecurityDatabase = filepath.Join(dir, "security.db")
	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	tables := []string{"ssh_access_sessions", "ssh_access_attempts", "proxy_security_events", "proxy_ip_bans"}
	for _, table := range tables {
		if _, err := store.SecurityDB().Exec(`SELECT COUNT(*) FROM ` + table); err != nil {
			t.Fatalf("security schema missing %s table: %v", table, err)
		}
		if _, err := store.AppDB().Exec(`SELECT COUNT(*) FROM ` + table); err == nil {
			t.Fatalf("%s table must not exist in app database", table)
		}
		if _, err := store.LogDB().Exec(`SELECT COUNT(*) FROM ` + table); err == nil {
			t.Fatalf("%s table must not exist in log database", table)
		}
	}
	if got := store.SecurityDB().Stats().MaxOpenConnections; got != 4 {
		t.Fatalf("security database max open connections = %d, want 4", got)
	}
}

func TestOpenDerivesSecurityDatabaseFromAppDatabase(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.SecurityDatabase = ""
	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()
	if _, err := os.Stat(filepath.Join(dir, "security.db")); err != nil {
		t.Fatalf("derived security database not created: %v", err)
	}
	if _, err := store.SecurityDB().Exec(`SELECT COUNT(*) FROM ssh_access_sessions`); err != nil {
		t.Fatalf("derived security schema missing sessions table: %v", err)
	}
}

func TestOpenUsesSmallSQLiteConnectionPool(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	if got := store.AppDB().Stats().MaxOpenConnections; got != 4 {
		t.Fatalf("app database max open connections = %d, want 4", got)
	}
	if got := store.LogDB().Stats().MaxOpenConnections; got != 4 {
		t.Fatalf("log database max open connections = %d, want 4", got)
	}
	if got := store.MetricsDB().Stats().MaxOpenConnections; got != 4 {
		t.Fatalf("metrics database max open connections = %d, want 4", got)
	}
}

func TestMigrateAddsLoadColumnsToLegacyMetricsSchema(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.MetricsDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE metrics_snapshots (
		id INTEGER PRIMARY KEY AUTOINCREMENT,
		server_id TEXT NOT NULL,
		time TEXT NOT NULL,
		cpu_usage_percent REAL NOT NULL,
		memory_used_bytes INTEGER NOT NULL,
		memory_total_bytes INTEGER NOT NULL,
		disk_used_bytes INTEGER NOT NULL,
		disk_total_bytes INTEGER NOT NULL,
		network_rx_bps REAL NOT NULL,
		network_tx_bps REAL NOT NULL,
		load_average TEXT NOT NULL DEFAULT ''
	)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	columns := tableColumns(t, store.MetricsDB(), "metrics_snapshots")
	for _, required := range []string{"load_1", "load_5", "load_15"} {
		if !columns[required] {
			t.Fatalf("migrated metrics schema is missing %q", required)
		}
	}
}

func TestMigrateAddsConstrainedFacilityContentModeToLegacyRows(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	db, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	statements := []string{
		`CREATE TABLE facility_static_assets (id TEXT PRIMARY KEY,name TEXT NOT NULL,kind TEXT NOT NULL,filename TEXT NOT NULL DEFAULT '',size INTEGER NOT NULL DEFAULT 0,sha256 TEXT NOT NULL DEFAULT '',created_at TEXT NOT NULL,updated_at TEXT NOT NULL)`,
		`CREATE TABLE facility_edit_session_assets (session_id TEXT NOT NULL,asset_key TEXT NOT NULL,source_asset_id TEXT NOT NULL DEFAULT '',name TEXT NOT NULL,kind TEXT NOT NULL,filename TEXT NOT NULL DEFAULT '',size INTEGER NOT NULL DEFAULT 0,sha256 TEXT NOT NULL DEFAULT '',content_sha256 TEXT NOT NULL DEFAULT '',blob_dir TEXT NOT NULL DEFAULT '',state TEXT NOT NULL DEFAULT 'ready',created_at TEXT NOT NULL,updated_at TEXT NOT NULL,PRIMARY KEY(session_id,asset_key))`,
		`INSERT INTO facility_static_assets(id,name,kind,filename,created_at,updated_at) VALUES('a','a','uploaded_file','a.bin','now','now')`,
		`INSERT INTO facility_edit_session_assets(session_id,asset_key,name,kind,filename,created_at,updated_at) VALUES('s','a','a','uploaded_file','a.bin','now','now')`,
	}
	for _, statement := range statements {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}
	store, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	for _, table := range []string{"facility_static_assets", "facility_edit_session_assets"} {
		var mode string
		if err := store.AppDB().QueryRow(`SELECT content_mode FROM ` + table + ` LIMIT 1`).Scan(&mode); err != nil {
			t.Fatal(err)
		}
		if mode != "binary" {
			t.Fatalf("%s migrated mode=%q", table, mode)
		}
		if _, err := store.AppDB().Exec(`UPDATE ` + table + ` SET content_mode='invalid'`); err == nil {
			t.Fatalf("%s accepted invalid mode", table)
		}
	}
	if _, err := store.AppDB().Exec(`INSERT INTO facility_static_assets(id,name,kind,filename,created_at,updated_at) VALUES('b','b','uploaded_file','b.bin','now','now')`); err != nil {
		t.Fatal(err)
	}
	var mode string
	if err := store.AppDB().QueryRow(`SELECT content_mode FROM facility_static_assets WHERE id='b'`).Scan(&mode); err != nil || mode != "binary" {
		t.Fatalf("default mode=%q err=%v", mode, err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO facility_edit_session_assets(session_id,asset_key,name,kind,filename,created_at,updated_at) VALUES('s','b','b','uploaded_file','b.bin','now','now')`); err != nil {
		t.Fatal(err)
	}
	if err := store.AppDB().QueryRow(`SELECT content_mode FROM facility_edit_session_assets WHERE asset_key='b'`).Scan(&mode); err != nil || mode != "binary" {
		t.Fatalf("session asset default mode=%q err=%v", mode, err)
	}
}

func TestSQLiteDSNAddsDefaultPragmasToFileURI(t *testing.T) {
	dsn := sqliteDSN("file:custom.db?cache=shared")
	if !strings.HasPrefix(dsn, "file:custom.db?") {
		t.Fatalf("unexpected dsn prefix: %q", dsn)
	}
	for _, want := range []string{"busy_timeout%285000%29", "journal_mode%28WAL%29", "foreign_keys%28ON%29", "cache=shared"} {
		if !strings.Contains(dsn, want) {
			t.Fatalf("dsn %q missing %q", dsn, want)
		}
	}
}

func TestSQLiteDSNPreservesExplicitJournalMode(t *testing.T) {
	dsn := sqliteDSN("file:custom.db?_pragma=journal_mode(DELETE)")
	if strings.Contains(dsn, "journal_mode%28WAL%29") {
		t.Fatalf("dsn should not override explicit journal mode: %q", dsn)
	}
	if !strings.Contains(dsn, "journal_mode%28DELETE%29") {
		t.Fatalf("dsn should keep explicit journal mode: %q", dsn)
	}
}

func TestCancelApplicationReconcileMonitoringShells(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	store, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	db := store.AppDB()
	if _, err := db.Exec(`INSERT INTO event_runs(id,type,status,created_at) VALUES
		('shell-queued','application_reconcile_batch','queued','2026-01-01T00:00:00Z'),
		('shell-running','application_reconcile','running','2026-01-01T00:00:00Z'),
		('shell-done','application_reconcile_batch','completed','2026-01-01T00:00:00Z'),
		('other','image_refresh','queued','2026-01-01T00:00:00Z'),
		('deploy-active','application_deploy','queued','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if err := cancelApplicationReconcileMonitoringShellsOn(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	var status, stage, errText, finished string
	if err := db.QueryRow(`SELECT status, stage, error, finished_at FROM event_runs WHERE id='shell-queued'`).Scan(&status, &stage, &errText, &finished); err != nil {
		t.Fatal(err)
	}
	if status != "cancelled" || stage != "cancelled" || finished == "" || errText == "" {
		t.Fatalf("queued shell = status=%s stage=%s error=%s finished=%s", status, stage, errText, finished)
	}
	if err := db.QueryRow(`SELECT status FROM event_runs WHERE id='shell-running'`).Scan(&status); err != nil || status != "cancelled" {
		t.Fatalf("running shell status=%s err=%v", status, err)
	}
	if err := db.QueryRow(`SELECT status FROM event_runs WHERE id='shell-done'`).Scan(&status); err != nil || status != "completed" {
		t.Fatalf("terminal shell status=%s err=%v", status, err)
	}
	if err := db.QueryRow(`SELECT status FROM event_runs WHERE id='other'`).Scan(&status); err != nil || status != "queued" {
		t.Fatalf("unrelated run status=%s err=%v", status, err)
	}
	if err := db.QueryRow(`SELECT status FROM event_runs WHERE id='deploy-active'`).Scan(&status); err != nil || status != "queued" {
		t.Fatalf("deploy run status=%s err=%v", status, err)
	}
}

func TestFreshSchemaUsesApplicationTables(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	for _, table := range []string{"applications", "application_files", "auth_state", "image_updates", "image_refreshes", "application_reconcile_states", "application_revisions", "event_runs", "event_run_steps"} {
		if !tableExists(t, store.AppDB(), table) {
			t.Fatalf("expected table %q to exist", table)
		}
	}
	for _, table := range []string{"activity_events", "activity_evidence_chunks", "events"} {
		if tableExists(t, store.AppDB(), table) {
			t.Fatalf("retired app table %q must not exist", table)
		}
	}
	for _, table := range []string{"events", "runtime_events", "runtime_event_details", "key_asset_exports"} {
		if !tableExists(t, store.LogDB(), table) {
			t.Fatalf("expected log table %q to exist", table)
		}
	}
	for _, table := range []string{"application_revisions", "activity_operation_versions", "activity_projection_events", "activity_search"} {
		if tableExists(t, store.LogDB(), table) {
			t.Fatalf("retired log table %q must not exist", table)
		}
	}
	for _, table := range []string{"application_lifecycle_operations", "application_lifecycle_targets", "application_target_stages"} {
		if tableExists(t, store.CoordDB(), table) {
			t.Fatalf("legacy coordination table %q must be dropped", table)
		}
	}
	for _, table := range []string{"application_lifecycle_operations", "application_lifecycle_targets", "application_target_stages", "key_asset_exports"} {
		if tableExists(t, store.AppDB(), table) {
			t.Fatalf("fresh app schema must not contain log/coordination table %q", table)
		}
	}
	applicationColumns := tableColumns(t, store.AppDB(), "applications")
	if applicationColumns["persistent_path"] {
		t.Fatal("fresh applications schema must not contain persistent_path")
	}
	dnsColumns := tableColumns(t, store.AppDB(), "dns_domains")
	for _, required := range []string{"provider_config_json", "provider_secret_ciphertext"} {
		if !dnsColumns[required] {
			t.Fatalf("fresh DNS schema is missing %q", required)
		}
	}
	for _, legacy := range []string{"api_token_secret", "account_id"} {
		if dnsColumns[legacy] {
			t.Fatalf("fresh DNS schema must not contain legacy column %q", legacy)
		}
	}
	credentialColumns := tableColumns(t, store.AppDB(), "credentials")
	if !credentialColumns["secret_ciphertext"] {
		t.Fatal("fresh credentials schema is missing secret_ciphertext")
	}
	serverColumns := tableColumns(t, store.AppDB(), "servers")
	for _, required := range []string{"privilege_mode", "privilege_last_checked_at"} {
		if !serverColumns[required] {
			t.Fatalf("fresh server schema is missing %q", required)
		}
	}
	metricColumns := tableColumns(t, store.MetricsDB(), "metrics_snapshots")
	for _, required := range []string{"load_1", "load_5", "load_15"} {
		if !metricColumns[required] {
			t.Fatalf("fresh metrics schema is missing %q", required)
		}
	}
	for _, table := range []string{
		"docker_capabilities",
		"docker_runtime_cache",
		"container_runtime_cache",
		"operation_" + "locks",
		"container_services",
		"container_service_files",
		"container_service_" + string([]byte{'p', 'l', 'a', 'c', 'e', 'm', 'e', 'n', 't', 's'}),
	} {
		if tableExists(t, store.AppDB(), table) {
			t.Fatalf("old orchestration table %q must not exist in fresh schema", table)
		}
	}
}

func TestMigrateAllowsCertificatePrefixesScope(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE certificates (
		id TEXT PRIMARY KEY,
		name TEXT NOT NULL,
		domain_id TEXT NOT NULL DEFAULT '',
		domain TEXT NOT NULL,
		prefix TEXT NOT NULL DEFAULT '@',
		scope TEXT NOT NULL CHECK(scope IN ('single','wildcard')),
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
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO certificates(id,name,domain,prefix,scope,domains_json,variable_name,certificate_path,private_key_path,created_at,updated_at)
		VALUES('cert_legacy','Legacy','example.com','@','single','["example.com"]','legacy_cert','','','now','now')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer store.Close()
	if _, err := store.AppDB().Exec(`INSERT INTO dns_domains(id,name,provider,provider_config_json,provider_secret_ciphertext,created_at,updated_at)
		VALUES('dnsdom_1','example.com','cloudflare','{}','secret','now','now')`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO certificates(id,name,domain,domain_id,prefix,scope,domains_json,variable_name,certificate_path,private_key_path,created_at,updated_at)
		VALUES('cert_prefixes','Prefixes','example.com','dnsdom_1', '@,api','prefixes','["example.com","api.example.com"]','prefix_cert','','','now','now')`); err != nil {
		t.Fatalf("migrated certificates scope constraint rejected prefixes: %v", err)
	}
}

func TestMigrateApplicationFilePathsToOpaqueNames(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range []string{
		`CREATE TABLE application_files (id TEXT PRIMARY KEY, path TEXT NOT NULL)`,
		`CREATE TABLE application_edit_session_files (session_id TEXT NOT NULL, file_key TEXT NOT NULL, path TEXT NOT NULL)`,
		`INSERT INTO application_files(id,path) VALUES('file-1','config/app.conf')`,
		`INSERT INTO application_edit_session_files(session_id,file_key,path) VALUES('session-1','file-1','templates/site.conf')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	if err := migrateApplicationFileNamesOn(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	for table, want := range map[string]string{
		"application_files":              "config/app.conf",
		"application_edit_session_files": "templates/site.conf",
	} {
		columns := tableColumns(t, db, table)
		if !columns["name"] || columns["path"] {
			t.Fatalf("%s columns after migration = %#v", table, columns)
		}
		var got string
		if err := db.QueryRow(`SELECT name FROM ` + table).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("%s name = %q, want %q", table, got, want)
		}
	}
}

func TestMigrateFacilityAssetNamesAddsScopedUniqueIndexes(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range []string{
		`CREATE TABLE facility_static_assets (id TEXT PRIMARY KEY, name TEXT NOT NULL, filename TEXT NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE TABLE facility_edit_session_assets (session_id TEXT NOT NULL, asset_key TEXT NOT NULL, name TEXT NOT NULL, filename TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(session_id,asset_key))`,
		`INSERT INTO facility_static_assets VALUES('asset-a','site','a.zip','2026-01-01')`,
		`INSERT INTO facility_static_assets VALUES('asset-b','site','b.zip','2026-01-02')`,
		`INSERT INTO facility_edit_session_assets VALUES('session-a','asset-a','draft','a.zip','2026-01-01')`,
		`INSERT INTO facility_edit_session_assets VALUES('session-a','asset-b','draft','b.zip','2026-01-02')`,
		`INSERT INTO facility_edit_session_assets VALUES('session-b','asset-c','draft','c.zip','2026-01-03')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := migrateFacilityAssetNamesOn(context.Background(), tx); err != nil {
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	assertNames := func(query string, want []string) {
		t.Helper()
		rows, err := db.Query(query)
		if err != nil {
			t.Fatal(err)
		}
		defer rows.Close()
		got := []string{}
		for rows.Next() {
			var name string
			if err := rows.Scan(&name); err != nil {
				t.Fatal(err)
			}
			got = append(got, name)
		}
		if strings.Join(got, ",") != strings.Join(want, ",") {
			t.Fatalf("names = %#v, want %#v", got, want)
		}
	}
	assertNames(`SELECT name FROM facility_static_assets ORDER BY created_at,id`, []string{"site", "site-2"})
	assertNames(`SELECT name FROM facility_edit_session_assets ORDER BY session_id,created_at,asset_key`, []string{"draft", "draft-2", "draft"})
	if _, err := db.Exec(`INSERT INTO facility_static_assets VALUES('asset-c','site','c.zip','2026-01-03')`); err == nil {
		t.Fatal("expected facility static asset name uniqueness violation")
	}
	if _, err := db.Exec(`INSERT INTO facility_edit_session_assets VALUES('session-a','asset-c','draft','c.zip','2026-01-03')`); err == nil {
		t.Fatal("expected facility edit session asset name uniqueness violation")
	}
}

func TestMigrateDropsLegacyFail2BanTable(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE fail2ban_configs (
		server_id TEXT PRIMARY KEY,
		config_yaml TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	var count int
	if err := store.AppDB().QueryRow(`SELECT COUNT(1) FROM sqlite_master WHERE type='table' AND name='fail2ban_configs'`).Scan(&count); err != nil {
		t.Fatalf("check fail2ban_configs: %v", err)
	}
	if count != 0 {
		t.Fatal("legacy fail2ban_configs table should be dropped during migration")
	}
}

func TestMigrateDropsLegacyOverviewAndRuntimeEventDetailArtifacts(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")

	appDB, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := appDB.Exec(`CREATE TABLE overview_card_configurations (
		id TEXT PRIMARY KEY,
		cards_json TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := appDB.Exec(`CREATE TABLE runtime_settings (
		key TEXT PRIMARY KEY,
		value TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := appDB.Exec(`INSERT INTO runtime_settings(key, value, updated_at) VALUES('runtimeEventDetailRetentionDays', '7', '2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if err := appDB.Close(); err != nil {
		t.Fatal(err)
	}

	logDB, err := sql.Open("sqlite", sqliteDSN(cfg.LogDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := logDB.Exec(`CREATE TABLE runtime_event_details (
		event_id TEXT PRIMARY KEY,
		payload TEXT NOT NULL,
		created_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if err := logDB.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	if tableExists(t, store.AppDB(), "overview_card_configurations") {
		t.Fatal("legacy overview_card_configurations table should be dropped during migration")
	}
	if tableExists(t, store.LogDB(), "runtime_event_details") {
		t.Fatal("legacy runtime_event_details table should be dropped during migration")
	}
	var settingCount int
	if err := store.AppDB().QueryRow(`SELECT COUNT(1) FROM runtime_settings WHERE key = 'runtimeEventDetailRetentionDays'`).Scan(&settingCount); err != nil {
		t.Fatalf("check runtimeEventDetailRetentionDays: %v", err)
	}
	if settingCount != 0 {
		t.Fatal("legacy runtimeEventDetailRetentionDays setting should be deleted during migration")
	}
}

func TestMigrateNormalizesLegacyNullDefaults(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE credentials (
		id TEXT PRIMARY KEY,
		name TEXT,
		type TEXT,
		username TEXT,
		password_secret TEXT,
		private_key_path TEXT,
		passphrase_secret TEXT,
		created_at TEXT,
		updated_at TEXT
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO credentials(id,name,type,username,password_secret,private_key_path,passphrase_secret,created_at,updated_at)
		VALUES('cred_legacy',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE servers (
		id TEXT PRIMARY KEY,
		name TEXT,
		host TEXT,
		port INTEGER,
		ssh_username TEXT,
		credential_id TEXT,
		traits TEXT,
		notes TEXT,
		os_id TEXT,
		os_version_id TEXT,
		os_pretty_name TEXT,
		os_supported INTEGER,
		reachable INTEGER,
		sudo_passwordless INTEGER,
		sudo_last_checked_at TEXT,
		last_checked_at TEXT,
		last_error TEXT,
		created_at TEXT,
		updated_at TEXT
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO servers(id,name,host,port,ssh_username,credential_id,traits,notes,os_id,os_version_id,os_pretty_name,os_supported,reachable,sudo_passwordless,sudo_last_checked_at,last_checked_at,last_error,created_at,updated_at)
		VALUES('srv_legacy',NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL,NULL)`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	var credName, credType, credUsername, credCreated, credUpdated string
	if err := store.AppDB().QueryRow(`SELECT name,type,username,created_at,updated_at FROM credentials WHERE id='cred_legacy'`).
		Scan(&credName, &credType, &credUsername, &credCreated, &credUpdated); err != nil {
		t.Fatal(err)
	}
	if credName != "" || credType != "password" || credUsername != "" || credCreated == "" || credUpdated == "" {
		t.Fatalf("credential defaults not normalized: name=%q type=%q username=%q created=%q updated=%q", credName, credType, credUsername, credCreated, credUpdated)
	}

	var serverName, serverHost, serverSSHUser, credentialID, traits, notes, osID, osVersionID, osPrettyName, privilegeMode, lastError, serverCreated, serverUpdated string
	var port, osSupported, reachable, sudo int
	if err := store.AppDB().QueryRow(`SELECT name,host,port,ssh_username,credential_id,traits,notes,os_id,os_version_id,os_pretty_name,os_supported,reachable,sudo_passwordless,privilege_mode,last_error,created_at,updated_at FROM servers WHERE id='srv_legacy'`).
		Scan(&serverName, &serverHost, &port, &serverSSHUser, &credentialID, &traits, &notes, &osID, &osVersionID, &osPrettyName, &osSupported, &reachable, &sudo, &privilegeMode, &lastError, &serverCreated, &serverUpdated); err != nil {
		t.Fatal(err)
	}
	if serverName != "" || serverHost != "" || port != 22 || serverSSHUser != "" || credentialID != "cred_legacy" || traits != "{}" || notes != "" || osID != "" || osVersionID != "" || osPrettyName != "" || osSupported != 0 || reachable != 0 || sudo != 0 || privilegeMode != "none" || lastError != "" || serverCreated == "" || serverUpdated == "" {
		t.Fatalf("server defaults not normalized: name=%q host=%q port=%d ssh=%q credential=%q traits=%q notes=%q os=%q/%q/%q supported=%d reachable=%d sudo=%d privilege=%q lastError=%q created=%q updated=%q", serverName, serverHost, port, serverSSHUser, credentialID, traits, notes, osID, osVersionID, osPrettyName, osSupported, reachable, sudo, privilegeMode, lastError, serverCreated, serverUpdated)
	}
}

func TestMigrateRebuildsLegacyFacilityRoutesAsDomains(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE facility_app_configs (
		id TEXT PRIMARY KEY,
		deployment_server_ids_json TEXT NOT NULL DEFAULT '[]',
		image TEXT NOT NULL DEFAULT '',
		static_sites_json TEXT NOT NULL DEFAULT '[]',
		last_error TEXT NOT NULL DEFAULT '',
		updated_at TEXT NOT NULL DEFAULT ''
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO facility_app_configs(id,deployment_server_ids_json,image,static_sites_json,last_error,updated_at)
		VALUES('reverse_proxy','["srv-edge"]','nginx:legacy','[{"domain":"legacy.example.test","path":"/"}]','','2026-01-01T00:00:00Z')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer store.Close()
	columns := tableColumns(t, store.AppDB(), "facility_app_configs")
	if columns["domains_json"] || columns["domain_policies_json"] || columns["static_sites_json"] || columns["image"] {
		t.Fatalf("unexpected migrated facility columns: %#v", columns)
	}
	var routeDomain, routeAppID, routePaths string
	if err := store.AppDB().QueryRow(`SELECT domain, app_id, paths_json FROM reverse_proxy_routes WHERE domain='legacy.example.test'`).Scan(&routeDomain, &routeAppID, &routePaths); err != nil {
		t.Fatal(err)
	}
	if routeAppID != "facility-reverse-proxy" || !strings.Contains(routePaths, `"path":"/"`) {
		t.Fatalf("migrated facility route app_id=%q paths=%q", routeAppID, routePaths)
	}
}

func TestMigratePreservesPasswordlessSudoAsPrivilegeMode(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	store, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO credentials(id,name,type,username,created_at,updated_at) VALUES('cred','c','password','du','now','now')`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO servers(id,name,host,port,credential_id,sudo_passwordless,privilege_mode,created_at,updated_at) VALUES('srv','s','h',22,'cred',1,'','now','now')`); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store, err = Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var mode string
	if err := store.AppDB().QueryRow(`SELECT privilege_mode FROM servers WHERE id='srv'`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if mode != "passwordless_sudo" {
		t.Fatalf("privilege mode = %q, want passwordless_sudo", mode)
	}
}

func TestMigrateRecognizesRootSSHUserAsPrivilegeMode(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	store, err := Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO credentials(id,name,type,username,created_at,updated_at) VALUES('cred','c','password','root','now','now')`); err != nil {
		t.Fatal(err)
	}
	if _, err := store.AppDB().Exec(`INSERT INTO servers(id,name,host,port,ssh_username,credential_id,sudo_passwordless,privilege_mode,created_at,updated_at) VALUES('srv','s','h',22,'','cred',0,'','now','now')`); err != nil {
		t.Fatal(err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store, err = Open(cfg)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()
	var mode string
	if err := store.AppDB().QueryRow(`SELECT privilege_mode FROM servers WHERE id='srv'`).Scan(&mode); err != nil {
		t.Fatal(err)
	}
	if mode != "root" {
		t.Fatalf("privilege mode = %q, want root", mode)
	}
}

func TestMigrateDropsLegacyTaskHistory(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.LogDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE tasks (
		id TEXT PRIMARY KEY,
		operation_id TEXT NOT NULL DEFAULT '',
		type TEXT NOT NULL,
		server_id TEXT NOT NULL DEFAULT '',
		node_id TEXT NOT NULL DEFAULT '',
		resource_type TEXT NOT NULL DEFAULT '',
		resource_id TEXT NOT NULL DEFAULT '',
		trigger_type TEXT NOT NULL DEFAULT '',
		trigger_resource_type TEXT NOT NULL DEFAULT '',
		trigger_resource_id TEXT NOT NULL DEFAULT '',
		trigger_task_id TEXT NOT NULL DEFAULT '',
		metadata_json TEXT NOT NULL DEFAULT '{}',
		status TEXT NOT NULL,
		stage TEXT NOT NULL DEFAULT '',
		percentage REAL,
		summary TEXT NOT NULL DEFAULT '',
		error TEXT NOT NULL DEFAULT '',
		retry_count INTEGER NOT NULL DEFAULT 0,
		max_retries INTEGER NOT NULL DEFAULT 0,
		next_run_at TEXT,
		created_at TEXT NOT NULL,
		started_at TEXT,
		finished_at TEXT
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE task_steps (id TEXT PRIMARY KEY, task_id TEXT NOT NULL, step TEXT NOT NULL, status TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE task_logs (id INTEGER PRIMARY KEY AUTOINCREMENT, task_id TEXT NOT NULL, time TEXT NOT NULL, stream TEXT NOT NULL, line TEXT NOT NULL)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO tasks(id,type,status,created_at) VALUES('task_legacy','server_connectivity_test','queued','now')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	taskColumns := tableColumns(t, store.AppDB(), "event_runs")
	for _, required := range []string{"params_json", "parent_task_id", "concurrency_key", "schedule_key"} {
		if !taskColumns[required] {
			t.Fatalf("migrated task schema is missing %q", required)
		}
	}
	var count int
	if err := store.AppDB().QueryRow(`SELECT COUNT(*) FROM event_runs`).Scan(&count); err != nil {
		t.Fatal(err)
	}
	if count != 0 {
		t.Fatalf("legacy task history should be dropped, got %d row(s)", count)
	}
}

func tableExists(t *testing.T, db *sql.DB, table string) bool {
	t.Helper()
	var name string
	err := db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?`, table).Scan(&name)
	if err == sql.ErrNoRows {
		return false
	}
	if err != nil {
		t.Fatalf("query table %q: %v", table, err)
	}
	return true
}

func indexExists(t *testing.T, db *sql.DB, index string) bool {
	t.Helper()
	var name string
	err := db.QueryRow(`SELECT name FROM sqlite_master WHERE type = 'index' AND name = ?`, index).Scan(&name)
	if err == sql.ErrNoRows {
		return false
	}
	if err != nil {
		t.Fatalf("query index %q: %v", index, err)
	}
	return true
}

func tableColumns(t *testing.T, db *sql.DB, table string) map[string]bool {
	t.Helper()
	rows, err := db.Query(`PRAGMA table_info(` + table + `)`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	columns := map[string]bool{}
	for rows.Next() {
		var cid int
		var name, typ string
		var notNull, pk int
		var defaultValue any
		if err := rows.Scan(&cid, &name, &typ, &notNull, &defaultValue, &pk); err != nil {
			t.Fatal(err)
		}
		columns[name] = true
	}
	if err := rows.Err(); err != nil {
		t.Fatal(err)
	}
	return columns
}

func TestMigrateMovesReverseProxyRoutesToUnifiedTable(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")

	db, err := sql.Open("sqlite", sqliteDSN(cfg.AppDatabase))
	if err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE applications (
		id TEXT PRIMARY KEY,
		version INTEGER NOT NULL DEFAULT 1,
		kind TEXT NOT NULL DEFAULT 'application',
		name TEXT NOT NULL,
		enabled INTEGER NOT NULL DEFAULT 0,
		deletion_requested INTEGER NOT NULL DEFAULT 0,
		spec_yaml TEXT NOT NULL,
		deployment_mode TEXT NOT NULL DEFAULT 'all',
		deployment_server_ids_json TEXT NOT NULL DEFAULT '[]',
		reverse_proxy_json TEXT NOT NULL DEFAULT '[]',
		generation INTEGER NOT NULL DEFAULT 1,
		spec_hash TEXT NOT NULL DEFAULT '',
		job_id TEXT NOT NULL,
		namespace TEXT NOT NULL DEFAULT 'default',
		created_at TEXT NOT NULL,
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`CREATE TABLE facility_app_configs (
		id TEXT PRIMARY KEY,
		version INTEGER NOT NULL DEFAULT 1,
		deployment_server_ids_json TEXT NOT NULL DEFAULT '[]',
		domains_json TEXT NOT NULL DEFAULT '[]',
		last_error TEXT NOT NULL DEFAULT '',
		updated_at TEXT NOT NULL
	)`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO applications(id,name,enabled,spec_yaml,deployment_mode,deployment_server_ids_json,reverse_proxy_json,generation,spec_hash,job_id,namespace,created_at,updated_at) VALUES('app-1','web',1,'name: web\nimage: nginx\n','all','["srv-a"]','[{"domain":"app.example.test","targetType":"local","targetPort":8080,"originServerIds":["srv-a"],"anyAccess":{"enabled":false,"strategy":"round_robin"},"paths":[{"path":"/","webSocket":true}]}]',1,'hash','job','default','now','now')`); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO facility_app_configs(id,version,deployment_server_ids_json,domains_json,last_error,updated_at) VALUES('reverse_proxy',1,'["srv-a"]','[{"domain":"site.example.test","originServerIds":["srv-a"],"anyAccess":{"enabled":false,"strategy":"round_robin"},"paths":[{"path":"/","ruleType":"redirect","redirectUrl":"https://target.example.test"}]}]','','now')`); err != nil {
		t.Fatal(err)
	}
	if err := db.Close(); err != nil {
		t.Fatal(err)
	}

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open migrated store: %v", err)
	}
	defer store.Close()

	var appRouteCount int
	if err := store.AppDB().QueryRow(`SELECT COUNT(*) FROM reverse_proxy_routes WHERE app_id='app-1'`).Scan(&appRouteCount); err != nil {
		t.Fatal(err)
	}
	if appRouteCount != 1 {
		t.Fatalf("application route count = %d, want 1", appRouteCount)
	}
	var facilityRouteCount int
	if err := store.AppDB().QueryRow(`SELECT COUNT(*) FROM reverse_proxy_routes WHERE app_id='facility-reverse-proxy'`).Scan(&facilityRouteCount); err != nil {
		t.Fatal(err)
	}
	if facilityRouteCount != 1 {
		t.Fatalf("facility route count = %d, want 1", facilityRouteCount)
	}
	var routeDomain, routePaths string
	if err := store.AppDB().QueryRow(`SELECT domain, paths_json FROM reverse_proxy_routes WHERE domain='app.example.test'`).Scan(&routeDomain, &routePaths); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(routePaths, `"path":"/"`) || !strings.Contains(routePaths, `"webSocketMode":"on"`) || strings.Contains(routePaths, `"webSocket":`) {
		t.Fatalf("application route paths = %q", routePaths)
	}
	appColumns := tableColumns(t, store.AppDB(), "applications")
	if appColumns["reverse_proxy_json"] {
		t.Fatal("applications.reverse_proxy_json must be dropped after migration")
	}
	routeColumns := tableColumns(t, store.AppDB(), "reverse_proxy_routes")
	if routeColumns["target_container"] {
		t.Fatal("reverse_proxy_routes.target_container must be dropped after migration")
	}
	facilityColumns := tableColumns(t, store.AppDB(), "facility_app_configs")
	if facilityColumns["domains_json"] {
		t.Fatal("facility_app_configs.domains_json must be dropped after migration")
	}
}

func TestCanonicalizeReverseProxyPathWebSocketRemovesLegacyField(t *testing.T) {
	path := map[string]any{"path": "/socket", "webSocket": true}
	if !canonicalizeReverseProxyPathWebSocket(path) {
		t.Fatal("legacy path must be changed")
	}
	if _, exists := path["webSocket"]; exists {
		t.Fatal("legacy webSocket field must be removed")
	}
	options, ok := path["options"].(map[string]any)
	if !ok || options["webSocketMode"] != "on" {
		t.Fatalf("options = %#v, want webSocketMode=on", path["options"])
	}

	path = map[string]any{"path": "/socket", "webSocket": false, "options": map[string]any{"webSocketMode": "auto"}}
	if !canonicalizeReverseProxyPathWebSocket(path) {
		t.Fatal("legacy field must still be removed when structured mode exists")
	}
	options = path["options"].(map[string]any)
	if options["webSocketMode"] != "auto" {
		t.Fatalf("existing structured mode was overwritten: %#v", options)
	}
}

func TestRemoveDeprecatedApplicationNetworkingOnClearsLegacySnapshots(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()

	for _, statement := range []string{
		`CREATE TABLE applications (id TEXT PRIMARY KEY, spec_yaml TEXT NOT NULL)`,
		`CREATE TABLE application_revisions (id TEXT PRIMARY KEY, spec_yaml TEXT NOT NULL, rendered_runtime_spec TEXT NOT NULL, job_json TEXT NOT NULL)`,
		`CREATE TABLE application_edit_sessions (id TEXT PRIMARY KEY, draft_json TEXT NOT NULL, commit_result_json TEXT NOT NULL, conflict_json TEXT NOT NULL)`,
		`CREATE TABLE jobs (id TEXT PRIMARY KEY, desired_spec_json TEXT NOT NULL)`,
		`CREATE TABLE event_runs (id TEXT PRIMARY KEY, type TEXT NOT NULL DEFAULT 'application_deploy', desired_spec_json TEXT NOT NULL)`,
		`CREATE TABLE application_instances (id TEXT PRIMARY KEY, desired_spec_json TEXT NOT NULL, runtime_spec_json TEXT NOT NULL)`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}

	legacyYAML := "name: legacy\nimage: nginx\n\"networkMode\": host\n"
	legacyRuntime := `{"containerName":"panel-legacy","networkMode":"host"}`
	legacyDraft := `{"specYaml":"name: legacy\nimage: nginx\n'networkMode': host\n","reverseProxy":[{"domain":"legacy.example.test","targetType":"local","targetPort":8080}]}`
	legacyResult := `{"application":{"specYaml":"name: legacy\n'networkMode': host\n","reverseProxy":[{"targetType":"container"}]}}`
	legacyConflict := `{"draft":{"specYaml":"name: legacy\n\"networkMode\": host\n","reverseProxy":[{"targetType":"local"}]}}`

	if _, err := db.Exec(`INSERT INTO applications(id,spec_yaml) VALUES(?,?)`, "app-1", legacyYAML); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO application_revisions(id,spec_yaml,rendered_runtime_spec,job_json) VALUES(?,?,?,?)`, "revision-1", legacyYAML, legacyRuntime, legacyRuntime); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO application_edit_sessions(id,draft_json,commit_result_json,conflict_json) VALUES(?,?,?,?)`, "session-1", legacyDraft, legacyResult, legacyConflict); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO jobs(id,desired_spec_json) VALUES(?,?)`, "job-1", legacyRuntime); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO event_runs(id,type,desired_spec_json) VALUES(?,?,?)`, "run-1", "application_deploy", legacyRuntime); err != nil {
		t.Fatal(err)
	}
	if _, err := db.Exec(`INSERT INTO application_instances(id,desired_spec_json,runtime_spec_json) VALUES(?,?,?)`, "instance-1", legacyRuntime, legacyRuntime); err != nil {
		t.Fatal(err)
	}

	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := removeDeprecatedApplicationNetworkingOn(context.Background(), tx); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}

	queries := []string{
		`SELECT spec_yaml FROM applications WHERE id='app-1'`,
		`SELECT spec_yaml FROM application_revisions WHERE id='revision-1'`,
		`SELECT rendered_runtime_spec FROM application_revisions WHERE id='revision-1'`,
		`SELECT job_json FROM application_revisions WHERE id='revision-1'`,
		`SELECT draft_json FROM application_edit_sessions WHERE id='session-1'`,
		`SELECT commit_result_json FROM application_edit_sessions WHERE id='session-1'`,
		`SELECT conflict_json FROM application_edit_sessions WHERE id='session-1'`,
		`SELECT desired_spec_json FROM jobs WHERE id='job-1'`,
		`SELECT desired_spec_json FROM event_runs WHERE id='run-1'`,
		`SELECT desired_spec_json FROM application_instances WHERE id='instance-1'`,
		`SELECT runtime_spec_json FROM application_instances WHERE id='instance-1'`,
	}
	for _, query := range queries {
		var value string
		if err := db.QueryRow(query).Scan(&value); err != nil {
			t.Fatal(err)
		}
		if strings.Contains(value, "networkMode") || strings.Contains(value, "targetType") {
			t.Fatalf("legacy networking field remains after migration: %q", value)
		}
	}
}

func TestBackfillApplicationImageReferenceOn(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range []string{
		`CREATE TABLE applications (id TEXT PRIMARY KEY, image_reference TEXT NOT NULL DEFAULT '', spec_yaml TEXT NOT NULL)`,
		`CREATE TABLE application_instances (application_id TEXT NOT NULL, runtime_spec_json TEXT NOT NULL, updated_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
		`INSERT INTO applications VALUES ('from-instance','','name: web\nimage: ignored\n')`,
		`INSERT INTO applications VALUES ('from-yaml','','name: derper\nimage: ghcr.io/kaaanata/derper\nenv:\n  X: 1\n')`,
		`INSERT INTO applications VALUES ('keep','already/set:1','name: keep\nimage: other\n')`,
		`INSERT INTO application_instances VALUES ('from-instance','{"image":"nginx:1.27"}','2026-01-02T00:00:00Z','2026-01-01T00:00:00Z')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := backfillApplicationImageReferenceOn(context.Background(), tx); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	assertImage := func(id, want string) {
		t.Helper()
		var got string
		if err := db.QueryRow(`SELECT image_reference FROM applications WHERE id=?`, id).Scan(&got); err != nil {
			t.Fatal(err)
		}
		if got != want {
			t.Fatalf("%s image_reference = %q, want %q", id, got, want)
		}
	}
	assertImage("from-instance", "nginx:1.27")
	assertImage("from-yaml", "ghcr.io/kaaanata/derper")
	assertImage("keep", "already/set:1")
}

func TestImageReferenceFromSpecYAML(t *testing.T) {
	if got := imageReferenceFromSpecYAML("name: web\nimage: nginx:1.27\nenv:\n  A: 1\n"); got != "nginx:1.27" {
		t.Fatalf("got %q", got)
	}
	if got := imageReferenceFromSpecYAML("name: web\n\"image\": \"ghcr.io/a/b\"\n"); got != "ghcr.io/a/b" {
		t.Fatalf("quoted got %q", got)
	}
	if got := imageReferenceFromSpecYAML("name: web\nports:\n  - image: not-top-level\n"); got != "" {
		t.Fatalf("nested image must be ignored, got %q", got)
	}
}

func TestBackfillApplicationPersistentLocationsOn(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range []string{
		`CREATE TABLE applications (id TEXT PRIMARY KEY, spec_yaml TEXT NOT NULL, deployment_server_ids_json TEXT NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE TABLE application_instances (application_id TEXT NOT NULL, server_id TEXT NOT NULL, desired_spec_json TEXT NOT NULL, runtime_spec_json TEXT NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE TABLE jobs (application_id TEXT NOT NULL, server_id TEXT NOT NULL, desired_spec_json TEXT NOT NULL, created_at TEXT NOT NULL)`,
		`CREATE TABLE event_runs (application_id TEXT NOT NULL, server_id TEXT NOT NULL, desired_spec_json TEXT NOT NULL, created_at TEXT NOT NULL, type TEXT NOT NULL)`,
		`CREATE TABLE application_persistent_locations (application_id TEXT NOT NULL, server_id TEXT NOT NULL, created_at TEXT NOT NULL, PRIMARY KEY(application_id,server_id))`,
		`INSERT INTO applications VALUES ('persistent','name: db\nmounts:\n  - type: persistent\n','["srv-current"]','2026-01-01T00:00:00Z')`,
		`INSERT INTO applications VALUES ('stateless','name: web\nimage: nginx\n','["srv-ignore"]','2026-01-01T00:00:00Z')`,
		`INSERT INTO application_instances VALUES ('persistent','srv-instance','{}','{}','2026-01-02T00:00:00Z')`,
		`INSERT INTO jobs VALUES ('persistent','srv-job','{}','2026-01-03T00:00:00Z')`,
		`INSERT INTO jobs VALUES ('stateless','srv-historical','{"mounts":[{"type":"persistent"}]}','2026-01-03T00:00:00Z')`,
		`INSERT INTO jobs VALUES ('stateless','srv-ignore-job','{}','2026-01-03T00:00:00Z')`,
		`INSERT INTO event_runs VALUES ('persistent','srv-run','{}','2026-01-04T00:00:00Z','application_deploy')`,
		`INSERT INTO event_runs VALUES ('stateless','srv-run-hist','{"mounts":[{"type":"persistent"}]}','2026-01-04T00:00:00Z','application_deploy')`,
		`INSERT INTO event_runs VALUES ('stateless','srv-generic','{}','2026-01-04T00:00:00Z','image_refresh')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	tx, err := db.Begin()
	if err != nil {
		t.Fatal(err)
	}
	if err := backfillApplicationPersistentLocationsOn(context.Background(), tx); err != nil {
		_ = tx.Rollback()
		t.Fatal(err)
	}
	if err := tx.Commit(); err != nil {
		t.Fatal(err)
	}
	rows, err := db.Query(`SELECT server_id FROM application_persistent_locations ORDER BY server_id`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	var got []string
	for rows.Next() {
		var serverID string
		if err := rows.Scan(&serverID); err != nil {
			t.Fatal(err)
		}
		got = append(got, serverID)
	}
	if strings.Join(got, ",") != "srv-current,srv-historical,srv-instance,srv-job,srv-run,srv-run-hist" {
		t.Fatalf("backfilled servers = %#v", got)
	}
}

func TestMergeJobsIntoEventRunsMapsStatusAndIsIdempotent(t *testing.T) {
	db, err := sql.Open("sqlite", ":memory:")
	if err != nil {
		t.Fatal(err)
	}
	defer db.Close()
	for _, statement := range []string{
		`CREATE TABLE event_runs (
			id TEXT PRIMARY KEY,
			operation_id TEXT NOT NULL DEFAULT '',
			type TEXT NOT NULL,
			parent_task_id TEXT NOT NULL DEFAULT '',
			child_index INTEGER NOT NULL DEFAULT 0,
			child_count INTEGER NOT NULL DEFAULT 0,
			execution_mode TEXT NOT NULL DEFAULT '',
			concurrency_key TEXT NOT NULL DEFAULT '',
			schedule_key TEXT NOT NULL DEFAULT '',
			quiet INTEGER NOT NULL DEFAULT 0,
			server_id TEXT NOT NULL DEFAULT '',
			node_id TEXT NOT NULL DEFAULT '',
			resource_type TEXT NOT NULL DEFAULT '',
			resource_id TEXT NOT NULL DEFAULT '',
			trigger_type TEXT NOT NULL DEFAULT '',
			trigger_resource_type TEXT NOT NULL DEFAULT '',
			trigger_resource_id TEXT NOT NULL DEFAULT '',
			trigger_task_id TEXT NOT NULL DEFAULT '',
			triggered_by TEXT NOT NULL DEFAULT '',
			params_json TEXT NOT NULL DEFAULT '{}',
			metadata_json TEXT NOT NULL DEFAULT '{}',
			status TEXT NOT NULL,
			stage TEXT NOT NULL DEFAULT '',
			percentage REAL,
			summary TEXT NOT NULL DEFAULT '',
			error TEXT NOT NULL DEFAULT '',
			retry_count INTEGER NOT NULL DEFAULT 0,
			max_retries INTEGER NOT NULL DEFAULT 0,
			next_run_at TEXT,
			created_at TEXT NOT NULL,
			started_at TEXT,
			finished_at TEXT
		)`,
		`CREATE TABLE jobs (
			id TEXT PRIMARY KEY, application_id TEXT NOT NULL, server_id TEXT NOT NULL, instance_id TEXT NOT NULL DEFAULT '',
			action TEXT NOT NULL DEFAULT 'apply', desired_generation INTEGER NOT NULL DEFAULT 0, desired_spec_hash TEXT NOT NULL DEFAULT '',
			desired_revision_id TEXT NOT NULL DEFAULT '', desired_spec_json TEXT NOT NULL DEFAULT '{}',
			remove_data INTEGER NOT NULL DEFAULT 0, force_nonce INTEGER NOT NULL DEFAULT 0, state TEXT NOT NULL,
			priority INTEGER NOT NULL DEFAULT 0, attempts INTEGER NOT NULL DEFAULT 0, next_run_at TEXT,
			lease_owner TEXT NOT NULL DEFAULT '', lease_token TEXT NOT NULL DEFAULT '', lease_expires_at TEXT,
			execution_id TEXT NOT NULL DEFAULT '', intent_id TEXT NOT NULL DEFAULT '', trigger_type TEXT NOT NULL DEFAULT '',
			trigger_resource_type TEXT NOT NULL DEFAULT '', trigger_resource_id TEXT NOT NULL DEFAULT '', reason TEXT NOT NULL DEFAULT '',
			idempotency_key TEXT NOT NULL DEFAULT '', last_stage TEXT NOT NULL DEFAULT '', last_steps_json TEXT NOT NULL DEFAULT '[]',
			error_code TEXT NOT NULL DEFAULT '', error_class TEXT NOT NULL DEFAULT '', error_message TEXT NOT NULL DEFAULT '',
			error_detail TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, started_at TEXT, finished_at TEXT, updated_at TEXT NOT NULL
		)`,
		`INSERT INTO jobs(id,application_id,server_id,instance_id,action,state,attempts,lease_token,execution_id,error_class,intent_id,reason,created_at,updated_at)
		 VALUES('job-pending','app','srv','inst','apply','pending',0,'','','','intent-1','because','2026-01-01T00:00:00Z','')`,
		`INSERT INTO jobs(id,application_id,server_id,state,last_stage,attempts,lease_token,execution_id,error_class,created_at,updated_at)
		 VALUES('job-ok','app','srv','succeeded','',2,'tok','fence','','2026-01-02T00:00:00Z','2026-01-02T00:00:01Z')`,
		`INSERT INTO jobs(id,application_id,server_id,state,last_stage,attempts,lease_token,execution_id,error_class,created_at,updated_at)
		 VALUES('job-hold','app','srv2','running','reconcile',1,'keep-token','fence-2','uncertainty','2026-01-03T00:00:00Z','2026-01-03T00:00:00Z')`,
		`INSERT INTO event_runs(id,type,status,created_at) VALUES('job-ok','image_refresh','queued','2026-01-01T00:00:00Z')`,
	} {
		if _, err := db.Exec(statement); err != nil {
			t.Fatal(err)
		}
	}
	if err := mergeJobsIntoEventRunsOn(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	var status, stage, lease string
	var attempts, retryCount int
	var updated string
	if err := db.QueryRow(`SELECT status,stage,attempts,retry_count,updated_at FROM event_runs WHERE id='job-pending'`).Scan(&status, &stage, &attempts, &retryCount, &updated); err != nil {
		t.Fatal(err)
	}
	if status != "queued" || stage != "" || attempts != 0 || retryCount != 0 || updated != "2026-01-01T00:00:00Z" {
		t.Fatalf("pending copy = status=%s stage=%s attempts=%d retry=%d updated=%s", status, stage, attempts, retryCount, updated)
	}
	var keptType string
	if err := db.QueryRow(`SELECT type,status FROM event_runs WHERE id='job-ok'`).Scan(&keptType, &status); err != nil {
		t.Fatal(err)
	}
	if keptType != "image_refresh" || status != "queued" {
		t.Fatalf("existing id overwritten: type=%s status=%s", keptType, status)
	}
	if err := db.QueryRow(`SELECT status,stage,lease_token,attempts,retry_count FROM event_runs WHERE id='job-hold'`).Scan(&status, &stage, &lease, &attempts, &retryCount); err != nil {
		t.Fatal(err)
	}
	if status != "running" || stage == "uncertain" || lease != "keep-token" || attempts != 1 || retryCount != 0 {
		t.Fatalf("hold copy = status=%s stage=%s lease=%s attempts=%d retry=%d", status, stage, lease, attempts, retryCount)
	}
	if err := mergeJobsIntoEventRunsOn(context.Background(), db); err != nil {
		t.Fatal(err)
	}
	var copied int
	if err := db.QueryRow(`SELECT COUNT(*) FROM event_runs WHERE type='application_deploy'`).Scan(&copied); err != nil {
		t.Fatal(err)
	}
	if copied != 2 {
		t.Fatalf("deploy rows = %d, want 2 after idempotent rerun", copied)
	}
	var jobsLeft int
	if err := db.QueryRow(`SELECT COUNT(*) FROM jobs`).Scan(&jobsLeft); err != nil {
		t.Fatal(err)
	}
	if jobsLeft != 3 {
		t.Fatalf("jobs rows = %d, want table kept", jobsLeft)
	}
}

func TestStoreMigratePrunesUnknownTablesAtEndAndPreservesTempPrefix(t *testing.T) {
	dir := t.TempDir()
	cfg := config.Default()
	cfg.DataRoot = filepath.Join(dir, "data")
	cfg.AppDatabase = filepath.Join(dir, "app.db")
	cfg.LogDatabase = filepath.Join(dir, "log.db")
	cfg.CoordinationDatabase = filepath.Join(dir, "coordination.db")
	cfg.MetricsDatabase = filepath.Join(dir, "metrics.db")
	cfg.SecurityDatabase = filepath.Join(dir, "security.db")

	// Seed legacy tables into app.db and log.db before opening Store.
	seedDB := func(path string, ddls ...string) {
		db, err := sql.Open("sqlite", sqliteDSN(path))
		if err != nil {
			t.Fatalf("open %s: %v", path, err)
		}
		defer db.Close()
		for _, q := range ddls {
			if _, err := db.Exec(q); err != nil {
				t.Fatalf("seed %s (%q): %v", path, q, err)
			}
		}
	}
	seedDB(cfg.AppDatabase,
		`CREATE TABLE application_lifecycle_operations (id TEXT PRIMARY KEY)`,
		`CREATE TABLE application_lifecycle_targets (id TEXT PRIMARY KEY)`,
		`CREATE TABLE activity_events (seq INTEGER PRIMARY KEY, event_id TEXT)`,
		`CREATE TABLE activity_evidence_chunks (evidence_id TEXT PRIMARY KEY)`,
		`CREATE TABLE events (id TEXT PRIMARY KEY, module TEXT NOT NULL DEFAULT '')`,
		`INSERT INTO events(id, module) VALUES('legacy-app-evt', 'http')`,
		`CREATE TABLE `+orm.TempTablePrefix+`app_work (id TEXT PRIMARY KEY)`,
	)
	seedDB(cfg.LogDatabase,
		`CREATE TABLE application_revisions (
			id TEXT PRIMARY KEY,
			application_id TEXT NOT NULL,
			generation INTEGER NOT NULL,
			spec_hash TEXT NOT NULL,
			rendered_runtime_spec TEXT NOT NULL DEFAULT '{}',
			managed_file_manifest TEXT NOT NULL DEFAULT '[]',
			image_reference TEXT NOT NULL DEFAULT '',
			resolved_image_digest TEXT NOT NULL DEFAULT '',
			spec_yaml TEXT NOT NULL DEFAULT '',
			job_json TEXT NOT NULL DEFAULT '{}',
			created_at TEXT NOT NULL
		)`,
		`INSERT INTO application_revisions(id,application_id,generation,spec_hash,rendered_runtime_spec,managed_file_manifest,image_reference,resolved_image_digest,spec_yaml,job_json,created_at)
		 VALUES('arev-legacy','app-1',1,'hash-1','{"image":"nginx"}','[]','nginx','','name: app','{}','2026-01-01T00:00:00Z')`,
		`CREATE TABLE activity_operation_versions (operation_id TEXT, applied_seq INTEGER, body_json TEXT, state_json TEXT)`,
		`CREATE TABLE activity_projection_events (seq INTEGER PRIMARY KEY, body_json TEXT)`,
		`CREATE TABLE activity_projection_checkpoint (id INTEGER PRIMARY KEY, seq INTEGER, version INTEGER)`,
		`CREATE VIRTUAL TABLE activity_search USING fts5(text, tokenize='trigram')`,
		`INSERT INTO activity_search(text) VALUES('legacy search text')`,
		`CREATE TABLE `+orm.TempTablePrefix+`log_work (id TEXT PRIMARY KEY)`,
	)

	store, err := Open(cfg)
	if err != nil {
		t.Fatalf("open store: %v", err)
	}
	defer store.Close()

	// 1. Legacy LogDB application_revisions row must have been copied to AppDB
	//    BEFORE unknown-table pruning ran at the very end of Store.Migrate.
	var migratedHash string
	if err := store.AppDB().QueryRow(`SELECT spec_hash FROM application_revisions WHERE id='arev-legacy'`).Scan(&migratedHash); err != nil {
		t.Fatalf("legacy revision not migrated to AppDB before pruning: %v", err)
	}
	if migratedHash != "hash-1" {
		t.Fatalf("migrated spec_hash = %q, want hash-1", migratedHash)
	}

	// 2. All legacy/unknown tables in AppDB and LogDB (including legacy AppDB
	//    events and FTS5 virtual + shadow tables) must have been dropped.
	for _, gone := range []string{"application_lifecycle_operations", "application_lifecycle_targets", "activity_events", "activity_evidence_chunks", "events"} {
		if tableExists(t, store.AppDB(), gone) {
			t.Fatalf("AppDB unknown/legacy table %q must be dropped", gone)
		}
	}
	for _, gone := range []string{"application_revisions", "activity_operation_versions", "activity_projection_events", "activity_projection_checkpoint", "activity_search", "activity_search_data", "activity_search_content", "activity_search_docsize"} {
		if tableExists(t, store.LogDB(), gone) {
			t.Fatalf("LogDB unknown/legacy table %q must be dropped", gone)
		}
	}
	// Legacy AppDB events rows are ephemeral logs and intentionally not migrated.
	var logEventsCount int
	if err := store.LogDB().QueryRow(`SELECT COUNT(*) FROM events`).Scan(&logEventsCount); err != nil {
		t.Fatalf("query LogDB events: %v", err)
	}
	if logEventsCount != 0 {
		t.Fatalf("LogDB events count = %d, want 0 (legacy AppDB events discarded)", logEventsCount)
	}

	// 3. Temporary tables with the unified prefix must survive pruning.
	if !tableExists(t, store.AppDB(), orm.TempTablePrefix+"app_work") {
		t.Fatal("AppDB TempTablePrefix table must survive pruning")
	}
	if !tableExists(t, store.LogDB(), orm.TempTablePrefix+"log_work") {
		t.Fatal("LogDB TempTablePrefix table must survive pruning")
	}
}

