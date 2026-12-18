# 前端模块（`web/`）

> 状态：2026-12-17 起，前端为全新 `web/`（React 19 + Vite + React Router + Zustand，Seamark UI v1.1 视觉基线）；旧前端（React 19 + Vite + Tailwind 4 的 Seamark 视觉迁移半成品）原样归档在 `web-old/`，只读参考，不构建、不测试、不作验收证据、不修补不搬运。本文件描述当前代码结构与非规范性约定；组件/样式规则以 [前端组件设计规范](../specifications/frontend/INDEX.md) 为准，业务行为合同以 [验收规范索引](../acceptance/README.md) 中对应编号为准。

## 技术栈与目录

- 运行时依赖：`react` 19、`react-dom`、`react-router-dom`、`zustand`、`lucide-react`（经 `web/src/icons/index.ts` 统一导出）、`echarts`、`@codemirror/*`、`yaml`、`clsx`。无 Tailwind（由 `tokens.css`/`base.css` 语义变量与手写 CSS 取代），不要引入第二套图标库、图表库或 UI 框架。
- `web/src/main.tsx` → `web/src/app/App.tsx`：应用根组件组合 i18n、`ToastProvider`、`ErrorDialogHost`（挂在路由内容之上）与路由；`App.tsx` 内部的挂载关系以源码为准。
- `web/src/app/`：`router.tsx`（静态路由表，约 40 个 `<Route>`，含 `/login`、`/setup`、`/maintenance/restore`、`/forbidden` 及 AppShell 内页面）、`navigation.ts`（导航分组/路由元数据来源）、`pageLoaders.ts`（懒加载映射）、`lazyPage.tsx`（`React.lazy` + `RoutePageFallback`）。`pageLoaders` 与 `router` 必须成对更新。
- `web/src/components/layout/`：`AppShell.tsx`、`NavList.tsx`、`navModel.ts`、`Page.tsx`、`routeMeta.ts`、`RoutePageFallback.tsx`、`AppearanceFlyout.tsx`、`BrandMark.tsx`、`EventNotificationBridge.tsx`、`shell.css`、`page.css`、`route-fallback.css`。
- `web/src/components/ui/`：共享 UI kit（barrel：`index.ts`，样式：`ui.css`）——`Button`/`IconButton`/`Spinner`、`Input`/`Textarea`/`Select`、`FormField`、`Checkbox`/`Switch`/`RadioGroup`、`SearchInput`、`SegmentedControl`、`Tabs`、`Pagination`、`Table`/`TableEmptyRow`、`Badge`/`StatusBadge`、`InfoBar`、`ProgressBar`/`RatioRing`、`PropertyList`、`EmptyState`、`Skeleton`、`Dialog`、`ConfirmDialog`、`Drawer`、`Popover`、`Menu`、`ToastProvider`/`useToast`、`errorDialog.tsx`（`useErrorDialog`/`ErrorDialogHost`/`emitErrorDialog`）、`Chart`、`CodeEditor`（含 `codeEditorLanguage.ts`）、`statusTone.ts` 等；实际导出以 `index.ts` 为准。
- `web/src/styles/`：`tokens.css`（唯一视觉 token 真源，9 个 `[data-accent]` 强调色）、`base.css`（环境背景 aurora/dusk/mist/slate、实色外壳、焦点/对比度/减少动效基线）。没有 `main.css`，也没有 Tailwind 工具类；`tokens.css` + `base.css` 由 `main.tsx` 引入（`appearance.test.ts` 也直接读取两者）。
- `web/src/design/appearance.ts`：外观偏好解析、首屏缓存、服务器同步与 `<html>` data 属性应用；`web/src/api/appearance.ts` 管接口。
- `web/src/pages/`：页面族目录（`overview`、`credentials`、`servers`、`applications`、`facilities`、`registries`、`dns`、`certificates`、`events`、`logs`、`debug`、`settings`、`account`、`backups`、`webdav`、`access`、`auth`、`maintenance`、`forbidden`、`not-found`；`activity` 仅保留重定向模型）。各页自有模型/组件/样式与测试就近放在页面族目录内。
- `web/src/api/`：按领域拆分的 typed client（`client.ts` 提供统一请求、认证头与 envelope 解析；`taskWait.ts` 等辅助）；`web/src/types/` 为共享类型；`web/src/mocks/` 为 Mock 层（`browser.ts` 拦截 `/api/v1`）；`web/src/stores/session.ts` 为会话 store；`web/src/hooks/`（`useDebouncedValue`、`useMediaQuery`、`index.ts`）与 `web/src/composables/`（`useContentWheelForward`、`useOverlayBehavior`，后者当前仅供归档/旧实现参考，新浮层用 `components/ui/modal.ts`）；`web/src/utils/`（`cn`、`datetime`、`focus`、`metrics`、`cssColor` 等）；`web/src/features/` 为空目录（预留，不承载现有页面）；`web/src/i18n/`；`web/src/test/setup.ts`。
- `web-old/`：旧前端完整源码存档（React 19 + Vite + Tailwind 4 的 Seamark 半成品迁移：`views/`、`composables/`、`components/shell|patterns|templates`、`styles/main.css`、`main.tsx` 入口保留原样）。新代码、文档路径、测试和验收证据都不得再指向它。

## 外壳、导航与路由

- `AppShell` 提供左侧导航 + 顶部 52px 栏 + 主内容区；桌面展开侧栏 174px、紧凑 62px，`<1024px` 改抽屉。导航分组/顺序、权限过滤、深链 `aria-current`、跳过链接与焦点移交由 `navigation.ts`/`navModel.ts`/`NavList.tsx` 负责，详见 [layout-system.md](../specifications/frontend/layout-system.md) 与 `UI-SHELL-*`。
- 路由从 `router.tsx` 的静态表出发：公开页（`/login`、`/setup`、`/maintenance/restore`）不套 AppShell；认证/首次改密/权限守卫在路由或 `AppShell` 层完成，未授权进入 `/forbidden`；`/maintenance/backup` 旧地址不再是有效路由。不要恢复旧 activity 双视图或已删除的 `/resources/*` 路由，资源/安全能力在服务器详情内。
- 页面级懒加载统一走 `lazyPage.tsx` + `pageLoaders.ts`；非页面壳错误/兜底由 `RoutePageFallback.tsx`、hook 错误边界与路由 `errorElement` 处理（以 `router.tsx` 实际配置为准）。
- 设置页单路由 `/settings/:section` + 顶部 `Tabs`，`/settings` 重定向 general；扫码登录/首次改密等独立页由 `pages/auth/` 的 `AuthLayout`/`LoginPage`/`SetupPage` 承担。

## 数据、状态与 API 约定

- `api/client.ts` 统一处理 `/api/v1` 请求、`Authorization: Bearer` 注入、`skipAuth`（登录、公开品牌/外观等）、JSON envelope、错误归一化与超时/取消；业务模块不得绕过 client 直接 `fetch`（blob/下载边界使用既有 `download.ts`/`authHeaders` 辅助）。
- 会话：token 的持久化、恢复、过期/401 处理、`passwordChangeRequired` 跳转在 `stores/session.ts` 与 `app/App.tsx`/`router.tsx` 协同；`activityRedirect.ts`/`activityReference.ts` 只处理活动深链解析。
- 列表/刷新业务约定沿用验收合同：搜索 `q` 变化回到第 1 页；刷新如触发后台任务须等待其收敛并保留旧数据；列表/区块加载失败在就地错误态 + 重试，不清空整页；已有数据刷新时保留旧行；未知/无样本显示 `—`，不伪造 0%。`ListPage` 在 API 层仍是分页响应类型名（`items/total/page/pageSize`），不是页面模板。
- 操作/任务与风险反馈沿用 `interaction-model.md`：用户主动阻塞动作失败 → 全局错误 Dialog；页面/区块加载、自动刷新、自动保存失败 → 就地状态 + 重试；右上角 Toast 仅事件通知与成功/信息提示（事件 `failed` 终态为带「查看日志」的断言型 alert toast，不弹 Dialog；`eventNotice` 标记仅通知桥可用）；事件通知由 `EventNotificationBridge` 长轮询 `/api/v1/notifications`。
- 详情/选中态与分页/筛选参数进 URL search params（各页面族实际参数名以源码与 `ui-pages.md` 为准：如 `?server=` + `?tab=`/`?subtab=`、`?selected=` 等）；打开详情用 `push`、关闭用 `replace` 以保留回退。
- 编辑态：`ApplicationEditorView` 等使用 `beforeunload` + 站内跳转 `ConfirmDialog` 保护未保存修改；无全局路由 blocker。凭据/服务器等的凭据字段共享 `pages/credentials/credentialForm.ts` 或 `pages/servers/credentialForm.ts` 的校验/负载逻辑。

## 页面族现状（2026-12-17）

- **概览**（`pages/overview/`）：固定只读状态总览 + 服务器卡片网格；`OverviewPage.tsx` 用 `SummaryHeader`、`ServerCard`、`MetricCell`、`HistoryStrip`、`StatChip`；`model.ts` 为纯逻辑；`useAutoRefresh.ts` 为共享自动刷新（`panel.autoRefresh`，默认 10m；off/10m/30m/1h）。旧可编辑 6 列仪表盘已不存在。
- **服务器**（`pages/servers/`）：`ServersPage` 列表 + `ServerFormDialog` + `ServerDetailDialog`（`?server=`，`?tab=`/`?subtab=`）；详情 tab：`OverviewTab`（含 `MetricsPanel`、`ProbeOverviewPanel`、`OverviewSummary`）、`AgentTab`、`PackagesTab`、`ContainersTab`、`ImagesTab`、`NetworksTab`、`VolumesTab`、`FirewallTab`、`SshAccessTab`；纯模型 `model.ts`、`metricsModel.ts`、`resourceModel.ts`、`securityModel.ts`、`probeSummary.ts`；页面域图表/标识 `MetricChart`、`ChartCard`、`OsMark`/`osMarkModel.ts`/`osMarkData.ts`、`ArchitectureMark`。防火墙/Fail2Ban 在安全 tab 内以下拉/子视图切换（不嵌套 Tabs）；资源页与安全页独立实现已删除。
- **凭据**（`pages/credentials/`）：列表 + 表单/详情对话框；凭据类型裁剪、编辑留空不更新 secret、引用计数与删除预检沿用 `CRED-*` 合同；`credentialForm.ts` 被页面与服务器快捷创建共用。
- **应用**（`pages/applications/`）：`ApplicationsPage` + `ApplicationListView`/`ApplicationEditorView`/`ApplicationDetailView`、`applicationEditorDialogs.tsx`、`ApplicationLogsDialog`、`ContainerFileBrowser`、`assetFileManager.ts`、`localAssets.ts`、`archivePath.ts`、`templateLanguage.ts`、`model.ts`、`breadcrumbs.ts`；未保存离开保护用 `beforeunload` + `ConfirmDialog`。
- **设施**（`pages/facilities/`）：`FacilitiesPage` + `FacilityCatalog`/`FacilityLayout`/`shared.tsx` + `ReverseProxyFacility`（含 `ReverseProxyRecordEditor`）、`StorageShareFacility`、`MetricsFacility`、`NetworkProbeFacility`（后两者复用 `pages/servers/MetricChart`）。`/applications/facility-apps` 独立入口保留。
- **注册表**（`pages/registries/`）：`RegistriesPage` 用 `Table` + `Drawer` 详情（`?selected=`），未保存修改 `ConfirmDialog`。
- **DNS / 证书**（`pages/dns/`、`pages/certificates/`）：页面 + 对话框（`DnsDialogs`、`CertificateDialogs`、`SecretRevealDialog`、`assetImportEditor.ts`、`formHelpers.ts`、`model.ts`）；证书域名/自签/密钥资产入口与导入编辑沿用 `ui-pages.md` 的 `UI-DNS-*`/`UI-CERT-*`。
- **事件 / 日志**（`pages/events/`、`pages/logs/`）：`EventsPage` + `EventDetailDialog`/`eventsModel.ts`；`LogsPage` + `LogDetailDialog`/`logsModel.ts`；日志页按需读取 events，默认 `level=info,warning,error`，手动刷新与游标分页，不使用旧 `PaginationBar`（新 `Pagination` 仅适用于有限 `total`；日志游标页应隐藏摘要/页码，不伪造总数）。
- **设置**（`pages/settings/`）：`SettingsPage` + `SettingsPrimitives.tsx`（`SettingsSection`/`SettingsCard`/`AutoSaveStatus`/`FieldError`/`useAutoSaveLabels`）+ `useDebouncedAutoSave.ts` + `validation.ts`；分区：general、appearance、events、security、certificates、agent、auto-update、system-certificates、system；`EventsSection`、`components/WebDAVSettingsSection.tsx`、`components/BackupSettingsSection.tsx`、`components/SecretRevealDialog.tsx`、`AppearanceSection.tsx`。外观保持乐观即时保存，其余分区 500ms 防抖自动保存；显式危险/重置/备份动作保留按钮。
- **账户 / 访问 / 认证 / 维护 / 调试**：`AccountPage`；`AccessPage` + `AccessDialogs`/`model.ts`（`/access/:section?`，权限目录/用户/角色与审计等，具体以 `UI-ACCESS-*`/验收合同为准）；`LoginPage`/`SetupPage`/`AuthLayout`；`MaintenancePage`（`/maintenance/restore` 灾备恢复，`api/maintenance.ts`）；`DebugPage` + `ClearRuntimeDataDialog`/`useRuntimeCleanup`；`BackupsPage`（`/backups`）、`WebdavPage`（`/webdav`）为独立页壳的只读/下载入口；`forbidden`、`not-found` 极简页。
- **旧路径归档**：`web/src/views/**`、`web/src/components/shell/**`、`components/patterns/**`、`components/templates/**`、`web/src/composables/useAutoRefresh.ts`、`useDebouncedAutoSave.ts` 等只存在于 `web-old/`。历史验收/覆盖条目里出现的这些路径是当时记录，不得作为新实现入口。

## 外观与国际化

- 外观：真源为服务器 `GET/PUT /api/v1/settings/appearance`（以及背景上传/删除端点；登录页用 `/settings/public-appearance`），`localStorage['panel.appearance.cache']` 只作首屏缓存。默认 `system`/`blue`/`none`；主题 `system|light|dark`，9 个强调色经 `[data-accent]`，背景 `none|preset|image`，4 个预设 `aurora|dusk|mist|slate`。旧 `mica` 字段/`data-mica` 与 `--panel-mica-thumb` 仅为数据兼容保留，新 UI 无毛玻璃开关与效果；旧 `lighthouse`/`ocean` 仅一次性迁移。DOM 写入由 `design/appearance.ts` 的 `applyAppearanceToDocument()` 负责（`data-theme`/`data-accent`/`data-background`/`data-preset`/`data-mica`、`color-scheme`）。
- i18n：入口 `web/src/i18n/index.ts`（基础 `en`/`zh-CN` 词条 + 可插拔增量），功能域词条在 `web/src/i18n/messages/*.ts`（13 个模块：access、applications、certificates、common、credentials、dns、facilities、operations、overview、registries、servers、settings、ui），由 `extra.ts` 的 `import.meta.glob` 汇总。界面语言保存在 `localStorage['panel.locale']` 并以服务器 `runtime.language` 为准；`setLocale` 写 localStorage 与 `<html lang>`；组件用 `useI18n()` 的 `t()`/`formatDateTime` 等；`keyCoverage.test.ts` 守卫字面量 key 两语言齐备。规范与统计见 [i18n-guide.md](../i18n-guide.md) 与 [i18n-translation-status.md](../i18n-translation-status.md)。

## 测试与验证

- 命令（详见 [testing.md](../specifications/frontend/testing.md)）：`task test:web`（当前只跑 `test:web:unit` → `npm --prefix web run test:unit` → `vitest run --config vitest.unit.config.ts`）、`task build:web`（`tsc --noEmit -p tsconfig.json && vite build`）、`task run:web:test`（Mock 模式）。纯文档改动不运行测试/构建。
- 2026-12-17 13:29 收口验证（代码全部落盘后由收口方运行；含 390px 设置页 9 个页签换行与服务器列表 `<768px` 卡片修复）：`task test:web` 退出 0，**62 个测试文件 / 429 个用例全部通过**；`task build:web` 退出 0（tsc + `vite build`）。日志：`tmp/web-rewrite/test-web-card-final.log`、`tmp/web-rewrite/build-web-card-final.log`（另有 `test-web-servers-card.log`、`test-web-tabs.log`、`build-web-tabs.log` 等早期同口径记录）。
- 2026-12-17 21:44 备份/维护恢复 Mock 补齐后收口：新增 `web/src/mocks/backups.ts`、重写 `web/src/mocks/maintenance.ts`、扩展 `web/src/mocks/browser.ts`，并新增 `web/src/mocks/backups.test.ts`（8 例）；`task test:web` 退出 0，**63 个测试文件 / 438 个用例全部通过**；`task build:web` 退出 0。日志：`tmp/web-rewrite/test-web-backup-mock.log`、`tmp/web-rewrite/build-web-backup-mock.log`；能力与种子说明见 `docs/agents/specifications/frontend/testing.md` 的 Mock 体系章节与 `tmp/web-rewrite/reports/mock-backup-maintenance.md`。仅 Mock 层变化，生产 API/路由/表/后台任务未变。**2026-12-18 10:46 Mock 持久化修复后最终收口**：浏览器 Mock 入口 `installMockApi({ persist: true })` 以 `sessionStorage['panel.mock.state']` 跨整页维护跳转保留备份/维护状态（默认测试安装不持久化并清空快照），还原完成/清除待处理后旧维护 token 失效；`backups.test.ts` 9 例；`task test:web` 退出 0，**63 个测试文件 / 439 个用例全部通过**；`task build:web` 退出 0；真实 headless Chrome 1440×900 中文深色冒烟走通「配置备份密码 → 立即备份系统 → 确认还原 → 整页维护登录 → 提交密码 → 自动回概览」。日志：`tmp/web-rewrite/test-web-backup-mock2.log`、`tmp/web-rewrite/build-web-backup-mock2.log`、`tmp/web-rewrite/mock-backup-smoke.log`；证据与限制见 `tmp/web-rewrite/reports/mock-backup-maintenance.md`。收口时的 mock + headless Chrome 巡检日志：`tmp/web-rewrite/audit-tabs.log`（另见 `audit-final.log`）；服务器列表窄屏卡片实测：`tmp/web-rewrite/servers-mobile.mjs`、`servers-mobile.log`（390/320px × 浅/深色无溢出/错位/裁切，截图 `screens/servers-390-card-light.png` 等）。**2026-12-18 11:22 最终收口**：补齐 `components/ui/__tests__/toastPolicy.test.ts`（7 例，静态守卫 + `eventNotice` 仅通知桥可用）与 `components/layout/__tests__/EventNotificationBridge.test.tsx`（10 例）；修复事件通知 `failed` 终态被弹成阻塞错误 Dialog（`Toast.tsx` 新增 `ToastInput.eventNotice`，通知桥传 `true`，渲染为 `ui-toast--danger` + `role="alert"`，不弹 Dialog）与 `isAbortError` 跨 realm 判定；`task test:web` 退出 0，**65 个测试文件 / 456 个用例全部通过**；`task build:web` 退出 0（`tsc --noEmit` + `vite build`）。日志：`tmp/web-rewrite/test-web-final.log`、`tmp/web-rewrite/build-web-final.log`。
- 真实浏览器 / E2E / axe / 多断点截图回归当前未建立，也未验证；jsdom 单测只证明结构与交互语义。更细的测试布局与覆盖基线见 `testing.md` 与 `docs/agents/acceptance/coverage-matrix.md`。

## 约束

- 仅复用 `components/ui`、`components/layout` 与页面族既有组件；新增/调整可复用组件、token、交互模式须按 `seamark-web.md` 的 SM-08 同步规范、索引与本文件。
- 不得把旧 WinUI/Fluent/Mica、`--panel-*` token、`surface-card`、`h-control*`、Tailwind 类、`ConsolePage`/`ListPage`（作为页面壳）/`TableDetailLayout`/`MasterDetailLayout` 等 `web-old` 半成品写法带回新代码；历史文档段落只作历史记录。
- 修改用户可见文案遵守 `i18n-guide.md`；修改页面/交互同步更新对应 `docs/agents/acceptance/` 合同与覆盖基线。
