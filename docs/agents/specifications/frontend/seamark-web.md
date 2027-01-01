# Seamark UI v1.1 前端视觉与组件规范

> **适用范围**：仓库新前端 `web/`（React 19 + Vite + React Router + Zustand）。本文件是 **Seamark UI v1.1** 在仓库内的唯一落地规范；设计基准取自 `tmp/Seamark-UI-v1.1/`（`AGENTS.md`、`Components.html`、`Seamark-Design.html`、`tokens.json`、`components.json`）。该设计包是设计基线，不是已通过测试的 React 组件库。
>
> **唯一视觉真源**：`web/src/styles/tokens.css`（颜色、字阶、间距、圆角、控件尺寸、外壳尺寸、动效、9 个强调色）与 `web/src/styles/base.css`（环境背景、实色外壳、焦点/forced-colors/减少动态效果等全局基线）。页面与组件只消费语义 token，不得在业务代码另立颜色/圆角/阴影/过渡常量。项目不使用 Tailwind 工具类，也没有 `main.css`；旧 `web-old/`（React 19 + Vite + Tailwind 4 的 Seamark 视觉迁移半成品，仍带 `mica` 毛玻璃字段与 `@theme inline` 桥接）已整体归档，只作参考，不构建、不测试、不修补不搬运，不作为新 `web/` 的路径或测试证据。
>
> **基线切换**：2026-12-17 起新 `web/` 取代旧前端。旧 WinUI/Fluent/Mica 视觉条款见 [winui3-conformance.md](winui3-conformance.md)（已标 superseded，仅历史参考）与 `ui-shell-and-conventions.md` 第 10 节变更记录。外观的服务端数据与用户偏好（明暗、9 强调色、4 预设/上传背景、旧 `mica` 兼容字段、旧 `lighthouse/ocean` 一次性迁移）保持不变。
>
> **优先级**：视觉按本稿，业务按已确认的验收合同。任何冲突先列出对应编号与影响，未经确认不得删除功能、替换信息结构或自行扩大迁移范围；不得以视觉稿为由修改鉴权、远程任务、保存语义、既有业务字段或导航范围。SM-03 概览节点卡等硬性视觉结构以本文件为准。

## 0. 实施入口与交付格式

1. 开工先读仓库 `AGENTS.md`、相关验收项、本规范与 `tmp/Seamark-UI-v1.1/` 设计稿；说明本次使用的页面骨架、复用组件与规则编号。设计稿里的演示切换条、圆角画框、示例数据和演示状态不进入产品；原型演示的控件和选项不自动成为上线需求。
2. **变更门槛（SM-08）**：新增组件必须在 `seamark-web.md` 登记稳定编号（沿用设计包 SM-1xx 系列或顺延新编号，禁止按目录排序重排或改名）、源码路径、使用条件、可用变体、状态与键盘行为、窄屏策略、设计样例和引用关系；未覆盖先补规范。删除组件保留编号并标注替代项。修改变量须列出受影响组件和至少一个业务页面，并同步规范与索引后接入页面。
3. 仅当已有共享组件能满足需求时，禁止另建同义组件或页面专属样式分支；现有变体不足时列出缺口与复用评估，先扩展共享组件再接入页面。
4. **交付说明统一五段**：`页面与验收编号` / `复用组件编号` / `新增或变更变量` / `状态与无障碍` / `已验证与未验证`。记录检查方式、结果、未验证项与偏差；禁止用原型代替真实测试，未运行就写未验证。
5. 纯文档或独立原型不运行项目测试与编译；修改用户可见文案遵守 [i18n-guide.md](../../i18n-guide.md)。

## 1. 红线

1. 禁止引入第三方 UI 框架（MUI、Ant Design、Element Plus 等）或复制其组件写法；页面只使用 `web/src/components/ui/` 的共享 kit 与 `web/src/components/layout/` 的骨架。
2. 业务代码禁止裸色值、裸字号、任意 `px/rem` 尺寸、自造阴影与临时视觉常量。颜色/圆角/描边/尺寸/动效一律来自 `tokens.css` 的 CSS 变量；页面族样式只能写布局与组合（`pages/**` 的 `*.css` 同样只引用 token），不得复制一套同义 token 或重做按钮/输入/表格。
3. 图标统一从 `@/icons` 导入（`web/src/icons/index.ts`，底层 `lucide-react` 轮廓图标）；页面不得绕过入口直接依赖其他图标库，也不得使用彩色 emoji 代替图标。`web/src/icons/fluent/` 是归档遗留资源，新代码不得引用。
4. 语义状态色 `success / warning / danger / info / neutral` 只表达状态，不得代替主操作/选中/链接；强调色只用于主操作、选中、链接、开关。状态必须同时有文字或可读名称。
5. 常驻卡片与面板只有一层 1px 描边、无静态阴影、无磨砂、无悬浮位移；禁止 card-in-card。只有浮层（Dialog / Drawer / Menu / Popover / Toast）使用 `--shadow-overlay`，登录卡允许 `--shadow-auth`；大面积渐变只用于登录背景（`--gradient-auth`）与概览摘要（`--gradient-hero`）。
6. 动效只做状态填充与必要位移：禁止 hover 上浮、按压缩放、循环装饰动画与波浪/水波纹。页面切换为 3px 淡入 250ms，`prefers-reduced-motion` 必须降级。
7. 长文本/长错误不得挤出操作；布局在 1440、1024、768、390、320px 可用宽度内无截断、双滚动与横向溢出。

## 2. 视觉 token（真源：`web/src/styles/tokens.css` + `base.css`）

| 范围 | Token（实际名称） | 约定 |
| --- | --- | --- |
| 页面底 | `--color-bg`（浅 `#f5f7fa` / 深 `#0d151f`） | 页面根透明；`body` 以 `--app-backdrop` 铺环境底布；外层 `--shell-surface` 恒为 `--color-surface` |
| 表面 | `--color-surface`（`#ffffff` / `#151f2b`）、`--color-surface-muted`、`-hover`、`-active`、`-overlay` | 卡片/导航/输入/浮层均为实色表面；无 Mica/磨砂 |
| 文本 | `--color-text`、`--color-text-secondary`、`--color-text-tertiary`（小字辅助）、`--color-text-disabled`、`--color-text-inverse` | 12px 辅助文字用 `tertiary`；深色为 `#e4edf6` / `#9baec2` / `#abbdd1` |
| 描边 | `--color-border`、`--color-border-subtle`、`--color-border-strong`、`--color-overlay` | 卡片/分隔 1px；输入使用 `--color-border-strong` 或组件内 token |
| 状态 | `--color-success`、`-warning`、`-danger`、`-info`、`-neutral-soft`，各含 `-soft` / `-border`；`--color-danger-strong*`、`--color-on-danger` | 正/负/警告同时配文字；`danger-strong` 用于危险实心按钮 |
| 强调 | `--accent-seed`、`--accent-strong`（实心/白字）、`--accent-strong-hover`、`--accent-strong-active`、`--accent-on-strong`、`--color-accent`（链接/选中）、`--color-accent-hover`、`--color-accent-soft`、`--color-accent-soft-hover`、`--color-accent-border`、`--color-focus` | 主按钮用 `--accent-strong` 底 + `--accent-on-strong`；深色下 `--color-accent` 自动提亮（如 `#7ebaff`），不得直接作白字按钮底色 |
| 圆角 | `--radius-xs` 4、`--radius-sm` 6、`--radius-control` 8、`--radius-panel` 12、`--radius-auth` 16、`--radius-pill` 999 | 控件 8，内容面板 12，登录卡 16，徽标胶囊 |
| 间距 | `--space-1..8` = 4/8/12/16/20/24/32/40 | 4px 基线；优先 4/8/12/16/20/24/32 |
| 控件/外壳 | `--control-sm` 32、`--control-md` 40、`--control-lg` 44、`--control-touch` 44；`--header-height` / `--panel-shell-header` 52；`--sidebar-width` / `--panel-nav-width` 174；`--sidebar-compact` / `--panel-nav-width-compact` 62 | 输入与默认按钮统一 40（`--control-md`，`tokens.css` 为唯一真源）；`@media (pointer: coarse)` 下按钮、输入、分段、标签页、菜单项等热区提升到至少 44；侧栏展开 174 / 紧凑 62 |
| 动效 | `--duration-fade` 83ms、`--duration-fast`/`--duration-base` 167ms、`--duration-normal` 250ms、`--duration-slow` 333ms；`--ease-standard`、`--ease-enter`、`--ease-exit`、`--ease-move` | 只用这些档位；页面进入 3px + 250ms；`prefers-reduced-motion` 下关闭 |
| 渐变/投影 | `--gradient-hero`、`--gradient-auth`、`--hero-text`、`--hero-text-muted`；`--shadow-overlay`、`--shadow-auth` | 仅概览摘要/登录背景与浮层/登录卡使用 |

> 与设计包的已记录差异（SM-01 允许"小字对比度不足时加深/提亮对应语义变量并记录修订"）：浅色 `--color-warning` 取 `#99510a`（设计包 `#b6620b` 在 12px 白底上不足 4.5:1，见 `tokens.css` 注释），`--color-success` 取 `#06775b`、`--color-danger` 取 `#b83b3b`（状态徽标在 `-soft` 背景上达到 4.5:1），`--color-text-tertiary` 取 `#58697e`；设计包 28/36 标题映射为 `--text-title-lg`；`--color-on-brand` 固定为 `#ffffff`，用于品牌色/强调色底上的反白图标。新增/违反这些值的改动必须同步本文并在变更说明记录。

### 2.1 强调色（9 个，`[data-accent]`）

`blue #1463d5`、`teal #038387`、`green #107c10`、`gold #986f0b`（实心 `#916a0a`）、`orange #ca5010`（实心 `#c44d0f`）、`red #c50f1f`、`pink #c239b3`（实心 `#b334a5`）、`purple #8764b8`（实心 `#8160b1`）、`gray #69797e`（实心 `#657579`）。

- `[data-accent="<id>"]` 设置 `--accent-seed` 与 `--accent-strong*`；浅色 `--color-accent = --accent-seed`（`blue` 为 `#1463d5`），深色以 `color-mix` 向白提亮；`--color-focus` 浅色取 `--accent-strong`、深色取 `--color-accent`。
- 默认强调色 `blue`；不得新增第 10 个预设或绕过 `ACCENT_PRESETS`。

### 2.2 主题、背景与外观属性

- DOM 属性由 `web/src/design/appearance.ts` 的 `applyAppearanceToDocument()` 写入 `<html>`：`data-theme="light|dark"`（由 `themeMode` + `prefers-color-scheme` 解析）、`data-accent`、`data-background="none|preset|image"`、`data-preset="aurora|dusk|mist|slate"`、`data-mica="on|off"`（仅兼容旧字段）、`--panel-mica-thumb`（上传图片缩略图，仅作 `data-background="image"` 时 `--app-backdrop` 的来源）。
- `base.css` 定义四种环境底布：`aurora` / `dusk` / `mist` / `slate`，各含深色变体；`--app-backdrop` 只铺在 `body` 画布上，外壳/卡片/侧栏/输入始终实色（`--shell-surface: var(--color-surface)`，`--shell-blur: none`）。**Seamark v1.1 无毛玻璃/Mica 效果，外观页不提供「Seamark 毛玻璃」开关**；旧 `mica` 布尔字段仍随服务端数据读写并写入 `data-mica`，仅为兼容保留。`forced-colors` / `prefers-reduced-transparency` 回退实色。
- 外观真源在服务器（`appearance_settings` + `<dataRoot>/appearance/`，`GET/PUT /api/v1/settings/appearance`，上传/删除走背景专用端点，登录页走公开外观接口）；`localStorage` 键 `panel.appearance.cache` 仅作首屏缓存。默认服务端种子为 `system` / `blue` / `none`（`identity-settings-system.md` 的 `SET-APP-*` 仍为数据契约；界面不再暴露 mica 开关，mica 的读写保留）。
- `PRESET_BACKGROUNDS` / `ACCENT_PRESETS` 必须与 CSS 保持一致；旧 `lighthouse→teal`、`ocean→blue` 仅在服务端 `initialized=false` 时一次性迁移；`panel.theme.mode` / `panel.theme.scheme` 为旧键，迁移后清理。

## 3. 字体、字阶与图标

- 字体族：`--font-sans: "Inter", "PingFang SC", "Microsoft YaHei", "Noto Sans SC", system-ui, sans-serif`（`@fontsource/inter/latin.css`）；等宽 `--font-mono: "JetBrains Mono", "Cascadia Code", "SFMono-Regular", Consolas, "Liberation Mono", monospace`。中文回退不打包受版权字体。
- 字阶：`--text-caption` 12/18、`--text-body` 13/20、`--text-group` 15/22、`--text-title` 23/34、`--text-title-sm` 20/28（窄屏页标题）、`--text-title-lg` 28/36、`--text-display` 40/52、`--text-brand` 19（品牌字）；标题字重 600–650，正文 400–500；正文数字等宽对齐（`body` 已设 `font-variant-numeric: tabular-nums`）。页面族样式不再写裸字号；10/11px 的辅助文字与全大写小标签统一并入 12px 字阶。
- 层级：`PageHeader` 标题 `--text-title`（窄屏 20px）；Dialog 标题约 15–16px 加粗；分区标题用 15/22 或 13/20 semibold；12px 辅助/状态文字优先 `--color-text-tertiary`。
- 图标：Lucide 轮廓同一套；指标 14px、导航 16px、分组/标题 17–18px；默认 `currentColor` 描边（`strokeWidth` 约 1.8）；装饰图标 `aria-hidden`，纯图标按钮必须有可访问名称（`aria-label` + 可选 `title`）。新增图标在 `@/icons` 导出并更新 `web/src/icons/README.md`。

## 4. 间距、外壳与页面骨架

### 4.1 外壳（`web/src/components/layout/`）

- `AppShell.tsx`：单一全局顶栏 **52px**（品牌 + 临时凭据倒计时 + 外观、语言、账户）；下方左侧导航 174px（紧凑 **62px**，持久化 `localStorage['panel.nav.collapsed']`，折叠按钮在顶栏）与右侧页面区，网格 `--shell-nav minmax(0,1fr)`，整壳 `100dvh; overflow:hidden`、实色；跳转链接 `#main-content`、路由切换后焦点移到新页 `h1`（或主区）、滚动复位、临时凭据倒计时、语言切换失败回滚 + 全局错误 Dialog、退出中状态。
- `NavList.tsx` + `navModel.ts`：导航分组与顺序服从 `UI-SHELL-014`，按权限过滤（不因示例删除入口）；当前项 = **浅品牌底 + 品牌文字 + 加粗（600）**、无 short vertical bar、保留 `aria-current="page"`；紧凑态保留可访问名称（`aria-label` + `title`）。窄屏（`<1024px`）侧栏隐藏，导航移入左侧 `Drawer`（Escape 关闭、焦点归还、有菜单触发按钮）。
- `page.css`：`.page` 占满 `#main-content`，唯一页面级 padding（桌面 `24px`，`<1100px` 16px，`<768px` 14px），gap 16（窄 12）；`.page--narrow` max 1000，`.page--form` max 800（表单永不超过 800）。`PageHeader`（back/eyebrow/title/description/actions，窄屏 actions 换行）。`PageBody` 默认 `overflow:auto` 自滚动；`fill` 时自身不滚动、由内部列表/表格/编辑区滚动；`<768px` 页面恢复整页滚动且 actions 独占一行。禁止子组件再加页面级 padding。
- `shell-main` 透明、`overflow:hidden`；`shell-page` 进入动画 `shell-page-enter`（透明+3px → 250ms `--ease-standard`，reduced-motion 关闭）。旧 `ConsolePage`/`ListPage`/`EditorPage`/`WorkspacePage`/`TableDetailLayout`/`MasterDetailLayout` 已归档，不再作为模板或证据。

### 4.2 页面骨架用法

```tsx
<Page width="full">            {/* 或 narrow / form */}
  <PageHeader title={...} description={...} actions={...} />
  <PageBody fill>              {/* 表格/列表/编辑器内部滚动；普通表单用默认 PageBody */}
    <PageToolbar>...</PageToolbar>
    <Table ... />
  </PageBody>
</Page>
```

- `Page` / `PageHeader` / `PageBody` / `PageToolbar` 从 `@/components/layout/Page` 导入；`Page` 提供 `data-page-frame`。旧模板的页头/工具条/正文语义分别由 `PageHeader`、`PageToolbar`、`PageBody` 承接。
- 窄屏数据表（`<768px`）：宽表优先改为卡片行，每行保留身份、状态与主操作，不得用横向滚动隐藏操作；仅对合同明确允许保留表格的表（如入口代理配置记录表）设置最小宽度并在表格容器内滚动，避免单字竖排。
- 实体工作台不再强制统一 `TableDetailLayout`：服务器用 `ServerDetailDialog`（`Dialog size="xl"`，`?server=` 驱动，`.srv-detail-body` 内滚动）；事件/日志/应用容器日志/容器文件预览/服务器容器日志的只读浮窗统一为 `Dialog size="xl"`（1280×920 上限、四周 16px 安全边距，`EventDetailDialog`/`LogDetailDialog`/`ApplicationLogsDialog`/`ContainerFileBrowser` 等；表单与确认仍用 `md/lg/sm`）；证书/DNS 用页内详情层（列表 `inert` + `aria-hidden`，详情层 `inert` 反向，`?selected=`/`?domain=`）；应用用路由详情（`/applications/apps/:applicationId`，列表与详情切换）；注册表用 `Drawer`；访问页用 `AccessDialogs`。
- 设置页单路由 `/settings/:section` + 顶部 `Tabs`；分区由 `SettingsPrimitives.tsx`（`SettingsSection`/`SettingsCard`/`AutoSaveStatus` 的新实现）与 `useDebouncedAutoSave.ts`（500ms 防抖、分区串行、保存中、成功确认、就地失败重试）承担；外观分区在 `AppearanceSection.tsx`（明暗、9 色板、背景纯色/4 预设/上传，无 Mica 开关）。危险操作与显式动作仍保留独立确认。
- 页签换行：页面级 `line` Tabs 对齐 Seamark 设计稿 `.tabs { flex-wrap: wrap }`，窄屏与长本地化文案不再把页签藏进横向滚动（390px 下 9 个设置分区折成两行，320px 折成三行，无页签溢出）。`Tabs.tsx` 同时测量 `offsetTop` 并经 `--ui-tab-top` 下发，选中指示条跟随选中页签所在行（不在换行后留在首行）；`variant="pill"` 与弹层/抽屉/详情卡内（`.ui-dialog`、`.ui-drawer`、`.apps-tab-panel`、`.srv-detail-topbar__actions`）的 `line` Tabs 仍保持单行、容器内横向滚动，避免顶栏高度跳动；这些容器内指示条贴 `bottom`。
- 概览（SM-03，必须保留）：`OverviewPage` + `SummaryHeader` + `ServerCard` + `MetricCell` + `HistoryStrip` + `StatChip` + `useAutoRefresh`；十项指标、三条 24 段历史、探测源标识、离线/告警/更新入口齐全；未知显示 `—`（不得当 0/正常），历史每小时一段不合并；`overview.css` 只做组合与颜色 token 引用。演示的 4 张卡/8 节点/摘要数字不是产品上限或默认值。
- 登录/初始化页 `pages/auth/AuthLayout.tsx`：独立全视口、居中卡片**最大宽 358px、内边距 30px**（`UI-AUTH-004`，`sm` 窄屏不超过视口），复用品牌标题、副标题、临时凭据/改密表单与错误提示；不得加载 AppShell。维护模式页 `/maintenance/restore` 为公开路由；`/maintenance/backup` 不是新 `web/` 路由。
- 断点（实现值）：外壳切抽屉 `max-width: 1023.98px`；页面 padding/窄屏滚动 `1099px` / `767.98px`；概览栅格及表格列策略按 `overview.css` 与各页 CSS 的可用宽度断点（约 640/768/1024/1240；概览节点卡三列断点为 1520px，1400–1519px 保持两列以维持五行双列配对），不再使用旧 Tailwind `wide:1239`/`wider:1599` 工具类。检查视口 1440、1024、768、390、320。

## 5. 共享 UI kit（`web/src/components/ui/`，唯一入口 `@/components/ui`）

`index.ts` 是公开 barrel，并 side-effect 引入 `ui.css`（Vite 打包时注册 kit 样式）。仪表盘/页面不得绕过 barrel 直接引用内部文件（`anchored.ts` / `modal.ts` / `anchored.ts` 为内部工具）。当前导出（以 `index.ts` 与各模块实际 `export` 为准）：

| 模块 | 导出 | 说明 |
| --- | --- | --- |
| `Button.tsx` | `Button`、`IconButton`、`Spinner` | variant `primary/secondary/ghost/danger/link`，size `sm|md|lg`（32/40/44，触控 44）；`loading` 以文案/图标表达忙碌，不禁用冒充加载；`IconButton` 必须 `aria-label` |
| `Toggle.tsx` | `Checkbox`、`Switch`、`RadioGroup`（`RadioOption`） | 原生语义控件包装；`FormField` 下发 id/describedBy |
| `Input.tsx` | `Input`、`Textarea`、`Select`（`SelectOption`） | 统一 40px 控件、invalid/disabled 状态、前后缀槽 |
| `FormField.tsx` | `FormField` | label/hint/error 关联 `aria-describedby`，必填/无效/禁用；提交后定位首错 |
| `SearchInput.tsx`、`SegmentedControl.tsx`、`Tabs.tsx`、`Pagination.tsx` | 同名组件 | `Tabs` 支持 roving tabindex/方向键/`aria-controls`；`line` 页面级 Tabs 窄屏换行且选中指示条跟随选中行（弹层/卡片内保持单行滚动）；`Pagination` 为页码/上下页组件 |
| `Badge.tsx`、`statusTone.ts` | `Badge`、`StatusBadge`、`Tone`、`StatusTone`、`StatusDomain`、`statusToneMaps`、`resolveStatusTone` | 域 `server/task/certificate/resource/operation/generic`，未知→neutral；徽标必须带文字 |
| `InfoBar.tsx`、`EmptyState.tsx`、`Skeleton.tsx` | 同名组件 | InfoBar tone info/success/warning/danger；Skeleton 用于初载；EmptyState 支持 `compact` |
| `Progress.tsx` | `ProgressBar`、`RatioRing`（`ProgressTone`） | accent/neutral/success/warning/danger/info；保留文本值，未知不显示 100%；`RatioRing` 带可读数值 |
| `PropertyList.tsx` | `PropertyList`（`PropertyListItem`） | 详情属性网格（默认 2 列） |
| `Table.tsx` | `Table`、`TableEmptyRow` | 轻量表格壳（列定义由页面组合表头/行），宽表在自身滚动容器内横向滚动；不要把空态画成 0 |
| `Dialog.tsx`、`ConfirmDialog.tsx`、`Drawer.tsx`、`Popover.tsx`、`Menu.tsx` | 同名组件 | 原生 `<dialog>.showModal()` + `modal.ts` 层级栈；Esc 只关最上层，关闭归还焦点，模态内焦点循环；危险确认默认不聚焦删除；Drawer 支持 left/right 与 `width`/`closeLabel`；`ConfirmDialog` tone primary/danger |
| `Toast.tsx` | `ToastProvider`、`useToast`、`ToastContext`、`ToastTone` 等类型 | `toast.info/success/warning/error` 等；默认 3.5s、带 action 6s、最多 3 条；错误经 `errorDialog` 进入全局错误 Dialog |
| `errorDialog.tsx` | `useErrorDialog`、`ErrorDialogHost`、`emitErrorDialog`、`dismissErrorDialog` | 阻塞操作失败的全局错误 Dialog（标题 + 可选“查看日志”+ 关闭）；`App.tsx` 以 `<ToastProvider><ErrorDialogHost>…` 挂载 |
| `Chart.tsx` | `Chart` | 轻量 SVG 图表包装（页面也可用 `pages/servers/MetricChart.tsx` 等族内组件） |
| `CodeEditor.tsx` + `codeEditorLanguage.ts` | `CodeEditor`、`CODE_EDITOR_SYNTAX`、`codeEditorHighlightStyle`、`codeEditorTheme`、`resolveCodeEditorThemeMode`、`inferCodeEditorLanguage`、`codeEditorLanguageExtension` | CodeMirror 6；语言 `plain/yaml/json/shell/nginx/properties/dockerfile`；长文本内部滚动；优先生成 `--color-*` token 主题 |
| `index.ts` | `cn` | 类名拼接工具（`@/utils/cn`） |

- **未迁移的旧 patterns**（不要在新代码引用）：旧 `components/patterns/` 下的 `DetailSection`、`SettingsSection`、`SettingsCard`、`AutoSaveStatus`、`ServerMultiPicker`、`AssetFileManager`、`DateTimeRangePicker`、`LabelTip`、`ListCommandBar`、`DetailSection`，以及 `Tooltip`、`Dropdown`、`ProgressRing`。新 kit 对应：设置分区在 `pages/settings/SettingsPrimitives.tsx`，应用资产在 `pages/applications/assetFileManager.ts`，证书导入在 `pages/certificates/assetImportEditor.ts`；`Tooltip` 尚无共享组件（需 `title`/`aria-label` 或新增并登记编号）。页面族内的 `*Tab.tsx`、`*Dialogs.tsx`、`*Section.tsx` 是组合层，不是第二套 primitives。
- 反馈分层（`UI-SHELL-065`）：用户阻塞操作失败 → 全局错误 Dialog（`useErrorDialog`/`notifyError`）；页面/区块加载失败 → 就地错误 + 重试；自动刷新/自动保存失败 → 就地状态 + 重试；成功提示与后端过程事件 → 右上角 Toast（`EventNotificationBridge`）；HTTP 请求完成事件永不成为 Toast 通知。
- 双语文案：一律 `useI18n()` 的 `t()`；模块文案在 `web/src/i18n/messages/*.ts`，禁止硬编码中文/英文可见文案（bootstrap 灾难兜底除外）。

## 6. 状态与无障碍约束（SM-07 摘要）

| 组件族 | 必须覆盖 | 禁止 |
| --- | --- | --- |
| 按钮与图标 | 默认、悬停、按下、键盘焦点、禁用、处理中；sm 32 / md 40 / lg 44，触控热区 ≥44；忙碌有文字或可读名称 | 用禁用态冒充加载、点击后宽度跳动 |
| 输入与表单 | vertical / horizontal（`FormField`），空、已填、只读、无效、禁用；错误绑定 `aria-describedby`，提交后定位首错 | 只靠占位符传递标签，禁用仍提交陈旧值 |
| 选择类 | 未选、选中、禁用、键盘焦点；单选互斥；切换按钮保留按下状态 | 擅自改变单选、多选、立即生效语义 |
| 弹层 | 详情、提示、浮层、对话框、通知统一由宿主管理；默认对话框约 548、大型 1024、只读详情/日志超大浮窗 1280（高上限 920、四周留 16px）；Esc 只处理顶层，关闭归还焦点，模态内循环 | 业务页手写全局层级、危险确认默认聚焦删除、弹层遮挡错误恢复入口 |
| 列表与图表 | 初载、已加载、空结果、失败重试、后台刷新、旧数据/过期提示、无权限；窄屏先保留身份、状态和操作 | 把无数据画为零，刷新时清空整页 |
| 状态与反馈 | 状态经 `resolveStatusTone`/`StatusBadge` 取 tone，未知中性；InfoBar 支持 info/success/warning/danger | 按字符串猜测成功、将所有错误转成 Toast |
| 进度与指标 | ProgressBar/RatioRing 支持 accent 及四种提示色；保留文本值 | 未知进度显示为 100% |
| 自动保存 | idle/pending/saving/saved/invalid/error；无效不发请求，失败可重试；自动刷新遵循实际配置：`off/10m/30m/1h`，默认 10m | 把交互稿 30s 写进真实调度 |
| 编辑器和文件 | plain、yaml、json、shell、nginx、properties、dockerfile；文本、二进制、压缩包分别处理；长文本内部滚动 | 未确认覆盖、记录完整秘密或上传内容 |
| 外观 | system/light/dark、9 强调色、背景 none/4 预设/上传图；设计令牌为默认基准，保留已存偏好 | 用样例调色板覆盖服务器配置、恢复 Mica 开关或 Tailwind 视觉 |

- 焦点：`:focus-visible` 统一 2px `--color-focus`；路由切换把焦点移到新页标题；Drawer/Dialog 打开时背景 `inert`，关闭归还触发元素；键盘可完成全部表单与菜单操作。
- 减少动态：`@media (prefers-reduced-motion: reduce)` 关闭页面进入/过渡动画；forced-colors 下提供实色/CanvasText 轮廓。
- 页面维护既有验收行为：搜索/筛选/分页/URL 状态、权限过滤、删除/危险确认、错误重试、空/加载/失败/过期状态不得因换成 Seamark 视觉而删减；具体业务合同以 `docs/agents/acceptance/*` 为准。

## 7. 已验证与未验证（截至 2026-12-17）

- 已验证（静态阅读 + 收口运行）：`web/src/styles/tokens.css`、`base.css`；`components/ui/index.ts` 与各模块导出；`components/layout/*`、`hooks/index.ts`、`composables/useContentWheelForward.ts`；`design/appearance.ts` 与 `appearance.test.ts`（导入 `tokens.css` + `base.css`，不经过 `main.css`）；`app/router.tsx` 全部路由；`pages/**` 文件清单；`vitest.unit.config.ts` 与 `task test:web`（仅 `test:web:unit`）。**收口验证（2026-12-17 13:13，代码全部落盘后由收口方运行；含 390px 页签换行修复）**：`task test:web` 退出 0，62 个测试文件 / 429 个用例全部通过；`task build:web` 退出 0（`tsc --noEmit -p tsconfig.json && vite build`）。日志：`tmp/web-rewrite/test-web-tabs.log`、`tmp/web-rewrite/build-web-tabs.log`、`tmp/web-rewrite/audit-tabs.log`（14 条主路由 × 1440/1024/768/390 × 深浅主题的 mock + headless Chrome 溢出/换行/裁剪巡检）。**页签换行浏览器验证（本机 headless Chrome + `tmp/web-rewrite/` 下 `settings-tabs-*.mjs` 脚本，页面需 `Page.bringToFront` 才运行过渡/rAF）**：390px `/settings` 9 个页签折成两行且无溢出（`tabs clientW=362 scrollW=362 h=71`），选第二行「系统」后 `::after` 与 `--ui-tab-left/top/width` 均为 `247px/68px/50px`；320px `/settings` 折成三行（`clientW=292 scrollW=297 h=107`，`pageOverflowW=320`），选「系统」后 `::after` 与 inline 均为 `78px/104px/50px`（选中页签 top=72、高 34 → 底 106−2=104），截图 `tmp/web-rewrite/screens/settings-390-tabs-row2-settled.png`、`settings-320-system-foreground.png`。测试目录为 `web/src/**/*.test.{ts,tsx}` 与 `web/src/components/ui/__tests__/*`；i18n 证据为 `web/src/i18n/i18n.test.ts` 与 `web/src/i18n/keyCoverage.test.ts`（扫描非测试源码的字面量 `t('...')` 键并要求 en/zh-CN 均存在）。
- 未验证/缺口（不得当作已通过）：新 `web/` 尚无 Playwright e2e、axe 自动可访问性扫描与多断点截图回归；SM-06 逐项交付检查中的视觉/键盘/触控证据目前来自实现约定与少量 jsdom 组件测试，未做浏览器实测。设计包列出的 7 类页面模板未全部 1:1 迁移，本规范以实际 `Page`/`PageHeader`/`PageBody` + 页面族组件为准。
- 命令：`task test:web`（= `task test:web:unit`，即 `npm --prefix web run test:unit` → `vitest run --config vitest.unit.config.ts`，Node 环境、include `src/**/*.test.{ts,tsx}`，个别测试文件用 `// @vitest-environment jsdom`）；`task build:web`（`npm --prefix web run build` = `tsc --noEmit -p tsconfig.json && vite build`）。测试 setup 在 `web/src/test/setup.ts`（`@testing-library/jest-dom/vitest` + `cleanup`）。没有 visual/tokenGuard 独立守卫测试，不要引用不存在的测试。

## 8. 变更记录

### 2026-12-17 — 正式采用 Seamark UI v1.1（新 `web/` 重写）

- 依据 `tmp/Seamark-UI-v1.1/AGENTS.md` 将设计包纳入前端规范目录并以 `seamark-web.md` 命名；设计包仅作视觉基线，不替换业务验收合同。
- 重写本文件以匹配实际实现：真源改为 `web/src/styles/tokens.css` + `base.css`（不再是 `main.css` / `--panel-*` / `@theme inline` / Tailwind utility）；组件路径改为 `web/src/components/ui/`（不再有 `components/patterns/`、`components/templates/`）；布局改为 `components/layout/Page.tsx` 等（不再有 `components/shell/` 与 `ConsolePage` 等模板）；浮层改为原生 `<dialog>` + `modal.ts`/`anchored.ts`（不再用 `composables/useOverlayBehavior.ts`）；图标为 `lucide-react`（不再用 Fluent/IconPark）；外观不再有 Mica/毛玻璃开关与 `--panel-*` 变量。
- 被取代并已同步修订的旧视觉条款：侧栏 320/48px 与短竖条、Mica/毛玻璃、Fluent 图标、1200px 居中内容列、ConsolePage 等模板、旧 `wide:1239/wider:1599` 断点、`styles/main.css` 与 Tailwind 工具类（`UI-SHELL-014/015/017/018/019/020/021/026/039/041/042/047/048/049/052/054/055/056/057/058/059/060/061/063/064`，详见 `ui-shell-and-conventions.md` 第 10 节）。登录卡上限改为 358px/30px 内边距（`UI-AUTH-004`）。
- 旧前端整体归档为 `web-old/`，只读参考；`winui3-conformance.md` 标记 superseded，保留历史记录不删除。
