# 前端组件设计规范索引

> 当前前端技术栈：**React 19 + Vite + React Router + Zustand**，自有 UI kit + `lucide-react` 图标 + CodeMirror 6 编辑器 + ECharts/SVG 图表（`web/`）。
> 视觉标准：**Seamark UI v1.1**，唯一视觉真源为 `web/src/styles/tokens.css`（`--color-*`、`--accent-*` 等语义 token，9 个强调色经 `[data-accent]` 切换）与 `web/src/styles/base.css`（aurora/dusk/mist/slate 环境背景、实色外壳、无毛玻璃）。**项目不使用 Tailwind 工具类，没有 `styles/main.css`**；不得引入第三方 UI 框架，不得恢复 `web-old/` 的 `@theme inline`/Tailwind 工具类/`--panel-*` 变量/WinUI-Mica 约定。
> 自 2026-12-17 起，旧前端（React 19 + Vite + Tailwind 4 的 Seamark 半成品迁移）整体归档为 `web-old/`（只读参考，不构建、不测试、不作证据、不修补不搬运）；设计包来源 `tmp/Seamark-UI-v1.1/` 是设计基线，不是已测试的组件库。旧 [winui3-conformance.md](winui3-conformance.md) 已标 superseded，仅作历史参考。

## 规范索引

| 范围 | 文档 | 主要源码 |
| --- | --- | --- |
| Seamark UI v1.1 视觉、字阶、间距、动效、共享 UI kit、主题外观、交付格式与 SM-07/SM-08 约束（**权威**） | [seamark-web.md](seamark-web.md) | `web/src/styles/tokens.css`、`web/src/styles/base.css`、`web/src/components/ui/`、`web/src/design/appearance.ts` |
| 视觉 token 摘要与主题/外观变量、9 强调色、4 背景预设、历史映射 | [visual-tokens.md](visual-tokens.md) | `web/src/styles/tokens.css`、`web/src/styles/base.css`、`web/src/design/appearance.ts` |
| AppShell / NavList / 174·62px 侧栏 / 52px 顶栏、`Page`/`PageHeader`/`PageBody`/`PageToolbar`、设置页与滚动契约 | [layout-system.md](layout-system.md) | `web/src/components/layout/`、`web/src/pages/settings/SettingsPrimitives.tsx`、`web/src/hooks/` |
| 操作分级、URL 查询状态、编辑脏状态、异步两阶段、反馈分层、加载骨架、浮层焦点与各页详情模式 | [interaction-model.md](interaction-model.md) | `web/src/components/ui/`、`web/src/components/layout/`、`web/src/pages/**` |
| 搜索、分页、确认、上传下载、状态、表格、表单字段、设置卡、自动保存、图表、设施资产等复用模式 | [interaction-patterns.md](interaction-patterns.md) | `web/src/components/ui/`、`web/src/pages/settings/`、`web/src/pages/servers/`、`web/src/pages/applications/` 等页面族组件 |
| 测试命令、单测组织、jsdom/Testing Library、Mock 体系、i18n key 覆盖守卫 | [testing.md](testing.md) | `web/vitest.unit.config.ts`、`web/src/test/setup.ts`、`web/src/mocks/`、`web/src/i18n/keyCoverage.test.ts` |
| ~~WinUI 3 / Fluent / Mica 规范~~（已废止，仅历史参考） | [winui3-conformance.md](winui3-conformance.md) | 无；以 `seamark-web.md` 为准 |

## 使用要求

1. **先选骨架**：所有页面用 `@/components/layout/Page` 的 `Page` + `PageHeader` + `PageBody`（+ `PageToolbar`），不再使用 `ConsolePage` / `ListPage` / `EditorPage` / `WorkspacePage` / `TableDetailLayout` / `MasterDetailLayout`（已随 `web-old` 归档）。`Page` 是唯一页面级 padding 来源；桌面端页面填满顶栏以下视口，滚动只在 `PageBody`/列表/表格/编辑区内部，窄屏（`<768px`）才恢复整页滚动。
2. **只用共享 kit**：界面 primitives 一律从 `@/components/ui` 导入（`Button`、`CopyButton`、`IconButton`、`Spinner`、`Input`、`Textarea`、`Select`、`FormField`、`Checkbox`、`Switch`、`RadioGroup`、`SearchInput`、`SegmentedControl`、`Tabs`、`Pagination`、`Table`、`TableEmptyRow`、`Badge`、`StatusBadge`、`InfoBar`、`ProgressBar`、`RatioRing`、`PropertyList`、`Dialog`、`ConfirmDialog`、`Drawer`、`Popover`、`Menu`、`ToastProvider`/`useToast`、`useErrorDialog`/`ErrorDialogHost`、`CodeEditor`、`Chart`、`Skeleton`、`EmptyState`、`statusTone`/`resolveStatusTone`、`cn`）；`ui.css` 由 barrel 自动引入。旧 `components/patterns/` 下的 `SettingsSection`/`SettingsCard`/`AutoSaveStatus`/`AssetFileManager`/`ServerMultiPicker` 等不再是共享组件（设置页改用 `web/src/pages/settings/SettingsPrimitives.tsx` 等页面族组合）；`Tooltip` 暂无共享实现。
3. **视觉走 token**：颜色/圆角/间距/控件尺寸/动效只用 `tokens.css` 变量（`--control-sm: 32px`、`--control-md: 36px`、`--control-lg: 44px`），业务代码禁止裸色值、裸尺寸、自造阴影与重复样式；常驻卡片一层 1px 描边、无 Mica/磨砂/静态阴影；图标统一 `@/icons`（Lucide 轮廓）。
4. **页面族保持独立**：`web/src/pages/` 下为 `overview`、`credentials`、`servers`、`applications`、`facilities`、`registries`、`dns`、`certificates`、`events`、`logs`、`debug`、`settings`、`account`、`access`、`backups`、`webdav`、`auth`、`maintenance`、`forbidden`、`not-found`（`activity` 只保留重定向模型）。路由/权限/懒加载在 `web/src/app/`（`router.tsx`、`navigation.ts`、`pageLoaders.ts`、`lazyPage.tsx`）；资源/安全并入服务器详情 tabs，旧 activity 双视图不得恢复。二级详情/编辑视图统一复用 `Dialog` `variant="page"`（`xl`/`lg` 居中浮卡、`headerActions`、`bodyFlush`，背景保留主列表/目录）：服务器 `ServerDetailDialog`、凭据详情、证书/密钥详情、DNS 域名记录、镜像仓库创建/编辑、应用详情与创建/编辑、设施二级视图与入口代理规则编辑器、事件/日志 `EventDetailDialog`/`LogDetailDialog`。不强制统一 `TableDetailLayout`。
5. **外观数据不变**：`GET/PUT /api/v1/settings/appearance` 仍是真源，`localStorage['panel.appearance.cache']` 只作首屏缓存；默认 `system`/`blue`/`none`，9 强调色、4 预设 `aurora/dusk/mist/slate` + 上传图；旧 `mica` 字段与 `data-mica` 仅兼容保留（无开关、无视觉效果），旧 `lighthouse/ocean` 仅一次性迁移。
6. **反馈分层**：右上角 Toast 只承载事件通知与用户操作成功提示；用户阻塞操作失败用全局错误 Dialog（`useErrorDialog` / `ErrorDialogHost`）；页面/区块加载失败、自动刷新与自动保存失败使用就地状态 + 重试。验收编号见 `UI-SHELL-065`、`ENG-EVT-011`、`ENG-LOG-009`。
7. 新增或修改用户可见文案遵守 [i18n-guide.md](../../i18n-guide.md)，文案在 `web/src/i18n/messages/*.ts`；新增/调整可跨页面复用组件或 token 时，按 `seamark-web.md` 的 SM-08 门槛同步规范与本索引（新增组件需登记稳定编号、源码路径、变体、状态、键盘行为、窄屏策略、样例与引用）。

## 测试口径（摘要，详见 testing.md）

- `task test:web` 目前等价于 `task test:web:unit`（`npm --prefix web run test:unit` → `vitest run --config vitest.unit.config.ts`）；`task build:web` 为 `tsc --noEmit -p tsconfig.json && vite build`。
- 新 `web/` 尚无 Playwright e2e、axe 扫描与多断点视觉回归；浏览器视觉/触控证据未验证。文档/规范类改动不运行测试或构建。
