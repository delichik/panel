# v5 布局体系规范

> **WinUI 3 官方规范为唯一真源**；本文件是项目落地说明，历史布局配方与与 WinUI 冲突的条目一并废止。

## 总体结构

```
AppShell
├── TitleBar（整宽 52px 细标题条，横跨 pane 与内容区）
├── Body
│   ├── Sidebar（桌面常驻，320px / compact 48px；透明 pane，靠 1px stroke 与内容区分层）
│   │   ├── 品牌区（品牌图标与名称 + 折叠按钮；折叠时文案随列宽渐隐）
│   │   └── NavList（桌面侧栏与移动抽屉共用的导航实现）
│   └── Main（#main-content）
│       ├── 跳过链接（首个可聚焦元素）
│       └── RouteContent（overflow: hidden）
│           └── PageHeader + 页面模板内部滚动区
```

登录和维护启动页不使用全局 AppShell。

## AppShell

- 内容列（WinUI 页面几何）：所有页面统一用 `ConsolePage width="content"`（1200px）并在外壳内容区**水平居中**（`mx-auto`）；页头与页面正文同列；数据表格在内容列内部横向滚动。表单/编辑器靠内部栅格控制可读宽度，不得通过窄页面列制造跨页宽度差。`width="narrow"` 仅保留为未来聚焦型页面的可选 API，当前未使用。
- padding owner：`ConsolePage` 根是唯一页面 padding owner（桌面 16、窄屏 <1024 为 12）；`PageHeader` 是无 padding 结构件，返回入口在标题上方独立行（保证 h1 与正文左缘对齐）；`EditorPage` footer 全出血、仅垂直间距；`RoutePageFallback` 使用与目标页相同的列宽/padding。
- 登录/首次改密是独立聚焦面（居中卡片），是内容列左对齐规则的显式例外；维护页使用 1200 列居中。
- 移动端（<640px）：页面单列；PropertyList 强制 1 列；SettingsCard/FormField/ListCommandBar 纵向堆叠；PageHeader actions 纵向全宽；Dialog footer 2 列整行；表格列隐藏规则用 `hideBelow:'sm'` 再降级（<sm 仅名称+操作，状态/时间折入名称副行或隐藏）；操作仅保留详情+More；Tabs 横向滚动、不压缩标签；服务器详情概览摘要卡改为「发行版/架构标识 + 状态瓦片（2 列）」纵向分行、磁盘当前值为环形图 + 图例，连接信息与最近操作单列；CPU/延迟等当前值只在下方指标与探测面板展示，摘要卡不重复。
- 概览类仪表页：摘要区与下方卡片区共享同一个 ConsolePage body 滚动 owner，不得用 `h-full grid-rows-page` + 卡片区独立 `overflow-y-auto`；否则内部滚动条会让上下区域宽度不一致。PageHeader actions 在 `<wide` 整行换行，且页头在 `<wide` 同步纵向堆叠（标题/说明在上、actions 在下），避免标题列被整行 actions 挤压成竖排、产生大片空白。
- 详情卡片列表：需要“每项一张卡”时给 `DetailSection` 传 `surface=false`（只保留标题/说明），由子项 `surface-card` 形成唯一表面，避免 card-in-card。
- 桌面 `>=1024px`：`h-dvh`、`overflow-hidden`，左侧导航固定，顶部条固定，路由内容区 `overflow-hidden`。
- Mica 分层（WinUI 3）：页面底是服务器下发的用户背景（Mica 缩略图/预设渐变），AppShell 主区与侧栏用
  `--panel-layer`（`bg-layer`）透出背景，卡片/表格用 `--panel-card` + `border-card-stroke`；页面根**不得**
  再画不透明 `bg-background` 铺满（Mica 关闭/forced-colors 时由 token 回退为纯色）。全屏区域禁止 `backdrop-filter`。
- 窄屏 `<1024px`：左侧导航变自有抽屉，body 恢复页面级滚动；顶部条在该断点下必须粘性置顶（`sticky top-0`，层级低于抽屉/Dialog/Toast），保证抽屉入口、主题、语言和账户随时可达。
- 触控尺寸策略：桌面保持 token 密集高度（32px 控件、约 40px 表格行，满足 WCAG 2.2 AA 的 24px 最小目标）；窄屏抽屉的关闭按钮与导航行必须放大到 44px（`max-lg:size-11` / `max-lg:h-11`），因为它们在手指最容易误触的位置。顶栏全局操作按钮保持 32px——手机宽度下 5 个 44px 按钮会使 360px 视口横向溢出，属于显式取舍而非遗漏。
- 导航定义在 `web/src/components/shell/navModel.ts`，列表渲染在 `web/src/components/shell/NavList.vue`；桌面侧栏与移动抽屉必须复用同一实现，不得各写一份。新增导航项必须同步 i18n 和模块文档。
- 侧边导航只放页面族入口，不展开页面内部 tab：例如证书只保留“证书”，应用只保留“应用”，服务器只保留“服务器”。资源与安全不再是导航组，其能力位于服务器详情 tabs；`/certificates/keys` 等深链路继续由路由支持并在页面内切换 tab，但不得作为独立侧边菜单项。
- 导航项必须显式绑定 `aria-current="page"`（以 `navModel.activeNavKey` 计算归属），使 `/certificates/keys` 这类深层子路径仍能正确标记所属入口；**选中态按 WinUI NavigationView：中性填充 + 前景文字 + 左侧约 3×16px accent 短指示条**，不得用 accent 填充或 accent 文字染整项；compact（48px）保留同一短指示条语义，不显示通高竖条。
- 折叠（compact）遵循 WinUI NavigationView：面板 48px、40×40 图标目标居中、分组标题折叠为 1px 分隔线、文案以 `sr-only` 保留在无障碍树中并用 `title`/tooltip 提示，不得再出现 76px 面板或半裁剪/渐隐文案；展开态文案随列宽渐隐（`max-width` + `opacity`）。折叠按钮位于品牌区（compact 只保留按钮）并暴露 `aria-expanded` 与 `aria-controls`。
- 全局标题栏整宽横跨 pane 与内容区，内容只保留应用标识/面包屑与全局命令（外观/语言/账户）；不得再放当前路由标题或 alpha Badge，避免与 PageHeader h1 重复播报/三处标题竞争。页面主操作放 PageHeader actions，对象级操作放对象所在表格的操作列；参数面板或逐文件/逐节点/逐步骤操作保留在覆盖详情内。
- 侧栏与抽屉品牌区不添加品牌色装饰竖条/轨道等纯装饰 chrome；品牌色只用于当前导航项等状态强调，chrome 面仅靠 surface 与边框和内容区分层。
- 窄屏抽屉以 dialog 语义呈现（`role="dialog"` / `aria-modal` / `aria-label`），支持 Escape 关闭、焦点圈定与恢复、背景滚动锁定；打开后焦点自动移入抽屉，关闭后回到触发按钮；抽屉品牌区与桌面侧栏同一视觉语言。
- 外壳必须提供本地化的“跳到主要内容”链接作为首个可聚焦元素，目标为路由内容区 `#main-content`。

## PageHeader

- 源码：`web/src/components/shell/PageHeader.vue`。
- 统一结构：标题（`h1`）、说明、可选 back（返回上一级）、可选 actions、可选 breadcrumb。
- **页面主标题以 PageHeader 为唯一主标题**；AppShell 顶栏只显示路由上下文短标签（次级 `text-muted`），不得再与 PageHeader 并列成两个同级大标题。
- 间距节奏：`ConsolePage` 是唯一页面 padding owner（桌面 `p-4`、窄屏 `<1024` 为 `p-3`）；PageHeader 无自身 padding，标题与 actions 在内容列内左对齐/右对齐；back 入口在标题上方独立行，不得让 h1 相对正文固定内缩。
- 需要返回上一级时传入 `backLabel` 并监听 `back` 事件，返回按钮渲染在标题上方；返回目标由页面决定（如详情返回列表、编辑器返回详情），不得用 `router.back()` 兜底。
- 覆盖式详情/编辑器的面包屑：`ConsolePage`/`PageHeader` 传 `breadcrumbs: { label, to? }[]`（末项无 `to` 自动 `aria-current="page"`）与可选 `breadcrumbLabel`；breadcrumb 与 back 同一结构行、h1 在下一行。列表页不加面包屑。**编辑/配置页必须带动作级**：如“应用 → storefront → 编辑”“设施 → reverse-proxy → 配置”，不能与详情页共用同一 trail。
- actions 区主操作至多一个，其余操作用次要按钮或 Dropdown。
- 中窄屏下标题区与 actions 区上下堆叠，actions 可换行，不得裁切关键操作。

## Table

- 源码：`web/src/components/ui/Table.vue`。
- `Table` 根容器（`framed=true`）用 `surface-card`：WinUI ListView 语义的 8px 列表表面；行高 40px（`h-10`），表头 Body Strong 14 + 不透明 card 底；内嵌到已有卡片时传 `framed=false`。
- 行高固定 40px（`h-10`），数据单元格默认 `whitespace-nowrap` + `align-middle`：长文本用页面插槽里的
  `truncate`/宽度约束处理，**不得靠换行撑高行**（避免同一表格行高忽高忽低）；需要横向滚动时由 Table 根容器承担。
- 列表分页区（`ListPage` 的 pagination 槽）与表格之间只用间距分隔，**分页区不再画 `border-t`**（表格卡片已有底边，
  再加一条会形成“表格下面两根线”）。
- 根容器默认保留圆角和边框；嵌入已有边框的卡片时使用 `framed=false`，避免同区域出现两层卡片框。不得在外层限高后再依赖内层百分比高度建立滚动区。
- 列定义支持可选 `width` / `nowrap`，并可通过 `fixed` 开启 `table-fixed`：需要稳定单行的列（时间、级别、操作）用 `nowrap`，长文本列用 `truncate` 截断，需要悬浮完整内容时配合 `Tooltip`。
- 单元格插槽按列 key 命名（`#<key>`），表头插槽为 `#head-<key>`（如全选复选框）；`#empty` 插槽在真实无数据时渲染空态，加载失败/筛选为空由页面在表格外先行分支。
- 行操作列：每行固定「详情」入口；高频操作直接平铺为行内按钮（如编辑、测试连接、续签、同步、容器生命周期），低频/危险操作收进行内「更多」菜单；操作列右对齐并 `nowrap`。
- 名称列：实体列表用 `TableDetailName` 打开覆盖式详情（与「详情」按钮同语义）；须有本地化 `aria-label`（`common.openDetails`）。
- 当前选中行（覆盖详情打开的对象）通过 `active-key` 标记 `aria-current="true"` 与 `accent-selected` 表面；表格行本身不可点击，不得把整行绑成点击区。
- 多行内容（title+summary、name+path、结构化错误）必须显式使用 `rowHeight="auto"`；默认 40px 单行。auto 行 td 允许换行/align-top，短列在页面插槽补 nowrap。
- 响应式列：列定义可用 `hideBelow?: 'sm'|'md'|'lg'|'wide'`（`wide`=1239）隐藏次级列；必须保留名称/主状态/操作主入口。`<wide` 时行内次级操作加 `max-wide:hidden` 收入「更多」菜单，More 必须包含所有被隐藏操作；宽屏保持内联布局。

## 页面模板

模板位于 `web/src/components/templates/`，只负责结构、间距、滚动和断点折叠，不含业务逻辑。

- `ListPage`：实体列表工作台的标准列表壳——`toolbar` + 表格滚动区 + `pagination`；新增 `state?: 'ready'|'loading'|'error'|'empty'` 与 `#loading/#error/#empty` 槽，页面必须优先使用状态槽而不是各写 `v-if error → EmptyState`。**不得**再包一层 `rounded-2xl border bg-card` 外框。表格默认 `framed=true` 承担唯一边框层。servers / credentials / dns / certificates / applications / events / logs 列表必须使用本模板。
- 列表命令栏：使用共享 `ListCommandBar`（search/filters/actions 槽；32px 控件、gap-2、窄屏折叠），不再每页手拼搜索行；筛选选中态用 Tabs/ToggleButton，不得用一排 primary 按钮。
- `TableDetailLayout`：实体工作台（servers/credentials/dns/certificates/applications）的统一形态——列表与覆盖式详情叠放在同一网格单元，详情覆盖整个内容区（含列表页标题栏）。页面提供 `list` / `detail` 两个具名槽；详情打开时列表保持挂载但 `inert` + `aria-hidden`，关闭后滚动位置与筛选不丢；详情只播放一次进场（`detail-swap-*`）。日志 `/logs` 与事件 `/events` 不使用本模板，详情用 Dialog。
  - 高度契约由模板自身承担（`h-full min-h-0`）：页面不得用页面级滚动替代模板或详情正文的内部滚动；详情正文由页面按需选择整体滚动或分区滚动（服务器详情用 `ConsolePage` 的 `body-scroll=false`，资源 tab 各自内部滚动）。
  - 详情自带 `ConsolePage`/`PageHeader` 标题与本地化返回（`common.backToList`），返回清空选中参数与 tab 参数。
  - 选中对象不在当前页时（深链），页面按 id 补载详情，不得回落到“无选中”空态。
  - **内容区信息架构**：同一任务面的信息纵向叠在同一页/同一 tab（KPI + 列表 + 相关元数据）；**不同关注点**才用 `Tabs`（例：反向代理 `routes` vs `nodes`；服务器 Docker 资源用一级 `resources` + URL `subtab`）。禁止详情里「主栏正文 + 右侧无关信息栏」常驻左右分栏；禁止为短摘要硬拆 tab。例外：设置页顶部分区 Tabs、表单内「输入 + 删除」双列控件、服务器概览的指标图表网格（同属监控）。
- `MasterDetailLayout`：遗留模板，保留组件测试与高度契约；**操作 `/operations`、任务 `/tasks` 与其它实体工作台一律使用 `TableDetailLayout`**；**日志 `/logs` 使用 `ListPage` + Dialog**；均不得再接入本模板交付页。
  - 高度契约由模板自身承担（`h-full min-h-0`）：调用方不再需要 `min-h-[600px+]` 之类的魔法高度，也不得用页面级滚动替代内部滚动。
  - 详情区正文统一使用 `grid-rows-[auto_minmax(0,1fr)]`（标题行 + 正文行）。存在可选横幅/告警时，横幅必须放进正文的内部滚动区，不得作为独立 grid 行，否则正文会落到 `auto` 行而失去内部滚动。
  - 传入 `detail-key`（当前选中对象标识）时，详情内容按 key 播放一次进场（`detail-swap-*`，只做进场）；同一对象的刷新不重播，未传 key 的页面保持即时替换。
  - 窄屏单列时，主列表/上下文选择器必须限高（`max-lg:max-h-[60dvh]`）并保持自身内部滚动；页面级滚动仍是窄屏的唯一页面滚动方式。
- `EditorPage`：复杂创建/编辑，正文内部滚动，底部固定提交栏。
- 设置页：**单页、单路由**（`settings/:section`，`/settings` 重定向 general，`meta.pageKey='settings'`）；顶部共享 `Tabs` 固定，内容在 Tabs panel 内独立滚动；切换分区不得整页重挂载/重播转场/重拉全部设置，非法 section 重定向 general。内容为单列 `SettingsSection` + `SettingsCard` 行（`max-w-6xl` 居中，窄屏 tab 横向滚动），9 个分区同一套卡片语言；旧 `templates/SettingsPage.vue` 删除。
- `WorkspacePage`：诊断、日志、终端等满高工作面。
- `ConsolePage`：PageHeader + 内部滚动正文的基础容器，可被上面模板组合。正文容器必须 `min-width: 0`，桌面禁止横向滚动兜底；页面内部 grid、按钮和侧栏需要自行用 `minmax(0, 1fr)`、`min-w-0`、`overflow-hidden` 和断点换列处理宽度。

## 表面与 chrome 密度

- 主面板 / KPI / 列表外框一律 `bg-card`（`--panel-card`，半透明 WinUI Card 层）+ `border-card-stroke` + `rounded-overlay`；
  不得把随机 `bg-muted` 当作外层卡片底。卡片内小格/行/提示用 `bg-muted`/`bg-control` + `rounded-control` + `border-divider`。
- 页面根不得再画不透明 `bg-background`（会挡住 Mica）；Login/maintenance 等非 AppShell 页面同样保持透明根，
  只让卡片承担表面。普通表面不加阴影，只有浮层用 `shadow-flyout`。
- **禁止 card-in-card**：已在 `rounded-overlay border-card-stroke bg-card` 表面内的列表、风险行、时间线条目、设施章节，
  优先用 `divide-y` / `border-t` 分段或 `bg-muted` 条带，不得再包一层带边框的内卡片；内部组件自带卡片表面时，
  外层不要再加卡片框（如 `ProbeOverviewPanel` 外层透明、由内部图表卡承担表面）。
- `motion-card` 仅用于真正可交互/可拖拽的磁贴；静态 KPI 与只读摘要卡用静态表面 + 可选 `motion-reveal` 入场即可。
- **概览页顶部状态总览头是显式例外**：`/overview` 服务器卡片网格以上的摘要区允许不套 `surface-card`，直接位于页面层（Mica 透出），以 `RatioRing`（环形占比）、胶囊 `StatChip`、胶囊分布条/计量条组织节点情况/应用/容量三组；组间只用留白或细分隔线，不画通长方框。仍禁止阴影、渐变、card-in-card、大圆角与装饰动画；服务器卡片网格继续使用既有卡片表面，`UI-OVR-016/017` 不变。
- 路由分段模式（如证书 domains/self/keys、服务器详情 tabs）必须复用共享 `Tabs` 的 **WinUI TabView header** 视觉：
  透明 tab 行 + 底部 1px divider、选中项填充 + 2px 强调色下划线，并由**单个共享指示器**在切换时滑动
  （`transition-indicator` 250ms；`prefers-reduced-motion` 降级）；tab 行只允许横向滚动，必须
  `overflow-x-auto overflow-y-hidden`，指示器贴容器底边（不得用负 offset 溢出容器），禁止出现右侧纵向滚动条；
  通过 `v-model` + `router.push/replace` 保持 URL，不得手写第二套分段导航样式或每条 tab 各自静态 underline。

禁止把阶段占位页作为交付物；页面族进入实现后必须拥有专属业务结构、内部 tab/分段控件、真实 API/Mock 边界和操作闭环。

## 页面族独立性

禁止把服务器、凭据、安全、资源、应用、DNS、证书、任务、设置、诊断全部挂到同一个通用组件。每个页面族必须至少具备：

- 独立视图目录和入口组件。
- 独立 API 模块或明确的 API 映射层。
- 独立 Mock 路由和代表性状态。
- 独立测试覆盖。
- 独立信息架构和闭环操作，不以参数切换同一个列表详情壳作为交付形态。

## 滚动红线

- 桌面：路由组件根必须填满内容区并禁止页面级滚动。
- 滚动只能发生在模板正文、表格体、详情正文、日志正文、编辑正文等内部区域。
- 内容区空白处滚轮可达：`ConsolePage` 自身占满内容区全宽，正文滚动容器（`data-console-body`）撑满全宽并在内部水平居中 1200px 内容列（`max-w-content mx-auto`），使滚动条贴近视口右缘且内容列两侧空白可原生滚动；同时 `AppShell` `#main-content` 通过 `web/src/composables/useContentWheelForward.ts` 在桌面端监听非滚动空白处（含 `bodyScroll=false` 页面两侧留白、页头、标签栏、命令栏等）的纵向滚轮事件，在指针未位于内部可滚动容器上时自动转发给当前可见的主内部滚动容器（忽略 `inert`/`aria-hidden`/隐藏节点）。
- 仪表盘卡片允许跨列时，必须用容器宽度或断点保护；在容器不足以容纳两列时不得让 `grid-column: span 2` 生成隐式列撑宽页面。
- 编辑器类固定格式页面必须至少定义宽屏、中屏、窄屏三档布局：宽屏可保留主编辑区 + sticky 摘要，主编辑正文内部滚动；中屏（约 900-1279px）必须让摘要区下移或折叠到主内容之后，header 自然堆叠，连续配置正文不得被过小 `max-height` 压扁；窄屏必须单列组织 header、模式切换、字段和摘要，不得依赖横向滚动兜底。只有确实采用步骤导航的页面才允许为步骤导航定义稳定的多列布局。
- 窄屏：AppShell、RouteContent、ConsolePage 和 EditorPage 必须共同解除视口裁切并允许页面级滚动，双栏折叠为单栏或抽屉；只改 body overflow 不算完成。large Dialog 的 body 自身滚动，Dropdown 使用 body portal、fixed 定位和上下碰撞计算，确保提交栏与菜单可达。
- 窄屏例外：`<1024px` 时详情正文（例如服务器详情概览）可恢复页面级滚动，概览 tab 在 `max-lg` 取消自身的内部滚动容器（`max-lg:h-auto max-lg:overflow-visible`）；`≥1024px` 仍由详情正文内部滚动，不得出现页面级滚动（`UI-SHELL-013`、`UI-SRV-030`）。
