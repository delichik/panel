# 轻量 ORM（internal/platform/database/orm）

> [!WARNING]
> 本文是非规范的历史实现说明，已由 [架构、数据与 API 验收规范](../acceptance/architecture-data-api.md) 替代。后续改动以稳定验收编号为准。

## 适用场景

使用或扩展 Panel 的轻量 ORM：模型注册、链式查询、CRUD、自动迁移（AutoMigrate/AutoMigrateModels）与版本化迁移步骤（RunSteps）。ORM 已接管存量数据库迁移：`Store.Migrate` 的 schema 由模型 + AutoMigrateModels 管理，一次性数据迁移包装为 Step 执行。

## 包位置与约束

- 包路径：`internal/platform/database/orm`
- 依赖：仅标准库（database/sql、reflect、context、encoding/json、fmt、sort、strings、time、sync 及少量标准库辅助包）；不引入外部依赖，不 import 任何业务模块。
- 驱动：测试使用仓库已有的 `modernc.org/sqlite`；ORM 自身不依赖具体驱动，`Executor` 接口同时被 `*sql.DB` 与 `*sql.Tx` 满足。
- SQLite-first：`Dialect` 接口保留扩展空间，目前只有默认 SQLite 实现。

## 模型约定

- 表名：实现 `TableName() string` 方法，或在任意字段上写 `orm:"table:xxx"`（该字段仅用于声明表名，不再映射为列）；两者都没有时用结构体名 snake_case（不做复数化，`Server` → `server`）。
- 列名：`orm:"column:xxx"` 或字段名 snake_case（`CredentialID` → `credential_id`、`OSRelease` → `os_release`）。
- 元数据在 `Register` 或首次使用时经 reflect 解析并缓存（并发安全）；`Register` 幂等，非法 tag 返回错误。
- 同名表被多个模型注册时，AutoMigrate 按最后一次注册的模型为准。
- 表级约束：模型可实现 `TableConstraints() []string`，返回原始表级约束子句（如 `CHECK(type IN ('password','private_key'))`），拼进 CREATE TABLE，表重建时保留。
- 额外索引：模型可实现 `ExtraIndexDDL() map[string][]string`，按表名声明 orm tag 无法表达的复合/部分/复合 UNIQUE 索引的完整 `CREATE [UNIQUE] INDEX` DDL；AutoMigrate 按名称或列形状识别这些索引避免误报/误删，实际创建由 `Store.Migrate` 以 `IF NOT EXISTS` 幂等执行。
- 未注册类型首次使用（CRUD）时懒解析并缓存；只有 `Register` 过的模型参与 AutoMigrate。

### tag 语法（分号分隔）

| tag | 含义 |
| --- | --- |
| `table:xxx` | 表名（仅可作为字段唯一 tag） |
| `column:xxx` | 列名 |
| `primary_key` | 主键（可多个组成复合主键） |
| `auto_increment` | SQLite 自增（要求整数类型 + primary_key，单一主键） |
| `not_null` / `unique` / `index` | 列约束与索引 |
| `default:<expr>` | 默认值（按原始 SQL 表达式写入，如 `0`、`'{}'`） |
| `type:<type>` / `size:<n>` | 列类型覆盖 / 长度 |
| `embedded` | 展开内嵌结构体（字段直接平铺，无前缀；列名冲突报错） |
| `json` | struct/map/slice 以 JSON TEXT 存取；map/slice 未加 tag 也会自动按 JSON 处理，普通 struct 必须显式 `json` 或 `embedded` |
| `references:t(c)` / `on_delete:x` / `on_update:x` | 外键（仅建表/重建时生效） |
| `auto_create_time` / `auto_update_time` | time.Time 字段自动填充（写入时为空才填/更新时置 now） |
| `time_format:unix` | time.Time 存 INTEGER unix 秒；缺省 TEXT RFC3339Nano(UTC) |
| `-` | 忽略字段（不映射） |

### 类型映射

- string→TEXT；int/uint→INTEGER；float→REAL；bool→INTEGER(0/1)；time.Time→TEXT(RFC3339Nano, UTC) 或 unix INTEGER；[]byte→BLOB；nil/any→TEXT；同时实现 sql.Scanner 与 driver.Valuer 的类型透传。
- 可空列用 `*T` 或 `sql.Null*`；NULL 读入 `*T` 时保持 nil，读入非指针标量时留零值。时间列的空串 `''` 是历史脏数据，统一表示“未设置”，ORM 三处全局兜底：读取时（scan）按未设置处理、指针保持 nil，不报 `orm: cannot parse time ""`；写入时（UpdateColumns）对可空时间列自动把 `""` 归一为 NULL；启动时（NormalizeBlankTimeColumns）对所有库/所有模型的可空时间列把存量 `''` 清成 NULL。
- 约定：时间列一律用 `time.Time` / `*time.Time`（可空），**不要**用 `not_null;default:''` 表示“未设置”；无值必须写 NULL。存量模型里的 `not_null;default:''` 时间列已全部收敛为可空 `*time.Time`：AutoMigrate 检测到“模型可空但存量列仍 NOT NULL/default”的漂移时，会做一次性重建（保留数据）把列改成可空；NormalizeBlankTimeColumns 只清理物理上可空的列，绝不因未收敛的旧 schema 启动失败。

## Builder API

- 链式：`From/Select/SelectExpr/Distinct/Where/And/Or/WhereGroup/AndIn/OrIn/AndNotIn/AndLike/OrLike/AndNull/AndNotNull/AndBetween/Join/LeftJoin/RightJoin/GroupBy/Having/OrderBy/Limit/Offset`。
- `WhereGroup(func(*Condition))` 生成括号分组；`Condition` 提供 `Where/And/Or/WhereGroup`。
- `AndIn`/`OrIn`/`AndNotIn` 接受切片或 `[]any`；空 IN 生成 `1=0`，空 NOT IN 生成 `1=1`。
- `AndLike/OrLike` 生成 `col LIKE ? ESCAPE '\'`，配合 `LikeEscaped(term)`（转义 `\ % _` 并包 `%...%`）使用。
- `OrderBy` 项按原样拼接（支持 `created_at DESC` 等表达式）；`Select/GroupBy` 项按标识符引用。
- `ToSQL()` 返回带 `?` 占位符的 SQL 与参数（调试用）。
- 参数一律 `?` 占位，禁止拼接用户输入。

## 终端方法与顶层函数

- 查询：`All(ctx, *[]T)`、`First(ctx, *T)`（无记录返回 `sql.ErrNoRows`）、`One(ctx, *T)`（行数 != 1 报错）、`Count`、`Exists`、`Pluck(ctx, column, *[]T)`、`ScanValue(ctx, *T)`。
- 写：`Insert`（回填 auto_increment，自动填充时间）、`InsertBatch`（按 500 行分块）、`Update`（按主键，PK 为空报错）、`UpdateColumns`（必须带 WHERE）、`Delete`（必须带 WHERE）。
- 顶层便捷函数：`orm.Insert/InsertBatch/Update/Delete`（按模型元数据推断表）、`Raw/RawExec/RawRow`（复杂 SQL 逃生口）。
- 事务：`orm.WithTx(ctx, db, fn)`；`New(tx)` 可直接在事务上执行。

## AutoMigrate / AutoMigrateModels

- `orm.AutoMigrateModels(ctx, db, models []any, opts...)`：按库隔离入口，只迁移传入的模型清单；模型元数据即时解析，不触碰全局注册表。
- `orm.AutoMigrate(ctx, db, opts...)`：委托 `AutoMigrateModels`，模型清单为全局 `Register` 过的全部模型。
- 两者都管理元数据表 `orm_meta`（table_name、schema 快照、synced_at），共同语义如下：

- 首次接管：表已存在只记录快照、不删任何列/索引（防模型遗漏误删）；表不存在则按模型建表并记录。
- 增量同步（幂等）：建缺失表；补缺失列（`ALTER TABLE ADD COLUMN`；NOT NULL 仅在有 default 时保留，否则按可空添加并记入 Pending）；索引同步（缺则建、快照中但模型不再声明则删）；外键仅在建表/重建时生效，存量表与模型不一致记入 Pending。
- 删列：快照中有而模型不再声明的列 → `DROP COLUMN`；被索引约束时先删关联索引，仍受 PK/UNIQUE/FK/CHECK 约束则自动“表重建”（建 `__tmp_orm_rebuild_<table>`→拷数据→换名→重建索引；期间 `PRAGMA foreign_keys=OFF` 在事务外切换，完成后恢复 ON）。
- 删表（只保留已知表）：不在当前库模型清单中、且不属于 ORM 元数据表（`orm_meta`/`orm_migrations`）、SQLite 内置表（`sqlite_*`）和统一临时表前缀（`orm.TempTablePrefix` = `__tmp_`）的所有未知表均纳入清理；先删虚表（如 FTS5，由 SQLite 自动级联清理其影子表），再按 `PRAGMA foreign_key_list` 拓扑先删子表；存在 FK 循环或被保留表（已声明模型表 / `__tmp_*` 临时表）引用时记入 Pending，不删除。
- 删除安全门：表级采用“只保留已知表”并跳过 `__tmp_*` 临时表（可通过 `WithSkipDropTables(true)` 延后到 `orm.PruneUnknownTables` 在迁移最后统一执行）；列与索引级仍只删“ORM 曾接管并记录过快照”的对象，外部列/索引永不自动删；所有破坏性操作均受 `WithDestructive` 控制，非破坏模式只出 `DriftReport.SkippedDestructive`。
- `DriftReport` 字段：`Added/DroppedTables`、`Added/DroppedColumns`、`Added/DroppedIndexes`、`RebuiltTables`、`Pending`（无法自动处理的差异）、`SkippedDestructive`。
- 选项：`WithDestructive(bool)`（默认 false）、`WithSkipDropTables(bool)`（默认 false）、`WithLogger(fn)`。
- 迁移在单个专用连接上执行，保证 `PRAGMA foreign_keys` 在整次迁移内生效，结束后恢复原值。

### 迁移边界与删除语义

- 模型必须覆盖存量表的全部在管列；要退役的列先写显式 Step（备份/搬移）再移除模型字段。
- 接管后新增的外部列会保持“未管理”状态并进入 Pending；未知表在迁移末尾由 `PruneUnknownTables` 自动清理，手写迁移/重建临时表必须使用 `orm.TempTablePrefix`（`__tmp_`）前缀以避免被清理。
- 非破坏模式（默认）只报告不删除；确认 drift 归零后可用 `WithDestructive(true)` 开启删除。
- 删除不可逆，建议在启动日志中保留每次 DriftReport。

## 版本化迁移步骤

- `orm.RunSteps(ctx, db, steps []Step)`：在指定库上按序执行给定 steps，`orm_migrations(id, applied_at)` 记录已执行，失败整体回滚；按库隔离时只传入该库的 steps。步骤在 `internal/platform/database/migrations.go` 中按库分组注册（`preAppMigrationSteps` 在 destructive schema sync 之前运行，用于搬移即将被删列的数据）。
- 存量 `migrations.go` 中的一次性数据迁移已包装为 Step（保留原守卫条件，旧库首次升级执行一次且为 no-op），由 `Store.Migrate` 按库执行；DDL 由模型 + AutoMigrate 取代。

## 与 Store.Migrate 的分工

- 现状：`Store.Migrate` 由 ORM 驱动：pre-steps → 五库 `AutoMigrateModels(WithDestructive(true), WithSkipDropTables(true))` → 空时间归一化与跨库数据迁移（含 `log.db.application_revisions` 拷入 `app.db`）→ `RunSteps` → `migrateCertificateScopeConstraint` → `ExtraIndexDDL` → 非破坏性 `AutoMigrateModels(WithSkipDropTables(true))` 刷新快照 → 清理遗留 `activity_*` 触发器 → **最后统一执行五库 `orm.PruneUnknownTables(WithDestructive(true))`**，删除全部未知/遗留表。
- 特殊直连迁移：证书 scope 约束重建（`migrateCertificateScopeConstraint`）与 DNS 凭据迁移（`dns/migration.go`）需要在事务外切换 `PRAGMA foreign_keys=OFF`，建临时表统一使用 `orm.TempTablePrefix`（`__tmp_certificates`、`__tmp_dns_domains`、`__tmp_facility_app_configs`）。
- 旧库升级路径：全部数据迁移完成前不删表，保证旧表数据可安全读取搬移；迁移最后统一执行 `PruneUnknownTables`，自动清理所有遗留未知表（如 `activity_*`、`application_lifecycle_*`、旧 `log.db.application_revisions` 等）。

## 存量表模型（internal/platform/database/models）

- 包位置：`internal/platform/database/models`，为五库全部在管表提供 ORM 模型。
- 与 orm 包的关系：models 只含纯 tag 结构体，仅 import `time` / `database/sql`（`sql.Null*`），不 import orm（tag 只是字符串）；由使用方按库分组注册 `models.AppModels()` / `LogModels()` / `CoordinationModels()` / `MetricsModels()` / `SecurityModels()`。
- 五库划分（按库分文件，结构体内按模块分组）：
  - `app_models.go`：app 库 46 张，覆盖 credentials、servers、packages/image/container、applications 及编辑会话/文件、facility、dns/certificates/key_assets、settings/auth、backups、`event_runs`/`event_run_steps` 等。
  - `log_models.go` + `events.go`：log 库 4 张（`events`、`runtime_events`、`runtime_event_details`、`key_asset_exports`；旧 `application_revisions` 已迁入 AppDB，旧 AppDB 中的 `events`/`log_contexts` 与退役表由末尾清理自动删除）。
  - `metrics_models.go`：metrics 库 1 张（`metrics_snapshots`）。
  - `security_models.go`：security 库 2 张（`ssh_access_sessions`、`ssh_access_attempts`）。
- 命名约定：结构体名 = 表名 PascalCase，实现 `TableName() string` 返回真实表名；列名 = 存量 snake_case 列名，字段名 snake_case 与存量列名不一致时用 `column:xxx` 显式指定（如 `os_id`、`load_1`、`deployment_server_ids_json`）；类型/默认值/not_null/unique/index/primary_key/references 与 migrations.go DDL 逐一对应；时间列一律 `time.Time`（TEXT RFC3339Nano，不写 `time_format`），可空列用 `*T`，布尔用 `bool`（INTEGER 0/1），JSON 列用 `orm:"json"` + map/slice/struct。
- 模型扩展接口补齐无法用 orm tag 表达的元素：`TableConstraints()` 声明原始表级约束子句，建表时拼入并在重建时保留；`ExtraIndexDDL()` 按表名声明复合/部分/复合 UNIQUE 索引，由 `Store.Migrate` 以 `CREATE [UNIQUE] INDEX IF NOT EXISTS` 幂等创建。
- 接管验证：`models_test.go` 校验五库物理表精确等于对应模型清单（无任何未注册残留表），并以 `orm.AutoMigrate(WithDestructive(false))` 断言零 drift。
- 注意：`AutoMigrateModels` 与 `PruneUnknownTables` 提供严格按库隔离——只以传入清单作为该库已知表集合；`AutoMigrate`（全局注册表路径）仍会处理全部已注册模型。

## 验证

- 单元测试覆盖元数据解析、builder、CRUD、批量、事务、AutoMigrate/AutoMigrateModels/PruneUnknownTables（幂等/补列/索引/删列/只保留已知表/FTS5 虚表清理/跳过 `__tmp_*` 临时表/重建/drift/非破坏）、RunSteps，以及内部表（`orm_meta`/`orm_migrations`）与 `__tmp_*` 前缀表名校验。
- 模型扩展测试覆盖 `TableConstraints()` 建表拼入与重建保留、`ExtraIndexDDL()` 解析与存量 `sqlite_autoindex_*` 按列形状匹配、按库隔离不跨库建表。
- 快速迭代：`go test ./internal/platform/database/orm/...`；回归基线：`task test:backend`。

## 迁移与重建约定

- 表重建事务：`orm/migrate.go` 的 `rebuildTable` 包在显式事务（`*sql.Conn.BeginTx`）中执行，崩溃窗口不再出现“原表已删、只剩临时表”的中间态；重建前先 `DROP TABLE IF EXISTS __tmp_orm_rebuild_<table>` 清理上次崩溃遗留的临时表，索引也在同一事务内创建。
- 证书表约束迁移：`migrations.go` 的 `migrateCertificateScopeConstraint` 使用 `db.Conn` 在单一连接上完成 `PRAGMA foreign_keys = OFF`、事务（临时表 `__tmp_certificates`）与恢复 `ON`，避免共享连接池上 FK 约束失效或残留关闭。
- `store.Open` 目录计算：对 `file:` 形式的 DSN 先去掉 `file:` 前缀与查询串（如 `?cache=shared`）再取目录 `MkdirAll`；内存库 DSN（`:memory:`）跳过目录创建。
- tasks.db → log.db 边界：`migrateLegacyLogDatabasePath` 发现 `log.db-wal` / `log.db-shm` 已存在时不再静默跳过，而是记录 warn，避免覆盖活跃 WAL。

## 遗留活动日志表

已退役的 `activity_events`/`activity_evidence_chunks`（AppDB）与 `activity_operation_versions`/`activity_projection_events`/`activity_projection_checkpoint`/`activity_search*`（LogDB）不再在启动时创建，升级旧库时由迁移末尾的 `orm.PruneUnknownTables` 自动清理；`activitylog.InstallControlTriggers` 仅负责在清理前 `DROP TRIGGER IF EXISTS` 遗留控制面触发器。
