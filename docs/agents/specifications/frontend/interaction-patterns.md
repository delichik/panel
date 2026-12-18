# 统一交互组件模式

> 本规范记录跨页面复用的交互 primitives 与 patterns。新 `web/` 是 React 19 + Vite 前端，统一从 `@/components/ui`（`web/src/components/ui/index.ts`）导入；下文 props 均为实际接口。业务页面遇到同类问题时必须优先复用这些组件，避免在页面内手写视觉相近但行为不同的控件。旧半成品组件名（`PaginationBar`、`TableDetailName`、`DateTimeRangePicker`、`ServerMultiPicker`、`AssetFileManager`、`LabelTip`、`ListCommandBar`、`DetailSection`、`DiskUsageChart`、`ConsolePage` 等）在新 `web/` 中不存在，见 `web-old/` 存档；旧 `web-old/` 不可作为新页面依赖。视觉与状态约束以 [seamark-web.md](seamark-web.md) 为准。

## 基础控件（`web/src/components/ui/`）

- `Button`：`variant` 为 `primary | secondary | ghost | danger | link`，`size` 为 `sm | md | lg`；支持 `icon` / `iconAfter`、`loading`、`block`。加载中保持宽度且阻止重复提交；不要用禁用态冒充加载。
- `IconButton`：纯图标按钮，**必须**传本地化 `aria-label`；尺寸与触控热区规则见 Seamark 规范。`Spinner` 用于局部加载指示。
- `Input` / `Textarea` / `Select`：样式化的原生控件，接受通用 input/select 属性并透传 ref。`Select` 接收 `options: { value, label, disabled? }[]`，**不是**自定义 combobox/listbox，也没有 `searchable` 模式；不要把原生下拉当作需要另写一套浮层的理由，也不要再新增一套同义选择器。
- `FormField`：`label?`、`htmlFor?`、`hint?`、`error?`、`required?`、`optional?`、`children: ReactElement`；统一接线 label/`aria-describedby`/`aria-invalid`。弹窗、编辑器、设置页表单统一使用，禁止手写 label + error span；不提供 `LabelTip` 提示图标，必要说明写在 `hint` 或字段旁说明文案中。
- `Checkbox` / `Switch` / `RadioGroup`：原生语义的选择控件。`RadioGroup` 接收 `options: { value, label, description?, disabled? }[]` 与 `orientation`；单选互斥、切换保留按下状态等语义以原生控件和组件实现为准，不改变业务立即生效语义。
- `SearchInput`：`value`、`onChange(value)`、`placeholder?`、`ariaLabel?`、`onEnter?`、`disabled?` 等；内置前置搜索图标与清空按钮（有值时出现，清除后焦点回到输入框），`Escape` 清空，`Enter` 触发 `onEnter`。搜索状态仍由页面同步到 URL query；页面搜索一律复用它，不手写放大镜 + Input 组合。
- `SegmentedControl`：`value`、`onChange`、`options: { value, label, icon?, disabled? }[]`、`ariaLabel`（必填）、`size?: 'sm' | 'md'`。用于少量互斥视图/模式切换。
- `Tabs`：`tabs: { value, label, icon?, badge?, disabled? }[]`、`value`、`onChange`、`ariaLabel?`、`variant?: 'line' | 'pill'`、`idPrefix?`。设置分区、实体详情一级/子视图、证书域切换等使用；页面内不得用一排 `primary` 按钮表达选中态。
- `Pagination`：`page`、`pageSize`、`total`、`onPageChange`、`onPageSizeChange?`、`pageSizeOptions?`（默认 `[10, 20, 50]`）、`disabled?`。渲染 `from–to of total` 摘要、上一页/下一页与可选每页条数选择，越界页仅钳制显示，目标与当前相同不触发回调。只用于有限 `total` 的分页接口；没有游标分页模式，也不得为未知总数伪造 `total`。
- `Table`：对原生 `<table>` 的薄封装，页面继续写 `thead`/`tbody`/`tr`/`th`/`td`。默认 `wrapped=true` 自动包一层 `.ui-table-wrap`（表面、边框、圆角、内部滚动）；`wrapClassName="fill-scroll"` 让表格占用 flex 列的剩余高度；`stickyHeader?`、`density?: 'md' | 'sm'`、`wrapStyle?`、`className?`。`TableEmptyRow` 传 `colSpan` 与空态内容。表头须使用真实 `<thead>`/`scope="col"`；首次加载保留真实表头，仅动态数据用 `Skeleton` 占位；已有数据刷新时保留旧行。表格横向/纵向滚动都不得升级为页面滚动。
- `PropertyList`：`items: { label, value, mono?, wide? }[]`、`columns?: 1 | 2 | 3` 的只读属性列表；替代各页手写 `<dl>`，加载期间保留固定标签、仅值位置显示 `Skeleton`。
- `EmptyState`：`icon?`、`title`、`description?`、`action?`、`compact?`；用于真实空结果（与加载骨架、读取失败提示区分）。
- `Skeleton`：`width`、`height`、`radius`、`lines`；用于初载与加载中占位，结构与真实 UI 对齐。不要用整页 spinner 或大块占位遮住固定标题/Tabs/表头/字段 label。
- `ProgressBar`：`value: number | null`（`null` = 不确定进度）、`max`、`tone`（`neutral | accent | success | warning | danger | info`）、`size?: 'sm' | 'md'`、`label?`、`showValue?`；保留文本值，未知进度不得显示 100%。
- `RatioRing`：`value: number | null`（`null` = 无有效样本、空环）、`size?`、`strokeWidth?`、`tone?`、`label?`；纯 SVG 当前值占比环（不再有 `DiskUsageChart` 薄包装）。`role="img"` 与可读名称由组件处理；无样本不伪造 0%。
- `StatusBadge` 与 `web/src/components/ui/statusTone.ts`：`StatusTone = neutral | success | warning | danger | info`；`StatusDomain = server | task | certificate | resource | operation | generic`，`statusToneMaps` 集中维护状态到 tone 的默认映射，`resolveStatusTone(domain, status, tone?)` 允许业务确有差异时显式覆盖，未知状态回落中性。`Badge` 是通用小标签（`tone`、`size?: 'sm' | 'md'`、`icon?`）。状态文案由页面本地化后传入，不得只靠颜色。
- `CodeEditor`：CodeMirror 编辑器，`value`、`onChange?`、`language?`（`plain | yaml | json | shell | nginx | properties | dockerfile`，映射在 `codeEditorLanguage.ts`）、`readOnly?`、`height?`、`minHeight?`、`ariaLabel?`、`placeholder?`。内置查找/替换面板：`Mod-f` 查找、`Mod-h` 替换、`F3`/`Shift-F3` 下一个/上一个、`Escape` 关闭；长文本在编辑器内部滚动。二进制/压缩包不走编辑器。
- `Chart`：ECharts 封装，接收 `option`、`height?`（默认 260）、`ariaLabel?`、`loading?`、`notMerge?`；图表库只在 `Chart` 内部使用，业务页不得直接 `import echarts`。指标曲线、KPI 序列由 `pages/servers/MetricChart.tsx`（页面域组件）基于 `Chart` 组装，服务器指标面板与设施页的指标/网络探测视图共用；`ChartCard`（`pages/servers/ChartCard.tsx`）是页面域图表卡壳。

## 弹层、反馈与错误分层

- `Dialog`：基于原生 `<dialog>` 与 `web/src/components/ui/modal.ts` 的模态 helper；`open`、`onOpenChange`、`title?`、`description?`、`size?: 'sm' | 'md' | 'lg' | 'xl'`（最大宽 400 / 548 / 1024 / 1280）、`footer?`、`closeLabel?`、`closeOnBackdrop?`（默认 `false`）、`dismissible?`（默认 `true`；`false` 时忽略 Esc 与关闭按钮）、`initialFocusRef?`、`hideCloseButton?`。`xl` 为只读详情/日志的超大浮窗：宽 `min(1280px, 100vw−32px)`、高 `min(920px, 100dvh−32px)`（四周至少 16px 安全边距），固定 header/footer、仅正文内部滚动；服务器详情、事件/日志详情、应用容器日志、容器文件预览与服务器容器日志共用此形状，普通表单/确认仍用 `sm/md/lg`。默认只能通过关闭按钮、取消操作或 Escape 关闭；焦点圈定、`Esc` 只处理顶层、关闭归还焦点、正文内部纵向滚动由宿主/组件负责；业务正文不得依赖外层页面滚动。
- `ConfirmDialog`：`open`、`onOpenChange`、`title`、`description?`、`confirmLabel`、`cancelLabel`、`tone?: 'primary' | 'danger'`（默认 `danger`）、`loading?`、`onConfirm`、`children?`。用于删除、停用、重置、覆盖导入、未保存离开等需要决策的操作；`danger` 使用实心危险确认按钮并把初始焦点放在「取消」，**不得**默认聚焦删除。`onConfirm` 返回 Promise 时组件自动进入处理中；处理中不可关闭、取消禁用；失败保持弹窗打开，由调用方通过错误 Dialog/就地反馈报告。影响说明与可选复选框通过 `description`/`children` 传入，文案由页面 i18n 提供。
- `Drawer`：`open`、`onOpenChange`、`title?`、`description?`、`footer?`、`width?`（默认 440）、`side?: 'right' | 'left'`（默认 `right`）、`closeLabel?`、`closeOnBackdrop?`（默认 `false`）、`dismissible?`、`initialFocusRef?`、`hideCloseButton?`。用于实体详情/侧边编辑等覆盖式详情；新 `web/` 的详情形态由各页现有实现决定（如 `RegistriesPage` 用 Drawer，服务器详情用 `?server=` 驱动的 `ServerDetailDialog`），**不再有 `TableDetailLayout`**；新增或修改页面时沿用所在页面族的既定详情容器，不另造第二套切换壳。
- `Menu`：`trigger: ReactElement`、`items: { label, icon?, onSelect?, href?, danger?, disabled?, separatorBefore? }[]`、`align?: 'start' | 'end'`、`ariaLabel?`。`role="menu"`/`menuitem`，支持上下方向键、Home/End、Enter/Space，Escape/外部点击/Tab 关闭并归还焦点；`href` 项渲染真实链接。仅低频/危险操作收入「更多」菜单，高频操作平铺。
- `Popover`：锚定浮层（`anchored.ts` 的定位/焦点工具），用于筛选、外观、自动刷新等轻量面板；点击外部/Esc 关闭并归还焦点，不用于承载阻塞式确认。
- `Toast` / `ToastProvider` / `useToast`：`ToastProvider` 挂在应用根部（见 `web/src/app/App.tsx`）；`const { notify, success, info, warning, error, dismiss } = useToast()`。右上角最多 3 条，默认约 3.5s、带动作约 6s，悬停/聚焦暂停；传相同 `key` 原地更新并重置倒计时。**右上角只承载事件通知与成功/信息提示**；`tone: 'danger'` 与 `error()` 默认不会生成 toast，而是转交全局错误 Dialog（见下）。唯一例外：`EventNotificationBridge` 为事件终态失败通知传 `eventNotice: true`，渲染为 `ui-toast--danger` + `role="alert"` 的断言型 toast（带「查看日志」动作，不弹 Dialog）；该标记不得被业务代码使用（`toastPolicy.test.ts` 静态守卫）。事件通知由 `EventNotificationBridge.tsx` 经 `GET /api/v1/notifications` 长轮询推送，并以 `eventId` 作为 `key` 原地替换同事件生命周期更新；不得用全局最近请求或解析提示文本关联。
- `useErrorDialog` / `ErrorDialogHost`（`web/src/components/ui/errorDialog.tsx`）：全局阻塞错误 Dialog，在 `App.tsx` 中作为路由视图祖先挂载一次（`<ErrorDialogHost>` 包裹路由内容与 `<ToastProvider>` 内层），缺少宿主时 `useErrorDialog()` 显式抛错，不得静默丢弃。`const reportError = useErrorDialog(); reportError(title, error?)` 是常用入口；需要「查看日志」深链等更多字段时可调用 `emitErrorDialog({ title, message?, error?, logsTo?, logsLabel? })`。只承载用户显式阻塞动作（保存/提交/删除/确认/登录改密/显式导入导出与清理/外观或语言持久化等）的失败；一次呈现一个，新错误替换当前内容；初始焦点在关闭按钮；不得用它承载页面/区块加载失败、自动刷新失败或自动保存失败（这些保持就地状态与重试）。
- 页面/区块加载失败、后台刷新失败、自动保存失败：就地 `InfoBar`/错误文案 + 重试，保留旧数据，不清空整页；只有用户主动动作的失败进入全局错误 Dialog。

## 模式与状态

- **自动刷新**：共享实现在 `web/src/pages/overview/useAutoRefresh.ts`（localStorage `panel.autoRefresh`，默认 `10m`；模式 `off | 10m | 30m | 1h`，对应 `AUTO_REFRESH_INTERVALS`；非法/旧值回落默认）。概览页（`OverviewPage.tsx`）、服务器详情指标面板（`MetricsPanel.tsx`/`ServerDetailDialog.tsx` 使用同一组模式并在当前标签页激活时刷新）、网络探测设施（`NetworkProbeFacility.tsx`）已接入；账户页可修改偏好。轮询须防重入、标签页不可见时暂停、目标数据加载中跳过本轮；失败保留旧数据；不得把 30s 写进正式调度，也不要新增旧秒级模式。
- **设置页自动保存**：`web/src/pages/settings/useDebouncedAutoSave.ts`（`AUTO_SAVE_DELAY = 500`、`AUTO_SAVE_SAVED_VISIBLE_MS = 2000`、`AutoSaveState = 'idle' | 'pending' | 'saving' | 'saved' | 'invalid' | 'error'`）与 `SettingsPrimitives.tsx`（`SettingsSection`、`SettingsCard`、`AutoSaveStatus`、`FieldError`、`useAutoSaveLabels`）。分区修改后 500ms 防抖，仅提交本分区子资源；同一分区串行、请求期间的新修改在响应后重新开始防抖；成功不弹成功 toast，仅状态指示，约 2s 后回 idle；本地校验失败 `invalid` 不发请求；保存失败保留用户输入并就地重试，不弹 toast、不弹错误 Dialog。JWT 重置、系统证书重置、清空事件/日志、只写凭据密码保存、备份立即执行/下载/删除/还原、外观上传/移除/恢复默认仍是显式动作按钮，不改为自动保存；外观分区保持乐观即时保存（`UI-SET-013`），不纳入防抖。语言切换立即 `setLocale` 并走 general 防抖保存，持久化失败回滚界面语言并弹全局错误 Dialog（`UI-SHELL-022`/`UI-SHELL-065`）。状态文本经 `role="status"`/`aria-live` 播报，错误提供有本地化名称的重试按钮。
- **未保存更改离开保护**：没有全局路由 blocker；`ApplicationEditorView` 在有未保存本地编辑时注册 `beforeunload` 并拦截站内链接跳转，使用 `ConfirmDialog` 确认放弃；`StorageShareFacility`、`RegistriesPage` 等也有各自的确认弹窗。新增编辑态页面沿用「离开前确认 + 保存中阻止关闭」模式，不得只在保存时提示。
- **文件与资产**：新 `web/` 没有统一命名的 `AssetFileManager`；应用文件浏览/编辑在 `web/src/pages/applications/`（`ContainerFileBrowser`、`assetFileManager.ts`、`archivePath.ts`、`localAssets.ts`），设施静态资产与反向代理编辑在 `web/src/pages/facilities/`。同域内必须复用该域已有文件逻辑，不在页面内复制第二套；不得把旧 `AssetFileAdapter` 名或路径写进新页面。
- **应用/设施/服务器详情**：各页通过 URL search params（如 `?server=`、`?selected=`、`?tab=`、`?subtab=`）保存可刷新/可回退的选中与子视图；`lazyPage.tsx`/`RoutePageFallback.tsx` 负责页面级懒加载与占位。路由切换由 `app/router.tsx` 与 `app/pageLoaders.ts` 统一管理，页面不自行改路由表。

## 使用规则

1. 页面内不得为同类控件重新手写尺寸、圆角、选中态、禁用态或加载样式；缺能力时先扩展 `web/src/components/ui/` 或对应页面域的共享组件，并同步更新本规范与 `INDEX.md`。
2. 通用组件（`components/ui`、`components/layout`）不绑定业务 API、路由或业务 i18n key；业务文案由页面传入并按 [i18n-guide.md](../../../i18n-guide.md) 维护，不要依赖组件内英文默认值。
3. `StatusBadge` 的 tone 映射是默认规则；未知状态用中性。状态文案由页面翻译或格式化后传入，不得靠字符串猜测成功。
4. `ConfirmDialog`、`Drawer`、`Dialog` 只负责交互入口与焦点/关闭语义；请求、错误摘要、任务入口与两阶段反馈由业务页面按 [interaction-model.md](interaction-model.md) 实现。
5. 账号/凭据/服务器表单的凭据字段共享 `pages/credentials/credentialForm.ts` 的校验与负载逻辑；字段错误就地呈现并把焦点移到首个错误。
6. 中大屏布局中，表格、卡片正文与详情/日志在 `PageBody`（或 `Table`/`ChartCard` 等）提供的内部滚动区域完成滚动，不得恢复页面级滚动；窄屏（≤767.98px）可按 `layout-system.md` 恢复页面滚动。
7. 详情/选中态的 URL 同步遵循所在页面族现有实现；打开用 `push`、关闭用 `replace`（或页面既定的 `setSearchParams` 方式）保留可回退性；不要把已移除的 `TableDetailLayout`/`MasterDetailLayout` 结构重新引入。
8. 设置页保持单页 + 顶部 `Tabs`（`/settings/:section`、`/settings` 重定向 general），切分区不重载页面、不重播整页转场、不重拉全量设置；分区用 `SettingsSection` + `SettingsCard`，内容区独立滚动；分区 actions 只放 `AutoSaveStatus` 与保留的显式动作按钮。
9. 列表筛选宽屏用单行工具栏（`SearchInput` + 1–2 个 `Select`/`SegmentedControl`/`Popover` 筛选），窄屏折叠；不得用一排 primary 按钮表达筛选选中态；搜索词仍同步到 URL query。
10. 应用/设施/服务器/证书/凭据/注册表等实体页面沿用各自现有的表格 + 详情/Drawer/Dialog 形态与操作入口，不为对齐旧模板而迁移为统一工作台壳。

## 当前接入记录（新 `web/`）

- `web/src/pages/applications/`：`ApplicationsPage` 列表/编辑/详情/日志弹窗（`ApplicationLogsDialog`）复用 `Dialog`/`Select`/`Button`/`CodeEditor` 等；`ContainerFileBrowser`、`assetFileManager.ts` 管文件/归档；未保存离开用 `beforeunload` + `ConfirmDialog`。
- `web/src/pages/servers/`：`ServersPage` 列表 + `?server=` `ServerDetailDialog`；`ServerDetailDialog` 承载概览/系统/资源/网络与安全各 tab 面板（`OverviewTab`、`MetricsPanel`、`AgentTab`、`PackagesTab`、`ContainersTab` 等），外加上下文/探测概览；`MetricChart`、`ChartCard`、`OsMark`、`ArchitectureMark`、`ProbeOverviewPanel` 为服务器页域图表/标识组件，设施指标页复用 `MetricChart`。
- `web/src/pages/overview/`：`OverviewPage` 用 `SummaryHeader`、`ServerCard`、`MetricCell`、`HistoryStrip`、`StatChip` 与 `RatioRing` 呈现状态总览头与节点卡片；自动刷新控件为页面内 `Select`/`Popover` 模式（共享 `useAutoRefresh`）。概览不使用 `surface-card` 包裹总览头。
- `web/src/pages/facilities/`：`FacilitiesPage` + 各设施组件（`MetricsFacility`、`NetworkProbeFacility`、`ReverseProxyFacility`、`StorageShareFacility`、`FacilityCatalog`、`FacilityLayout`）；指标/探测图复用 `pages/servers/MetricChart`，存储共享未保存确认使用 `ConfirmDialog`。
- `web/src/pages/registries/`：`RegistriesPage` 用 `Table` + `Drawer` 展示详情（`?selected=`），未保存修改有 `ConfirmDialog`。
- `web/src/pages/settings/`：`SettingsPage` + `SettingsPrimitives.tsx` + `useDebouncedAutoSave.ts`；`SettingsPage.tsx` 的 `SECTION_KEYS` 为 general、appearance、events、security、certificates、agent、auto-update、system-certificates、system；`AppearanceSection` 仍乐观保存，其余分区 500ms 自动保存；`EventsSection`、`WebDAVSettingsSection`、`BackupSettingsSection` 等复用同一组原语。
- 覆盖层与基础层已有单元测试：`components/ui/__tests__/{Dialog,Drawer,Menu,Tabs,Toast,toastPolicy,statusTone,codeEditorLanguage}.test.ts(x)`、`components/layout/__tests__/EventNotificationBridge.test.tsx`、`design/appearance.test.ts`、`i18n/{i18n,keyCoverage}.test.ts`；测试基座见 [testing.md](testing.md)。
- UI-SHELL/UI-PAGES 要求的页面状态（加载、空、失败、旧数据、无权限）与具体验收编号以 `docs/agents/acceptance/` 为准；本文只规定复用形态，不替代业务合同。
