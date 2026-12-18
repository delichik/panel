# 前端测试规范

> 测试基座：Vitest 5 + jsdom 25 + `@testing-library/react` 16 + `@testing-library/jest-dom` + `@testing-library/user-event`。组件测试使用 `render` / `renderHook` / `screen` / `fireEvent` / `userEvent`。旧测试与旧 E2E 用例未迁移，按新 `web/` 的 React 19 + 自研 UI kit 页面重建；`web-old/` 不构建、不测试。

## 命令

| 命令 | 用途 |
| --- | --- |
| `task test:web` | 前端测试聚合入口；当前只委托 `task test:web:unit`（无 E2E / a11y 阶段） |
| `task test:web:unit` | 单元/组件测试（`npm --prefix web run test:unit` → `vitest run --config vitest.unit.config.ts`） |
| `task build:web` | 构建检查（`tsc --noEmit -p tsconfig.json && vite build`） |
| `task run:web:test` | Mock 模式开发服务器（`VITE_PANEL_TEST_MODE=true`，浏览器内 Mock 接管 `/api/v1`） |
| `task run:web:test AUTH=true` | Mock 模式并启用认证验证 |

执行范围遵守 `AGENTS.md`：只改前端不跑后端测试；只改后端不跑前端测试；纯文档改动不跑测试/编译。不直接调用 `npx vitest` / `vite` 绕过 Taskfile。

- 测试默认环境为 `node`（`web/vitest.unit.config.ts`），需要 DOM 的测试在文件首行标注 `// @vitest-environment jsdom`。配置显式设置 `NODE_ENV=test`，`cacheDir` 指向仓库 `tmp/vitest`，避免加载 React production 构建与在 `web/` 下堆积缓存。
- `web/src/test/setup.ts` 统一引入 `@testing-library/jest-dom/vitest` 并在 `afterEach` 调用 `cleanup()`；两个 Vitest 配置共用该 setup 与 `@` → `src` 别名。
- 2026-12-17 13:29 收口运行（代码全部落盘后，由收口方执行；含 390px 页签换行与服务器列表窄屏卡片修复）：`task test:web` 退出 0，**62 个测试文件 / 429 个用例全部通过（0 失败）**；`task build:web` 退出 0（`tsc --noEmit` 通过，Vite `✓ built in 749ms`）。日志：`tmp/web-rewrite/test-web-card-final.log`、`tmp/web-rewrite/build-web-card-final.log`（另有 `test-web-servers-card.log`、`test-web-tabs.log`、`build-web-tabs.log` 等早期同口径记录）。这是单元/组件与构建证据，不替代浏览器/视觉验证；收口阶段另有 mock + headless Chrome 巡检日志 `tmp/web-rewrite/audit-tabs.log`（14 条主路由 × 4 宽度 × 深浅主题的溢出/换行/裁剪），`tmp/web-rewrite/settings-tabs-*.mjs` 对 390/320px 设置页 9 个页签换行与指示条位置的实测（截图 `tmp/web-rewrite/screens/settings-390-tabs-row2-settled.png`、`settings-320-system-foreground.png`），以及 `tmp/web-rewrite/servers-mobile.mjs` 在 390/320px × 浅/深色下对服务器列表卡片布局的实测（无横向溢出/错位/裁切；截图 `screens/servers-390-card-light.png`、`servers-320-card-light.png`、`servers-320-card-dark.png`、`servers-1440-list-light.png`）。注意 `Tabs` 换行后 `::after` 的过渡/测量依赖页面处于前台（headless 下需 `Page.bringToFront`），后台标签页 rAF 暂停会让截图停留在旧位置；这不是实现缺陷。

- 2026-12-17 21:44 收口运行（备份/维护恢复 Mock 落盘后；含 mock 备份/维护自测）：`task test:web` 退出 0，**63 个测试文件 / 438 个用例全部通过（0 失败）**；`task build:web` 退出 0（`tsc --noEmit` + `vite build` 通过）。日志：`tmp/web-rewrite/test-web-backup-mock.log`、`tmp/web-rewrite/build-web-backup-mock.log`（另有 `test-web-card-final.log`、`build-web-card-final.log`、`test-web-tabs.log` 等早期同口径记录）。备份/维护流程的浏览器冒烟见 `tmp/web-rewrite/reports/mock-backup-maintenance.md`（如有更新以该报告为准）；该轮未重跑此前 14 条主路由的 headless 巡检。

- 2026-12-18 10:46 收口运行（Mock 持久化修复后；含真实 headless Chrome 备份/还原主路径冒烟）：`task test:web` 退出 0，**63 个测试文件 / 439 个用例全部通过（0 失败）**；`task build:web` 退出 0（`tsc --noEmit` + `vite build` 通过）。日志：`tmp/web-rewrite/test-web-backup-mock2.log`、`tmp/web-rewrite/build-web-backup-mock2.log`。实现说明、9 例 Mock 自测、浏览器端到端证据与未验证项见 `tmp/web-rewrite/reports/mock-backup-maintenance.md`。

- 2026-12-18 最终收口运行（补齐 toast 静态守卫与事件通知桥测试；修复事件 `failed` 终态被误弹成阻塞错误 Dialog、`isAbortError` 跨 realm 判定与两处测试时序/构造错误后，全部代码落盘后由收口方执行）：`task test:web` 退出 0，**65 个测试文件 / 456 个用例全部通过（0 失败）**；`task build:web` 退出 0（`tsc --noEmit` + `vite build` 694ms，仅 chunk >500kB 警告）。日志：`tmp/web-rewrite/test-web-final.log`、`tmp/web-rewrite/build-web-final.log`。本轮新增/加强：`components/ui/__tests__/toastPolicy.test.ts` 第 7 例（`eventNotice` 仅事件通知桥可用）、`components/layout/__tests__/EventNotificationBridge.test.tsx`（10 例，含 failed/cancelled 为断言型 alert toast 而非 Dialog、卸载 abort 静默、5s 退避重试）。测试文件分布见下节「测试覆盖分布（65 个文件）」。

- 2026-12-18 晚间修复收口（外观竞态、折线图空白/颜色、滚动链、只读超大浮窗统一与收窄页列居中；另修复 ECharts tooltip 空占位撑高内联详情文档的问题后，代码全部落盘）：`task test:web` 退出 0，**68 个测试文件 / 500 个用例全部通过（0 失败）**；`task build:web` 退出 0（`tsc --noEmit` + `vite build` 825ms，仅 chunk >500kB 警告）。日志：`tmp/web-rewrite/test-web-final-2026-12-18.log`、`tmp/web-rewrite/build-web-final-2026-12-18.log`。新增/扩展测试：`composables/useContentWheelForward.test.tsx`（17 例：空白区转发、内层到边界后交外层/页面、`overscroll-behavior` 屏障与浮层隔离）、`components/layout/__tests__/AppearanceFlyout.test.tsx`（2 例：保存中继续点击、aria-busy）、`design/appearance.test.ts`（12 例：串行队列/乱序/失败回滚/迟到 GET）、`utils/cssColor.test.ts`（7 例：`color(srgb …)`/线性 sRGB/P3 归一化）、`pages/servers/MetricChart.test.tsx`（16 例，含自带尺寸与 tooltip 占位 `display:none` 的样式断言）。真实浏览器定点证据见 `tmp/web-rewrite/appearance-verify-fix.mjs`、`verify-tooltip-fix.mjs`、`scroll-verify-rerun.log`、`probe-xl-rerun-takeover.log`；仅 Mock 模式，不含真实后端与完整 E2E/axe。

## 单元测试组织

- 测试文件 `*.test.ts(x)` **就近放置**在被测对象旁，不建平行的 `tests/` 目录镜像。示例：`components/ui/__tests__/Dialog.test.tsx`、`pages/servers/model.test.ts`、`utils/metrics.test.ts`、`design/appearance.test.ts`、`i18n/keyCoverage.test.ts`。
- 组件测试首行标注 `// @vitest-environment jsdom`，使用 `@testing-library/react`：
  - 结构/状态断言：`render` + `screen.getBy*` / `querySelector`，如 `components/ui/__tests__/{Dialog,Drawer,Menu,Tabs,Toast}.test.tsx`。
  - 依赖路由的页面用 `MemoryRouter`（或 `createMemoryRouter`）包裹，如各 `pages/**/*Page.test.tsx`。
  - Hook/控制器测试用 `renderHook` + `act`；纯逻辑优先抽成纯函数模块再测（`navModel.ts`、`model.ts`、`statusTone.ts`、`utils/*.ts`），避免为测逻辑挂载组件。
- API/Mock 层测试使用 `vi.mock` / mock envelope，不依赖真实网络；页面级测试按需 mock `@/api/*` 模块与 i18n。
- 测试覆盖分布（68 个文件）：`api/`（15）、`components/ui/__tests__/`（8：Dialog、Drawer、Menu、Tabs、Toast、toastPolicy、statusTone、codeEditorLanguage）、`components/layout/__tests__/`（2：EventNotificationBridge、AppearanceFlyout）、`composables/`（1：useContentWheelForward）、`design/appearance`（1）、`i18n/{i18n,keyCoverage}`（2）、`mocks/`（6：`activity`、`authMode`、`backups`、`domainRoutes`、`logContexts`、`servers`）、`pages/`（25：access 2、activity 1、applications 1、certificates 2、credentials 1、debug 2、dns 2、events 2、facilities 2、logs 2、overview 1、registries 1、servers 5）、`stores/session`（1）、`utils/`（7：cssColor、datetime、focus、metrics、metricsFacility、networkProbe、serverProxy）。
- i18n 静态校验：`i18n/i18n.test.ts` 断言 en / zh-CN 键集合一致、词条非空；`i18n/keyCoverage.test.ts` 扫描非测试 `src/**/*.ts(x)` 中的字面量 `t('…')` 与静态模板键（`t(\`…\`)`），要求两种语言都存在，缺键会让测试失败。新增或改名文案后请跑 `task test:web`。
- 外观断言：`design/appearance.test.ts` 直接读取 `styles/tokens.css` 与 `styles/base.css`（旧 `main.css` 已并入这两份），验证 token/预设同步、`data-theme`/`data-accent`/`data-background`/`data-preset`、缓存往返与失败回滚等；不复制色值常量。
- Seamark 背景/毛玻璃、图表 canvas、滚动、窄屏抽屉、对比度与动效节奏在 jsdom 中不可验证：单元测试只断言 DOM 结构、ARIA、状态机、token 来源与样式类名；视觉/动效证据需真实浏览器或人工评审（三档桌面宽度 + 窄屏），不得用 jsdom 结果声称视觉通过。

## 页面族测试要求

完成或修改页面族时同步补齐：

1. **单元/组件**：共享组件、hook/纯逻辑模型与关键交互链路的测试（至少覆盖 `pages/<family>/` 的模型测试与页面测试）。
2. **Mock**：新增页面状态、API 路由与错误分支同步更新 `web/src/mocks/`（`browser.ts` 及各域 mock 模块）。
3. **E2E / a11y（当前未恢复）**：仓库目前没有 Playwright 配置、`@axe-core/playwright` 依赖或 E2E 目录，`test:web` 也不含这些阶段。恢复前不得把「e2e/a11y 通过」写成证据；引入时须补齐三档桌面宽度 + 窄屏截图对比、关键页面 axe 检查，并接回 Taskfile。

## Mock 体系

- `task run:web:test` 是主要联调环境；`web/src/mocks/browser.ts` 在浏览器内拦截 `/api/v1`，默认提供已认证演示 session（`installMockApi()`）。
- Mock 必须与 `web/src/api/` 的路径与统一 JSON envelope 一致；未实现路由返回 `mock_route_not_found`。
- 种子数据覆盖正常、空、错误、长文本、禁用等代表性状态；新增页面状态时同步补充。`web/src/mocks/` 现有 26 个文件（含 6 个 mock 自测：`activity`、`authMode`、`backups`、`domainRoutes`、`logContexts`、`servers`）。
- 备份与维护恢复 Mock（`web/src/mocks/{backups,maintenance}.ts`，自测 `backups.test.ts` 9 例，由 `browser.ts` 挂载正式路径）：`GET /backups`、`POST /backups/system/run`、`POST /backups/applications/run`、`GET /backups/{id}/download`、`DELETE /backups/{id}`、`POST /backups/{id}/restore`、`POST /backups/restore/preflight|confirm`（multipart 与 `uploadId` 复用两种形态）、`PUT /settings/runtime/backups`、`GET /settings/runtime/backups/password`、维护态 `GET /restore/status`、`POST /restore/password|retry|clear-pending`。预置 2 条系统备份 + 2 条应用备份；应用整体备份需 `backup.appsEnabled=true`，且只备份有 persistent 数据的 4 个应用；统一备份密码为唯一归档密码（上传需显式提供，记录恢复留空可回退已配置密码）；系统包走维护模式——存在待恢复时 `/auth/login` 签发独立维护 token，`/restore/*` 只接受该 token（普通会话 token 返回 401），流程为 `password_required → extracting → applying → completed`；错误密码回到 `password_required` 并带 `restore_password_invalid`，文件名含 `restore-fail` 的归档首次应用到 `failed`（`restore_apply_failed`，retryable），经 `/restore/retry` 回到 `password_required` 后可重试成功。待恢复存在时登录页由普通登录进入维护会话，页面探测 `/settings/public-branding` 成功后回到 `/login` 重新走普通登录。Mock 无服务端还原：不修改任何应用数据/设置，只改变内存记录与状态；`installMockApi()` 默认重置全部备份/维护状态并清空快照。仅浏览器 Mock 入口（`web/src/main.tsx`）调用 `installMockApi({ persist: true })`：把备份设置、备份记录与维护状态机写入 `sessionStorage['panel.mock.state']`，整页跳到 `/maintenance/restore` 后恢复（暂存上传不持久化）；还原完成或清除待处理后维护 token 失效（`restore.token = null`，与真实后端重启一致）；默认单元测试安装不持久化并清除快照。
