# 运行事件入口已统一

> [!WARNING]
> 本文是非规范的历史实现说明，已由 [协调、任务与运行事件验收合同](../acceptance/orchestration-and-tasks.md) 替代。后续改动以稳定验收编号为准。

## 适用场景
系统日志、任务历史、协调记录统一由 [activity.md](activity.md) 定义。

进程/诊断产品查询使用 `/api/v1/events*` 与 `/api/v1/logs?eventId=`；界面使用 `/events`、`/logs`（旧 `/operations`、`/tasks`、`/activity` 重定向）。LogDB `runtime_events` 为简明系统日志；AppDB `events` + JSONL 为进程事实；产品 HTTP `/api/v1/activity/*` 已停注册。

## 前端入口

- 事件与日志页面族：`web/src/pages/events/`（`EventsPage.tsx`）与 `web/src/pages/logs/`（`LogsPage.tsx`）；新路由为 `/events`、`/logs`（以 `web/src/app/router.tsx` 为准），旧 `/system-events` 页面已随 `web-old` 归档。
- API：`web/src/api/systemEvents.ts`
- 类型：`web/src/types/systemEvents.ts`
- Mock：`web/src/mocks/runtimeEvents.ts`，由 `web/src/mocks/browser.ts` 挂载同名正式路径。
- 导航：`web/src/components/layout/navModel.ts` 与 `web/src/app/navigation.ts`
- 路由：`web/src/router/index.ts`

## API 范围

- `GET /api/v1/system-events`

列表支持 `category`、`severity`、`eventType`、`source`、`from`、`to`、`page`、`pageSize`。前端只暴露“类型搜索 + 级别 + 时间范围”三个筛选。

## 数据与行为约定

- “系统日志”是简单执行日志：每次执行操作（应用操作、任务）与 Agent 连接/断开等关键运行状态记录一条可读日志，**不承载 payload、日志/任务/目标引用，不展示关联对象**。
- 操作记录（应用目标/阶段/步骤日志/失败原因）由应用模块承载（`internal/modules/applications/records.go`），不再依赖系统事件。
- 日志写入走**专门日志接口** `runtimeevents.EventWriter`：
  - 各模块通过非阻塞 `Log(ctx, WriteEventInput)` 入内存缓冲；
  - 后台 `BufferedWriter` 每 5 秒批量取出，**一个事务批量落库**（`INSERT OR IGNORE`）；
  - 缓冲区满时丢弃该条日志，不阻塞业务；服务停止时 flush 剩余。
- 事件 `category` 只使用 `application`、`task`、`system`（`alert`/`log`/`runtime` 保留兼容，不再写入）。
- 事件类型：
  - 应用操作事件已不再写入（旧 lifecycle 层写 `application.operation.created` / `completed` / `failed` 的入口已删除；协调记录改由 AppDB jobs 聚合）；
  - 任务：`task.created` / `started` / `completed` / `failed` / `retried` / `cancelled`（不再写 `log.attached`）；
  - 删除服务器时 `CancelByServer` 也会逐任务写 `task.cancelled` 事件（复用 `DedupeKey`，重复取消不会重复落库）。
  - Agent 状态：`agent.connected` / `agent.disconnected`（仅状态转换时写入，避免刷屏）。
- 失败/错误原因直接并入日志“内容”字段（summary），列表行内即可读，无详情弹窗。
- 事件摘要（summary）以后端稳定英文写入存储，系统事件页用 `translateEventSummary` 按当前语言渲染翻译；不要把摘要写入逻辑与展示语言耦合。
- 页面列表只展示：时间 / 级别 / 类型 / 内容 / 来源；无“查看”按钮与详情接口。
- 保留策略：`runtimeEventRetentionDays` 控制系统日志保留天数；`runtimeEventDetailRetentionDays` 曾用于应用操作阶段清理，原 `applications.StageCleanupWorker` 已删除，当前不再驱动任何清理逻辑，仅保留为设置项。
- `runtime_event_details` 表不再读写（表保留，避免破坏性迁移）。

## 后端实现入口

- 日志模块位于 `internal/modules/runtimeevents/`：`Service`（写入/查询/清理）、`BufferedWriter`（5 秒批量落库）、`CleanupWorker`。
- 写入点：
  - `internal/modules/applications`：不再写应用操作事件（原 `writeApplicationOperationEvent` 已随旧 lifecycle 层删除），协调记录由 `records.go` 直接聚合 AppDB jobs；
  - `internal/modules/tasks`：`writeTaskEvent` 写任务生命周期事件；
  - `internal/bootstrap/panel/agent_report_collector.go`：`logStreamStatus` 写 Agent 连接/断开。
- 装配在 `internal/bootstrap/panel/app.go`：创建 `BufferedWriter` 并注入应用/任务/Agent 收集器，启动/停止与清理 worker 一致。
- 清理：`Service.Cleanup(ctx, retentionDays)` 按 `occurred_at` 删除过期日志。

## 验证

- 后端写入、批量落库、清理或写入点改动后运行 `task test:backend`。
- 前端页面、API、Mock、类型或文案改动后，按范围运行 `task build:web` 或 `task test:web`。

## 文档更新触发

新增事件类型、列表筛选字段、批量间隔、保留策略或导航入口变化时，必须更新本文档。
旧 `runtimeevents` 包的简化数据结构仅供未完全移除的内部生产者适配和旧模块测试使用；生产装配不再使用其查询路由、BufferedWriter 或 CleanupWorker。新增代码不得接入这些旧接口，不得写入 runtime_events/runtime_event_details 作为另一份审计来源。
