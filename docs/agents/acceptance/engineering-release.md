# 工程质量、构建与发布验收规范

本文约束本地验证入口、生成代码、二进制、容器镜像和 GitHub Actions 发布。它不规定日常 Git 操作。

## 1. 受支持的验证入口

- `ENG-TEST-001`：后端验证通过 `task test:backend`，并在测试前生成 Agent contract hash；前端验证通过 `task test:web`；全栈契约或构建链路改动使用 `task test`/`task build`。
- `ENG-TEST-002`：只改文档不运行测试或编译；只改前端不运行后端测试；只改后端不运行前端测试。最终说明必须列出已运行检查或未运行原因。
- `ENG-TEST-003`：测试、生成和调试的仓库内中间文件只放 `tmp/`；Vitest cacheDir 指向仓库 `tmp/vitest`，不得把测试缓存写入依赖目录；不得把生成缓存散落到源码目录，规范要求的受控生成文件除外。
- `ENG-TEST-004`：API 路由清单、数据库模型接管、架构依赖、Agent contract 与前端主题/i18n 等守卫测试不得无说明地删除或放宽。
- `ENG-TEST-005`：修复回归必须增加最小稳定测试，覆盖触发条件和错误结果；不得只断言内部函数被调用。
- `ENG-TEST-006`：外部网络、SSH、Docker 或时钟相关测试必须使用可控替身或明确的集成 harness，单元测试不得依赖开发者机器状态。

## 1.1 Panel 进程日志

- `ENG-LOG-001`：Panel 进程（`cmd/panel` 与 `internal/**` 中由其加载的路径）的全部诊断打印必须经 `internal/platform/logging` 统一工具包；禁止 `log.Print*`、裸 `zap.L()` 或已移除的无 context `logging.L()`。
- `ENG-LOG-002`：每条进程日志必须带可追溯 context：必填 `streamId` 与 `module`（分类），以及等级；JSON 字段至少含 `ts`、`level`、`module`、`streamId`、`msg`。缺 stream/module 的调用不得写入业务 sink（discard + 内部计数）。
- `ENG-LOG-003`：日志流由入口创建并向下传递：HTTP 中间件每请求一流；worker/模块周期 loop 每 tick 一流；`Manager.Run`/启动关闭各自建流；子调用只 `From(ctx)` 或 `With` 改 module/关联字段，不得在叶子发明无来源 stream。
- `ENG-LOG-004`：输出目的地由代码内 module×level 路由表决定（`file`/`stdout`/`stderr`/`discard`），不是运行时 UI 配置；默认路由为 JSONL 文件 sink + stdout 镜像。全局 `log.level` 仍只控制最低等级门槛。进程诊断与过程输出统一经本工具包写入 JSONL；**过程行**（一件事/一段过程）仅由显式登记（`RecordContext` / 产品过程入口如执行器 `AppendLog`）upsert AppDB `events`；普通日志行不得新建 `events` 行。不得再向 `activity_events` 追加新产品事实。控制面 `activity_*` 触发器安装为 DROP 空操作；`activitylog.CheckAdmission` 不再因 activity 容量阻断变更。
- `ENG-LOG-005`：验证点覆盖 logging 单测（中间件 stream、无效 context discard、字段存在、JSONL 写入、日志不自动建 events、RecordContext 后 Touch）、以及后端编译下无残留 `logging.L()`/`log.Printf` 于 Panel 路径。
- `ENG-LOG-006`：启动装配在打开 AppDB 后必须调用 `logging.Configure(dataRoot)`（创建 `<dataRoot>/logs`）并 `logging.SetContextStore` 注入 AppDB 实现；文件 sink 按 UTC 日写入 `panel-YYYYMMDD.jsonl`（一行一个 JSON 对象）。
- `ENG-LOG-007`：有效 context 的每次日志写入必须写入 JSONL（字段含 `eventId`，与 context 一致）。**仅**显式过程登记（`RecordContext` 等）upsert AppDB `events`；若该 `eventId` 已有过程行，后续日志可 `Touch` 刷新摘要/级别，但不得因日志单独新建行。瞬时系统观测（如 `agent.connected` / `agent.disconnected`）只进 JSONL。可通过 events 模块或全局 `/api/v1/logs` 回读 JSONL；`logging.From(ctx)` API 保持不变。
- `ENG-LOG-008`：**已废弃**（产品 HTTP 读接口改由 `ENG-EVT-001` 约束；legacy `/api/v1/log-contexts*` 仍作短期别名）。
- `ENG-LOG-009`：所有 HTTP 请求完成日志行（`http request completed`）必须统一以 `debug` 级别写入，**不得再按状态码分流**（2xx/3xx/4xx/5xx 一律 `debug`）。因此默认日志级别过滤（`info,warning,error`）不回显请求噪声，HTTP 请求也永不建 `events` 过程行、永不进入事件通知（`ENG-EVT-011`/`UI-SHELL-065`）。请求失败的用户可见反馈由对应页面的就地状态、确认或阻塞错误 Dialog 承担，不由日志级别表达。验证：logging 单测覆盖 2xx/4xx/5xx 均为 `debug`、默认级别查询不含请求完成行；`/api/v1/events` 无 `module=http` 行。
- `ENG-EVT-001`：产品 HTTP 读接口为认证后的 `/api/v1/events`（列表，查询 `origin`/`operationId`/`executionId`/`module`/`from`/`to`/`hadError`/`limit`/`cursor`）、`/api/v1/events/{eventId}`、`/api/v1/events/{eventId}/logs`（或等价 `/lines`）、`/api/v1/logs`（查询可选 `eventId` 与 `level`/`limit`/`after`；缺 `eventId` 为全局扫描）与可选 `/api/v1/events/export`（NDJSON）。进程行 DTO 使用 camelCase：`eventId`/`module`/`level`/`state`/`origin`/`operationId`/`executionId`/`requestId`/`title`/`summary`/`result`/`hadError`/`startedAt`/`updatedAt`/`finishedAt`；JSONL 行页为 `{ items, nextCursor, hasMore }`（**不返回 total**；UI 不得伪造总条数/总页数），行对象至少含 `ts`/`level`/`module`/`eventId`/`msg`（**不含 state**）。实现位于 `internal/modules/events`，底层复用 AppDB `events` 与 `<dataRoot>/logs`。legacy `/api/v1/log-contexts*` 映射到同一 handler（`streamId` 作 eventId）。原 `/api/v1/activity/*` 产品读路由不再注册。验证：handler 单测
- `ENG-EVT-002`：认证用户可 `POST /api/v1/events/clear`，确认值必须精确为 `CLEAR EVENTS AND LOGS`，否则 422 且不删除。成功删除 AppDB `events` 全部过程行与 `<dataRoot>/logs/panel-*.jsonl`（先关闭活动 sink），返回 `{ cleared: true }`；不得删除应用/服务器/凭据/证书/指标/任务/配置。设置页 Runtime 分区提供危险确认入口（`UI-SET-012`）。`POST /api/v1/debug/clear-runtime-data` 的 `clearing_logs` 阶段也必须覆盖同一 AppDB `events` + JSONL 范围（`DIAG-CLR-002`）。验证：handler 单测 + settings 确认文案（temp DB + temp log dir）与 `routes_manifest_test` 路由清单哈希（须在同一改动中更新 `wantCount`/`wantHash`）。
- `ENG-EVT-010`：过程行内容合同（排障主路径：先 `/events` 再 `/logs?eventId=`）。每次 `RecordContext` / `EmitProcess` / `TouchProcess` 写入的过程行必须满足：
  1. **title**：人话一句话（动词 + 对象名；应用/服务器等资源优先用 name，不得仅用裸 ID 作标题）。
  2. **summary**：当前进度或原因（阶段、监控原因、错误码释义）；禁止与 title 相同、禁止空话如单独的 `execution evidence`、禁止仅机器枚举码。
  3. **state**：`queued` / `running` / `succeeded` / `failed` / `cancelled`；监控中仍为 `running`，但 summary 必须写明 monitor 原因。
  4. **operationId / executionId**：有则必填；意图主过程与执行证据过程二者在详情须互相可见，以便深链日志。
  5. **resources_json**：至少含目标资源且带 name（能解析时）。
  6. **eventId 稳定策略**：用户意图过程用 intent/operationId；单次远端执行证据用 executionId；生命周期决策必须更新意图主过程，不得只改 Job 行而不留过程事件。
  机器码（`eventType`、`error_code`、`monitorReasonCode`）进 JSONL / Job 字段，不得单独充当用户 title。验证：logging 助手单测、部署 monitor/settle 过程行测试、既有 RecordContext 调用点文案回归。
- `ENG-EVT-011`：**事件通知渠道（内存通知中心 + 长轮询）**。右上角事件通知不得依赖数据库或短间隔轮询，必须同时满足：
  1. **内存通道**：过程事件在 `internal/platform/notifications` 的进程内 Hub 发布（环形缓冲最多 256 条、`seq` 单调递增），`RecordContext` 构造过程行后、`store.Upsert` 之前发布；即使 `getContextStore()==nil` 也发布（通知不依赖数据库）；不得为通知读/写任何数据库，不得新建通知表或持久队列；进程重启后历史通知不回放。
  2. **发布去重与通知阈值过滤**：每个 `eventId` 只发布一次“开始”（首次见到，state 为空或非终态视为 running）和一次“终态”（`succeeded/success/failed/failure/cancelled/superseded/partial/partial_success`）；同一 eventId 的重复 running 更新与 `Touch` 不发布；终态后不再发布；`eventId==""` 或 `module=="http"` 直接忽略，HTTP 请求永不成为事件通知。通知 Hub 按进程内 `eventpolicy.ShouldNotify(level)` 过滤低于配置阈值 `events.notifyMinLevel`（默认 `info`，可配 `debug|info|warn|error|off`，见 `SET-RUN-026`）的过程事件：默认情况下 `debug` 级例行事件仍留在 `events`/日志索引中供排障查询，不进入用户可见通知；调整阈值后下一条事件立即生效，无需重启或读写数据库。跟踪表必须有上限（如 1024）防泄漏。
  3. **长轮询 API**：`GET /api/v1/notifications`，注册在 events 模块并走与 `/api/v1/events` 相同的认证中间件。查询参数 `after`（uint64，缺省 0）与 `wait`（秒，缺省 20、范围 0..30）；未知或重复参数 400 `notifications_query_invalid`，非法 `after` 400 `notifications_after_invalid`，非法 `wait` 400 `notifications_wait_invalid`。响应 200 `{"items":[Notification...],"cursor":<uint64>}`，`Notification` 至少含 `seq`/`eventId`/`module`/`level`/`title`/`updatedAt`，可含 `summary`/`state`/`origin`/`hadError`；无数据时 `items: []`。
  4. **游标与基线**：`after==0` 或 `after>latestSeq` 立即返回空 items + 当前 cursor（基线，不回放历史）；存在 `Seq>after` 立即返回这些条并把 cursor 置为最后一条 `Seq`；否则最多挂起 `wait` 秒并尊重请求 context；超时返回空 items + 原 `after`。服务端不得设置会截断长轮询的 `WriteTimeout`，也不得无限挂起。
  5. **路由基线**：主 Panel `method/path` 计数 202 → 203，`TestAPIRouteManifest` 的 `wantCount`/`wantHash` 与 [API 路由逐项清单](api-route-inventory.md)、[覆盖基线](coverage-matrix.md) 同步更新。
  验证：`internal/platform/notifications/hub_test.go` 覆盖基线、增量唤醒、超时、去重、`module=http` 与 `level=debug` 忽略、缓冲上限；logging 测试覆盖首次发布开始/终态只发一次/无 store 也发布；events handler 测试覆盖基线、超时、发布后立即返回、三类参数错误；`routes_manifest_test` 期望 203。
- `LOG-CTX-001`：**已废弃**，由 `ENG-EVT-001` 替代（LogDB 进程索引表为 `events`，非 `log_contexts`）。
- `LOG-CTX-002`：**已废弃**，由 `ENG-EVT-001` 与 `TASK-LOG-001` 替代：event executor 输出 `AppendLog` 写入统一 JSONL（带 `eventId`）；`GET /api/v1/executions/{id}/logs` 读 JSONL 行，不得再查 `activity_events`。

## 2. 生成代码与 Agent 合同

- `ENG-GEN-001`：Panel、panel-init 和所有架构的 panel-agent 构建前必须生成并校验同一 gRPC contract hash。
- `ENG-GEN-002`：protobuf 源是 RPC 字段的事实来源；生成文件和根目录兼容副本必须与源一致，手工修改生成文件不得作为合同变更。
- `ENG-GEN-003`：新增 RPC 字段应保持旧 Agent 的可解析性；破坏性协议变化必须有明确版本拒绝和用户可诊断错误。本轮指标/探测字段均为追加式可选字段：`AgentReportControl.probe`、`AgentReport.probes`/`replayed`、`AgentProbeConfig`/`AgentProbeTarget`/`AgentProbeReport`/`AgentProbeResult` 与 `MetricsSnapshotResponse.disk_usage_sampled`/`disk_read_bytes_rate`/`disk_write_bytes_rate`/`disk_io_available`；旧 Agent 忽略未知字段并按既有语义上报（缺省 = 每次样本携带磁盘值、无探测结果），不得用“缺字段”推断设备为空或探测结果为 0。追加字段后必须执行 `task generate:agent-proto` 与 `task generate:agent-contract-hash`，生成文件与根目录兼容副本、契约 hash 必须在同一改动中更新（`ENG-GEN-002`、`ARCH-BOOT-001`），旧 Agent 的健康检查与新 Panel 的 report stream 仍需可工作。
- `ENG-GEN-004`：Agent 的部署兼容检查以 Panel 规定的版本策略为准；Panel 不得向已知不兼容 Agent 发送会导致未知破坏的写操作。

## 3. 本地与容器构建

- `ENG-BUILD-001`：前端生产构建使用锁文件可复现安装；Go 构建使用 `go.mod/go.sum`，不得依赖未声明的本机模块。
- `ENG-BUILD-002`：生产镜像包含 `/app/panel`、`/app/panel-init`、`/app/web/dist` 和完整 `/app/panel-agents/linux-amd64`、`linux-arm64` bundle。每个平台的 bundle 必须是构建期产出的 `panel-agent.gz` 与 `panel-agent.sha256`（解压后二进制的 sha256）；`.gz` 必须用 `gzip -9 -n` 生成，构建期还必须回验「解压后哈希等于 `.sha256` 内容」。镜像内不得保留裸二进制，Panel 运行时不压缩也不计算哈希。
- `ENG-BUILD-003`：目标镜像的 Panel/panel-init 必须匹配目标 CPU 架构；Agent bundle 同时包含 amd64 与 arm64，并验证 ELF machine，禁止靠文件名假定架构。
- `ENG-BUILD-004`：Panel、panel-init、Agent 注入相同 version、channel、repository、commit 元数据；前端和后端来自同一源码触发提交。
- `ENG-BUILD-005`：容器整体以非 root 的 `panel` 用户运行（两个 runtime target 末尾 `USER panel`），`/app/panel-init` 作为 PID 1 以同一身份拉起并监管 Panel 子进程，不执行 setuid/setgid、不切换用户；`/app/data` 声明为 volume，其中数据库、日志、证书与备份必须由该用户读写。控制面 Unix socket 位于 panel-init 的进程私有运行目录（0700 目录 + 0600 socket，不落数据卷、不跨容器重启复用），因此运行身份不随版本漂移。操作者用 compose `user:` 或 `docker run --user` 覆盖运行用户时，必须先把数据卷归属改成镜像内 `panel` 的 uid/gid，否则 Panel 会以权限错误退出；由其他 uid（旧镜像、root 或手工创建）写入的既有数据卷同样需要一次性修正归属。该模型取代此前的“root PID 1 + 降权到 panel”方案，`-panel-user` 与 `PANEL_INIT_PANEL_USER` 已删除。
- `ENG-BUILD-006`：容器服务监听 `0.0.0.0:8443`，只暴露 8443；健康检查访问 `https://127.0.0.1:8443/`，允许内置自签名证书但不得退回 8080。
- `ENG-BUILD-007`：从源码构建的默认 `runtime` target 与 CI 使用预构建 artifact 的 `runtime-from-artifacts` target 产物布局和运行行为一致。
- `ENG-BUILD-009`：镜像构建必须用 `panel-init` 下发的完整监督参数集（`--maintenance-mode`、`--init-control-socket`、`--init-control-token`，附加 `--help` 只触发参数解析）对目标架构 Panel 二进制执行冒烟；任一参数未被接受时构建必须失败，不得产出镜像。源码构建的 `runtime` 与 CI 的 `runtime-from-artifacts` 两个 target 必须一致执行。
- `ENG-BUILD-010`：`go.mod` 必须声明 `godebug multipathtcp=0`，使 Panel、panel-init、panel-agent 在 Linux 上默认不以 MPTCP 监听（应对 CVE-2026-98432；本产品不使用 MPTCP）。托管节点上的主机级 sysctl 缓解由 Agent 部署动作安装（见 `AGT-DEP-007`），不由 `panel-init` 改写宿主/容器 sysctl。该应用层缓解不替代宿主内核安全更新。

## 4. 版本生成

- `REL-VER-001`：不再使用 `version.json` 或由 workflow 生成正式版本号；正式版本号由推送到 `main` 可达提交的 `v<major>.<minor>.<patch>` Git tag 显式提供，其中 `major`、`minor`、`patch` 为非负整数。工作流只校验并使用该 tag，不得创建、移动或推送 tag。
- `REL-VER-002`：正式版本格式为 `v<major>.<minor>.<patch>`；`dev*` 分支（dev 通道）手动构建以当前最高正式 tag 的版本（无正式 tag 时为 `v0.0.0`）加 UTC 时间戳生成版本，仅作为构建元数据，不创建 tag。
- `REL-VER-003`：推送正式 tag 的发布在同一发布 concurrency group 中串行执行且不取消进行中的发布。
- `REL-VER-004`：`dev*` 分支（dev 通道）的新手动构建可以取消旧 dev 构建，但不得影响正式 tag 发布；`dev*` 与正式 tag 发布使用独立 concurrency group。

## 5. 发布流水线

- `REL-CI-001`：推送到 `main` 可达提交、名称为 `v<major>.<minor>.<patch>` 的 tag 自动触发正式发布；仅 `dev*` 分支允许通过 `workflow_dispatch` 手动触发编译，其他分支或标签的手动触发必须在构建前被拒绝。`main` 分支 push 不再触发发布，也不得改为依赖人工 GitHub Release 或 release event 才构建镜像。
- `REL-CI-002`：Web、Agent bundle、amd64/arm64 Panel 与 panel-init 直接并行构建（不再设置串行阻塞的 `prepare-go-cache` job）；Go 模块缓存（`GOMODCACHE`）由 `go.sum` 键共享且仅由 `build-target-binary` 的 `linux-amd64` 单写者回写，Go 编译缓存（`GOCACHE`）按 Go 版本与 `go.mod`/`go.sum` 分目标缓存；`package-image`（`runtime-from-artifacts`）不导出 Buildx `type=gha` 缓存；任一必需 artifact 缺失必须使发布失败。
- `REL-CI-003`：每个目标架构分别打包并按 digest 推送，只有全部架构成功后才创建多架构 manifest。
- `REL-CI-004`：正式 tag 发布标签必须包括与触发 tag 相同的版本、`latest` 和 commit sha；`dev*` 分支（dev 通道）只能更新 `dev`，不得创建正式版本、sha、`latest` 标签、Git tag 或 GitHub Release。
- `REL-CI-005`：manifest 创建后必须 inspect 对应通道标签；inspect 失败不得继续创建正式 Release或执行会掩盖失败的清理。
- `REL-CI-006`：正式 tag 发布在镜像及 manifest 验证成功后，为触发发布的同一 tag 创建 GitHub Release 并生成 release notes；写入 `contents` 与 `packages` 的权限只授予需要它们的 job，顶层默认权限不得扩大。
- `REL-CI-007`：dev 清理只删除超过保护窗口且无 `dev`、`latest`、正式 semver 标签的旧 package version；必须支持组织和个人 owner API，列表或删除失败使清理步骤失败。
- `REL-CI-008`：清理不得删除当前 manifest 引用的架构 digest或任何受保护正式产物；调整清理规则时必须有可验证的保护集合。

## 6. 发布验收证据

- `REL-EVD-001`：正式发布可从 tag、GitHub Release、GHCR 版本标签、latest、sha 标签追踪到同一 commit。
- `REL-EVD-002`：`linux/amd64` 与 `linux/arm64` 拉取的镜像各自运行正确架构 Panel，同时都能为两种目标架构提供 Agent bundle。
- `REL-EVD-003`：容器启动后 HTTPS 健康检查通过，静态前端可加载，系统版本接口返回注入版本与通道。
- `REL-EVD-004`：dev 发布只改变 `dev` 指向，已有正式 tag、Release、latest 和正式镜像内容保持不变。
