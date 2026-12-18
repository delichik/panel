# 布局系统规范（AppShell / Page 骨架）

> 适用：新 `web/`（React 19 + React Router）。视觉规则以 [seamark-web.md](seamark-web.md) 为准；本文件描述外壳、页面骨架、滚动契约与设置页/登录页布局。
> 源码：`web/src/components/layout/`（`AppShell.tsx`、`NavList.tsx`、`navModel.ts`、`Page.tsx`、`page.css`、`shell.css`、`RoutePageFallback.tsx`、`routeMeta.ts`、`AppearanceFlyout.tsx`、`EventNotificationBridge.tsx`）、`web/src/pages/auth/AuthLayout.tsx`、`web/src/pages/settings/`。
> 旧的 `components/shell`、`ConsolePage`、`ListPage`、`EditorPage`、`WorkspacePage`、`TableDetailLayout`、`MasterDetailLayout` 已归档在 `web-old/`，新代码不得引用。

## 1. 外壳几何（`AppShell`）

| 区域 | 规格 | 实现 |
| --- | --- | --- |
| 页面框架 `.shell` | CSS Grid：列 `var(--shell-nav, var(--panel-nav-width, 174px)) minmax(0, 1fr)`，行 `var(--header-height, 52px) minmax(0, 1fr)`；`height: 100dvh; overflow: hidden`；背景透明，露出 `base.css` 环境背景 | `shell.css`、`AppShell.tsx` |
| 顶栏 `.shell-header` | 跨两列、高 52px、左右 12px、下边框 1px `--color-border`、背景 `var(--shell-surface)`（实色） | 同上 |
| 侧栏 `.shell-aside` | 第二行第一列；展开 **174px**，紧凑 **62px**；右边框 1px；背景实色 | 同上 |
| 主内容 `.shell-main` → `.shell-page` | 第二行第二列；`overflow: hidden; min-height: 0`；`.shell-page` 有 250ms 进入动画（`prefers-reduced-motion` 关闭） | 同上 |

- 紧凑态由 `AppShell` 的 `collapsed` 状态控制：初值读 `localStorage['panel.nav.collapsed'] === 'true'`，切换后写回；通过内联 CSS 变量 `--shell-nav` 切换 174/62。紧凑态隐藏标签、分组标题变 `sr-only` + 分隔线；图标按钮仍有可访问名称（`NavList` 的 `label`/`title`）。
- 响应式断点（`shell.css`）：`≤1023.98px` 隐藏侧栏、单列布局，顶栏出现菜单按钮打开左侧 `Drawer`（`aria-expanded` 同步，关闭后焦点归还；切换回 `≥1024px` 时 `matchMedia` 自动关闭抽屉）；`≤767.98px` 允许整页滚动（`shell` 高度自动、顶栏 `position: sticky; top: 0`、`shell-main` 恢复 `overflow: visible`）；`≤640px` 隐藏账户名并压缩顶栏；`≤430px` 临时凭据只留告警图标（文案进 `title`/`aria-label`）；`≤340px` 收紧品牌区。
- 无障碍：顶栏前有跳到 `#main-content` 的 `.shell-skip`；导航 `aria-current="page"` 标记当前项；分组标题为可读文本；抽屉使用 `Drawer` 的模态语义（焦点圈定、Esc、关闭归还焦点）。

### 1.1 顶栏内容

- 左：品牌 `BrandMark` + 产品名；窄屏菜单按钮 / 桌面折叠按钮（`PanelLeftOpen`/`PanelLeftClose` 18px，`aria-label` 为 `layout.nav.collapse`，`aria-expanded` 反映展开态）。
- 右：临时凭据提示（`TriangleAlert` 14px，点击进 `/account`）→ 外观 `AppearanceFlyout` → 语言切换（`languages` 图标，保存中显示 loading）→ 账户 `Menu`（`routes.account.title` 与 `layout.logout`）。
- `EventNotificationBridge` 挂载在 `AppShell` 内（登录/维护页不轮询），经 `GET /api/v1/notifications` 长轮询把事件通知送入 `useToast().notify({ key: eventId, action, … })`，隐藏标签页暂停轮询；契约见 `UI-SHELL-065`。

### 1.2 导航模型（`navModel.ts`）

`navGroups: NavGroup[]` 的**分组与顺序**服从 `UI-SHELL-014`，不按示例增删。入口按权限过滤（`visibleNavGroups(can)` 过滤 `permission`/`anyPermissions` 并丢弃空组），`defaultLandingPath(can)` 取首个可见项，`activeNavKey(path)` 匹配 `/settings`、`/certificates`、`/access` 等前缀。图标来自 `@/icons`（Lucide 轮廓）。

当前入口与权限（以源码为准）：`home` 组概览 `/overview`（`overview.view`）；其后服务器 `/servers`（`servers.view`）、证书 `/certificates/domains`（`certificates.view`）、DNS `/dns/domains`（`dns.view`）；应用 `/applications/apps`（`applications.view`）、设施应用 `/applications/facility-apps`（`facilities.view`）、注册表 `/applications/registries`（`registries.view`）；事件 `/events`（`events.view`）、日志 `/logs`（`events.view`）、凭据 `/credentials`（`credentials.view`）、备份 `/backups`（`anyPermissions: backups.export / backups.restore / settings.manage`）、WebDAV `/webdav`（`settings.manage`）、访问控制 `/access/users`（`access.users.manage`）、设置 `/settings/general`（`settings.view`）。**不得**因视觉改版删除入口或改分组语义。

当前项样式为**浅品牌底 + 品牌文字 + 字重 600**（`color-mix(in srgb, var(--color-accent) 10%, var(--color-surface))`、`color: var(--color-accent)`、`font-weight: 600`），**没有**旧的左侧短竖条；焦点环 2px 品牌色。分组标题 11px `--color-text-secondary`。

## 2. 页面骨架（`Page.tsx`，唯一页面级 padding 来源）

```tsx
<Page width="full">                    {/* 默认 full；narrow=1000px、form=800px */}
  <PageHeader title={…} description={…} eyebrow={…} back={…} actions={…} />
  <PageToolbar>…</PageToolbar>         {/* 可选：搜索/筛选/操作行 */}
  <PageBody fill>…</PageBody>          {/* fill=true 时自身不滚动，交给内部表格/列表/编辑器 */}
</Page>
```

| 组件 | 结构/规则 |
| --- | --- |
| `Page` | 渲染 `.page` + `data-page-frame`；`width: 'full' \| 'narrow' \| 'form'`（`page--narrow` max 1000px、`page--form` max 800px；表单页面不超过 800px 合同宽度）。收窄列必须在主区域水平居中：`.page--narrow` / `.page--form` 同时设 `width:100%` 与 `margin-inline:auto`，页头 + 正文同列居中，不得整列左贴。桌面 `display:flex; flex-direction:column; flex:1 1 auto; height:100%; min-height:0; gap:16px; padding:24px`；`≤1099px` padding 16 / gap 12；`≤767px` height auto、padding 14、gap 12 |
| `PageHeader` | `<header class="page-header">`：可选 `back` 行、`eyebrow`、`<h1 class="page-header__title">`（23px / 650）、`description`（13px，max 76ch）、右侧 `actions`（可换行）；窄屏标题 20px，actions 占满整行左对齐 |
| `PageBody` | `.page-body` 默认**自身纵向滚动**（`overflow:auto; overscroll-behavior: contain`；gap 16）；`fill=true` 加 `.page-body--fill` 改为 `overflow:hidden` 的 flex 列，由内部列表/表格/编辑器拥有滚动；窄屏恢复 `overflow: visible` |
| `PageToolbar` | `.page-toolbar` 弹性换行行（gap 8/12），用于列表上方的搜索、筛选与页面级操作，不承担卡片边框 |

### 2.1 滚动契约

1. 桌面/中大屏（`≥768px`）：`.shell` 固定 `100dvh` 不滚动；页面最外层 `Page` 不滚动；滚动只发生在 `PageBody` 或 `PageBody fill` 内部的表格/列表/编辑器区（`Table` 外层 `.ui-table-wrap` 自带内部滚动；需要占满剩余高度时传 `wrapClassName="fill-scroll"`、`stickyHeader`）。公用工具类 `.fill-col`、`.fill-scroll`、`.u-internal-scroll` 来自 `base.css`。
2. 窄屏（`<768px`）允许整页滚动（`shell.css` 恢复 `overflow: visible`，`page.css` 让 `.page-body` 可见）；顶栏 sticky 保持可达。滚轮在列表/表格/日志等内层滚动容器的顶部或底部继续向下/向上时必须回链：`useContentWheelForward` 将未消耗的纵向 delta 依次交给仍可滚动的外层祖先，最后到文档页面（仅在实际移动时 `preventDefault`、不隐形吞掉手势）；`shell.css` 对 shell 内主滚动容器恢复纵向 `overscroll-behavior-y:auto`。`Dialog`/`Drawer`/导航/弹出浮层仍保持 `contain`，手势不穿透到背景页面。
3. 宽表格只允许在表格容器内横向滚动，不允许整页横向溢出；长文本用 `.u-truncate` / `.u-break`，标题区用 flex-wrap 防止长名称挤掉操作。
4. 不按设计稿 820/610px 预览宽度整体缩放；按项目断点（1024 / 768 / 640 / 430）与可用宽度适配。

### 2.2 页面族与详情模式

页面目录：`web/src/pages/{overview,credentials,servers,applications,facilities,registries,dns,certificates,events,logs,debug,settings,account,backups,webdav,access,auth,maintenance,forbidden,not-found}`（`activity` 仅保留重定向/模型）。路由与懒加载在 `web/src/app/`：`router.tsx` 定义路由、`pageLoaders.ts` 静态映射 `lazyPage`、`lazyPage.tsx` 统一 Suspense 占位、`RoutePageFallback.tsx` + `route-fallback.css` 作为错误/加载回退、`routeMeta.ts` 提供标题与描述；`App.tsx` 组合 `AppShell` / `AppearanceFlyout` / `EventNotificationBridge` / `ToastProvider` / `ErrorDialogHost`。

详情模式按页面族区分，不强制统一壳：服务器用 `ServerDetailDialog`（`?server=`，并兼容 `serverId`，`?tab=`/`?subtab=`）；事件、日志、应用容器日志、容器文件预览与服务器容器日志使用共享 `Dialog size="xl"` 只读超大浮窗（1280×920 上限、四周 16px 安全边距、固定 header/footer、正文内部滚动）；普通表单/确认仍用 `md`/`lg`/`sm`。证书与 DNS 为页内覆写详情层（`?selected=` 等）；应用是路由详情/编辑页；注册表用 `Drawer`（`?q=` 列表状态）。旧 `TableDetailLayout` 的 `inert` 列表 + 路由/查询参数切换、"push 打开 / replace 关闭"只作为交互原则，具体实现以各页面为准。

## 3. 设置页布局（`web/src/pages/settings/SettingsPage.tsx`）

- 路由 `/settings/:section`；`SECTION_KEYS = ['general','appearance','events','security','certificates','agent','auto-update','system-certificates','system']`，未知 section `replace` 到 `/settings/general`。**只有一层顶部 `Tabs`**（`variant` 默认 line 语义），切分区不重载整页，每个分区切回顶部。
- 分区骨架由 `SettingsPrimitives.tsx` 提供：`SettingsSection`（卡外标题 + 说明 + 可选 `actions`/`footer`）、`SettingsCard`（单行设置项：标题/说明/提示 + 右侧控件 + `FieldError`）、`AutoSaveStatus`、`useAutoSaveLabels`。`SettingsCard` 的说明优先短句或提示图标，不堆大段文字。
- 自动保存分区使用 `useDebouncedAutoSave.ts`（`AUTO_SAVE_DELAY = 500`、`AUTO_SAVE_SAVED_VISIBLE_MS = 2000`、`AutoSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'invalid' | 'error'`）；详细状态机与动作边界见 [interaction-patterns.md](interaction-patterns.md) §「设置页自动保存」。
- 自动保存分区的字段布局：宽屏左说明右控件、窄屏堆叠；表单成对字段用 `.form-pair`（`2.4fr minmax(95px, 1fr)`，容器 `<560px` 自动单列）。`AppearanceSection` 外观分区保持乐观即时保存，不纳入 500ms 防抖。

## 4. 登录 / 初始化 / 维护页

- `pages/auth/AuthLayout.tsx`：独立 `main.auth-page`（`min-height: 100dvh`，内边距 30px 14px，环境背景 + 灯塔插画 `.auth-coast`），底部 `.auth-footer` 品牌区；**不加载 AppShell 导航**。
- `.auth-card`：`width: min(100%, 358px)`、`padding: 30px`、圆角 16px、`--color-surface` 实色；宽版 `.auth-card--wide` 最大 524px（初始化/维护等较长表单）。登录/改密/初始化/维护恢复页面复用该布局，窄屏不遮挡提交按钮。
- 路由：`/login`、`/setup`、`/maintenance/restore` 为公开页面；**没有 `/maintenance/backup`**（旧文档路径已不存在）。

## 5. Hooks 与共享工具（新 web 实际存在）

- `web/src/hooks/index.ts`：`useDebouncedValue`、`useMediaQuery`。
- `web/src/pages/overview/useAutoRefresh.ts`：概览自动刷新控制器（`AutoRefreshMode = 'off' | '10m' | '30m' | '1h'`，默认 `10m`，localStorage `panel.autoRefresh`）；服务器概览指标面板与设施指标/探测结果复用同一偏好，不另造设置。
- `web/src/composables/useContentWheelForward.ts`：`AppShell` 用于把顶栏/空白边距的滚轮事件转发给内部滚动容器，并在内层到边界时向仍可滚动外层及页面传递剩余 delta；不会抢占仍能原生移动的内层滚动、会跳过 `inert`/`aria-hidden` 子树，并尊重 `Dialog`/`Drawer`/导航等 `contain` 屏障。`useOverlayBehavior.ts` 仍在 `composables/`，但当前 `Dialog`/`Drawer` 走 `components/ui/modal.ts` 的 `useModalDialog`，浮层通用逻辑在 `ui/anchored.ts`，新代码不要重复实现焦点/Esc 栈。
- 旧 `web/src/composables/useAutoRefresh.ts`、`useDebouncedAutoSave.ts`、`components/templates` 等已随 `web-old` 归档，路径不可再用。

## 6. 验证口径

- 首次重写时仅基于源码静态核对（`AppShell.tsx`、`shell.css`、`page.css`、`Page.tsx`、`AuthLayout.tsx`/`auth.css`、`navModel.ts`、`SettingsPage.tsx`），未当时运行浏览器；布局类改动仍须按 `AGENTS.md` 走真实检查并在交付说明「已验证与未验证」中如实记录。2026-12-18 晚间修复后已有补充证据：`composables/useContentWheelForward.test.tsx` 17 例，Mock + headless Chrome 在 390/1440 实测列表到顶/底后页面继续滚动、宽屏文档不滚，服务器详情 4 宽度用 `xl` 并内部滚动（`tmp/web-rewrite/scroll-verify-rerun.log`、`probe-xl-rerun-takeover.log`、`verify-tooltip-fix.mjs`）；仍无 Playwright E2E/axe 阶段。
