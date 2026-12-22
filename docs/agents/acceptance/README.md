# Seamark 项目设计与验收规范

本目录是 Seamark 后续功能变更的规范性行为合同，用于替代按代码入口讲解实现方式的旧功能模块指引。它面向开发、评审和验收，不是用户操作手册，也不规定内部实现必须采用某个函数或文件结构。

## 1. 规范效力

- 文档中的“必须”“不得”“仅可”是强制验收条件；“应”表示没有充分理由不得偏离；“可”表示允许但不要求。
- 代码、测试与本规范不一致时，不得默认为代码正确。先确认产品意图：若行为错误则修改代码；若需求已合法变化则在同一改动中更新本规范。
- 每个带编号的条目都是独立可引用的验收项。编号一旦发布不得重用；删除能力时保留编号并标注“已废弃”及替代项。
- 示例不能削弱正文约束。未写明的边界按同类功能的全局契约执行。
- 本目录只描述可观察行为、数据与安全不变量、跨模块责任和验证结果；代码位置只作为追踪线索，不作为设计本身。

## 2. 验收项写法

每个新增或修改的功能必须在对应文档中至少明确：

1. 触发入口：页面操作、API、后台触发器、启动恢复或远端报告。
2. 前置条件：身份、权限、资源状态、依赖能力和输入限制。
3. 成功结果：响应、界面反馈、持久化变化、远端副作用和事件记录。
4. 失败结果：错误码/提示、是否允许重试、已产生副作用如何处理。
5. 边界条件：空数据、重复提交、并发、超时、刷新、重启和旧版本数据。
6. 验证点：能用自动测试、状态查询、任务/事件记录或构建产物证明的结果。

不得只写“支持新增/删除/编辑”或“调用某服务完成操作”。此类描述无法约束错误改动。

## 3. 全局完成定义

一次功能改动只有同时满足以下条件才可验收：

- `GOV-DOD-001`：改动涉及的所有既有验收项仍成立；有意改变的行为已在同一改动中更新条目及影响矩阵。
- `GOV-DOD-002`：新增页面、API、后台任务、配置、表或重要字段都有稳定验收编号，并在本索引中可定位。
- `GOV-DOD-003`：前后端共享的字段、枚举、分页、时间、错误语义一致；不得让前端通过猜测字符串弥补后端契约缺失。
- `GOV-DOD-004`：用户可见文案符合 `docs/agents/i18n-guide.md`，英文和简体中文状态按翻译状态文档同步。
- `GOV-DOD-005`：数据库变更具有从现存 alpha 数据升级的迁移路径；升级失败不得留下部分提交的结构或数据。
- `GOV-DOD-006`：远端写操作、删除、覆盖、密钥导出、恢复和证书替换等高风险动作具有显式确认、范围约束或服务端安全门。
- `GOV-DOD-007`：异步操作可追踪到任务、运行事件或协调 Job；成功提示不得早于服务端确认已接受并持久化操作。
- `GOV-DOD-008`：按影响范围使用根目录 `Taskfile.yml` 中的 `task test:*` 或 `task build:*` 验证；纯文档改动不运行测试或编译。
- `GOV-DOD-009`：新增失败路径不会泄漏密码、令牌、私钥、完整敏感环境变量、证书私钥或上传文件内容。
- `GOV-DOD-010`：删除/禁用/取消语义彼此区分；界面、API、后台处理和持久化结果不得混用。

## 4. 规范导航

| 改动范围 | 必读验收规范 |
| --- | --- |
| 全部改动、跨模块行为 | 本文、[架构、数据与 API](architecture-data-api.md) |
| 产品范围、端到端用户旅程、全局非目标 | [产品范围与端到端验收](product-scope.md) |
| 全局导航、慢网路由反馈、会话、布局、通用交互 | [界面外壳与交互约定](ui-shell-and-conventions.md) |
| 任一具体页面、页面首次加载或用户操作 | [逐页面验收](ui-pages.md) |
| 应用、挂载来源、应用文件、修订、部署、节点工作区布局、设施、存储共享、网络探测设施 `FAC-PRB-001..010`、指标设施 `FAC-MET-001..008`；规划失败 `APP-PLAN-001`、系统核实中 `APP-RUN-004` | [应用与设施应用](applications-and-facilities.md) |
| desired/observed、协调 Job、统一追加活动日志、任务、运行事件；规划失败隔离 `ORCH-PLAN-006`、启动稳定观察 `ORCH-CTRL-007`；RunEngine Phase A `ENG-RUN-001..005`、`ENG-RET-001`、`TASK-DISPATCH-001..003` | [协调、任务与运行事件](orchestration-and-tasks.md) |
| 容器、镜像、网络、卷、资源缓存与操作队列 | [容器与资源](containers-and-resources.md) |
| 登录、账号、运行时设置（分区写入 `SET-RUN-022`；指标保留/采集间隔/清理计划已移出，见 `SET-RUN-021`）、概览、系统版本 | [身份、设置与系统](identity-settings-system.md) |
| 凭据、服务器、Agent、SSH、UFW、Fail2ban、APT；Agent report 补报 `AGT-RPT-007`、网络探测上报 `AGT-RPT-008` | [服务器、安全与软件包](servers-security-packages.md) |
| DNS、ACME、自签名证书、密钥资产 | [DNS、证书与密钥资产](dns-certificates-key-assets.md) |
| 备份、恢复、维护模式、调试与诊断；清理数据进度/恢复/写入暂停 `DIAG-CLR-001..008`、`UI-DBG-007/008`；指标磁盘当前值/磁盘 IO `OBS-MET-007/008`、指标补报 `OBS-MET-009`、概览卡片数据 `OBS-OVW-005..007` | [备份、恢复与诊断](backup-restore-diagnostics.md)、[逐页面验收](ui-pages.md) |
| ORM、数据库模型、迁移与兼容 | [架构、数据与 API](architecture-data-api.md) |
| 测试入口、构建、容器和发布；Panel 进程日志 `ENG-LOG-001..009` 与产品读 API `ENG-EVT-001`、清空 `ENG-EVT-002`、事件通知长轮询 `ENG-EVT-011`（`/api/v1/events*`、`/api/v1/logs`、`/api/v1/notifications`；legacy `/api/v1/log-contexts*`） | [工程质量与发布](engineering-release.md) |
| 检查是否遗漏路由、API、表、后台行为或产物 | [项目覆盖基线](coverage-matrix.md) |
| 逐项核对全部主 Panel HTTP method/path | [API 路由逐项清单](api-route-inventory.md) |
| 核对当前实现尚未达到的合同，或修改触及实现/合同不一致 | [已知实现与验收差距](known-gaps.md) |
| 修改前端页面、组件或样式（组件复用、视觉变量、布局、交互模式、前端测试） | [前端组件设计规范](../specifications/frontend/INDEX.md)；视觉基线 [seamark-web.md](../specifications/frontend/seamark-web.md)（2026-12-17 起取代 WinUI 3/Fluent 方向，旧 [winui3-conformance.md](../specifications/frontend/winui3-conformance.md) 仅作历史参考） |

## 5. 变更影响矩阵

卡片式二级页面推广至凭据、证书/密钥、DNS、应用与设施（2026-12-22，纯前端 UI 组件/页面/样式/单测与验收/规范文档，无后端 API、ORM 表、权限、后台任务或前端路由路径变更）：共享 `Dialog` 新增 `variant="page"`、`headerActions` 与 `bodyFlush`，`modal.ts` 的 `handleCancel` 补充 `event.stopPropagation()` 防止嵌套 Esc 冒泡关闭外层卡片；将凭据详情（替换右侧 `Drawer`）、证书/密钥详情与 DNS 域名记录（替换页内 `inert` 层切换）、应用详情与创建/编辑（`ApplicationListView` 保持挂载并支持变更后静默刷新）、设施二级视图与入口代理规则编辑器（已知设施背后保持 `FacilityCatalog` 挂载）统一为 `xl` 居中浮卡式二级页面（`<768px` 恢复自然滚动）。见 [界面外壳与交互约定](ui-shell-and-conventions.md) §10 `UI-SHELL-039/041/057/058/059`、[前端组件设计规范](../specifications/frontend/INDEX.md) 与 [交互模型](../specifications/frontend/interaction-model.md)。

推送 tag 触发正式发布、`dev*` 分支手动构建并移除 `version.json`（2026-12-18，仅 CI workflow、版本来源与验收文档，无后端 API、ORM 表、前端路由、后台任务或 i18n 变化）：`.github/workflows/docker-release.yml` 改为 `push` 正式 tag `v<major>.<minor>.<patch>` 自动触发（校验 tag 指向 `main` 可达提交），正式构建使用该 tag 作为版本号，镜像与 manifest 验证通过后为同一 tag 创建 GitHub Release；`workflow_dispatch` 仅允许 `dev*` 分支手动触发 dev 通道构建，其他分支/标签在构建前拒绝；dev 版本以最高正式 tag 为基线追加 UTC 时间戳；移除根目录 `version.json`，工作流不再计算、生成或推送 tag；顶层 `contents` 降为只读，仅 `publish-manifest` 保留 `contents: write`。见 [工程质量与发布](engineering-release.md) `REL-VER-001..004`、`REL-CI-001/004/006` 与 [GitHub Actions 发布流程模块](../modules/release-workflow.md)。

视觉基线切换为 Seamark UI v1.1 与全新 React 19 `web/`（2026-12-17，纯前端整栈重写 + 验收/规范文档，无后端 API、ORM 表、后台任务或权限目录变化）：旧 `web/`（React 19 + Vite + Tailwind 4 的 Seamark 半成品迁移）原样归档为 `web-old/`（仅参考、不构建不测试、不修补不搬运），新 `web/` 从零采用 React 19 + Vite + React Router + Zustand，按 Seamark UI v1.1 重建设计变量、UI 组件库、布局外壳与页面。被取代的旧视觉/结构条款：`UI-SHELL-015`（侧栏 320/48 → 174/62px）、`UI-SHELL-020`（顶栏 52px；取消 Seamark 毛玻璃/Mica 视觉开关，外壳与卡片恒实色）、`UI-SHELL-026`（图标保持 Lucide 轮廓，统一经 `@/icons` 导出）、`UI-SHELL-052`（选中项去掉 3px 短竖条，改为浅品牌底 + 品牌文字 + 加粗）、`UI-SHELL-064`（去除 1200px 居中列，改为全宽 Page 24/16/14px 内边距）、`UI-SHELL-054/058`（旧 `ConsolePage`/`ListPage`/`MasterDetailLayout`/`TableDetailLayout` 模板由 `Page/PageHeader/PageBody/PageToolbar` + 页面族组件取代）与 `UI-AUTH-004` 登录脚注；功能、信息结构、导航入口与无障碍合同不变。详见 [界面外壳与交互约定](ui-shell-and-conventions.md) §10 变更记录、[视觉基线规范](../specifications/frontend/seamark-web.md)、[前端组件设计规范](../specifications/frontend/INDEX.md)、[项目覆盖基线](coverage-matrix.md) §1 与 [多语言翻译状态](../i18n-translation-status.md)。

备份 WebDAV 仓库新增虚拟 `latest/` 目录并移除目录内 `latest.*` 别名（2026-12-12，仅后端 WebDAV 文件系统、测试、i18n 文案与验收文档，无 API 路由、数据库表、后台任务或前端路由变化）：`/webdav/backups/latest/` 以零重复磁盘占用的虚拟只读目录列出 `system.panel-backup`（系统最新备份）与 `<slug>-<shortId>.app-backup`（每个有备份应用的最新一份），无对应归档时不列出该条目；`system/` 与 `apps/<slug>-<shortId>/` 不再暴露 `latest.panel-backup`/`latest.app-backup` 别名。见 [备份、恢复与诊断](backup-restore-diagnostics.md) `BKP-API-010`，测试见 `internal/modules/backups/unified_backup_test.go` 与 `internal/modules/webdav/handler_test.go`。

应用支持配置 Entrypoint 与 Workdir 及资源限制默认无限制提示（2026-12-10，跨后端/Agent/前端 + 验收与 i18n 文档，主 Panel 路由、ORM 表与前端路由均不变）：(1) `AppSpec`、`appruntime.Spec`、Agent `RuntimeSpec` protobuf（字段 22/23）与 Docker `createContainer` 新增可选 `entrypoint`（有序 argv）与 `workdir`（绝对 Linux 路径），默认留空时在 spec hash 与 Docker 创建请求中省略，不修改镜像原本的 `ENTRYPOINT`/`WORKDIR`；(2) 前端应用编辑页新增工作目录输入与 Entrypoint 参数列表（留空提示沿用镜像默认配置），并将 CPU/内存限制输入框占位符由示例数字改为「无限制」与「留空表示无限制」提示，加载/保存时将 0 与留空统一归一化为无限制并省略 `resources`。见 [应用与设施应用](applications-and-facilities.md) `APP-DEF-002`/`APP-DEF-003` 与 [逐页面验收](ui-pages.md) `UI-APP-014`。

GitHub Actions 缓存与容器打包层优化（2026-12-08，仅 CI workflow、`Dockerfile` 与验收/模块文档，无后端 API、ORM 表、前端路由、后台任务或 i18n 变化）：(1) 移除 `.github/workflows/docker-release.yml` 中 `package-image`（`runtime-from-artifacts`）无复用收益的 Buildx `type=gha` 缓存导入/导出及 `cache_scope` 矩阵字段，停止每次构建新增不可变 layer blob；(2) 移除串行 `prepare-go-cache` job，`.github/workflows/docker-release.yml` 与 `.github/workflows/ci.yml` 改为 `setup-go` 禁用内置缓存 + `actions/cache@v6` 拆分缓存：共享 `go-mod`（`go.sum` 键，发布流水线仅 `build-target-binary` `linux-amd64` 单写者写入、其余只读恢复）与按目标拆分的 `go-build`（Go 版本 + `go.mod`/`go.sum` 键）；(3) `Dockerfile` 的 `runtime-from-artifacts` 与 `runtime` 统一改为 `COPY --chown=panel:panel`（二进制附加 `--chmod=0755`），消除额外 `RUN chmod/chown` 造成的镜像层文件重复复制。见 [工程质量与发布](engineering-release.md) `REL-CI-002`、`ENG-BUILD-007` 与 [GitHub Actions 发布流程模块](../modules/release-workflow.md)。

SSH 凭据升级为通用「凭据」并移入系统菜单（2026-12-06，跨前后端 + 数据库/权限迁移 + 验收与 i18n 文档，主 Panel 路由 226、ORM 表 51 均不变）：(1) `credentials` 表新增 `usages_json`（默认 `["ssh"]`，支持多选 `ssh` / `image_registry`，`private_key` 类型不可用于 `image_registry`，被服务器引用时禁止移除 `ssh`）；`GET /api/v1/credentials` 支持 `?usage=` 筛选；服务器保存校验所选凭据具备 `ssh` 用途；(2) RBAC 权限目录拆分独立 `credentials` 分组（`credentials.view` / `credentials.manage`，替代 `servers.credentials.manage`，`servers.manage` 依赖 `credentials.view`），新增迁移 `migrate_credential_permissions` 平滑迁移存量自定义角色；(3) 主导航「SSH 凭据」更名为「凭据 / Credentials」并由「资产」组移入「系统」组，列表/详情展示适用场景徽标，表单支持多选适用场景，服务器选择凭据按 `usage=ssh` 过滤。见 [服务器、安全与软件包](servers-security-packages.md) `CRED-API-001..005`/`CRED-MIG-001`、[界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-014` 与 [多语言翻译状态](../i18n-translation-status.md)。

临时访问凭据优化（2026-12-06，跨前后端 + 数据库迁移 + 验收与 i18n 文档，主 Panel 路由 225 → **226**，ORM 表 51 不变）：(1) `access_credentials` 移除必填 `name`、新增可选 `note`（最多 200 字符，新增预迁移 `migrate_access_credential_name_to_note` 将旧 `name` 拷贝至 `note`）、`token_ciphertext`（XChaCha20-Poly1305 加密存储，同步补齐 `secretstore.hasEncryptedAssets` 对 `access_credentials`/`servers`/`runtime_settings` 密文的检查）与 `allow_secrets`（默认 `false`，控制临时凭据是否继承密码/密钥读取权限，关闭时自动剥离 `secrets.read`/`keyassets.export`）；(2) 有效期上限由 30 分钟提升至 **2 小时（7200 秒）**；(3) 新增 `GET /api/v1/access-credentials/{id}/token`（`Cache-Control: no-store`，仅常规会话允许本人重复查看活跃临时凭据密钥，拒绝临时凭据自身调用）；(4) `/account` 页面同步更新表单、列表与重复查看密钥弹窗。见 [身份、设置与系统](identity-settings-system.md) `ID-CRED-001..006`、[逐页面验收](ui-pages.md) `UI-ACC-002`、[API 路由逐项清单](api-route-inventory.md) 与 [多语言翻译状态](../i18n-translation-status.md)。

系统一级菜单重命名与备份/WebDAV 独立为系统页面（2026-12-06，纯前端 + 验收与 i18n 文档，无后端 API/数据库表/后台任务变更）：主导航第四分组标题由「设置 / Settings」更名为「系统 / System」（`layout.nav.system`）；将备份（`/backups`）与 WebDAV（`/webdav`）从设置页 Tabs 移出并作为「系统」分组下的独立页面（`/settings/backups`、`/settings/webdav` 保留兼容重定向；路由守卫与 `navModel` 新增 `anyPermissions` 支持 `/backups` 满足 `backups.export`/`backups.restore`/`settings.manage` 任一权限）；设置页顶部 Tabs 由 12 项收敛为 10 项。见 [界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-014`、[逐页面验收](ui-pages.md) `UI-SET-018` 与 [多语言翻译状态](../i18n-translation-status.md)。

近期新增前端页面惯例对齐与内容区空白处滚轮滚动修复（2026-12-05，纯前端 + 验收与规范文档，无后端 API/数据库表/路由/后台任务变更）：(1) 修复桌面端 overflow 页面在空白边距、页头、标签栏或内容列两侧滚动滚轮无法滚动的问题：`ConsolePage` 外层与正文滚动容器撑满全宽并在内部居中 1200px 内容列（滚动条贴视口右缘），同时在 `AppShell` `#main-content` 接入 `useContentWheelForward` 将非滚动空白区域的纵向滚轮事件转发给当前可见的主内部滚动容器（不抢占内部可滚动控件的原生滚动，跳过 `inert`/`aria-hidden`/隐藏子树）；`RoutePageFallback` 统一 `max-w-content`；(2) 设置页 `/settings/backups` 与 `/settings/webdav` 补齐 500ms 防抖自动保存（`useDebouncedAutoSave` + `AutoSaveStatus`，接入 `settings/index.tsx` 的 `cancel`/`dispose`，仅只写加密密码与 WebDAV 密码保留显式保存按钮），替换原始 `<Input type="number|time">` 为 `NumberBox`/`TimeOfDayInput`，仓库类型筛选改用 `ToggleButton`，加载失败改走就地错误态，修复 `InfoBar` 误用 `:message` 导致正文不渲染及 `EventsSection`/`BackupSettingsSection` 的 card-in-card；(3) 对齐 `maintenance`、`ContainerFileBrowser`、`access`、`account`、`forbidden`、`SshAccessTab` 的 Seamark UI token 与组件规范（清除不存在的 `bg-surface`/`bg-surface-subtle`/`bg-canvas`/`bg-*-soft` 与 `rounded-md` 并纳入 `tokenGuard.test.ts` 守卫，`ContainerFileBrowser` 改用共享 `Table`，`access`/`account` 改用 `width="content"`、单滚动层、就地加载错误态与 `:framed="false"` 避免 card-in-card，`forbidden` 修复 `EmptyState #actions` 插槽）。见 [界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-064`、[逐页面验收](ui-pages.md) `UI-SET-014`/`UI-SET-018`、[布局体系规范](../specifications/frontend/layout-system.md)、[统一交互组件模式](../specifications/frontend/interaction-patterns.md) 与 [多语言翻译状态](../i18n-translation-status.md)。

WebDAV 浏览器目录页与入口代理故障页 Seamark UI 视觉重做（2026-12-05，跨后端模板/Nginx 渲染 + 前端设置页 token 修正 + 验收文档，主 Panel 路由 225、ORM 表 51、前端路由与后台任务均不变）：(1) 重构 `internal/modules/webdav` 浏览器目录索引页（拆入 `dir_index.go`，接入 `PageStyleProvider` 与 `bootstrap/panel` 的 `webdavPageStyleBridge`），对齐 Panel Seamark UI / Seamark UI 视觉体系，自动同步 Panel 服务器端外观设置（`themeMode`/`mica`/`accent`/`background`）、面板语言与浏览器本地时区时间，增加顶栏返回面板入口、目录/归档/文件 Seamark 图标与 CSP `script-src 'nonce-...'` 约束，并修正 `WebDAVSettingsSection.tsx` 中未定义类 `bg-surface-subtle` 为 `bg-muted`；(2) 重做入口代理问题页 `internal/modules/facilityapps/errors/upstream-unavailable.html` 为中性 Seamark UI 风格（浅/深跟随访客浏览器系统，不耦合 Panel 后台外观与内网拓扑），`error_page` 覆盖 `502 503 504 @panel_upstream_unavailable`（不拦截源站 404/500），`@panel_upstream_unavailable` 启用 `ssi on` 并返回 `X-Request-Id: $request_id`，`log_format main` 追加 `req_id=$request_id`，页面展示按状态码区分的 502/503/504 原因、三段链路示意（浏览器 → 入口网关 → 源站服务）、请求 ID、本地/UTC 时间及重试与复制诊断信息按钮。见 [身份、设置与系统](identity-settings-system.md) `SET-RUN-027`、[应用与设施应用](applications-and-facilities.md) `FAC-RP-008` 与 [项目覆盖基线](coverage-matrix.md)。

PR CI 测试流水线、后端错误码中文翻译补齐、GAP-031/GAP-026 遗留清理与产品范围口径同步（2026-12-05，跨前后端 + CI + 验收文档）：(1) 新增 `.github/workflows/ci.yml`（最小权限 `contents: read`），仅在 `main` 分支的 PR/push 自动触发（支持 `workflow_dispatch` 手动触发），执行后端契约哈希生成、`go test ./...`/`go build ./...` 及前端 `npm ci` / `test:unit` / `build`；(2) 补齐 `internal/platform/i18n` 中多用户/RBAC/临时访问凭据（27 个错误码）与事件/日志/通知查询（15 个错误码）及 4 个 `not_found` 资源的中文映射，并移除废弃的 `overview_card*` 与 `invalid_runtime_event_detail_retention` 词条；(3) 关闭 `GAP-031`：移除 `internal/modules/observability/overview` 包、4 条 `/api/v1/overview*` 路由（主 Panel `method/path` 229 → **225**）、`OverviewCardConfiguration` 模型、服务器删除联动钩子与前端未消费的 `api/types/mocks/overview`，标记 `OBS-OVW-001..008` 已废弃；(4) 关闭 `GAP-026`：移除 `RuntimeEventDetail` 模型、`runtime_data_clear.go` 清理项与前端未使用 `settingsPage.runtimeEventDetailRetention` 词条，五库 ORM 注册表总数 53 → **51**（AppDB 45、LogDB 3、CoordDB 0、MetricsDB 1、SecurityDB 2）；新增一次性迁移 `drop_legacy_overview_card_configurations`、`cleanup_legacy_runtime_event_detail_retention` 与 `drop_legacy_runtime_event_details` 保障旧 alpha 库升级；(5) 同步 `product-scope.md` 中 `PROD-SCOPE-001` 与 `PROD-JOURNEY-001/002` 至多用户 RBAC 与初始化流程口径。见 [已知实现与验收差距](known-gaps.md)、[API 路由逐项清单](api-route-inventory.md)、[项目覆盖基线](coverage-matrix.md) 与 [多语言翻译状态](../i18n-translation-status.md)。

废弃表关联清理 + `events` 迁入 LogDB + `event_runs`/`application_revisions` 有界 GC（2026-12-04，纯后端 + 验收文档，无路由/前端/i18n 变化，ORM 表数保持 **53**（AppDB 46 / LogDB 4 / CoordDB 0 / MetricsDB 1 / SecurityDB 2），新增装配常驻 `tasks.CleanupWorker`）：(1) 删除已废弃的 `internal/modules/activity` 包、`internal/platform/activitylog` 账本建表/追加文件（`schema.go`/`append.go`）、`models.TaskLog` 死模型以及 `bootstrap/panel` 与 `runtime_data_clear.go` 中对 `activity_*`/`task_logs`/`jobs` 废弃表的关联和清理；(2) 将诊断进程索引 `events` 从 AppDB 迁入 LogDB（默认不随系统热备打包，旧 AppDB 中的 `events` 与 `log_contexts` 作为临时日志直接由迁移末尾裁剪丢弃，不搬迁历史数据），全链路读写（`asyncEvents`、`modevents.Service`、`applications.WithEventsDB`、`runtime_data_clear`）切换至 `LogDB()`，并新增 `events.Store.PruneRetained`（30 天 / 50000 行上限，保留 `running`）；(3) 修复 `tasks.CleanupWorker` 未启动缺陷并在 `bootstrap/panel` 纳入启动/停止与 Debug 清库暂停/恢复周期：`CleanupRetained` 改为 1000 行分批删除 24h 以上终态通用 Run，新增 `CleanupDeployHistory`（压缩终态 `application_deploy` 的 `desired_spec_json='{}'` 并按 7d/每实例最新 20 条清理，永远保留活跃行、`last_reconcile_job_id` 引用及存活实例最新 1 条），`insertRevisionWithExec` 不再把 `rendered_runtime_spec` 重复写入未使用的 `job_json`，新增 `CleanupApplicationRevisions`（压缩存量 `job_json='{}'` 并按每应用最新 5 条清理孤儿/旧修订，永远保留当前 generation、实例与活跃部署引用的修订）。见 [架构、数据与 API](architecture-data-api.md) §5、[编排、任务与运行事件](orchestration-and-tasks.md) `ENG-RET-001`、[备份、恢复与诊断](backup-restore-diagnostics.md) `DIAG-CLR-002`、[项目覆盖基线](coverage-matrix.md) §4–§5 与 [数据库与 ORM 模块](../modules/database-orm.md)。

ORM 改为「只保留已知表」+ 临时表统一前缀 + 迁移末尾删表（2026-12-04，纯后端数据库与 ORM 层 + 验收文档，无路由/前端/后台任务/i18n 变化，ORM 表 54 → **53**，移除 LogDB 遗留 `application_revisions` 模型并停建遗留 `activity_*` 表）：(1) `orm` 导出统一临时表前缀 `orm.TempTablePrefix`（`__tmp_`）与 `orm.IsTempTable`，所有 ORM 重建与手写迁移临时表统一采用此前缀（`__tmp_orm_rebuild_*`、`__tmp_facility_app_configs`、`__tmp_certificates`、`__tmp_dns_domains`），禁止模型使用该前缀；(2) `dropStaleTables` 改为「只保留已知表」策略——保留当前库模型表、`orm_meta`/`orm_migrations`、`sqlite_*` 与 `__tmp_*` 临时表，其余所有未知/遗留表（先删 FTS5 等虚表自动清理影子表，再按外键子表优先删普通表，被保留表引用或成环则记入 `Pending`）在破坏性模式下统一删除；列/索引级仍保留外部对象保护；(3) 新增 `orm.WithSkipDropTables(true)` 与 `orm.PruneUnknownTables`，`Store.Migrate` 在全部数据迁移与跨库拷贝（含 `log.db.application_revisions` → `app.db`）完成后于**最后一步**统一删表，自动清理历史残留的 `activity_events`/`activity_evidence_chunks`/`activity_*` 投影与 FTS 表、`application_lifecycle_*` 及旧 `log.db.application_revisions`。见 [架构、数据与 API](architecture-data-api.md) `DATA-MIG-005`/`DATA-MIG-006`/`DATA-ORM-001`/`DATA-ORM-007`、[项目覆盖基线](coverage-matrix.md) `COV-DATA-003` 与 [数据库与 ORM 模块](../modules/database-orm.md)。

WebDAV 从备份独立为只读多挂载源服务并支持 Panel 浏览器直接访问（2026-12-05，跨后端/前端/文档，主 Panel 路由新增 `PUT /api/v1/settings/runtime/webdav`（228 → **229**），ORM 表 53 不变、前端设置分区 11 → **12**）：(1) 新增独立模块 `internal/modules/webdav` 挂载于 `/webdav/`，预留多只读目录挂载源结构（当前内置 `backups` 挂载至 `/webdav/backups/`，完全兼容原有 TrueNAS SCALE / rclone 拉取路径与 `latest.panel-backup` / `latest.app-backup` 虚拟别名），保持严格只读（仅放行 `OPTIONS`/`PROPFIND`/`GET`/`HEAD`）、HTTP Basic Auth 与按 IP 失败锁定；(2) 新增浏览器直访支持——`GET`/`HEAD` 访问目录（`/webdav/` 及任意子目录）时返回自包含转义 HTML 目录索引页（裸目录路径 301 补尾斜杠），文件 `GET`/`HEAD` 与 `PROPFIND`/`OPTIONS` 仍由标准 WebDAV 处理；(3) WebDAV 配置从 `RuntimeBackupSettings` 独立为 `RuntimeSettings.webdav` 与 `PUT /api/v1/settings/runtime/webdav`（支持全局开关、独立凭据与按挂载源开关，旧 alpha 库 `backup.webdav*` 键启动自动兼容回退并在首次保存时迁移至 `webdav.*`）；(4) 前端设置页新增独立 `/settings/webdav` 分区（与 `/settings/backups` 并列，移除备份页内嵌 WebDAV 区块），提供根地址与各挂载目录的「复制」与「直接访问（新标签页打开）」入口及挂载源启停开关。见 [身份、设置与系统](identity-settings-system.md) `SET-RUN-027`、[备份、恢复与诊断](backup-restore-diagnostics.md) `BKP-API-010`、[逐页面验收](ui-pages.md) `UI-SET-018`、[API 路由逐项清单](api-route-inventory.md) 与 [项目覆盖基线](coverage-matrix.md)。

统一备份与还原系统重构（在线系统热备 + 应用持久化数据冷备 + 只读 WebDAV 外部拉取 + 下线停服导出维护模式，2026-12-03，跨后端/前端/文档，ORM 表 52 → **53**（新增 `backup_records`，`applications` 新增 `backup_enabled` 列），主 Panel 路由新增 `PUT /api/v1/settings/runtime/backups` 与 6 条 `/api/v1/backups*` 仓库路由并移除 `POST /api/v1/backups/export`（222 → **228**），独立挂载只读 `/webdav/backups/`，后台任务新增 `backup_system_run`/`backup_apps_run`/`backup_scheduled_run`，前端路由 `/maintenance/backup` 替换为 `/maintenance/restore`）：(1) 下线 `ExportApp` 与 `panel-init` `backup_export` 分支，系统备份改为正常运行态 SQLite `VACUUM INTO` 在线热备 + v2 流式分块 AES-256-GCM 加密（兼容 v1 读取），必须配置统一备份密码后方可运行；(2) 新增应用持久化数据备份（设置总开关 `backup.appsEnabled` + 应用级开关 `applications.backup_enabled`，默认关），通过内存级 TTL 协调抑制租约拦截 `CollectApplicationReconcileTasks`/`autoDrift` 实现「原地停容器 -> 流式拉取 -> 原地拉起」绝不触发重新部署；(3) 备份持久化存储于 `<dataRoot>/backups/{system,apps/<app>/}`（系统备份与还原均保护/排除该目录），支持最大历史备份数量立即清理、本地列表下载/删除/一键还原、单次上传 preflight `uploadId` 复用；(4) 挂载严格只读 Basic Auth WebDAV `/webdav/backups/`（含 `system/latest.panel-backup` 与 `apps/<app>/latest.app-backup` 虚拟最新别名，适配 TrueNAS SCALE Cloud Sync / rclone PULL）；(5) `RestoreApp` 移除硬编码英文 HTML，直接托管前端 React `/maintenance/restore`。见 [备份、恢复与诊断](backup-restore-diagnostics.md) `BKP-API-005..010`、`BKP-ARC-001..005`、`RST-API-001..008`、`RST-MNT-001..002`。

自定义事件等级与通知最低等级阈值（2026-12-03，跨后端/前端，主 Panel `method/path` 221 → **222**，ORM 表 52、前端路由 36 均不变）：新增 `internal/platform/eventpolicy` 维护 33 项去重后的权威过程事件目录（每项内置默认等级，参数变体与已退役任务键经别名自动映射）与进程内热更新策略；`logging.ProcessSpec` 支持 `EventKey` 按自定义覆盖解析有效等级（多态任务/部署失败态仍保底按错误记录）；`notifications.Hub` 按 `events.notifyMinLevel`（`debug|info|warn|error|off`，默认 `info`）动态过滤通知；新增分区设置端点 `PUT /api/v1/settings/runtime/events`（复用 AppDB `runtime_settings` KV 表），设置页新增 `/settings/events` 分区（第 11 项，含筛选、单项/全部恢复默认、实时通知状态徽标与 500ms 自动保存），`/events` 页头提供快捷入口，`EventNotificationBridge.tsx` 移除硬编码 `debug` 拦截。见 [身份、设置与系统](identity-settings-system.md) `SET-RUN-026`、[工程质量与发布](engineering-release.md) `ENG-EVT-011`、[逐页面验收](ui-pages.md) `UI-SET-017`、[API 路由逐项清单](api-route-inventory.md) 与 [项目覆盖基线](coverage-matrix.md)。

非 main 分支 GitHub Actions 改为仅手动触发编译（2026-12-03，仅 CI workflow 与验收文档，无 API/表/路由/后台任务变化）：`.github/workflows/docker-release.yml` 移除 `dev` 分支的 `push` 自动触发，保留 `main` 分支 `push` 自动发布并新增 `workflow_dispatch` 手动触发；所有非 `main` 分支手动执行均按 `dev` 通道构建并更新 `:dev` 标签、inspect 与清理旧包版本，共用 `docker-release-dev` concurrency group（可取消进行中的旧 dev 构建，不影响 `main`）。见 [工程质量与发布](engineering-release.md) `REL-VER-002`/`REL-VER-004`/`REL-CI-001`/`REL-CI-004`。

持久化数据流式下载修复与容器根目录只读文件浏览（2026-12-03，跨 Agent/后端/前端，主 Panel `method/path` 218 → **221**，ORM 表 52、前端路由 36 均不变）：(1) 修复应用持久化数据下载报错风险——Agent 侧新增流式 RPC `RuntimePersistentArchiveStream`（256 KiB 分块、10 分钟超时、移除只读打包的 `dockerWriteMu` 排他锁、缺失目录返回合法空 zip 不再 `MkdirAll(0700)`、容忍运行中临时文件消失与 `DT_UNKNOWN`/竞态软链），Panel 流式透传（去除 base64 往返、兼容旧 Agent 自动回退 unary）；(2) 新增直通运行中应用容器根目录 `/` 的只读文件浏览能力——Agent 通过 `os.OpenRoot("/proc/<pid>/root")` 实现零容器内依赖的 `RuntimeContainerListDir` 与 `RuntimeContainerReadFileStream`，主 Panel 新增 3 条只读路由 `GET /api/v1/applications/{id}/container-files{,/preview,/content}`（复用 `applications.view` 权限），前端详情页新增「容器文件」页签与只读预览/下载体验。见 [应用与设施应用](applications-and-facilities.md) `APP-LIFE-007`、`APP-RUN-006`、[API 路由逐项清单](api-route-inventory.md) 与 [项目覆盖基线](coverage-matrix.md)。

允许修改入口代理设施域名记录的域名（2026-11-30，跨前后端 + 验收文档，无新 API/表/路由/后台任务）：支持在单条入口代理配置记录编辑器内直接修改已有记录的 `domain`，`FacilityEditSession.RecordID` 保持源记录用于 CAS/rebase 与资产读取，`draft.domain` 承载目标域名；提交时在同一事务内原子更新 `reverse_proxy_routes.domain`（`version+1`）并迁移 `facility_static_assets.record_id`（磁盘按 `assetId` 寻址无需搬迁）、校验目标域名不与设施/应用路由冲突、在崩溃恢复与 DNS 同步中同时覆盖旧域名清理与新域名同步；`POST .../config-records/{recordId}/apply` 接受可选 `{serverIds}` 以覆盖改名且变更 origin 的新旧网关。主 Panel `method/path` 218、ORM 表 52、前端路由 36 均不变。见 [应用与设施应用](applications-and-facilities.md) `FAC-RP-002..005/010/011`、[逐页面验收](ui-pages.md) `UI-FAC-007`、[覆盖基线](coverage-matrix.md) 与 [多语言翻译状态](../i18n-translation-status.md)。

页面加载占位一致性与数据级粒度重构（2026-11-26，纯前端 + 文档）：统一所有页面/区块的首次加载占位为「固定框架、标题、页签、表头与字段 label 先行渲染，仅对动态数据占位，且骨架结构与当前真实 UI 严格对齐」。扩展 `PropertyList`/`RatioRing`/`DiskUsageChart`/`ChartCard`/`StatChip` 的 `loading` props 与 `Table` 骨架 `max-w-full`；重构概览、服务器/凭据/DNS/证书/应用列表与详情、权限与账号表格、应用实例卡、存储共享/指标/网络探测设施、设置页（新增 `RuntimeSectionSkeleton.tsx` 并对齐 `AppearanceSectionSkeleton.tsx`）、调试页及 `RoutePageFallback.tsx`，消除过时大块骨架与遮盖固定结构的 `LoadingOverlay`；无后端 API、数据库表、路由、后台任务或 i18n 文案变化（218/52/36 不变）。见 [界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-027`、[交互模型](../specifications/frontend/interaction-model.md) §6 与 [交互模式规范](../specifications/frontend/interaction-patterns.md)。

设施目录页卡片视觉重构与去冗余徽标/操作（2026-11-26，纯前端 + 文档）：重构 `FacilityCatalog.tsx` 与 `FacilityStat.tsx` 为更简洁的 Seamark UI 卡片布局（强调色图标块、标题与说明、内嵌 `bg-muted` 三列统计井道与底栏「管理设施」右对齐入口），移除每张卡片标题旁不再需要的类别（`xx设施`）、静态可用状态（`可用`）徽标以及目录级「同步网关 / 同步导出」按钮（`UI-FAC-002` 已废弃），并将入口代理卡片标题由「入口代理设施 / Entrance proxy facility」精简为「入口代理 / Entrance proxy」；无后端 API、数据库表、路由或后台任务变化（218/52/36 不变）。见 [逐页面验收](ui-pages.md) `UI-FAC-001`、`UI-FAC-002`、`UI-FAC-014` 与 [多语言翻译状态](../i18n-translation-status.md)。

右上角任务/事件通知气泡紧凑化（2026-11-26，纯前端，无 API/表/路由/后台任务/i18n 变化）：缩小 `ToastProvider` 宽度（360px → 280px）、内边距与字号（`text-caption`）、改为单行截断标题 + 内联状态/「查看日志」动作、容器间隙 `pointer-events-none` 减少遮挡、可见堆叠上限 4 → 3、停留时长收紧（4.2s/15s → 3.5s/6s）；`EventNotificationBridge` 仅展示标题与本地化状态（不再拼接冗长 `summary`），并按 `eventId` 原地更新同事件生命周期通知。见 [界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-056`/`UI-SHELL-065`、[交互模式规范](../specifications/frontend/interaction-patterns.md)、[覆盖基线](coverage-matrix.md)。

P0 安全加固与 Fail2ban 下线（2026-11-24）：(1) 维护模式中间件 `runtimeMaintenanceMiddleware` 改为仅在下游返回 `202 Accepted` 时触发 `BeginPause()`，修复未认证/无权限 `POST /api/v1/debug/clear-runtime-data` 造成永久 503 锁定；(2) 下线 Fail2ban 管理能力（移除 Agent 采集/配置实现、5 条 `/api/v1/servers/{id}/fail2ban*` 路由、2 个后台任务、`fail2ban_configs` 模型与前端视图，旧库通过一次性迁移 `drop_legacy_fail2ban_configs` 清理，主 Panel `method/path` 223 → **218**，ORM 表 53 → **52**）；(3) `POST /api/v1/auth/jwt-secret` 改为服务端 `crypto/rand` 随机生成 32 字节密钥，不再接受客户端自定义密钥，阻断非内置管理员借 `settings.security` 伪造令牌提权（`ID-SES-006`、`ID-SES-007` 已废弃）；(4) Agent `PersistentArchive` 使用 `os.OpenRoot` 并跳过符号链接与非普通文件、补齐大小与条目上限，`RestorePersistentArchive` 拒绝符号链接并限制解压总量；(5) Agent NFS 存储目录操作（`EnsureDirectory`/`ArchiveDirectory`/`DeleteDirectory`）补齐 `EvalSymlinks` 真实路径防软链穿越校验，UFW 2049 端口由全局放行改为按 `allowedHosts` 逐 IP 放行并自动清理旧全局规则。见 [身份、设置与系统](identity-settings-system.md)、[服务器、安全与软件包](servers-security-packages.md)、[API 路由清单](api-route-inventory.md)、[覆盖基线](coverage-matrix.md)。

仅安全软件包更新改为临时 APT Pinning 原生执行与前端类型区分（2026-11-24）：Agent 侧安全更新识别与执行统一改为临时 APT Pin 文件（无参 `apt-cache policy` 动态提取安全源 + Debian/Ubuntu/ESM 正则兜底设优先级 500、`a=now` 设 100、`version /.*/` 设 99，经 `-o Dir::Etc::Preferences=... -o Dir::Etc::PreferencesParts=-` 隔离运行 `apt-get upgrade --with-new-pkgs`），`PackageUpgradeRequest` 新增 `security_only`（可选能力 `packages-upgrade-security`），修复 Debian `label=Debian-Security` 误判与 Ubuntu `-updates` 覆盖 `-security` 漏判，支持内核新包且不污染 `Auto-Installed` 标记；前端软件包页明确区分「安全更新」「普通更新」「未验证」徽标，新增类型筛选与计数摘要。无 API/表/路由/后台任务数量变化（主 Panel `method/path` 221、ORM 表 53、前端路由 36 不变）。见 [服务器、安全与软件包](servers-security-packages.md) `PKG-API-011..013`。

全链路 UTC 时间与前端浏览器时区统一展示（2026-11-24）：后端 ORM 自动时间戳与时间扫描、迁移默认时间、stdout/stderr 结构化日志、事件/运行时事件/应用操作/概览时间查询参数、每日定时清理（03:00 UTC）、自动更新计划（`scheduleTime` 与按日去重）以及 Agent RPC/SSH 会话/CLI 输出全部统一为 UTC；前端以 `web/src/utils/datetime.ts` 为唯一时间格式化入口，统一按用户浏览器时区自动换算为 `yyyy-MM-dd HH:mm:ss`（自动识别并转换 Unix 秒/毫秒数字与纯数字串，绝不直接向用户暴露原始 Unix 时间戳），自动更新每日时间在浏览器时区与 UTC 之间双向自动换算，`DateTimeRangePicker` 复用统一格式并跟随应用语言。无 API/表/路由/后台任务数量变化（主 Panel `method/path` 221、ORM 表 53、前端路由 36 不变）。见 [架构、数据与 API](architecture-data-api.md) `ARCH-API-007`、[身份、设置与系统](identity-settings-system.md) `SET-RUN-023`。

独立进程内短时缓存模块（2026-11-23，纯后端平台模块 + 认证/权限接入）：新增 `internal/platform/cache`，只依赖标准库，提供短 TTL（默认 2s、上限 60s）、分片 LRU、单飞与 JSON helper；不集成 ORM/SQLite、不做自动失效、不持久化、不跨进程。认证/权限模块将 `Validate` 的密钥代数与会话投影（用户 + 角色 + 权限，不含密码哈希）缓存 2s，访问凭证复用同一投影；用户/角色/权限/代数/密钥写成功后立即清空，保证下一请求生效。无 API/表/路由/配置/后台任务/i18n 变化（主 Panel `method/path` 221、ORM 表 53、前端路由 36 不变）。见 [架构、数据与 API](architecture-data-api.md) `DATA-CACHE-001..011`、`ARCH-CON-006`、[身份、设置与系统](identity-settings-system.md) `ID-PERM-003`、[覆盖基线](coverage-matrix.md)、[后端核心](../modules/backend-core.md)；设计见 `tmp/sqlite-memory-cache-design.md`。

例行周期任务通知降噪 + debug 事件不进入通知（2026-11-20）：后端按任务定义 `Quiet` 把例行过程事实写入统一 `events` 的 `debug` 级（`package_refresh`、`image_refresh`、`image_unused_cleanup`、`panel_tls_reconcile`、`storage_share_reconcile` 新声明 `Quiet`，`server_agent_check` 原有），失败/可重试/blocked 仍为 `error`；通知 Hub 忽略 `level=debug` 过程事件，前端通知桥再做防御性过滤，右上角不再被每 5 分钟 Agent 巡检、每 30 分钟软件包/镜像刷新等刷屏。无 API/表/路由/后台任务/i18n 变化（主 Panel `method/path` 203、ORM 表 49、前端路由 31 不变）。见 [协调、任务与运行事件](orchestration-and-tasks.md) `TASK-REG-003`、[工程质量与发布](engineering-release.md) `ENG-EVT-011`、[界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-065`、[覆盖基线](coverage-matrix.md) §2 最新条目、[交互模型](../specifications/frontend/interaction-model.md) §5。

清理 Tailscale 时代遗留的 root+降权运行模型（2026-11-20）：容器回到“整体非 root、运行身份固定”的模型——两个 runtime target 末尾 `USER panel`，`/app/panel-init` 仅以同一身份做 PID 1 监督，不再 setuid/setgid、不再接受 `-panel-user`/`PANEL_INIT_PANEL_USER`；维护重启 socket 从 `<dataRoot>/run/panel-control.sock` 迁到 panel-init 进程私有运行目录（不落数据卷、不跨重启复用），`panelsupervision.ControlSocketPath` 改为 `ControlSocketFileName`。无 API/表/路由/后台任务变化（主 Panel `method/path` 194、ORM 表 49、前端路由 31 不变）；既有数据卷若由其他 uid 写入需一次性修正归属。见 [工程质量与发布](engineering-release.md) `ENG-BUILD-005`/`ENG-BUILD-009`、[覆盖基线](coverage-matrix.md) §2 最新条目、[部署说明](../../deployment.md)、[后端核心](../modules/backend-core.md)、[备份与恢复](../modules/backup-restore.md)。

右上角通知改为事件通知 + 阻塞错误 Dialog + HTTP 请求日志 debug（2026-11-19）：右上角 toast 只保留两类内容——后端过程事件的开始/成功/失败通知（长轮询 `GET /api/v1/notifications`、进程内内存通道、不读写数据库、`module=http` 的 HTTP 请求永不进入）与用户操作成功提示；用户当前阻塞操作失败改为全局错误 Dialog；页面/区块加载失败与后台自动刷新、自动保存失败改为就地状态；所有 `http request completed` 完成行统一 `debug`（含 4xx/5xx）。新增 `GET /api/v1/notifications` 路由，主 Panel `method/path` 202 → **203**，ORM 表 49、前端路由声明 31 均不变；无新后台任务类型、无新表/列/迁移。见 [界面外壳与交互约定](ui-shell-and-conventions.md) `UI-SHELL-065` 与 `UI-SHELL-020/022/031/032/056`、[工程质量与发布](engineering-release.md) `ENG-EVT-011`/`ENG-LOG-009`、[API 路由清单](api-route-inventory.md)、[覆盖基线](coverage-matrix.md)、[交互模型](../specifications/frontend/interaction-model.md) §5、[多语言翻译状态](../i18n-translation-status.md)。

下线早期新增的外部网络互联能力（2026-11-19）：删除 3 条路由（2 条服务器/设置侧收敛入口与 1 条设置分区写入），主 Panel `method/path` 计数 197 → **194**；服务器创建/更新/详情不再携带互联意图字段，详情删除对应子视图与表单开关，设置页删除该分区及其认证密钥/标签/应用重连/清除确认；`panel-init` 删除对应进程监管与控制面路由，容器不再要求额外的网络能力与设备，但仍以 root 作为 PID 1 降权运行 Panel 子进程；数据库删除 `servers` 三个旧列并由一次性迁移清理 `runtime_settings`/`servers.traits` 中的废弃键。见 [覆盖基线](coverage-matrix.md) §2 最新条目、[ARCH-API-009](architecture-data-api.md)、[API 路由清单](api-route-inventory.md)、[服务器、安全与软件包](servers-security-packages.md)、[身份、设置与系统](identity-settings-system.md)、[工程质量与发布](engineering-release.md)、[多语言翻译状态](../i18n-translation-status.md)。

应用页“容器日志”的实例选择、手动读取及请求隔离见 [APP-RUN-002](applications-and-facilities.md) 和 [UI-APP-007](ui-pages.md)。

应用同步动作（deploy/stop/restart）回执与 runtime 读取的请求内 Agent 调用边界见 [APP-RUN-001/005](applications-and-facilities.md)。

服务器连接代理模式（`direct` / `ssh_tunnel` / `socks5`）的字段、校验、成环与层数限制、删除隧道服务器后的派生失效、探测复用与 SSH/Agent 两条连接链路见 [SRV-PROXY-001..014](servers-security-packages.md)，表单、详情与 i18n 行为见 [UI-SRV-021..024](ui-pages.md)，表结构与加密说明见 [架构、数据与 API](architecture-data-api.md)。

进程事件 `/events`、诊断日志 `/logs`、按需读取与 `/activity`/`/operations`/`/tasks` 重定向见 [UI-EVT-004..007](ui-pages.md)、[UI-LOG-001..003](ui-pages.md)（`UI-ACT-*` 已废弃）。

磁盘使用率改为 5 分钟低频采样且只展示当前值、磁盘 IO 读写速率与指标弱网补报见 [OBS-MET-007..009](backup-restore-diagnostics.md)、[AGT-RPT-004/007](servers-security-packages.md)；首页概览已改为固定只读状态页（节点情况摘要 + 带 24h 历史条与上下行速率的服务器卡片，并行多接口取数，不再消费 `/overview` 卡片接口），见 [UI-OVR-001/013..019](ui-pages.md) 与 [GAP-031](known-gaps.md)；旧 `UI-OVR-002..012` 卡片条目已废弃。指标 bucket/latest 见 [OBS-MET-003](backup-restore-diagnostics.md)，探测 24h 历史见 [FAC-PRB-009](applications-and-facilities.md)。设施网络探测（`network-probe`）的配置、周期/包数/超时参数（`FAC-PRB-010`）、按目标聚合读取视图（`FAC-PRB-006` 的 `view=targets&history=1`）、结果与删除清理见 [FAC-PRB-001..010](applications-and-facilities.md)，设施详情与服务器概览的“所有服务器按目标聚合 + 24h 折线图”（无探测源/目标选择器）见 [UI-FAC-014..018](ui-pages.md)、[UI-SRV-025/027](ui-pages.md)（横向矩阵与选择器 UI 均已废弃，`UI-FAC-016`）；表结构与可空磁盘 IO 列、`network_probe_configs` 三参数列见 [架构、数据与 API](architecture-data-api.md)。

服务器详情一级 tab 收敛为 概览/系统/资源/网络与安全；概览合并原「概况」与「监控」，状态条与指标仪表盘同屏，系统内为 Agent/软件包，网络与安全内为 防火墙/Fail2Ban（网络探测子视图已移除，探测结果只在设施页与概览面板），子视图用 tab 内的下拉选择器切换，页面只保留一层 tab；旧一级 tab 深链保留别名，`tab=probes` 回落到防火墙。指标改按范围请求后端既有 `bucket` 桶聚合并展示坐标轴/图例/平均峰值/阈值/空档断线。见 [UI-SRV-002/008/009/017/018/019/020/025/026](ui-pages.md)、[UI-SHELL-062](ui-shell-and-conventions.md)；不新增后端 API、数据库表或后台任务。

CPU 指标图统计改为同时展示平均/最大/最小（2026-11-19）：服务器详情概览的 CPU 折线图 footer 统计由「平均/峰值」改为「平均/最大/最小」，内存、磁盘 IO、网络保持「平均/峰值」；`seriesStats` 新增 `minimum`，统计基于当前展示序列（1d/7d 为桶平均后的统计），无有效样本显示占位而非 0。见 [UI-SRV-026](ui-pages.md)、[前端交互模式规范](../specifications/frontend/interaction-patterns.md)、[覆盖基线](coverage-matrix.md)；不新增后端 API、数据库表、前端路由或后台任务。

网络、磁盘 IO、延迟与丢包统计改为同时展示平均/最大/最小（2026-11-19）：服务器详情指标区的内存、磁盘 IO 读写、网络 RX/TX 卡片与延迟/丢包历史卡 footer 统一展示平均/最大/最小值（双序列按读/写、RX/TX 分别给出），无样本显示占位；复用既有 `serversPage.metrics.average/maximum/minimum` 词条，不新增后端 API、数据库表、前端路由或后台任务。见 [UI-SRV-026/027](ui-pages.md)、[前端交互模式规范](../specifications/frontend/interaction-patterns.md)、[覆盖基线](coverage-matrix.md)。

指标图改为按时间桶的最小~最大阴影带并拆分磁盘/网络方向（2026-11-20）：后端指标 bucket 查询补充每桶原始采样的 min/max，网络探测历史桶改为累计平均/最小/最大（旧数据回退为 min=max=平均）；前端把磁盘读取、磁盘写入、网络接收、网络发送拆成独立卡片（加 CPU/内存共六图），CPU/磁盘/网络/延迟/丢包以平均线 + 最小~最大阴影带展示，tooltip 同时给出平均/最小/最大，统计摘要使用区间真实极值。指标设施与网络探测设施分别新增六项/两项警告阈值（`thresholds_json`，AutoMigrate 增列），超阈值的平均线与区间显示红色并保留阈值虚线，新增 `metrics_facility_threshold_invalid`/`network_probe_threshold_invalid`。网络探测设施的结果区取消独立滚动，与上方配置一起由页面正文滚动。见 [OBS-MET-003/004](backup-restore-diagnostics.md)、[FAC-PRB-009](applications-and-facilities.md)、[FAC-MET-003](applications-and-facilities.md)、[FAC-PRB-003](applications-and-facilities.md)、[UI-SRV-026/027](ui-pages.md)、[UI-FAC-018](ui-pages.md)、[前端交互模式规范](../specifications/frontend/interaction-patterns.md)、[覆盖基线](coverage-matrix.md)；不新增后端 API 路由、数据库表、前端路由或后台任务。

概览卡片历史条按配置阈值着色（2026-11-20）：概览页并行读取指标设施与网络探测设施配置，CPU/延迟/丢包历史条与当前值按配置阈值动态生成绿/黄/红区间（阈值为红色起点，黄色起点按默认区间比例自动推导），未配置或读取失败回退固定色阶。见 [UI-OVR-016](ui-pages.md)、[覆盖基线](coverage-matrix.md)。

PageHeader 中尺寸堆叠修复（2026-11-20）：`<wide` 时页头由横排改为纵向堆叠，标题/说明在上、actions 整行在下，修复概览页说明文字被整行 actions 挤压成竖排和大片空白。见 [UI-SHELL-018](ui-shell-and-conventions.md)、[布局体系规范](../specifications/frontend/layout-system.md)、[覆盖基线](coverage-matrix.md)。

服务器详情概览图标化与窄屏重排（2026-11-18）：概览摘要卡新增发行版标识（Ubuntu/Debian/Arch 等本地 vendored 图形 + 品牌色底）与架构标识（芯片图形 + 可读架构文案），磁盘当前值由进度条改为环形图（百分比 + 已用/可用/总量 + 采样时间），状态摘要改为图标化紧凑瓦片并重排手机宽度（<640px）布局；CPU/内存/磁盘 IO/网络与延迟/丢包的当前值与历史只保留在下方指标/探测面板，摘要卡不再重复文字摘要；仅消费详情响应既有 `os`/`architecture` 与指标响应既有 `diskCurrent`/`latest`，**不新增后端 API、数据库表、前端路由或后台任务**，标识为纯识别用途、不表达受支持或健康。见 [UI-SRV-002/008/028/029/030](ui-pages.md)、[UI-SHELL-013/018/062](ui-shell-and-conventions.md)、[OBS-MET-003/004](backup-restore-diagnostics.md)、[前端交互模式规范](../specifications/frontend/interaction-patterns.md)、[覆盖基线](coverage-matrix.md)。

概览顶部摘要区去方化（2026-11-18）：`/overview` 服务器卡片以上的两张摘要卡改为**开放状态总览头**（不套卡片表面、直接位于页面层），拆为节点情况/应用/容量三组，以留白与非对称栅格组织；节点在线率改为语义色环形占比 + 胶囊 KPI，应用改为总数 + 状态胶囊 + 互斥的启用/停用分布条，新增容量组（仅聚合在线且有样本节点：CPU 均值、内存/磁盘合计比例，无样本显示 `—` 与空环不伪造 0）；`DiskUsageChart` 抽取通用 `RatioRing` 薄包装并新增概览本地 `StatChip`；服务器卡片、页头操作行、请求批次、滚动逻辑与 `UI-OVR-016/017` 均不变，**不新增后端 API、数据库表、前端路由或后台任务**（194/48/31 不变）。见 [UI-OVR-014/020/021](ui-pages.md)、[UI-SHELL-026/048/064](ui-shell-and-conventions.md)、[前端交互模式规范](../specifications/frontend/interaction-patterns.md)、[布局体系规范](../specifications/frontend/layout-system.md)、[覆盖基线](coverage-matrix.md)。

失败运行日志与有界降级见 [ORCH-CTRL-008](orchestration-and-tasks.md)；设施逐节点部署、按需请求错误诊断见 [FAC-RP-012/013](applications-and-facilities.md)。

指标采集与保留从设置页移出为**指标设施**（`metrics`）：配置读写 `GET/PUT /api/v1/facility-apps/metrics`、采集节点选择与按节点下发、采集间隔对齐生效、保留清理、旧运行时设置播种与设置页移除、服务器删除配置修剪、失败语义见 [FAC-MET-001..008](applications-and-facilities.md)；设施目录与页面行为见 [UI-FAC-014/019](ui-pages.md)、[UI-SRV-008](ui-pages.md)、[UI-SET-002](ui-pages.md)；设置接口移除三项见 [SET-RUN-021](identity-settings-system.md)，容器上报间隔仍由 [SET-RUN-014](identity-settings-system.md) 约束；表/路由基线见 [项目覆盖基线](coverage-matrix.md)、[API 路由逐项清单](api-route-inventory.md)。

设施命名、布局与探测节拍（2026-11-17）：导航、路由标题与用户指南的用户可见产品名由「设施应用 / Facility Apps」改为「设施 / Facilities」（路由路径 `/applications/facility-apps` 不变）；网络探测与指标设施页把「范围」与「配置」上下堆叠为两个独立区域（范围在上、配置在下），服务器选择器改为紧凑网格；网络探测间隔改为分钟输入（1..60 分钟、默认 1，保存换算 `intervalSeconds=分钟×60`，Panel 校验范围 60..3600 秒），概览服务器卡片的镜像更新徽标改用镜像语义图标。无新增路由/表/后台任务，见 [UI-FAC-014/015/017/018/019](ui-pages.md)、[UI-OVR-017](ui-pages.md)、[UI-SHELL-014](ui-shell-and-conventions.md)、[FAC-PRB-003/004/010](applications-and-facilities.md)、[FAC-MET-003](applications-and-facilities.md)、[AGT-RPT-008](servers-security-packages.md)。

侧栏品牌区去装饰竖条（2026-11-17）：AppShell 桌面侧栏与移动抽屉品牌区左缘的 3px 品牌色装饰竖条已移除，品牌区仅保留图标/名称/折叠按钮；无新增路由/表/后台任务，见 [UI-SHELL-014](ui-shell-and-conventions.md)、[布局体系规范](../specifications/frontend/layout-system.md)。

Seamark UI 风格改版与服务器持久化外观（2026-11-17）：前端 token/动效/外壳/控件/模板改为 Seamark UI 观感（中性灰阶、Seamark 毛玻璃、4/8px 圆角、32px 控件、83/167/250/333ms 无上浮/无缩放动效、Page refresh 路由切换）；外观（明暗/Seamark 毛玻璃/9 强调色/背景图上传）改为服务器持久化：新增 `appearance_settings` 表（表 47→48）、6 条 `settings/appearance*` 路由（186→192）与 `<dataRoot>/appearance/` 文件目录，登录页走公开外观接口（仅模糊缩略图），localStorage 仅首屏缓存，旧 lighthouse/ocean 偏好首次登录一次性迁移；外观设置新增分区 `/settings/appearance`（路由声明 34→35）。P2 又把 14 个页面族的页面/分区表面统一为 Seamark UI token（卡片 `rounded-overlay` + `border-card-stroke`、行内元素 `rounded-control` + `border-divider`，清除 `rounded-2xl/xl/lg`、`bg-background`、静态阴影与 hover 位移；无新增 API/表/路由）。P3 统一图标与加载指示：本地 vendored lucide-react icons 兼容层 `@/icons`（52 文件迁移，MIT，见 `web/src/icons/README.md`）、Seamark UI `ProgressRing` 与 `Checkbox` primitive；仍无新增 API/表/路由。见 [SET-APP-001..012](identity-settings-system.md)、[UI-SHELL-017/020/021(已废弃)/026/047/048/049/052/063](ui-shell-and-conventions.md)、[UI-SET-013](ui-pages.md)、[视觉 Token 规范](../specifications/frontend/visual-tokens.md)、[布局体系规范](../specifications/frontend/layout-system.md)、[覆盖基线](coverage-matrix.md)。

设置写入拆分与设置页自动保存（2026-11-18）：运行时设置写入由整体 `PUT /api/v1/settings/runtime` 拆成 6 条分区子资源端点（含 `PUT /settings/runtime/general|security|certificates|agent|branding`），`GET /settings/runtime` 与完整 `RuntimeSettings` 响应不变，整体 PUT 删除；主 Panel `method/path` 计数 192 → 197（该口径包含其后整体下线的 3 条互联路由，当前基线 194，见 [覆盖基线](coverage-matrix.md) 与 [ARCH-API-009](architecture-data-api.md)），无数据库表/后台任务变更。设置页 general/security/certificates/agent/system（品牌+服务器变量）移除保存按钮，改为 500ms 防抖自动保存（分区串行、本地校验失败不发请求、成功仅状态指示、失败 toast+重试、语言即时切换与失败回滚、切 tab 不卸载、刷新取消待发），保留 JWT 重置、系统证书重置、清空事件与日志、备份导出/还原、外观上传/移除/恢复默认等动作按钮，外观分区仍走乐观即时保存。见 [SET-RUN-022](identity-settings-system.md)、[UI-SET-002/003/005/007/010/014](ui-pages.md)、[UI-SHELL-022](ui-shell-and-conventions.md)、[ARCH-API-009](architecture-data-api.md)、[AutoSaveStatus 模式](../specifications/frontend/interaction-patterns.md)、[覆盖基线](coverage-matrix.md)、[API 路由清单](api-route-inventory.md)。

入口代理自动更新、每域名传输开关与自定义指令（2026-11-19）：设置页新增「自动更新」分区，可配置应用更新/软件包更新（默认关、共用每日 `HH:MM`、软件包范围仅安全/全部、错过不补跑），自动更新协调任务按服务器串行执行并受应用与入口代理各自的对象级开关约束（`SET-RUN-023`、`TASK-PER-004`、`PKG-API-011`、`APP-IMG-003`、`UI-SET-015`、`UI-APP-024`）。入口代理镜像改为受管标签线补丁自动更新（每网关 target digest 进入 spec/identity 哈希、先拉后停、逐节点滚动、状态表 `facility_proxy_image_states`，`FAC-RP-014`）；设施新增全局参数与设置 API（80 策略/HSTS/自定义 http 指令/`imageAutoUpdateEnabled`，`FAC-RP-015`）；`reverse_proxy_routes` 新增每域名 `https_enabled/http2_enabled/http3_enabled/custom_server_directives`，设施域名与应用反代共用，HTTP/3 补齐 UDP 443 端口发布与 UFW 放行并移除全局 `http2/http3/ssl_early_data`（80 端口仅 HTTP/1.1），`FAC-RP-016`；http/server 自定义单行指令采用"同名覆盖、其余追加"（`FAC-RP-017`、`UI-FAC-020/021/022`）。数据库新增表 48→49 与 `applications`/`facility_app_configs`/`reverse_proxy_routes` 列；- 主 Panel 路由 194→198、后台任务类型新增 4 个、前端设置页分区 8→9；P1 再新增镜像回滚/恢复自动更新与“立即运行一次”3 条路由（198→201）；P2 新增 `PUT /settings/runtime/image-registry`（201→202，`SET-RUN-024`/`UI-SET-016`）。见 [项目覆盖基线](coverage-matrix.md)、[API 路由逐项清单](api-route-inventory.md)、[多语言翻译状态](../i18n-translation-status.md)。

镜像仓库重构与应用独立页（2026-12-06）：镜像仓库从设置页移至「应用」分组下独立页面 `/applications/registries`（`/settings/image-registry` 重定向），新增 `image_registries` 表（内置默认 `docker.io` 支持镜像加速、协议/TLS 跳过校验/自签 CA PEM、可选 `image_registry` 凭据），按最长路径边界前缀匹配；旧 `runtime_settings` `imageRegistry.endpoint/scheme` 自动迁移并清理；移除 `PUT /api/v1/settings/runtime/image-registry`，新增 `/api/v1/image-registries*` 6 条路由（226→231）与 `registries.view`/`registries.manage` 权限；Agent 协议 `DockerImagePullRequest`/`RuntimeReconcileRequest` 新增临时 `ImagePullOptions`，每次调用按需下发且 Agent 绝不落盘保存凭据或 CA（HTTP/自签 CA/跳过校验走无状态纯 Go Registry v2 + `/images/load`）。见 [UI-SET-016](ui-pages.md)、[UI-SHELL-014](ui-shell-and-conventions.md)、[API 路由清单](api-route-inventory.md)。

修改下列对象时，至少检查对应消费者：

| 被修改对象 | 必查消费者 |
| --- | --- |
| API 路径、方法、请求或响应 | `web/src/api`、`web/src/types`、Mock、页面、路由清单测试、对应域验收项 |
| 状态/错误枚举 | 状态徽标与筛选、重试/禁用按钮、i18n、任务和事件投影、旧数据解析 |
| 应用期望态或运行态 | orchestrator、Agent contract、容器观察、应用操作记录、`/events` 进程行、设施应用协调 |
| Server/Agent 能力 | 探测、部署、证书、指标、容器、软件包、应用调度、离线降级 |
| DNS 或证书 | 反向代理、应用内置变量、密钥资产引用、续签任务、删除引用检查 |
| 数据库模型 | 四库归属、迁移顺序、索引/约束、备份恢复、保留清理、旧版本升级 |
| 指标设施配置（采集范围/间隔/保留天数/清理计划） | Agent report stream 按节点下发、指标整点对齐与禁用节点跳过落库、metrics cleanup worker、指标查询与概览、设置页迁移播种、服务器删除修剪、i18n 与设施目录/详情页 |
| 运行时设置 | 启动加载、热更新范围、后台调度器、认证、TLS、前端表单与公开品牌接口 |
| 用户可见文本 | 中英文 key、后端错误翻译、默认/回退语言、翻译状态 |
| 构建产物或版本 | Panel、panel-init、全架构 Agent bundle、前端静态资源、镜像健康检查、发布标签 |

## 6. 需求追踪与评审

- `GOV-TRACE-001`：实现提交或评审说明应引用本目录中的验收编号；一个实现可满足多个编号，但不得以单个模糊编号代表整个模块。
- `GOV-TRACE-002`：自动测试名称或注释应能反查关键验收编号；无法自动化的项需说明人工观察点和无法自动化的原因。
- `GOV-TRACE-003`：修复回归问题时必须新增或收紧能阻止同类回归的验收项，并增加相应测试；不得只记录具体事故现象。
- `GOV-TRACE-004`：兼容性例外必须写明适用版本/数据形态、退出条件和失败时行为，禁止永久性的无边界兼容分支。
- `GOV-TRACE-005`：任何“暂不支持”的操作必须在 UI 和 API 中表现为不可用或明确拒绝，不得静默部分执行。

## 7. 明确非目标

- 本规范不教授终端用户如何部署或使用 Seamark；用户材料仍位于 `docs/user-guide*` 与 `docs/deployment*`。
- 本规范不固定私有函数、目录拆分或具体 SQL 写法，只固定可观察结果和不可破坏的不变量。
- 设计提案只有在被本目录吸收并与现有行为对齐后才具有验收效力；`docs/design` 中的历史方案不自动成为当前合同。
