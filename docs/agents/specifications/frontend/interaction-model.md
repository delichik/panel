# v3 交互模型规范

> 适用：新 `web/`（React 19 + React Router + Zustand）。六条交互原则是所有页面必须遵守的底线；它们是**约束**，不是页面交互的答案——每个页面的信息层级、操作流、表单组织必须从该页面的用户任务出发，禁止照搬 `web-old/` 归档页面。
> 基础组件语义见 [interaction-patterns.md](interaction-patterns.md)；视觉 token 见 [visual-tokens.md](visual-tokens.md)；完整视觉规则以 [seamark-web.md](seamark-web.md) 为准。旧半成品术语（`EditorPage`、`LoadingOverlay`、`useOverlayBehavior`、`TableDetailLayout`、`motion-stagger` 等，见 `web-old/` 归档）在本文件不再作为实现依据。

## 1. 操作分级

部署与设施诊断须明确错误对象、原因与下一步；容器状态、部署结果和请求日志样本不得混称健康。原诊断/失败运行日志用折叠且内部滚动区域展示，按需检查无后台轮询，并丢弃配置变化后的迟到响应。

**做法**

- 每个作用域（页面、详情区、对话框、表格行）至多一个主操作（`Button variant="primary"`）；页面级主操作放 `PageHeader` 的 `actions`，对象级操作放对象所在表格的行操作区。
- 危险操作（删除、停用、重置）使用 `Button variant="danger"` 或 `MenuItem danger`，不与主操作同色并列，且必须经 `ConfirmDialog`（`tone="danger"`，默认初始焦点在取消）确认；高风险操作可在 `ConfirmDialog` 的 `children` 里放 `InfoBar`/`Checkbox` 等补充确认。
- 批量操作栏只在存在选中项时出现，无选中即消失。
- 常用操作直接平铺可见，只有低频/危险操作收进 `Menu`（`icon` + `label`，`danger`/`disabled`/`separatorBefore`）；需要参数面板或逐文件/逐节点上下文的操作保留在对话框/抽屉/详情内。

**反例**

- 一页多个 `primary` 按钮争抢视线；删除与保存并排同色。
- 无选中项时批量栏常驻占位。
- 把某台服务器的"重启 Agent"放进全局 `PageHeader`，形成"未绑定当前资源"的误导。

## 2. 列表查询进 URL

**做法**

- 搜索、筛选、排序、分页状态同步进 URL query（`useSearchParams`；如 servers 的 `q`/`page`/`server`/`tab`/`subtab`，certificates 的 `selected`，events/logs 的过滤与分页参数）；返回页面、刷新或复制链接时从 URL 恢复。
- 列表必须区分四种空态：**无数据**（`EmptyState` + 引导创建）、**筛选为空**（提示调整条件）、**加载失败**（错误 + 重试）、**无权限**（说明而非报错）；表格内的真实空态用 `TableEmptyRow` 或 `EmptyState`（按页面壳）。
- 分页用共享 `Pagination`（`page`/`pageSize`/`total`/`onPageChange`，可选 `onPageSizeChange`），固定在列表底部，不随表格正文滚动；搜索用 `SearchInput`（本地化 `aria-label`、可选清空）。

**反例**

- 筛选只存在组件内存，后退即丢失；把查询参数编码进 localStorage 导致链接不可分享。
- 四种空态混用一句"暂无数据"；用 `EmptyState` 的标题冒充加载失败详情。

## 3. 编辑脏状态与离开保护

**做法**

- 表单打开时以当前对象值初始化；有未保存修改时离开要确认或拦截。新 web 的实际实现：`ApplicationEditorView` 在脏状态下注册 `beforeunload` 并拦截站内链接跳转弹确认；设施存储共享（`StorageShareFacility`）与注册表编辑（`RegistriesPage`）用 `ConfirmDialog`（放弃修改 / 继续编辑）确认。其它页面若新增多字段编辑必须沿用同类保护，不假定存在全局 `useBlocker`。
- 本地校验错误就近显示在字段旁（`FormField` 的 `error` + `aria-invalid`/`aria-describedby` 接线），提交失败时保留用户输入并聚焦首个错误字段；服务端错误以 `useErrorDialog` 呈现，或按页面契约在表单内就地展示。
- 提交期间按钮 `loading` 且表单控件禁用，禁止重复提交；对话框/抽屉在提交中可传 `dismissible={false}` 防止 Esc/关闭按钮中断；取消返回时不得静默丢值。

**反例**

- 修改后静默允许离开，数据丢失。
- 服务端校验失败只在右上角弹一条瞬时 toast，用户找不到出错字段。
- 提交中按钮仍可点击导致重复创建。

## 4. 异步操作两阶段

**做法**

- 区分"请求已接受"（任务已创建/已提交协调）与"执行完成"（任务成功/失败）。按钮反馈只承诺前者；Toast 的成功文案只能是"已提交/已接受"等，不暗示部署已完成。
- 创建后台 execution 后提供追踪入口（跳转 `/tasks` 详情或就地卡片，`ActivityLink`/路由动作）；`/events` 与 `/logs` 不自动轮询。
- Execution 状态可恢复：刷新页面后仍能经服务器详情 Agent 卡片或 `/tasks` 看到进行中 run；轮询/SSE 沿用现有机制。
- 长时间运行操作给出进行中指示（`Spinner`/`Button loading`/`ProgressBar` 不确定态），UI 不假死；页面卸载停止本页轮询，服务端已接受工作继续执行。
- 创建任务前的规划/校验失败必须在资源详情保留结构化原因与活动入口，提交失败后重载诊断，不能只依赖短暂 Toast；没有执行就不伪造任务。
- 部署 remote-fence monitor 且尚无 Agent 步骤进度时，使用独立警告状态（系统核实中），不得推断成功/失败，也不得要求用户声明成败；投影出真实阶段后按普通部署进度展示；部署操作状态与实例运行状态分别呈现。
- 维护清理等后台操作进入页面先查询当前状态、离页后可恢复阶段与时间；网络异常只表示请求/结果未确认，重试状态查询不得重发写请求；部分删除失败说明已有批次无法回滚；逻辑清理完成与后台恢复成功分别判断（`useRuntimeCleanup` / `MaintenancePage` / `ClearRuntimeDataDialog`）。

**反例**

- "保存并应用"的成功提示暗示部署已完成。
- 提交后无任何任务入口；刷新后进行中任务从界面"消失"。

## 5. 反馈分层

**做法**

全局反馈只有三种渠道，按"谁触发、是否阻塞用户"互斥选择：

1. **事件通知 / 成功提示（右上角 Toast）**：只承载后端过程事件通知（`EventNotificationBridge` 经 `GET /api/v1/notifications` 长轮询，见 `UI-SHELL-065`、`ENG-EVT-011`）与用户显式操作的**成功**提示（保存成功、已复制、任务已提交）。HTTP 请求（`module=http`）永不成为事件通知，请求日志统一 `debug`（`ENG-LOG-009`）；`level=debug` 的例行过程事件不进通知。使用 `useToast()`：`notify({ key, tone, title, message, action, duration })` 或 `success`；`tone: 'danger'` 默认被路由到全局错误 Dialog，唯一例外是事件通知桥传 `eventNotice: true` 的终态失败通知（渲染为 `ui-toast--danger` + `role="alert"` 的断言型 toast，带「查看日志」动作，不弹 Dialog）；`eventNotice` 仅限 `EventNotificationBridge` 使用，由 `toastPolicy.test.ts` 静态守卫约束；同一 `key`（如 `eventId`）原地更新；`ToastProvider` 管理右上角栈（最多 `MAX_TOASTS = 3`，默认 3.5s、带动作 6s，悬停/聚焦暂停计时）。
2. **全局错误 Dialog**：只承载"用户当前阻塞操作"的失败——保存/提交/创建/更新、删除、确认类动作、测试连接、重启/部署/停止、证书签发/续签/导入/导出、登录/改密、外观保存/上传/移除/恢复默认、语言持久化等显式动作，以及阻塞性冲突/被阻止。使用 `useErrorDialog()`：`const reportError = useErrorDialog(); reportError(title, error)`，宿主 `ErrorDialogHost` 挂载在 `App.tsx` 路由树之上；缺少宿主时必须抛错（不得静默丢弃）。一次只呈现一个 `Dialog`，含标题、可选详情，复用 Dialog 的焦点圈定/Esc/滚动锁语义；自动/后台任务结果以事件通知为准，不弹错误 Dialog。`ToastApi` 虽暴露 `error`/`warning`，但阻塞动作失败**不得**改走 Toast；`error()`/`warning()` 及 `notify({ tone: 'danger'|'warning' })` 在业务代码中的使用受 `toastPolicy.test.ts` 静态守卫限制（仅通知桥等基础设施可调用 `warning`，`danger` 仅在通知桥 `eventNotice: true` 下成为 toast）。
3. **就地状态**：页面/区块首次加载失败、手动刷新失败、后台自动刷新失败、自动保存失败只在失败作用域显示错误空态、陈旧标记或 `AutoSaveStatus` 的 `error` 状态 + 重试入口；有旧数据时保留旧数据，不弹窗、不 Toast。

- **结构化错误就地展示**：表单校验在字段旁与提交区摘要；配置诊断在对应面板；阻塞性冲突/被阻止走全局错误 Dialog；高风险覆盖用 `ConfirmDialog` 而不是错误 Dialog。
- 状态用语义色表达（success/warning/danger/info），经 `Badge`/`StatusBadge`/`InfoBar`/`ProgressBar`/`RatioRing` 与 `statusTone.ts` 获得，不与品牌色混用；未知状态用中性 tone。

**反例**

- 把加载失败、自动刷新失败或自动保存失败做成 danger toast 或错误 Dialog。
- 把字段校验或结构化诊断做成错误 Dialog；把字段校验错误送进右上角 Toast。
- 在右上角显示 HTTP 请求日志、请求异常或后端自由错误文本。
- 用 Toast 承载唯一的多行服务端错误详情，几秒后消失无处可查。
- 事件通知的失败状态同时再弹错误 Dialog；用 error 红做普通强调、用 primary 蓝表达"成功"。

## 6. 加载骨架屏

**做法**

- 整页首次加载用 `Skeleton`，按页面真实结构铺设，不用裸 `Spinner` 居中铺满全页。
- **固定框架与标签先行，只对动态数据占位**：页面/分区标题、说明、`Tabs`、卡片外壳（`.surface-panel` / `SettingsSection` / `SettingsCard` / `ChartCard`）、表格表头（`<thead>`）、固定字段 label、静态图标与静态操作栏在首次加载期间即渲染真实结构；仅等待接口返回的数值、状态胶囊、列表行与控件值使用 `Skeleton`，栅格列数、卡片数量与控件尺寸与真实 UI 对齐。
- 局部加载（切换选中对象、刷新单个区块）保留在当前区域内：显示该区域骨架或 loading，不影响页面其余部分。
- 已有内容后的刷新保留原内容 + 局部 loading 指示，不清空重闪。
- 切换上下文（换服务器、换对象）立即清空旧数据并显示加载态，忽略迟到响应；覆盖式详情在选中对象变化时重置内部状态；同一对象的刷新不重播进场。
- `Dialog`/`Drawer` 正文、编辑器初始化草稿、显式阻塞操作进行中（保存/上传/退出）可用按钮 `loading` 或正文内 loading 态；有固定标题/标签/表头的面板不得用整块遮罩掩盖内容。
- 新 web 的进场动效主要是 `.shell-page` 的 `shell-page-enter` 与 `ui.css` 内组件动效；旧 `motion-stagger`/`motion-reveal`/`motion-table-row` 类已归档。新增列表动效必须遵守 `prefers-reduced-motion`，且仅首屏/新增项播放。

**反例**

- 每次刷新都整页白屏 + 居中 spinner。
- 用大块占位遮住固定标题、Tabs、表头或字段 label，或骨架结构与真实 UI 脱节。
- 切换选中对象期间仍展示上一对象的数据；局部刷新导致整页布局跳动。

## 附：对话框与浮层

- `Dialog`（`web/src/components/ui/Dialog.tsx`）：原生 `<dialog>` 顶层显示；`sm` 400px / `md` 548px / `lg` 1024px / `xl` 1280px（`xl` 只读详情与日志超大浮窗，高上限 920px 且四周至少 16px，正文内部滚动）；`variant="page"` 用于卡片式二级页面（默认 `xl`，顶栏固定、中大屏内部滚动、`<768px` 恢复 `calc(100vw - 8px)`/`calc(100dvh - 8px)` 自然滚动，背景保留主列表/目录页），支持 `headerActions`（渲染于关闭按钮前）与 `bodyFlush`（去除默认正文内边距以配合内部滚动容器/吸顶表头）；`title`/`description`/`footer`/`closeLabel`；默认 `closeOnBackdrop=false`（编辑/表单/确认防误触），**只读详情卡**（服务器/凭据/证书/密钥/DNS 记录/应用详情/设施只读概览/事件/日志）显式开启 `closeOnBackdrop=true`；`dismissible=false` 时提交中忽略 Esc 与关闭；`initialFocusRef` 可指定初始焦点；固定 header/footer、唯一可滚动 body，关闭后焦点归还触发点。打开期间锁定背景滚动；支持 `@starting-style` + `transition-behavior: allow-discrete` 的浏览器提供退场过渡（遵守 `prefers-reduced-motion`）。
- `ConfirmDialog`：基于 `Dialog`，`tone` 默认 `danger`（实心危险确认、初始焦点取消），`loading` 时不可关闭；必须传 `confirmLabel`/`cancelLabel`，影响说明用 `description`/`children`。不可逆/危险操作必须用它，普通编辑用标准 `Dialog` 承载完整字段表单。
- `Drawer`：`side` 左/右（默认右）、`width` 默认 440px、窄屏不超过视口；同样默认 `closeOnBackdrop=false`、Esc/关闭按钮/焦点归还/滚动锁；用于窄屏导航抽屉（镜像仓库已统一迁至 `Dialog variant="page"`）。
- `Popover` / `Menu`：传送/顶层定位并按触发控件对齐、视口边界收敛；`Menu` 项为 `role="menuitem"`，支持 ArrowUp/ArrowDown/Home/End/Enter/Space，Esc/Tab/外部点击关闭并把焦点还给触发器，`href` 项渲染真实链接，`aria-disabled` 项不可聚焦。`Popover` 支持 `trigger`/`open`/`onOpenChange`/`side`/`align` 等（见 `Popover.tsx`），左侧/下方碰撞收敛由 `anchored.ts` 计算。
- 快捷交互与列表提示：主列表页支持按 `/` 快捷聚焦当前可见的 `SearchInput`（跳过输入控件与代码编辑器，支持顶层弹窗作用域，`SearchInput` 空态显示 `/` 键提示，`<768px` 隐藏）；宽表 `.ui-table-wrap` 自动设置 `data-scroll-left`/`data-scroll-right` 以展示左右横向滚动阴影提示；复制动作统一复用 `CopyButton`（就地 1.6s `Check` 反馈）；表格主名称/标题优先使用 `.ui-table-link` 直达详情/编辑。
- 多浮层同时打开时只有最上层响应 Escape/焦点模型；嵌套浮层的层栈由 `components/ui/modal.ts`（`pushLayer`/`removeLayer`/`isTopLayer`）与 `anchored.ts` 管理，`handleCancel` 调用 `event.stopPropagation()` 防止嵌套 `<dialog>` 的合成 cancel 事件冒泡到外层卡片 `Dialog`；页面不要手写全局 `z-index` 层级或自建焦点陷阱。
- `Tooltip` 当前**没有**共享实现；需要说明的图标按钮用 `aria-label` + `title`，或使用 `InfoBar`/说明文字，不新写页面私有 Tooltip 样式。
- 所有浮层视觉由 `ui.css` 的 token 统一（`--color-surface-overlay`/`--shadow-overlay`/`--radius-panel` 等），页面不自造浮层样式；浮层动画成对实现且不得改变焦点时序与键盘模型。
- 旧 `web/src/composables/useOverlayBehavior.ts` 仅作归档残留，不再作为新组件依赖；新浮层组合 `Dialog`/`Drawer`/`Popover`/`Menu` 即可复用最新的模态和锚定实现。
