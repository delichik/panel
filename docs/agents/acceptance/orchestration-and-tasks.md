# 编排、任务与运行事件验收合同

## 1. 范围与判定

本文约束应用 desired/observed 控制面、Planner/Controller/Job/lease/retry/drift、通用任务/步骤/日志/手动运行/周期/恢复/清理、系统日志（runtime events），以及 Run 与诊断 Event 的 Phase A 边界。它是变更验收合同，不是实现教程。

每条稳定编号由**前置、动作、结果、失败、不变量、验证**组成。结果或不变量不满足即为回归。禁止因重排复用编号；失效条目应标注废弃并保留编号。

Run 与 Event 不得合并，desired/observed 也不得并入其中。Run 是可领取的工作，存在 AppDB `event_runs` + `event_run_steps`。部署 Run 是 `type='application_deploy'` 的行；通用任务是其余类型。Event 是诊断索引：LogDB `events` 进程行（state 在行上，含 module/level，默认不随系统备份打包）加 JSONL 正文（仅 level+eventId）。desired/observed 是 `application_instances` + `application_revisions`：Run 只记录为收敛它们而领取的工作，不得推断、回滚或覆盖期望态与观测态。LogDB `runtime_events` 仍是可丢弃的简明系统日志，与 Run、Event、desired/observed 都隔离。任何一类不得推断、回滚或覆盖另一类。

Run HTTP 面是 `/api/v1/executions*`；诊断读面是 `/api/v1/events*` 与 `/api/v1/logs`（`UI-EVT-004` 不变）。`application_deploy` 为 Hidden，不出现在公开执行列表。存储与 claim/Execute 路径均已统一（`GAP-030` 已关）。条款见下文 `ENG-RUN-001..005` 与 `ENG-RET-001`。

## 1.1 RunEngine

本段约束 Run 与诊断 Event 的边界。它不替换现有 `ORCH-*` / `TASK-*` 条目；那些编号继续约束可观察结果。叙事冲突时以本段的隔离、写者、恢复类、尝试次数和保留类为准，并只在对应旧条目上加指向，不改号。

### ENG-RUN-001 单一 RunEngine（存储与 claim/Execute 已统一）

- **前置**：可领取工作同时存在于部署协调与通用任务。
- **动作**：部署 Run 收进 `event_runs`；生产路径经同一 Manager.Execute 分派。诊断 Event 不参与。
- **结果**：部署 Run 与通用 Run 共用 AppDB `event_runs`（步骤在 `event_run_steps`；部署步骤事实仍在 `last_steps_json`）。部署行 `type='application_deploy'`，定义带 `Execute` 与 `RecoveryRemoteFence`。Go 领域类型仍是 `orchestrator.Job`，状态词在扫描/写入边界映射：`queued`↔`pending`，`completed`↔`succeeded`。存量 `jobs` 由迁移 `merge_jobs_into_event_runs` 拷入；ORM 不再注册该表。**due/wake 由统一 `tasks.Worker` 拥有**（部署活跃约 250ms + Wake；空队列空闲扫描约 2s 以降低空载 CPU；通用约 30s；通用 due 跳过 remote-fence 类型以免双派发）。生产分派：`Manager.Run` → `application_deploy` Execute → `Controller.RunJob` → `Store.Claim`/lease renew/RuntimeReconcile。Controller 进程池只做 per-app:server 串行与队列深度；**不再有绕过 Manager 的第二套 claim**。两侧都必须满足 `ENG-RUN-002..005` 与 `ENG-RET-001`。
- **失败**：不得把诊断表 `events` 并入 Run；不得让日志 upsert 覆盖 lease、status 或 fence `execution_id`；不得把部署 `attempts` 写成 `retry_count`；不确定时不得清空 `lease_token`；不得新增第三套 due 扫描环；绑定统一 Worker 后不得再跑并行的 Controller `scanLoop`；Manager 不得对仍 `running`（含 uncertainty）的 remote-fence 行做 Complete/Fail；`FinishExecution` 不得因 `event_runs.status='running'` 而滞留 remote-fence 的进程内 `runningExecutions` 锁导致后续 `deployLoop`/`resolveUncertain` 被 `HasRunningExecution` 永久跳过。
- **不变量**：Run 的 HTTP 面仍只有 `/api/v1/executions*`，且 `application_deploy` 经 Hidden 不出现在公开列表。未绑定 `JobRunner` 的测试/harness 仍可直接 `RunJob`。`attempts` 与 `retry_count` 保持两种计数（`ENG-RUN-005`）。remote-fence 的进程内 claim 只登记单次 `Manager.Run`/`Execute` 期间的 running execution，不抢写 status/lease，并在该次调用返回时无条件释放（即使 DB 行保持 `running` / monitor 态）。
- **验证**：迁移后 schema 见到 `event_runs`/`event_run_steps`；Panel 在 orphan 循环之前注册 `application_deploy`（`RecoveryRemoteFence`）；`RegisterTasks`/`BindRunEngineWorker` 挂上 Execute 与 JobRunner；`TestFinishExecutionClearsRemoteFenceRunningTask`、`TestWorkerRunDeployJobReleasesRemoteFenceLockWhenLeftRunning`、`TestBindRunEngineWorkerResolvesUncertainDeployAfterDispatchWait` 及 orchestrator/applications/tasks 相关测试通过。

### ENG-RUN-002 Run 不是 Event

- **前置**：同一次执行既留下可领取 Run，也留下诊断索引与 JSONL。
- **动作**：写入，或经 API/页面读取任一侧。
- **结果**：Run 只表示可 claim 的工作（`event_runs`，部署行为 `type='application_deploy'`）。Event 只是诊断索引：LogDB `events` 加 JSONL。`/api/v1/executions*` 服务 Run，其中包括按 execution 读取 JSONL 行（`TASK-LOG-001`）。`/api/v1/events*` 与 `/api/v1/logs` 只服务诊断。页面 `/events` 与 `/logs` 保持 `UI-EVT-004` 与 `UI-LOG-001`，不展示 executor 步骤树。
- **失败**：不得把 `events` 行当作队列领取；不得用 Event 的 state 推进、回滚或完成 Run；不得用 Run 的 status 改写诊断索引，使之变成另一套控制面。
- **不变量**：desired/observed（Instance + revision）独立于 Run 与 Event。Run 日志 API 可以指向 JSONL，这不构成两类事实合并。
- **验证**：执行 API 与 events/logs API 的读者分离；`UI-EVT-004` 仍拒绝在进程事件页展示步骤树。

### ENG-RUN-003 日志写者隔离

- **前置**：Run 已有 lease（owner/token/expiry）、执行状态，以及 fence `execution_id`（部署行在 `event_runs.execution_id`）。同时日志路径在 upsert 诊断行。
- **动作**：logging upsert：追加 JSONL，和/或对 LogDB `events` 做冲突更新。
- **结果**：该写者只改诊断字段（级别、摘要、诊断 state、日志文件指针、诊断行上的关联 id 与时间）。它不得 UPDATE `event_runs` 的 lease、执行 status、attempts/retry_count，也不得改写 Run 上的 fence `execution_id`。
- **失败**：日志携带的 `execution_id` 即使非空，也不得替换 Run 上已绑定的 fence；不得用诊断 upsert 把 running 改成终态或清空 `lease_token`。诊断行 `events.execution_id` 可以按关联规则更新，该列不是 Run fence。
- **不变量**：lease、执行状态与 fence 只由 claim、heartbeat、succeed/fail/requeue、uncertainty/hold 与显式取消等执行写者修改，并且必须带原 fence 谓词（部署侧见 `ORCH-LEASE-*`）。日志写失败不得改变 Run 结果（与 `TASK-LOG-002` 一致）。
- **验证**：诊断 upsert 并发之后，`lease_token`、Run 状态与部署行 `event_runs.execution_id` 保持不变。

### ENG-RUN-004 Definition 恢复策略与 hold

- **前置**：Definition 属于 remote-fence 或 local-timeout；本地执行丢失或部署租约过期。
- **动作**：按 Definition 的恢复类处理，不把两套超时合成一种。
- **结果**：
  - **remote-fence**（部署 Run / `event_runs.type='application_deploy'`）：丢失本地 worker 或租约过期不得直接再 claim。进入 hold：不领取，保持 `running` 与原 fence，**不得因 hold 清空 `lease_token`**，也不得把 `stage` 写成 `uncertain`。之后仍按 `ORCH-LEASE-003..005` 向认证 Agent 取同一 execution 的证据。只有经认证的 `missing` 才按 `ORCH-LEASE-004` 释放旧 fence。此 hold 不是 Agent 重启就绪流里的 `holdon`（`AGT-DEP-004`）。启动 orphan 循环之前必须已经注册该类型。
  - **local-timeout**（其余 `event_runs`）：允许本地超时。进程内 execution registry 没有该 run 时按 `TASK-WORK-003` 进入 uncertain，证据窗口耗尽后终态失败并释放并发键。不得把这套本地超时套到仍应等待远端证据的部署 Run。
- **失败**：不得用清空 `lease_token` 表示 hold 或 uncertain；不得让通用任务的 local-timeout 重新领取一个 remote-fence Job。
- **不变量**：`reconcile_stopped` 仍是应用级熔断（`application_reconcile_states`，`ORCH-DRIFT-002`）。它不是 Run 状态，不得实现成 hold，也不得靠清空 `lease_token` 达成。
- **验证**：部署租约过期用例仍保留 token；通用 orphan 用例仍走本地超时；应用熔断用例不改 Job lease。

### ENG-RUN-005 按种类计算尝试次数

- **前置**：部署 Job 与通用任务各自重试。
- **动作**：计数并在达到该种类上限后终止。统一存储之后才允许换算，不允许提前覆盖数字。
- **结果**：部署 claim 的 `attempts` 含首次执行，上限默认 10（`ORCH-RETRY-002`）。通用任务的 `max_retries` 是首次执行之后的重试次数；AllowRetry 且有 Execute、又未声明上限时默认 3（`TASK-REG-002`、`TASK-RUN-005`）。同一张 `event_runs` 上两列仍然分开：部署行递增 `attempts` 且 `retry_count` 保持 0；通用行递增 `retry_count`，不把部署上限换算进 `max_retries`。`max_attempts = max_retries + 1` 只描述通用任务（默认 3 次重试等于 4 次总尝试），不覆盖部署的 10 次总 claim。
- **失败**：不得把部署的 10 次总尝试写成 `retry_count` 或 `max_retries=10`，也不得把任务默认 3 次重试当成 3 次总 claim。达上限后的终止码与终态仍按各类既有条目。
- **不变量**：手动 retry 另起新 Run（`TASK-MAN-002`），不增加旧行的自动 attempts/retry。
- **验证**：Job max-attempts 测试与任务 retry-state 测试仍按各自语义通过；换算只在统一存储之后生效。

### ENG-RET-001 分类保留与有界 GC

- **前置**：诊断 Event、终态通用 Run、部署 Run 与应用修订同时存在；Panel 启动 `tasks.CleanupWorker`（每小时执行一次，支持 Debug 清库前暂停与恢复）。
- **动作**：按各自类别执行独立的有界分批 GC（默认每批 1000 行），禁止用一条 TTL 或一条 DELETE 同时覆盖：
- **结果**：
  1. **诊断事件**：LogDB `events` + JSONL。不是可领取 Run。`events.Store.PruneRetained` 仅删除非 `running` 且超过 30 天或超出最新 50000 行的历史进程行；清理本类不得删除 `event_runs` 或 desired/observed。旧版 AppDB 中的 `events` 表由迁移末尾裁剪直接丢弃，不搬迁历史日志。
  2. **终态通用 Run**：仅终态且 `type<>'application_deploy'` 的 `event_runs`/`event_run_steps`。由 `CleanupRetained` 按 1000 行分批删除 `finishedAt` 超过 24 小时的行（`TASK-CLEAN-001`）。活跃或未到期 Run 不属于本类。
  3. **部署 Run**：`event_runs` 中 `type='application_deploy'` 的行及其租约与 `last_steps_json`。不套用通用 Run 的 24 小时删除；由 `CleanupDeployHistory` 独立治理：对终态部署行将不再使用的 `desired_spec_json` 压缩为 `'{}'`；按 1000 行分批清理已删除应用的孤儿终态行，以及每个存活 `(application_id, server_id)` 超出最新 20 条或超过 7 天的终态历史行，同时**永远保留**所有非终态行、被 `application_instances.last_reconcile_job_id` 引用的行，以及每个存活 `(application_id, server_id)` 的最新 1 条终态部署行（供实例诊断与镜像守卫读取）。
  4. **应用修订（`application_revisions`）**：新写入不再把 `rendered_runtime_spec` 重复复制到未使用的 `job_json`（固定写 `'{}'`）；`CleanupApplicationRevisions` 按 1000 行分批将存量 `job_json` 压缩为 `'{}'`，并清理已删除应用的孤儿修订与存活应用超出最新 5 条的未引用旧修订，同时**永远保留**匹配 `applications.(id, generation)`、被 `application_instances.desired_revision_id` 或活跃 `event_runs.desired_revision_id` 引用的修订。
- **失败**：不得为了统一保留，把诊断索引、终态通用 Run 和部署 Run 合成一次过期扫描；不得删除任何活跃 Run、被实例或活跃部署引用的 revision，或存活实例的最新一条终态部署诊断。LogDB `runtime_events` 仍单独遵守 `EVENT-CLEAN-001`，不并入本条。
- **不变量**：删掉一类的过期行不得变成另一类的状态转换。不新增共享保留设置项。
- **验证**：`TestCleanupRetainedDeletesOldGenericButKeepsDeploy`、`TestCleanupDeployHistoryCompactsAndPrunesSafely`、`TestCleanupApplicationRevisionsCompactsAndPreservesReferences`、`TestCleanupWorkerRunsAllGCStagesAndTracksRunningState`、`TestPruneRetainedBoundsAgeAndRowCountWhileKeepingRunning`。

## 2. Desired / Observed 控制面

### ORCH-STATE-001 Instance 冲突域和字段所有权

- **前置**：同一 application/server 已有或没有 Instance。
- **动作**：Planner 接收 apply/stop/purge 计划。
- **结果**：按 `application_id + server_id` upsert 唯一 Instance；desired_state/generation/spec_hash/revision/spec_json 由 Planner 写，observed_* 由 ObservationWriter 写。
- **失败**：业务 handler/service 不得直接把 Agent 结果写入 observed；report 不得反向覆盖 desired。
- **不变量**：旧 `status/runtime_spec_json/last_deployed_generation` 仅兼容投影，不能成为新逻辑事实源。
- **验证**：Store schema/ownership review、observation writer tests。

### ORCH-STATE-002 Desired action 映射

- **前置**：计划输入提供 action 或 desired_state。
- **动作**：Planner 规范化输入。
- **结果**：apply↔running、stop↔stopped、purge↔purged；缺省 action 从 desired 推导，缺省 desired 从 action 推导。
- **失败**：非 apply/stop/purge action 或缺 application/server 返回 validation error，数据库无变化。
- **不变量**：purge 的 removeData 语义由删除意图明确携带，不能由 stop 猜测。
- **验证**：planner validation/mapping tests。

### ORCH-STATE-003 Observed 状态语义

- **前置**：Agent report 或 reconcile 返回 running/stopped/missing/failed/unknown。
- **动作**：ObservationWriter 写回。
- **结果**：保存容器身份、observed generation/hash/image/time/sequence/source、last reconcile job 和结构化错误；missing 保持独立状态。
- **失败**：空状态正规化 unknown；不得把 missing 映射 stopped 或把 unknown 当成功。
- **不变量**：只有 reconcile source 且 desired spec 非空时更新兼容 runtime_spec_json；成功状态清空兼容 last_error。
- **验证**：observation/state projection tests。

### ORCH-STATE-004 source/sequence CAS

- **前置**：已有 observed_source/sequence/time，收到乱序 report 或 reconcile 回写。
- **动作**：写 Observation。
- **结果**：有 sequence 的报告仅在 sequence 严格递增时接受；无 sequence report 仅在时间不旧且当前 source 非 reconcile 时接受；reconcile source 可按 fencing 条件更新。
- **失败**：陈旧 observation 返回 `Accepted=false` 且实例不变；无 durable Job 的 report/cache CAS miss 属预期竞争，不得逐实例追加用户 warning。
- **不变量**：只要携带 jobId 就必须验证该 Job 仍 running 且非空 leaseToken 匹配，空 token 不得绕过 fencing；durable Job 拒绝记录明确 reason、应用/服务器资源及 incoming/current 诊断，但不得记录 lease token。
- **验证**：sequence、routine stale no-warning、lease/instance rejection diagnostics tests。

## 3. 不可变修订与 Planner

### ORCH-REV-001 修订不可变与唯一

- **前置**：应用 generation>0，提供 runtime spec、managed-file manifest、镜像信息和 SpecYAML。
- **动作**：EnsureRevision。
- **结果**：按 application+generation 唯一保存不可变快照；空 runtime/manifest 正规化 `{}`/`[]`；重复调用返回既有 revision。
- **失败**：缺 application 或 generation≤0 拒绝；新 worker 不能从旧 LogDB revision 取执行输入。
- **不变量**：新 revision 只写 AppDB；旧 LogDB 行仅迁移/兼容诊断。
- **验证**：revision uniqueness/migration tests。

### ORCH-REV-002 修订与批量计划原子性

- **前置**：一次新 generation 需要 N 个目标。
- **动作**：EnsureRevisionAndPlanBatch。
- **结果**：revision、全部 Instance desired 和全部 Job create/merge 在单一短 AppDB 事务提交；任一失败全部回滚。
- **失败**：不得向 Controller 暴露部分目标集或无 revision 的 apply Job。
- **不变量**：wake 只能在事务成功后发送。
- **验证**：atomic batch failure injection test。

### ORCH-PLAN-001 Job 创建与 active 唯一性

- **前置**：同一 app/server 无 active Job。
- **动作**：Plan。
- **结果**：创建 pending Job，保存 action、desired snapshot、priority、intent/trigger/reason/idempotency 和空 lease/error/steps。
- **失败**：partial unique index `uq_event_runs_active_app_server` 必须阻止同一应用/服务器上 queued/running/failed_retryable 的 `application_deploy` 行并存。
- **不变量**：Job 是该冲突域唯一 durable 工作；tasks 并发键不是替代品。
- **验证**：store constraint/concurrent plan tests。

### ORCH-PLAN-002 幂等键重放

- **前置**：同 application 已存在非空 idempotencyKey 的 Job。
- **动作**：以相同 key 再 Plan。
- **结果**：返回同 Job、`Merged=true`，不创建新行、不重复 runtime 工作。
- **失败**：key 不得跨 application 错误复用。
- **不变量**：幂等重放优先于创建新 intent/instance。
- **验证**：planner replay test。

### ORCH-PLAN-003 pending/retryable Job 合并

- **前置**：冲突域已有 pending 或 failed_retryable Job，desired 发生变化。
- **动作**：Plan 新意图。
- **结果**：desired 或显式操作发生变化时复用同 Job 并用最新 desired/action/revision/spec/removeData/priority/intent/trigger/reason 更新，清 nextRun/error/finished；所有显式标记为 automatic 的协调对完全相同工作的重复规划只返回既有 Job，不得根据 trigger 文本猜测语义，不改 attempts、nextRun、错误或 intent，也不追加重复活动事件。
- **失败**：不得增加第二条 active Job或保留旧 backoff 阻挡新 desired。
- **不变量**：Instance desired 与合并 Job 的 desired snapshot 在同事务一致。
- **验证**：planner merge/update desired、automatic equivalent plan preserves backoff/no duplicate intent tests。

### ORCH-PLAN-004 running Job 合并与 force nonce

- **前置**：冲突域 Job 正 running，新的 force 操作、配置变更或自动巡检到达。
- **动作**：Plan。
- **结果**：不替换 in-flight snapshot、不创建新 Job；仅当新期望变化或 forceNonce 更大时更新该行 intent/nonce，worker 回写后通过 desired-change 检测 requeue 最新 desired。当 `application_instances` 已持久化相同期望态时，后续无更大 `forceNonce` 的 `automatic` 巡检必须静默复用运行中 Job，不得重复创建新 intent 或写入重复 `intent.superseded` 事件；对 `error_class='uncertainty'` 的运行中 Job 采纳新 `intent_id` 或 `force_nonce` 时不得刷新其 `updated_at`。
- **失败**：旧 RPC 成功不得吞掉重启/新配置意图；不得因运行中 Job 与 `application_instances` 存在代差而在每次自动巡检中反复触发 `intent.superseded` 事件风暴或无限后延 `ORCH-LEASE-004`/`ORCH-LEASE-005` 计时窗口。
- **不变量**：旧 lease/token 继续 fence 当前执行；运行中非 force desired 由 Instance 最新值触发 requeue；uncertainty 态的 `updated_at` 仅代表进入监控或推进远端步骤证据的时间，不受重复 Plan 影响。
- **验证**：stop-during-apply、force nonce integration tests、`TestAutomaticScanDoesNotResupersedeRunningJobWhenInstanceDesiredMatches`。

### ORCH-PLAN-006 规划失败记录与应用间隔离

- **前置**：应用进入 Planner 后，在生成可执行 Job 前失败。
- **动作**：手动同步或 Agent report 触发自动巡检。
- **结果**：按 `APP-PLAN-001` 原子持久化应用诊断和 `operation.failed` 活动事件，标明 `stage=planning`、应用资源和配置版本；operationId 独立可查询，不创建假 execution 或假 Job。恢复追加 `deployment.planning_recovered`，不改写历史失败终态。
- **失败**：自动巡检记录该应用失败后继续处理其它应用，单一错误不能阻断整轮收敛；同配置同原因自动重试不重复追加失败事件。
- **不变量**：规划诊断不写 observed 或远端执行结果；并发规划结果按应用串行且写入受配置 version 条件保护。执行结果不确定的展示遵守 `APP-RUN-004`，不解除 fencing。
- **验证**：应用规划结果测试、`TestApplicationPlanningFailureDoesNotStopOtherApplications`。

### ORCH-PLAN-005 满足态与 force

- **前置**：目标 observed 已匹配 desired，或部分节点 drift。
- **动作**：应用服务构造完整计划。
- **结果**：普通计划跳过满足节点；明确 report drift 的节点必须规划；force 可绕过满足态和应用级 backoff。
- **失败**：不得因一个节点失败而重部署其它健康节点；不得用滞后 running cache 过滤掉已确认 drift 节点。
- **不变量**：force 永远不能绕过 active Job 唯一性或 lease fencing。
- **验证**：healthy no extra apply、drift bypass/satisfied skip tests。

## 4. Controller、租约与重试

### ORCH-CTRL-001 启动与 due scan

- **前置**：Store 可用，存在 pending、到期 retryable 或过期 running leases。
- **动作**：Controller Start/Wake/定时 scan。
- **结果**：启动先 RecoverExpiredLeases；扫描按 priority DESC、created/id ASC 取到期工作；wake 仅降低延迟，丢失后 scan 仍收敛。空队列时扫描可退避到约 2s；一旦有 due/uncertain 或 Wake，立即回到活跃 scan（默认 250ms）。
- **失败**：Store 不可用或 schema 无效则启动失败，不得运行半配置 worker；扫描、Job 查询和处理错误必须输出按 stage/job 限频的结构化进程诊断，不得每 250ms 刷屏或静默吞掉。
- **不变量**：Start 幂等；默认 worker=8、活跃 scan=250ms、空闲 scan≈2s、lease=3m、队列至少 worker×2（除非显式合法配置）。Wake 不得被空闲退避吞掉。
- **验证**：controller start/recovery/order tests；idleDeployScanInterval / empty-queue backoff。

### ORCH-CTRL-002 进程内冲突域队列

- **前置**：多个 due Jobs，可能同 app/server。
- **动作**：enqueue/processAsync。
- **结果**：同 app/server key 同时最多一个进入本进程队列，不同 key 可并发。
- **失败**：队列满可丢 latency wake，但 Job 保持 durable 并由后续 scan 捡起，同时输出限频结构化诊断。
- **不变量**：跨进程互斥依靠 DB claim/index，而非进程 map。
- **验证**：concurrent claim and queue saturation recovery tests。

### ORCH-LEASE-001 条件 claim

- **前置**：Job pending 或到期 failed_retryable。
- **动作**：Store.Claim。
- **结果**：单条条件 UPDATE 转 running，生成唯一 leaseToken/executionId、attempts+1、设置 owner/expiry 和首次 startedAt；竞争者 affected=0。请求准入时已持久化的 Job 属在途工作，claim 不重复执行“新请求”日志容量门禁。
- **失败**：未来 nextRunAt、终态或已 running 不可 claim。
- **不变量**：一个 Job 每次执行有新 executionId/token。
- **验证**：concurrent claim test。

### ORCH-LEASE-002 heartbeat 与 RPC 时间边界

- **前置**：Job 已 claim 并执行长 RuntimeReconcile。
- **动作**：每 leaseTTL/3 heartbeat Renew。
- **结果**：仅匹配 running+owner+token 才延长期限；合法长任务不被恢复器抢走。
- **失败**：renew 失败/ownership lost 后旧 worker 的 observation/succeed/fail 均被 fencing 拒绝。
- **不变量**：业务 RPC deadline 必须小于 lease TTL；pull image 例外仍须 heartbeat 覆盖其 15 分钟操作。
- **验证**：lease heartbeat/lost ownership tests。

### ORCH-CTRL-003 RuntimeReconcile 请求快照

- **前置**：claimed apply/stop/purge Job。
- **动作**：Controller 组装 RPC。
- **结果**：携带 job/execution/app/instance/server/action、desired generation/hash/revision、immutable runtime spec、removeData 和 previous container name。
- **失败**：apply 缺 revision 为 terminal `invalid_revision`；revision 读取失败为 retryable `revision_unavailable`；runtime 不可用为 retryable `runtime_unavailable`。
- **不变量**：优先使用 Job per-server desiredSpec，空时才回退 immutable revision runtime spec。
- **验证**：controller error classification/request capture tests。

### ORCH-CTRL-004 成功写回顺序

- **前置**：Agent 返回无错误 reconcile response。
- **动作**：Controller 收敛。
- **结果**：先以 token 写 Observation；再比较 Instance 最新 desired；未变才条件 Succeed，清 lease/error、保存 steps/stage/finishedAt 并调用 OnSucceeded。
- **失败**：observation rejected 或 succeed affected=0 返回 ownership lost；不得调用成功 hook。
- **不变量**：Job 成功绝不先于 observed 写回。
- **验证**：stale token、happy convergence tests。

### ORCH-CTRL-005 执行中 desired 变化

- **前置**：RPC 期间 Instance desired/revision/spec/force nonce 改变。
- **动作**：旧 RPC 返回成功。
- **结果**：旧 observation 仍仅在旧 lease 合法时记录，Job 随即 Requeue 为 pending，刷新到当前 Instance desired，stage=`superseded`、errorClass=`superseded`、清 lease/nextRun；Planner 在 running 期间已把更新的 intent/force 写到同 Job 行，Requeue 不得再查 `activity_events` 回填 intent。
- **失败**：旧结果不得把 Job 标 succeeded 或覆盖最新 desired。
- **不变量**：purge finalizer 已删 Instance 时可将旧 purge 直接幂等 succeed；apply/stop 缺 Instance 仍视为 desired changed；intent 归属以部署行 `event_runs.intent_id` 为准（ORCH-REC-001），不依赖已退役的 activity_events 控制事实。
- **验证**：desired-change、running intent adoption 与 purge finalizer tests。

### ORCH-CTRL-006 容器状态转换幂等

- **前置**：apply/stop/purge 在重试、不确定恢复或并发观测后再次请求容器状态转换。
- **动作**：Agent 请求 Docker start/stop/remove 以收敛期望态。
- **结果**：Docker 确认容器已处于请求状态时按成功处理，继续后续观测与 Job 收敛。
- **失败**：不得将 Docker `304 Not Modified`/already stopped 归类为可重试部署失败；其他 Docker 错误仍须保留结构化诊断。
- **不变量**：幂等成功不得跳过最终状态观测或 lease fencing。
- **验证**：Docker start/stop already-requested-state tests，reconcile retry convergence tests。

### ORCH-CTRL-007 启动稳定性验证

- **前置**：apply 新建、替换或重新启动容器，或命中刚启动的同规格运行容器。
- **动作**：Agent 进入既有 `verify_running` 步骤，每 500ms 采样，观察同一容器进程连续运行至少 10 秒；最后一次成功观测必须发生在窗口结束后。
- **结果**：观察期内 Job 保持运行中，只有验证通过才返回无错误结果；不因单次 running 提前成功。已有相同容器的有效 StartedAt 证明已运行至少 10 秒时可直接通过；缺失、无效或未来时间戳不能免除观察。
- **失败**：窗口内退出（含 exitCode=0）、消失、容器 ID 改变、StartedAt 改变、查询失败或取消/超时均不得成功；保留 `container_not_running/container_start_failed`、失败步骤及可用的退出码、起止时间和脱敏 Docker 错误，进入既有有界重试。取消必须及时结束等待，不运行成功后的清理步骤。
- **不变量**：仅成功观测的时点可写入 observed；观察过程不逐次追加活动事件，仍只有一组 verify_running 步骤开始/结束。单次失败不得被拆成成功 Job 再由漂移生成无限新 Job。10 秒窗口只验证启动存活，不等价于业务健康检查或永久可用保证。Panel 侧无 `AgentRuntimeReconcileClient` 时不得走任何 primitive 路径（含 apply/stop/purge）宣称成功或变更 Docker，必须统一返回 `agent_capability_missing` 可重试失败。
- **验证**：`TestReconcileRequiresStableStartup` 覆盖新建/重启/近期运行容器、短时退出、正常退出、窗口末端退出、进程重启/替换、查询失败、消失、取消与稳定运行；`TestAutomaticScanPreservesForcedJob` 验证失败后的退避不被自动巡检清除；`TestRuntimeReconcileRejectsPrimitiveApplyWithoutReconcileClient` 覆盖无 reconcile client 时的统一拒绝。

### ORCH-CTRL-008 失败运行日志快照与降级

- **前置**：`verify_running` 发现容器未稳定运行，或 `start_container`/`create_container` 失败；当容器已创建时 Docker 可能提供 StartedAt/FinishedAt 与本次执行一致的不可变容器 ID。
- **动作**：失败时先按不可变容器 ID 再 inspect 一次（仅当上次观测尚非终态/缺时间戳），再最多读取一次 stdout/stderr，固定 tail=50、`since=StartedAt-2s`、`until=FinishedAt+2s`（吸收亚秒退出的时钟偏差）、follow=false；`since`/`until` 必须用 Docker Engine 接受的 Unix `seconds[.nanoseconds]`（不得传 RFC3339，否则 dockerd 返回 400）；按不可变容器 ID 抓取（允许 create/inspect 全长与截断 ID 前缀相等），不按可复用名称抓取。
- **结果**：日志快照放入已有 errorDetail，失败摘要不复制正文；保留多行，页面折叠展示。读取最多 2 秒、32 KiB 传输、8 KiB 解码和 3072 字符日志；状态诊断仍最多 4096 字符，截断明确标记。只要进入启动失败路径（`container_not_running`、`start_container_failed`、`create_container_failed`），errorDetail 必须出现 `containerLogs:` 段（正文或 empty/unavailable 原因），**不得**静默省略只留下 exitCode；`create_container_failed` 固定为 `unavailable (container never created)`。
- **失败**：身份变化或时间范围缺失不读取历史，但必须写明 unavailable 原因（缺 ID、ID 不匹配、时间戳缺失、仍在 running/pending 且无退出证据、Docker 状态码等）；空日志/不支持/HTTP 失败/损坏帧/超时以 empty/unavailable 降级，不覆盖原退出错误、不改变 retryable、不重试读取；无退出证据的取消或替换不附另一运行日志。非 framed 日志须剔除 NUL/控制字符，保证 errorDetail 为可读文本。
- **不变量**：附加前脱敏环境值、管理文件**全文**与其中的 PEM/凭据形态行、凭据赋值、Bearer 与完整/被截断 PEM 私钥；**不得**把 nginx/应用进程错误行里引用的普通配置短行整段擦除到失去排错价值。传输截断时丢弃末尾不完整行。读取不创建 Job/task/output 事件，不改变既有 attempts/退避/熔断。
- **验证**：`TestStartupFailureLogsScopeRedactionAndLimits`、`TestStartupFailureLogsTimeoutDoesNotRetry`、`TestStartupFailureLogsPreservesNginxEmergDespiteManagedConfig`、`TestStartupFailureLogsAcceptsTruncatedContainerID`、`TestReconcileReportsBoundedExitedContainerDiagnostic`、`TestReconcileStartFailureAttachesContainerLogs`、`TestResolveStartupFailureStatusReinspectsNonTerminal` 及短时退出/强制 Job 自动复用测试。

### ORCH-CTRL-009 人工核实后的成功/失败钩子

- **前置**：Job 处于 `running + uncertainty`，且走破局路径：认证用户经 Agent 确认同一 execution 的 succeeded/failed 声明（HTTP `POST /api/v1/executions/{id}/resolve` 或恢复轮询读到 `verificationSource=manual`）。产品主路径是自动核实与 `ORCH-LEASE-005` 超时失败，人工声明不是必需步骤。
- **动作**：写入人工核实终态（不经 `acceptResponse` 自动观测写回）。
- **结果**：Job 进入 succeeded/failed 并保留人工证据后，必须调用与自动收敛相同的 `OnSucceeded`/`OnFailed` 钩子；purge 成功须删除 `desired_state=purged` 的 Instance 并在无残留实例时物理删除已 `deletion_requested` 的应用。自动终态失败同样必须调用 `OnFailed`。
- **失败**：Agent 未确认同一声明时保持 uncertainty（仍受 `ORCH-LEASE-005` 窗口约束）；不得用人工声明伪造 `observed_state`。
- **不变量**：人工路径故意跳过 observation CAS，但不得跳过 purge finalizer 或失败计数钩子；重复提交相同声明必须幂等，不得重复累加失败计数。前端不得把人工 resolve 做成主操作。
- **验证**：manual resolution preserves unknown observation、manual purge success finalizer、idempotent re-declaration tests。

### ORCH-RETRY-001 错误结构和分类

- **前置**：RuntimeReconcile 返回结构化错误或普通 error。
- **动作**：Controller fail。
- **结果**：保存 error_code/class/message/detail、last steps/stage；Reconciler 同时返回结构化失败和实现 error 时以结构化结果进入正常重试；只有未返回可信终态的传输中断才进入 monitor mode（`error_class=uncertainty` / `error_code=execution_monitoring`），并继续投影 Agent 步骤，不得把传输超时写成用户部署失败。Agent 侧尚未修改容器前的确定性前置失败（`image_pull_failed`/`image_preflight_failed`/`inspect_failed`/`docker_unavailable`）即使底层携带网络或超时错误，仍必须提交为确定性 `finished` 失败结果，不得标记为 `unknown`。
- **失败**：不得把原始 Docker/Agent 诊断压成仅一条翻译文案或 secret/full env/file content；不得将拉镜像/预检网络超时写入 Agent `state='unknown'` 导致 30 分钟不确定卡死和实例 `ErrInFlight` 锁死。
- **不变量**：任务表不得反写 Job 错误或状态；有步骤轨迹的 apply 须满足 `ORCH-CTRL-007` 才可 Succeed。
- **验证**：error propagation/trace redaction tests、monitor progress projection tests、`TestPreMutationNetworkOrTimeoutFailureFinishesWithoutLockingInstance`。

### ORCH-RETRY-002 backoff 与终止

- **前置**：Job 第 N 次失败，response retryable。
- **动作**：Fail。
- **结果**：进入 failed_retryable，nextRunAt 以 30s 为指数退避基数、上限 1h，并施加 ±20% jitter（结果仍不超过 1h）或尊重不超过 1h 的 RetryAfter；达到 MaxAttempts（默认总尝试10）改 terminal failed、`max_attempts_exceeded/retry_exhausted`，同时保留最后一次真实错误 message 并在 detail 记录原 code/class。
- **失败**：永久错误不得无限重试；未到上限的 retryable 不得提前 terminal。
- **不变量**：attempts 包含首次执行，上限属于部署 Run 这一类（`ENG-RUN-005`），不得改写成通用任务的 `max_retries`。同规格自动巡检没有新 force 意图时，必须保留既有强制 Job 的 force nonce、attempts、nextRunAt、intent 和错误；不得把强制部署失败后的首次巡检当成新计划而清除退避。新非零 force 和人工操作仍按既有语义处理。
- **验证**：controller max-attempts/backoff tests。

### ORCH-CTRL-010 派活窗口后由 monitor 独占结算

- **前置**：Controller 已 Claim 部署 Job，并调用 Agent `RuntimeReconcile`。
- **动作**：worker 在 `DispatchWait`（默认 15s；测试可缩短；负值表示一直等到 RPC 结束）内等待同步结果。
- **结果**：窗口内拿到可信终态则按 `acceptResponse`/`fail` 结算；超时则 `MarkUncertain`（`execution_monitoring`）并释放 worker，后台 RPC 结果不直接 settle，由 `resolveUncertain` 消费同一 execution 的 durable 证据。
- **失败**：不得因派活窗口超时二次 Claim 或再次 kick ensure；不得清空 `lease_token`。
- **不变量**：与 `ORCH-LEASE-003..005` 同一 remote-fence；进度投影仍写入 `last_stage`/`last_steps_json`。同一 `executionId` 的证据拉取/ACK（后台 `callTracked` 轮询或收尾与 monitor `resolveUncertain`）必须按 `executionId` 串行化，防止并发读到陈旧 `last_source_seq` 后触发误报 `evidence.gap_detected` 并锁死 `events.finished_at`。`ResolveExecution` 监控结算入口代理 `apply` 时必须执行与同步 `callTracked` 一致的版本线守卫（`applyFacilityProxyImageVersionGuard`）。
- **验证**：`TestDispatchWaitReleasesWorkerIntoMonitorWithoutSecondKick`、`TestBindRunEngineWorkerResolvesUncertainDeployAfterDispatchWait`、`TestResolveExecutionAppliesFacilityProxyImageVersionGuard`。

### ORCH-LEASE-003 过期租约恢复（monitor mode）

- **前置**：running Job lease 已过期。
- **动作**：RecoverExpiredLeases。
- **结果**：不得仅凭过期把 Job 改回 pending/failed_retryable 或清空 lease token；必须进入 monitor mode（`MarkUncertain`：保持 `running` + 原 execution/lease token，清 `lease_expires_at`，`error_class=uncertainty`，`error_code=execution_monitoring`），继续拉取同一 execution 的 Agent 步骤报告并投影到 `last_stage`/`last_steps_json`，再按 ORCH-LEASE-004/005 结算。
- **失败**：MarkUncertain 必须以 `state=running` 且原 `lease_token` 谓词 fence，不得覆盖已续租/重领或已终态 Job。
- **不变量**：过期 alone 不能证明远端副作用是否完成；盲目重放写操作禁止。本条是部署 Run 的 remote-fence：过期后 hold（不领取、不清 `lease_token`）。传输/lease 超时不是用户可见的部署失败；有投影步骤时 UI 按正常收敛展示阶段。通用任务的本地超时见 `TASK-WORK-003` 与 `ENG-RUN-004`。
- **验证**：lease expiry → monitor、step projection、stale snapshot 与 missing-evidence 重试测试。

### ORCH-LEASE-004 不确定执行缺失证据

- **前置**：Job 处于 `running + uncertainty`（monitor mode），且满足其一：（a）通过认证的 Agent 明确返回该 execution `missing`；（b）Agent 可达但对当前 execution 给不出可验收终态（非 `finished` / EndSeq 不匹配），同时 AppDB 实例观测已与 desired 收敛（`desired_state=running`、`observed_state=running`、generation 与 spec hash 对齐），且自该 Job 本轮 uncertainty 的 `updated_at` 起已超过收敛重试宽限（默认 2 分钟；`UpdateProgress` 投影步骤会刷新 `updated_at` 从而重置宽限）。
- **动作**：Controller 恢复原 execution（或对（b）在 `resolveUncertain` 中判定后释放 fence）。
- **结果**：以 `execution_evidence_missing/evidence`（Agent `missing`）或 `execution_evidence_stale/evidence`（观测已收敛但证据不完整）进入有上限的正常重试，释放旧 execution fence，下次 claim 使用新 execution identity（再派幂等 ensure）。Attempts 与普通 retryable 失败共用 MaxAttempts，不得另开无限通道。
- **失败**：Agent 不可达、超时或响应无法验证时仍必须保持 monitor fence，不得因观测收敛盲目重复远端写操作；观测未收敛或宽限未到时不得提早释放；持续无法取得证据且不满足（b）时由 `ORCH-LEASE-005` 终态失败。
- **不变量**：missing/stale 重放仍受 MaxAttempts、幂等资源标签和 conflict-domain 唯一性约束；不得把 AppDB 观测收敛直接写成 Succeed 或伪造 `observed_state`；成功仍须经新一轮 Agent reconcile 与 `ORCH-CTRL-007`。Agent 仍有进行中 ensure 且观测未对齐时禁止再 kick。
- **验证**：authenticated missing result bounded-retry test，unreachable Agent remains uncertain test，观测收敛+证据不完整宽限后 `execution_evidence_stale` 有界重试、有进度刷新则不提早踢、未收敛仍守窗测试。

### ORCH-LEASE-005 不确定执行证据窗口

- **前置**：Job 处于 `running + uncertainty`，Controller 每次扫描调用 `resolveUncertain`（并投影 step 进度）。Controller 启动（含 externalScan 立即 drain）必须立刻把 uncertainty 行交给 process 池，不得只靠偶然 due。
- **动作**：向认证 Agent 轮询同一 execution 的结果（finished 事件流、只读 `VerifyExecution` 匹配、或 `ORCH-LEASE-004` 的 missing/stale 收敛重试）。
- **结果**：窗口内（默认自进入 uncertainty 的 `updated_at` 起 30 分钟）无可信终态证据、且不满足 `ORCH-LEASE-004`（b）时保持 monitor 并继续轮询/投影步骤。窗口耗尽仍无 `finished`/verify 匹配/`missing`/收敛 stale 重试条件时，经现有 `fail()` 写入终态 `failed`，`error_code=execution_evidence_unreachable`，`error_class=evidence`，`retryable=false`，并调用 `OnFailed`。有新鲜 `last_stage` 进度时不得因传输中断单独标为「系统核实中」注意力态。
- **失败**：不得在无 Agent 证据时自动 succeed 或伪造 `observed_state`；有步骤轨迹的 apply 在 `verify_running` 成功前不得 Succeed（`ORCH-CTRL-007`）。传输错误本身不得提前终态失败。
- **不变量**：窗口只释放冲突域，不证明远端副作用未发生；用户可用既有同步/部署在失败后重新规划。人工 resolve 仍可作为破局 API，但不是窗口内的必经步骤。
- **验证**：`TestUncertainExecutionFailsWhenEvidenceWindowExpires`、`TestCollectExecutionProgressProjectsStepsOntoRunningJob`、窗口内保持 uncertainty 的既有 resolve 测试、启动扫描唤醒 uncertainty 测试。

### ORCH-DRIFT-001 漂移来源与修复范围

- **前置**：Agent report cache 显示 missing/stopped/failed、generation/hash 或 managed-file manifest 漂移。
- **动作**：5 秒 `application_reconcile` collector 直接请求 Planner。
- **结果**：只把明确 drift 的 app/server 交给 Planner 创建/复用 Job；健康目标保持不动。该轮不写 `event_runs`。
- **失败**：collector 不直接访问远端、不创建 `application_reconcile_batch` 监控壳或 `application_target_*` 任务、不以日志推断漂移；周期扫描 `deletion_requested` 待删除应用时不得传 `Force: true` 导致每 5 秒重生成 `forceNonce` 击穿 `samePlannedWork`/`sameRunningInstanceWork` 静默合并与清理退避。
- **不变量**：nil 容器快照不表示空；明确空 full snapshot 才可清空观测。漂移比对必须以实例级 `desired_spec_hash` 为期望哈希（普通应用在 `desired_generation == app.Generation` 时优先采用实例级 hash；设施应用同时按节点 `desired_generation` 与 `desired_spec_hash` 比对），不得把按节点差异化的哈希（如入口代理或 `storage_share` 挂载）直接拿来与 `applications.spec_hash` 比对而触发死循环重部署。
- **验证**：container drift/missing/nil-vs-empty tests、`TestApplicationReconcileUsesInstanceDesiredSpecHashAndGeneration`、`TestApplicationReconcilePendingDeletionDoesNotForcePlanEveryScan`。

### ORCH-DRIFT-002 应用级熔断与恢复

- **前置**：应用连续 Job 失败或连续健康观测。
- **动作**：OnFailed/健康记录/显式人工操作。
- **结果**：每次 retryable/terminal Job 失败累计 `application_reconcile_states` 并设置指数 backoff（最长 10 分钟）；配置/镜像/应用自身错误（含 `agent_capability_missing`）达到 10 次置 `reconcile_stopped` 并停止自动扫描，人工同步/部署/重启清零；**节点不可达、SSH/host key 异常、Agent 暂不可用或 `execution_evidence_unreachable` 等基础设施错误**（含 `retry_exhausted` 包装的最后根因）只保持最长 10 分钟指数退避而不置 `reconcile_stopped`，节点恢复后自动继续协调；连续 5 次健康观测才清失败。
- **失败**：reconcile_stopped 不得改变应用 config updated_at；report drift 可绕过 next_run_at 只修明确节点，但不得等同 force 全量重部署。
- **不变量**：此表只保存应用级熔断，不能代替 Job attempts/nextRunAt。`reconcile_stopped` 保持应用级，不是 Run 的 hold，也不得靠清空 `lease_token` 实现（`ENG-RUN-004`）。
- **验证**：`TestOnOrchestratorJobFailedRecordsReconcileFailure`、`TestOnOrchestratorJobFailedDoesNotStopOnNodeUnreachable`、`TestOnOrchestratorJobFailedStopsOnAgentCapabilityMissing`、backoff/healthy streak tests。

### ORCH-TRACE-001 协调追踪

- **前置**：运行设置 `reconcile.trace` 开/关。
- **动作**：执行 plan→claim→RPC→observation→retry/success/failure。
- **结果**：默认关闭；开启后可按 app/server/job/intent/execution 串联全部关键阶段和 lease 丢失。
- **失败**：不得记录 secret、完整 env 或敏感文件正文。
- **不变量**：追踪失败不得影响控制面事务和协调结果。
- **验证**：设置开关、字段存在与敏感值扫描。

## 5. 协调记录

### ORCH-REC-001 intent 聚合

- **前置**：同一触发 intent 下有多个 app/server Jobs。
- **动作**：GET `/api/v1/application-operations`。
- **结果**：按 intent_id 一条记录，一个 Job 一个 target，列表支持合法筛选/分页；直接聚合 AppDB，不建投影表。
- **失败**：隐藏 facility application/identity 排除；不得读取 CoordDB lifecycle 或 runtime events。
- **不变量**：Job/Instance 不随 task cleanup 删除。
- **验证**：records exclude hidden/aggregation tests。

### ORCH-REC-002 详情、阶段和可空时间

- **前置**：Job 有 last_steps_json、结构化错误和可空时间，Instance 可能缺失。
- **动作**：GET operation detail。
- **结果**：targets 由 Job+Instance observed 组成，stages 由 steps 派生；无 Instance 显示 unknown；空时间列按 NULL/未设置处理。
- **失败**：存量空字符串时间不得导致 500；不得凭 task log 合成 stage。
- **不变量**：ORM 启动归一化 blank nullable times 为 NULL。
- **验证**：legacy empty time/operation detail tests。

### ORCH-ACT-001 结构化失败摘要与搜索

- **前置**：同一 operation 的错误事件同时含稳定 trigger/reason 文本与 `data.error/detail/errorCode`。
- **动作**：重建 Activity 查询投影、列出 operation 或搜索错误。
- **结果**：failure summary 依次使用 error、detail、errorCode；三个字段均进入 FTS，原始只追加事件保持不变。
- **失败**：不得把 `application_sync`、`agent_report` 等触发原因或普通 Event.Text 冒充真实失败；投影失败不得改写 AppDB 原始事实。
- **不变量**：投影 schema 升级只清理并重建 LogDB 可重建索引；结构化错误沿用写入时脱敏结果。
- **验证**：structured failure summary、redaction、error-code search、projection rebuild tests。

### ORCH-ACT-002 观测拒绝的用户可见边界

- **前置**：ObservationWriter 因普通陈旧 report 或 durable Job lease/fencing/实例异常拒绝写入。
- **动作**：生成并展示 Activity 事件。
- **结果**：普通无 Job CAS miss 不生成 warning；durable Job 拒绝使用明确 reason，关联 operation/execution 与资源，界面说明该事件不是部署重试并将原始 JSON 留在折叠技术信息中。
- **失败**：不得用 `stale_or_ownership_lost` 混淆新事件的陈旧与所有权原因，也不得让一轮多实例扫描线性制造 warning。
- **不变量**：历史旧 reason 仍可读；真正 lease/fencing 异常不得因降噪而丢失。
- **验证**：observation writer rejection、activity display-message tests。

### ORCH-ACT-003 协调事件有界放大与触发器升级

- **前置**：同一 Job 可能保留任意数量的历史 linked intent，或数据库中已安装旧版本 Activity control trigger。
- **动作**：Job claim、retry、uncertainty 等中间状态转换，写入相同 reconcile observation，或新版本启动并安装 control trigger。
- **结果**：产品/过程事实经统一日志（JSONL + LogDB `events` 进程行）记录，不得再 INSERT `activity_events`；`InstallControlTriggers` 仅 DROP 既有 `activity_*` 控制触发器且不得失败；中间 Job 转换不得因历史 linked intent 数量产生线性扇出。
- **失败**：trigger 清理失败必须整体回滚；不得重新安装会写入 `activity_events` 的控制触发器。
- **不变量**：既有 Activity 事实不可修改或删除；真实 observed state/generation/spec/container/image/error 变化仍各追加一条 observation；终态共享结果仍可追溯到原 linked intent。
- **验证**：legacy trigger replacement、high-cardinality linked-intent intermediate transition O(1)、identical/changed reconcile observation tests。

## 6. 通用任务注册与创建

### TASK-REG-001 类型注册

- **前置**：业务模块声明任务 Definition。
- **动作**：生产 bootstrap 集中 RegisterTasks。
- **结果**：type 非空且唯一；定义携带 summary/hidden/quiet/capabilities/cancel/retry/concurrency/stale/execute/hooks/periodic；重复注册冲突。
- **失败**：未注册类型不能创建或执行，不能直接写 `event_runs` 表。可领取行的分派入口见 `TASK-DISPATCH-001..003`。
- **不变量**：tasks 内核不维护业务 type switch；业务 `tasks.go` 使用具名 Execute/collector，禁止大段匿名编排。
- **验证**：registry/manager unregistered tests、debug snapshot review。

### TASK-REG-002 capability 一致性

- **前置**：定义声明 AllowRunNow/AllowRetry/DisallowCancel。
- **动作**：详情/列表装饰权限或调用操作。
- **结果**：无 Execute 的定义即使误声明也返回不可 run/retry；AllowRetry+Execute 缺 max 时默认3次重试；DisallowCancel 返回 allowCancel=false。
- **失败**：前端不得维护 type 白名单；删除服务器也不能取消 DisallowCancel 任务。
- **不变量**：能力唯一来源为当前 registry definition。
- **验证**：handler capability/cancel tests。

### TASK-REG-003 内部例行任务的活动日志级别

- **前置**：任务定义声明 `Quiet: true`（例如周期 Agent 健康检查、定时软件包/镜像刷新、Panel TLS 协调、存储共享导出同步），任务行持久化该标记。
- **动作**：创建、启动、推进、完成该任务，或让它进入失败/可重试失败/blocked 终态；对同类非 Quiet 任务重复同一动作。
- **结果**：Quiet 任务的创建事实（`task.created`）、成功流转（`task.started`/`task.completed`/`task.retried`）与远端标准输出事实在统一 `events`/JSONL 日志中记为 `debug`，默认级别筛选 `info,warning,error` 不展示；`level=debug` 的过程事件永不进入右上角通知（`ENG-EVT-011`/`UI-SHELL-065`），因此每 5 分钟的 Agent 巡检、每 30 分钟的软件包/镜像刷新等不会刷屏。Panel 自写的 `system` 里程碑（如权限不可用、阶段推进）保持 `info` 以便在任务日志中排障；失败、可重试失败与 blocked 仍以 `error` 记录并照常通知；stderr 输出与 `evidence.gap_detected` 保持原有 `error`/`warning`。非 Quiet 任务事实保持 `info` 并照常通知。
- **失败**：降噪不得实现为“不写事实”或删除既有事实，也不得让 `Quiet` 影响执行、周期、并发、去重和保留；tasks 内核与 Activity 触发器不得按 task type 字符串另立清单。
- **不变量**：级别唯一来源是注册定义持久化到任务行的 `quiet`；页面默认级别筛选下巡检事实不出现在事件与操作视图，显式选择 `debug` 或“全部级别”仍可查到同一批不可变事实；周期任务的失败仍保持默认可见并触发通知。
- **验证**：`TestClassifyTaskEventLevel`、`TestQuietTaskLifecycleEventsAreDebugAndNeverNotify`、`TestNonQuietTaskLifecycleEventsStayInfoAndNotify`；`internal/platform/notifications/hub_test.go` 的 `TestPublishProcessIgnoresDebugLevelEvents`。

### TASK-CREATE-001 单任务创建

- **前置**：注册类型和合法 CreateInput。
- **动作**：Manager.Create。
- **结果**：持久化 operation/trigger/resource/params/metadata/status/retry/schedule/concurrency；活跃并发复用按定义返回 `created=false`。
- **失败**：生产业务不得绕过 Manager 调 Service.Create。
- **不变量**：任务含本次执行全部变量；内存 PeriodicTrigger.Payload 不自动落库。
- **验证**：manager create/exclusive tests。

### TASK-CREATE-002 batch 操作建模

- **前置**：一次操作有多个变量不同目标。
- **动作**：CreateBatch/CreateBatchAndRun。
- **结果**：父子共享 operation_id；子任务保留各自 type/input/definition，支持 serial/parallel；ForceParent 可在单子任务时保留父汇总。
- **失败**：父 type 不得覆盖混合子 type；调用方不得把禁止并行任务硬拆 goroutine。
- **不变量**：应用部署目标例外使用 AppDB Jobs，不创建 application target children。
- **验证**：batch/mixed type/force parent tests。

### TASK-DISPATCH-001 已注册 Execute 的变更必须经 Manager 分派

- **前置**：任务定义注册了 `Execute`，调用方要执行变更（含 `server_restart`、`server_agent_deploy`、fail2ban、package/image refresh、DNS sync，以及此后新增的同类变更）。
- **动作**：创建并启动该次执行。
- **结果**：必须 `tasks.Manager.CreateAndRun`，或 `Create` 之后在同一分派路径调用 `Manager.Run`。进程重启后 queued/running 仍由注册表与 event executor worker 恢复。手动 `server_agent_deploy` 在返回前等到 `running` 的要求仍见 `AGT-DEP-001`。
- **失败**：禁止 `Service.Start` 加手写 goroutine 绕过 executor；禁止业务或 HTTP 代码直接调用 `Definition.Execute`。
- **不变量**：部署 Run 不经 `CreateAndRun` 入队：Planner 写入 `event_runs`（`type='application_deploy'`），再经 deploy due → Manager.Run → Execute → `RunJob`/`Store.Claim`（`ORCH-PLAN-001`、`ORCH-LEASE-001`、`ENG-RUN-001`）。通用 due 循环跳过 `Execute == nil` 与 `RecoveryRemoteFence`。
- **验证**：分派路径评审与既有 recovery/run-now 测试；新增变更任务没有旁路 goroutine。

### TASK-DISPATCH-002 禁止无可执行定义的可领取行

- **前置**：生产代码要在 `event_runs` 留下一行。
- **动作**：创建 Run。
- **结果**：可被通用 worker 领取的状态（queued、scheduled、failed_retryable、running）必须对应已注册且带 `Execute` 的定义。未注册类型创建失败，且不得直接写通用 `event_runs`（`TASK-REG-001`）。没有 `Execute` 的记录型定义可以留下不可领取的记录，但不得进入通用 due claim，也不得声明 AllowRunNow/AllowRetry（`TASK-REG-002`）。`application_deploy` 在生产路径必须已注册 `Execute`（`RecoveryRemoteFence`），由 deploy due + Manager 领取，见不变量。
- **失败**：直接插入可被通用 worker 领取的行，或为无 Execute 的通用类型写入 queued/running，验收失败。
- **不变量**：`shouldRun=false` 的 collector 不创建行（`TASK-PER-001`）。`application_deploy` 由 Planner 写入；启动早期可暂无 Execute（仅挡 orphan），`RegisterTasks`/`BindRunEngineWorker` 必须补上 Execute；通用 due 因 remote-fence 跳过它，deployLoop 负责领取。
- **验证**：unregistered/create 测试；无 Execute 定义的列表能力仍为不可 run/retry。

### TASK-DISPATCH-003 需要本次执行时不得只落行

- **前置**：调用方要求这一次变更现在开始，而不是只留下待领取记录。
- **动作**：创建。
- **结果**：使用 `CreateAndRun`，或 `Create` 后立即 `Manager.Run`。不得只 `Create` 后指望 30 秒 due scan 满足低延迟（`TASK-WORK-001` 的扫描只是兜底）。`CreateAndRun` 在进入执行前失败时，不得留下永久 queued 且没有后续 Run 的行：启动前错误把该行标 failed，或不要提交可领取行（与 `TASK-MAN-002` 相同，不留永久 queued）。
- **失败**：`Execute` 返回 nil 只表示本次执行已结束或已由 executor 写入终态；不得启动未注册 goroutine 后返回 nil（`TASK-RUN-002`）。
- **不变量**：batch 使用 `CreateBatchAndRun` 或等价的创建后 `Run`。记录型任务，以及 collector-only 且 `shouldRun=false` 的路径，不适用本条。
- **验证**：CreateAndRun 失败路径不留下可领取孤儿；即时 dispatcher 不依赖 worker 周期。

### TASK-CONC-001 并发策略

- **前置**：定义 parallel/resource-exclusive/resource-queue/global/custom。
- **动作**：计算 concurrency key 并创建/运行。
- **结果**：显式 input key 优先；queue/exclusive 的 callback 次之；再退回 type+resource；global 为 type；parallel 无 key。
- **失败**：需要跨动作同资源串行的业务不得因 type 不同落入两个默认 key，应声明 custom key。
- **不变量**：exclusive 复用/拒绝后项，queue 创建全部并 FIFO 执行，二者不得混淆。
- **验证**：custom callback/exclusive/queue tests。

### TASK-CONC-002 资源队列公平与超时

- **前置**：同 key 多个 queued/scheduled/retryable。
- **动作**：Manager.Run/worker due scan。
- **结果**：只队首可运行，按 created ASC；wait 最多5分钟、每250ms进程内缓存检查，超时保持原状态交后续轮次。
- **失败**：后项不得越过 active 队首；单个阻塞 key 不得拖死 worker 整轮。
- **不变量**：队首缓存仅单进程优化，所有终态/cancel/expire/orphan/cleanup 都使缓存失效并回填。
- **验证**：queue order/cache handoff/concurrent tests。

## 7. 任务执行与状态

### TASK-RUN-001 execution registry 生命周期

- **前置**：queued/scheduled/retryable task 准备执行。
- **动作**：Manager.Run/Service.Start。
- **结果**：进入 running 前原子注册 context/cancel；start 对已活跃 execution 幂等；completed/failed/retryable/blocked/cancelled 后注销。`Manager.Run`/`RunParent`/`runRecover` 结束后的状态结算必须使用脱离取消的上下文（`context.WithoutCancel` + 有界超时），且单次 `Manager.Run` 拥有者在退出时无条件释放其 `runningExecutions` 占位，防止取消上下文或写库瞬时错误导致并发键永久锁死、`orphanLoop` 无法介入。
- **失败**：数据库终态写失败且仍 running 时，`Service.FinishExecution` 对本地超时类保留数据库视角的 tracking，而 `Manager.Run` 拥有者退出释放锁以交由 `orphanLoop`（`TASK-WORK-003`）接管恢复。
- **不变量**：同 task 不得有两个活跃 execution。
- **验证**：execution lifecycle/idempotent start tests、`TestManagerRunSettlesAndReleasesLockWhenContextCanceled`。

### TASK-RUN-002 executor 完成约定

- **前置**：Definition.Execute 存在。
- **动作**：Manager.Run 调用 executor。
- **结果**：BeforeStart→Execute→完成/失败 hook 顺序稳定；Execute nil 表示任务已完成或由 executor 写入终态，Manager 在仍 running 时完成。
- **失败**：executor 不得只启动未注册后台 goroutine后返回 nil。
- **不变量**：终态后任何完成/失败/重试写入不覆盖原终态。
- **验证**：hook/lifecycle/terminal immutability tests。

### TASK-RUN-003 panic 隔离

- **前置**：单 executor、worker 唤醒、CreateAndRun 或 parallel child panic。
- **动作**：执行边界 recover。
- **结果**：panic 转为该 task Fail 并写日志，其它 worker/children/进程继续；parallel 错误通道按最多发送数容量并非阻塞发送。
- **失败**：不得死锁或使整个 Panel 崩溃。
- **不变量**：父汇总仍准确计入失败 child。
- **验证**：recovery/panic/no-deadlock tests。

### TASK-RUN-004 父任务汇总

- **前置**：父任务含 completed/failed/retryable/blocked/cancelled children。
- **动作**：RunParent/RunChildren。
- **结果**：completed child 幂等跳过；任一失败类/blocked/cancelled 使父失败；全部完成才 completed。
- **失败**：不得因重复触碰 completed child 的 `not runnable` 把父误标失败。
- **不变量**：操作内任务数按具体 children；父作为汇总行独立可查看日志。
- **验证**：completed-child replay/aggregate tests。

### TASK-RUN-005 可重试失败与 blocked

- **前置**：executor 返回可重试/阻断错误。
- **动作**：FailRetryable/Block。
- **结果**：分别进入对应终态，保存 error、retryCount/maxRetries/nextRunAt 或阻断原因；到期 retryable 可再 claim。
- **失败**：达到任务定义 max retries 后不得继续自动运行。
- **不变量**：通用任务 retry 次数定义为首次执行后的重试数，与 Job 总 attempts 语义不同。两类计数的分界，以及统一存储后的 `max_attempts = max_retries + 1`，见 `ENG-RUN-005`；本条数字语义不变。
- **验证**：service retry-state tests。

### TASK-CANCEL-001 显式取消与服务器删除

- **前置**：可取消 queued/scheduled/retryable/running tasks，部分任务 DisallowCancel。
- **动作**：Cancel 或 CancelByServer。
- **结果**：可取消任务标 cancelled，running context 被 cancel，registry/cache 清理；CancelByServer 逐任务写 deduped `task.cancelled` system event。
- **失败**：不可取消任务保持原状态；终态任务不被改写。
- **不变量**：服务器删除覆盖 queued/scheduled/failed_retryable/running。
- **验证**：cancel/skip disallowed/event tests。

## 8. 步骤与日志

### TASK-STEP-001 步骤 upsert

- **前置**：任务 running，业务拆分长操作阶段。
- **动作**：UpsertStep(task, step/status/percentage/metadata/error)。
- **结果**：同 task+step 更新同一记录，保留 started/finished 语义，百分比与 task stage 可供 UI 展示。
- **失败**：不存在 task 或非法阶段不产生孤儿步骤。
- **不变量**：步骤 metadata 存诊断字段；应用 Job steps 存于 Job，不得双写为部署事实。
- **验证**：task operation metadata/steps tests。

### TASK-LOG-001 增量日志

- **前置**：任务存在且未阻止追加。
- **动作**：AppendLog 与 `GET /api/v1/executions/{id}/logs?after=`。
- **结果**：每条有单调 cursor/time/stream/line；API 仅返回 cursor 后日志和 nextCursor；长操作持续输出可读进度。
- **失败**：已终态任务的误导性 Fail 不追加失败行；不存在 task 返回稳定错误。
- **不变量**：每任务最多1000条，超出滚动删最旧；单行最多8192字符并截断。
- **验证**：lifecycle/log cursor/cap/truncate tests。

### TASK-LOG-002 运行事件不复制日志正文

- **前置**：tasks service 注入 runtime EventWriter。
- **动作**：任务生命周期或日志相关写入。
- **结果**：只写稳定英文摘要/引用性质的简明系统日志；不得复制完整 task log body 或 params/metadata。
- **失败**：runtime event 写失败不得改变任务结果。
- **不变量**：当前不再写 `log.attached`；事件系统不是日志全文存储。
- **验证**：event payload absence tests。

## 9. 手动运行与重试 API

### TASK-MAN-001 run-now 权限与异步响应

- **前置**：任务定义有 Execute+AllowRunNow，任务处于可运行状态。
- **动作**：POST `/api/v1/executions/{id}/run-now`。
- **结果**：立即 202 返回装饰后的 execution snapshot，后台经 event executor `Worker.RunNow`→`Manager.Run` 执行完整 lifecycle。
- **失败**：无 executor/能力或状态不合法返回稳定错误；后台启动失败且任务仍非终态时标 failed。
- **不变量**：HTTP 不同步占用到长任务结束；不得直接调用 Definition.Execute。
- **验证**：handler run-now dispatch/reject tests。

### TASK-MAN-002 retry 克隆语义

- **前置**：failed/failed_retryable 且 definition Execute+AllowRetry，未超过限制。
- **动作**：POST `/api/v1/executions/{id}/retry`。
- **结果**：创建新 task 并立即异步执行；保留 params_json、必要 metadata、schedule/execution context、资源和 trigger 定位；关联 triggerTaskId/triggeredBy。
- **失败**：非失败状态、不支持或超限拒绝；启动前错误把新 task 标 failed，不留永久 queued。
- **不变量**：不自动复用旧 parent/batch 归属，避免挂到已结束操作。
- **验证**：retry preserves params/handler dispatch tests。

### TASK-MAN-003 前端能力与刷新

- **前置**：任务列表/详情返回 allowRunNow/allowRetry/allowCancel。
- **动作**：需要 run-now/retry 的页面（如服务器 Agent 卡片、密钥资产）按 API 能力呈现操作并执行；进程/诊断历史走 `/events` 与 `/logs`。
- **结果**：仅按响应字段展示；操作后主动刷新；无后台自动轮询（若恢复必须用户可控）。
- **失败**：旧请求/旧 execution 日志不得覆盖当前筛选、选择或 cursor。
- **不变量**：`/operations`、`/tasks` 仅兼容重定向到 `/events`，不成为新应用协调记录入口。
- **验证**：task model/API stale-response tests。

## 10. 周期调度与 worker 恢复

### TASK-PER-001 周期 collector 决策

- **前置**：Definition.Periodic 仅指定 CollectInputs；各模块通过 `StartPeriodic`/`StartSchedulerLoop`/`StartDailyAtLoop` 自管 cadence。
- **动作**：模块 scheduler 首个 interval tick、墙钟 daily-at 时刻或 TriggerPeriodicNow。
- **结果**：`shouldRun=false` 不创建 task/log；true 将 collector 输出交 Manager；启动后首轮延迟至第一个 tick 或下一次墙钟时刻，不在重启瞬间齐发。
- **失败**：Execute 不得重新扫描本轮资源列表；collector-only definition 可无 Execute。
- **不变量**：周期节奏由模块 SchedulerLoop / DailyAtLoop 拥有，不再挂在 Periodic.Interval / NewIntervalCollector；Panel 关闭时取消共享 periodic context。
- **验证**：periodic false/collector-only/scheduler-loop/`nextDailyAt` tests。

### TASK-PER-002 立即触发 payload

- **前置**：业务调用 TriggerPeriodicNow，携带 PeriodicTrigger payload/资源定位。
- **动作**：运行 collector。
- **结果**：payload 原样作为内存上下文提供；collector 产出的 CreateInput 才持久化；创建与执行仍走 Manager 并发规则。
- **失败**：不得手写 goroutine 绕过任务框架。
- **不变量**：scheduler tick 使用 Type=scheduler 空 payload；manual run-now 不调用 collector 自动补参数。
- **验证**：payload pass-through tests。

### TASK-PER-003 应用协调 collector 特例

- **前置**：5 秒 SchedulerLoop 触发 `application_reconcile`，或业务调用 `TriggerApplicationReconcile`（可带 Manual、force、applicationIds、serverIds、stopServers、purge）。
- **动作**：CollectInputs 与显式入口都直接调用应用 Planner。
- **结果**：只创建或合并部署 Run（`event_runs.type='application_deploy'`）。仅规划或没有需要规划的目标时不经 Manager 创建通用 event run。`application_reconcile` 可以保留为无 Execute 的周期 CollectInputs 钩子，以兼容 `StartSchedulerLoop`；它不是可领取 Run，不暴露 run-now/retry。`application_reconcile_batch` 的 noop Execute 已移除，生产路径不得 `CreateBatch` 该类型。
- **失败**：不得注册会执行 Docker 的 Execute，不得返回 `application_target_apply/stop/purge`，不得在 planner 失败时由 generic Manager 补一条替代 target task。Manual 绕过应用级退避但仍做满足态过滤；force 绕过退避和满足态过滤；普通 scheduler 与非人工、非强制显式协调尊重 `reconcile_next_run_at`；`container_change` 只对已确认 drift 的节点绕过退避。
- **不变量**：Planner 是唯一部署入队路径（`ORCH-PLAN-001`），写入 `application_deploy` 行，不移除 orchestrator Controller。存量非终态 `application_reconcile` / `application_reconcile_batch` event run 由启动迁移 `cancel_application_reconcile_monitoring_shells` 取消，且不得改写 `application_deploy` 行。
- **验证**：collector-only/no task inputs tests；`TestApplicationReconcileCollectorDoesNotCreateEventRuns`；`TestCancelApplicationReconcileMonitoringShells`。

### TASK-PER-004 自动更新调度（auto_update_run）

- **前置**：设置页自动更新配置至少一个开关开启；Panel 本地时间到达或已超过 `autoUpdate.scheduleTime`。
- **动作**：autoupdate 模块每 30 秒 tick 读取热更新设置；只要至少一个开关开启、本地当日尚无计划自动运行记录（`lastAutoRunAt`）、且当前本地时间 ≥ 计划 `HH:MM`，即创建 `auto_update_run` 任务（当天错过窗口可在剩余时间补跑一次，次日重新；不限制 2 分钟窗口）。
- **结果**：`auto_update_run` 为可见长任务，`ConcurrencyGlobalExclusive`、`DisallowCancel`、`AllowRetry`、`TriggerType=scheduler`；执行阶段串行：有界刷新缓存（容器镜像 + 应用镜像 digest 检查任务 `application_image_check` + 软件包；超时使用缓存继续）→ 应用更新（按 `Application.AutoUpdateEnabled`、刷新后的 `ImageUpdateAvailable`、入口代理 `imageAutoUpdateEnabled` 过滤，入口代理逐节点滚动）→ 软件包更新（逐服务器串行；`security` 用 `package_upgrade_security`，`all` 用 `package_upgrade_all`）。计划自动运行开始时写 `autoUpdate.lastAutoRunAt`，开始/结束写 `lastRunAt/lastRunStatus/lastRunTaskId`，结束时写 `lastRunSummary`（完成/失败/禁用均写）。单服务器/单节点失败记录后继续其余；有失败则任务 failed 并附摘要，全部成功 completed。
- **失败**：当天错过窗口可在当天剩余时间补跑一次，但**不得同一天重复自动运行**（以 `lastAutoRunAt` 本地日期去重 + 全局互斥）；手动运行只写 `lastRunAt`，不得写入 `lastAutoRunAt`，因此不得抑制当天计划运行；已有 queued/scheduled/failed_retryable 任务未运行时，手动运行与调度 tick 都必须补派发同一任务，不得静默返回。任务取消不中断正在进行的 apt/入口代理重建；缓存刷新失败不得阻塞后续阶段（记录并继续）。手动触发（`POST /api/v1/settings/runtime/auto-update/run`）跳过计划触发条件与当日自动去重，但必须走同一任务/互斥、以 `TriggerType=user` 与 `ParamsJSON.trigger=manual` 记录，并用本次临时覆盖的设置执行（不写回设置）；两个开关都关时返回 422 `auto_update_disabled`。
- **不变量**：调度器只读设置快照，不修改设置；执行必须走任务框架（不得裸 goroutine 直接执行升级）；不新增事件类型，沿用任务/活动与部署 Job 事件。
- **验证**：tick 窗口内只触发一次、窗口外/跨日不触发、跨重启去重、阶段串行与失败继续、任务参数恢复、对象级开关过滤、lastRun 持久化。

### TASK-WORK-001 due 队列兜底

- **前置**：存在 queued/scheduled/到期 failed_retryable 且 definition 有 Execute。
- **动作**：event executor worker 每30秒扫描。
- **结果**：每类按 created ASC 最早50条，且仅并发队首经 Manager.Run；业务即时 dispatcher 仍应创建后主动启动以满足低延迟。
- **失败**：不得创建/持久化 `task_queue_drain` 或直接 Execute。
- **不变量**：未来 nextRunAt 不被提前运行。
- **验证**：worker due/no internal task/future retry tests。

### TASK-WORK-002 stale queued 清理

- **前置**：definition 声明 StaleQueuedAfter，存在旧 queued/scheduled。
- **动作**：event executor worker 每30秒 ExpireStaleQueued。
- **结果**：仅选定 task types、created 超时且 nextRunAt 已到/空的真正孤儿标 failed；scheduled 也覆盖。
- **失败**：未来调度不清理；同 key 有更早 queued/scheduled/running/retryable 时后项是合法等待，不得清理。
- **不变量**：未声明 StaleQueuedAfter 的类型不参与。
- **验证**：stale selected/scheduled/future/head-block tests。

### TASK-WORK-003 orphan running 恢复

- **前置**：数据库 running task，当前进程 execution registry 可能有/无。
- **动作**：启动及每30秒 FailRunningWithoutExecution；并对已 uncertain 且超过证据窗口的任务 FailUncertainPastEvidenceWindow。
- **结果**：无 registry 的 running 标记为 `stage=uncertain`（status 仍为 running），`next_run_at` 记为证据截止（默认 30 分钟）；仍被追踪的保持 running。窗口内占用原并发键，不得把刚丢失进程内执行的远端写操作直接标 failed。窗口耗尽后自动 `status=failed`、`stage=orphan_execution_timeout` 并释放并发键。人工 `ResolveUncertain` 仅作破局，不是唯一出路。
- **失败**：Cancel/Complete/Fail 在窗口内仍拒绝 uncertain。远端不可取消维护任务是否继续由业务定义决定，但本地不得永久假“正常 running”。
- **不变量**：一次性内存 worker 在 API 返回前必须先标 running；uncertain 必须出现在 `FirstActiveByConcurrencyKey` 队首直到自动超时失败或破局核实。本条是通用任务的 local-timeout（`ENG-RUN-004`），不得套用到部署 Job 的 remote-fence。orphan 扫描必须在查询层排除 `RecoveryRemoteFence` 类型（不得先加载全部 running/uncertain 再逐条跳过），否则历史部署 monitor/hold 行会每 30s 把 AppDB 打满 CPU。`FailUncertainPastEvidenceWindow` 的时间条件里 `(next_run_at due) OR (empty next_run_at AND started_at old)` 必须整体加括号，否则 `AND`/`OR` 优先级会让第二支脱离 `status`/`stage` 约束，扫到大量已完成历史行（生产曾约 7 万行 / ~85% CPU）。
- **验证**：orphan worker/registry tests、`TestMissingExecutionPreservesUncertainResult`、`TestFirstActiveByConcurrencyKeyRetainsUncertainExecution`、`TestFailUncertainPastEvidenceWindowSkipsRemoteFence`、`TestFailUncertainPastEvidenceWindowORPrecedenceIgnoresCompleted`、`TestFailUncertainPastEvidenceWindowExcludesRemoteFenceAtQuery`、`TestRemoteFenceOrphanSkipsLocalUncertainMark`。

### TASK-CLEAN-001 历史保留

- **前置**：terminal tasks finishedAt 超过24小时，包含 steps/logs；同时 AppDB 有 active Jobs/Instances。
- **动作**：CleanupWorker 每小时分批清理。
- **结果**：只删除过期 `event_runs`/`event_run_steps` 及关联 JSONL 引用；活跃/未到期 run 保留。
- **失败**：不得删除 AppDB application revision/job/instance 或协调记录事实。
- **不变量**：tasks `(status,next_run_at)` 索引支持扫描；失败/可重试/blocked/cancelled/completed 均属 terminal 历史。本条只约束终态通用 Run 这一保留类；诊断事件与部署 Run 不得套用此时限（`ENG-RET-001`）。
- **验证**：CleanupRetained tests 与 AppDB row count 断言。

## 11. 任务列表与兼容 UI

### TASK-LIST-001 参数校验和搜索

- **前置**：任务覆盖多状态/type/server/operation。
- **动作**：GET `/api/v1/executions` 携带 camelCase filters、重复 status/type、q、分页。
- **结果**：q 在 DB 对 id/summary/type/error LIKE 跨页过滤并转义 `%_\`；多值筛选取集合；返回 `items/total/page/pageSize` 且空 items 为 `[]`。
- **失败**：未知参数、limit、snake_case、非法页码/时间返回400。
- **不变量**：HTTP 使用 ListSummaries，不加载 params_json/metadata_json 或 deployment projection；内部恢复才可用完整 List。
- **验证**：handler parser/query escaping/list summary tests。

### TASK-LIST-002 operation 分页

- **前置**：批量父子任务跨页。
- **动作**：`operationPage=true`。
- **结果**：后端先按 operation_id（空则 task ID）去重分页，再返回该页全部任务；前端按操作聚合。
- **失败**：不得先分页 task 再前端折叠导致页面操作数缩水。
- **不变量**：父汇总行置于子任务前；操作数与 child 数语义分开。
- **验证**：operation-page pagination/model tests。

### TASK-LIST-003 常用与全部类型

- **前置**：包含 hidden/internal 与 scheduler-triggered tasks。
- **动作**：commonOnly/includeInternal/type 筛选。
- **结果**：常用默认排除 scheduler；所有类型模式保持 includeInternal=true 且不发送具体 type；显式筛选可定位隐藏类型。
- **失败**：清空控件产生 null/空白不得发送无效参数或意外退回 commonOnly。
- **不变量**：持久化 type/status/stage 为稳定标识，显示时再翻译；英文 summary 不耦合存储语言。
- **验证**：hidden/common filters/front-end normalize tests。

## 12. 系统日志（runtime events）

### EVENT-WRITE-001 简明事件模型

- **前置**：任务状态变化或 Agent 连接状态转换。
- **动作**：模块调用 EventWriter.Log。
- **结果**：仅写 id/type/category/severity/source/sourceModule/dedupeKey/稳定英文 summary/occurredAt；当前新写 category 仅 application/task/system，事件类型为 task created/started/completed/failed/retried/cancelled 和 agent connected/disconnected。
- **失败**：不得写 payload、任务/目标引用、完整日志或关联对象；应用 operation 事件已停写。
- **不变量**：仅 Agent 状态转换写事件，重复心跳不刷屏。
- **验证**：write/list/event producer tests。

### EVENT-WRITE-002 非阻塞缓冲与批量落库

- **前置**：生产 bootstrap 注入 BufferedWriter。
- **动作**：模块 Log，writer 每5秒 flush 或 Stop。
- **结果**：Log 非阻塞入内存；flush 一事务 WriteBatch `INSERT OR IGNORE`；Stop 刷剩余且未 Start 时也立即返回。
- **失败**：buffer 满允许丢该日志，绝不能阻塞/回滚业务；重复 dedupe key 不重复落库。
- **不变量**：事件是 best-effort 诊断，不升级为业务事务一部分。
- **验证**：buffered writer/full buffer/dedupe/stop tests。

### EVENT-LIST-001 列表接口

- **前置**：存在多 category/severity/type/source/time 事件。
- **动作**：GET `/system-events`。
- **结果**：支持 category/source/severity/eventType/from/to/page/pageSize；时间 RFC3339Nano；返回分页列表，页面只展示时间/级别/类型/内容/来源。
- **失败**：未知参数或非法时间400；无详情 API/查看按钮。
- **不变量**：summary 前端按当前语言 `translateEventSummary`，数据库保持稳定英文。
- **验证**：handler query/list filter/UI model tests。

### EVENT-CLEAN-001 保留清理

- **前置**：事件早于 runtimeEventRetentionDays。
- **动作**：CleanupWorker/Service.Cleanup。
- **结果**：按 occurred_at 删除过期 runtime_events，未过期保留。
- **失败**：清理失败不得中断其他模块运行或破坏事件表一致性。
- **不变量**：遗留 `runtime_event_details` 表与 `runtimeEventDetailRetentionDays` 设置已通过迁移移除（`GAP-026` 已关闭）；事件清理不影响 tasks/jobs/instances。
- **验证**：cleanup tests 与跨库隔离断言。

## 13. 跨域任务不变量

### CROSS-TASK-001 Agent 就绪门禁

- **前置**：任务依赖 Agent，但节点无 URL、不可达或 status 非 compatible。
- **动作**：周期 collector 或 executor。
- **结果**：周期输入跳过当前资源；已执行任务按当前 Agent 错误失败/重试，并可通知服务器模块处理 mTLS 证书受限重装。
- **失败**：不得回退 SSH 执行应用、容器、指标、软件包或防火墙业务（仅 Agent bootstrap/repair/cert recovery 例外）。
- **不变量**：Panel 与 Agent 构建版本完全一致才 compatible。
- **验证**：各业务 collector/agent error handler tests。

### CROSS-TASK-002 资源写与刷新任务分工

- **前置**：容器/镜像/卷操作或镜像/网络/卷刷新。
- **动作**：执行 API。
- **结果**：普通资源突变在每服务器队列同步完成，不创建 operation task；image/network/volume refresh 以异步任务原子替换快照；应用镜像升级通过任务记录后只更新应用 desired 并交编排。
- **失败**：不得把同步容器动作偷偷变为无反馈后台任务，或让 GET 同步联系 Agent。
- **不变量**：通用 task 完成不代表应用 Job/runtime 收敛完成。
- **验证**：container/task cross-module tests。

## 14. 覆盖来源与缺口

主要取证来源：

- `docs/agents/modules/tasks-scheduler.md`、`applications.md`、`containerization.md`、`runtime-events.md`
- `internal/orchestrator/{model,state,planner,store,controller,observation,revision,backoff,trace}.go`
- `internal/modules/tasks/`、`internal/modules/runtimeevents/`、`internal/modules/applications/records.go`、`internal/modules/containers/tasks.go`
- 对应 `*_test.go` 与 `internal/integration/appdeploy/` 全链路场景
- `web/src/api/tasks.ts`、`systemEvents.ts`，`web/src/types/tasks.ts`、`systemEvents.ts` 与任务页面 model

已知缺口：

- Run 存储与 claim/Execute 已统一到 `event_runs` + Manager（`ENG-RUN-001`；`GAP-030` 已关）。诊断 Event（LogDB `events` + JSONL）不参与合并。
- 多进程共享 SQLite 下通用任务 `FirstActiveByConcurrencyKey` 缓存不提供一致性；当前合同只承认单进程优化，若引入多实例部署必须增加数据库级任务 claim/fencing 设计。
- runtime events 的满缓冲丢弃计数/可观测告警、批量失败重试策略当前未形成稳定对外合同；不得把日志必达作为验收前提。
- `/events` 与 `/logs` 没有后台自动轮询；其响应竞态、窄屏和无障碍行为仍缺少完整端到端覆盖。
- ~~`runtimeEventDetailRetentionDays` 和 `runtime_event_details` 是无效兼容遗留~~（已通过迁移删除，`GAP-026` 已关闭）。
- application runtime DTO 仍保留 lifecycle 命名兼容类型，但旧 CoordDB 表、dispatcher、deployment projection 已删除；后续改动不得据此恢复旧路径。
