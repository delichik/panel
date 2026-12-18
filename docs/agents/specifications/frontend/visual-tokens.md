# 视觉 Token 与主题外观规范

> 适用范围：新 `web/`（React 19，Seamark UI v1.1）。本文件是 token 速查与外观数据契约；完整视觉规则、组件用法和交付格式以 [seamark-web.md](seamark-web.md) 为权威。
> 唯一视觉真源是 `web/src/styles/tokens.css`（语义变量、深色主题、9 个 `[data-accent]`）与 `web/src/styles/base.css`（环境背景、实色外壳、焦点环、工具类）。本文件中的色值只是当前快照，改 token 时以源码为准并同步本文件与 `seamark-web.md`。
> 旧前端（React 19 + Tailwind 4 的 Seamark 半成品迁移）已归档到 `web-old/`；其 `styles/main.css`、`components/shell`、`components/patterns`、Tailwind 工具类与旧 `--panel-*` 变量在新 `web/` 中均不存在，不要按旧路径找 token。

## 1. Token 组织

| 类别 | 变量 / 规则 | 位置 |
| --- | --- | --- |
| 字体 | `--font-sans`（Inter → PingFang SC → Microsoft YaHei → Noto Sans SC → system-ui）、`--font-mono`（JetBrains Mono → Cascadia Code → Consolas…） | `tokens.css` `:root` |
| 字阶 | `--text-caption` 12/18、body 13/20、group 15/22、title 23/34、title-lg 28/36、display 40/52；对应 `--leading-*` | `tokens.css` |
| 间距 | `--space-1..8` = 4/8/12/16/20/24/32/40 | `tokens.css` |
| 圆角 | `--radius-xs` 4、`sm` 6、`control` 8、`panel` 12、`auth` 16、`pill` 999 | `tokens.css` |
| 控件与外壳 | `--control-sm` 32、`--control-md` 40、`--control-lg` 44、`--touch-min` 44；`--header-height` / `--panel-shell-header` 52；`--sidebar-width` / `--panel-nav-width` 174；`--sidebar-compact` / `--panel-nav-width-compact` 62 | `tokens.css` |
| 动效 | `--duration-fade` 83ms、`--duration-fast`/`--duration-base` 167ms、`--duration-normal` 250ms、`--duration-slow` 333ms；`--ease-standard`、`--ease-enter`、`--ease-exit`、`--ease-move` | `tokens.css` |
| 语义色 | `--color-bg`、`surface*`、`text*`、`border*`、`overlay`、`neutral-soft`、`success*`、`warning*`、`danger*`、`info*`、`accent*`、`focus` | `tokens.css` `:root` 与 `[data-theme='dark']` |
| 强调色 | `--accent-seed`、`--accent-strong`、`--accent-hover`、`--accent-active`、`accent-on-strong`，以及派生 `--color-accent`、`--color-accent-hover`、`--color-accent-soft`、`--color-accent-soft-hover`、`--color-accent-border`、`--color-focus`、`--color-primary*`、`--color-primary-fg` | `tokens.css` `:root`、`[data-theme='dark']`、`[data-accent='…']` |
| 阴影 | `--shadow-overlay`（浮层）、`--shadow-auth`（登录卡）；常驻卡片无阴影 | `tokens.css` |
| 环境 | `--app-backdrop`、`--shell-surface`、`--shell-blur`、`--panel-mica-thumb`（仅背景图片 data URL） | `base.css` |
| 工具类 | `.page-stack`、`.fill-col`、`.fill-scroll`、`.row`(+`--wrap`/`--between`/`--end`)、`.grow`、`.muted`、`.text-caption`、`.form-stack`、`.form-pair`、`.form-actions`、`.form-note`、`.surface-panel`(+`--padded`)、`.section-title`、`.section-description`、`.u-mono`、`.u-tabular`、`.u-truncate`、`.u-break`、`.u-internal-scroll` | `base.css` |

组件与业务页面只引用语义变量；禁止把十六进制/颜色字面量、任意字号、任意圆角或自造阴影写进页面或页面族 CSS。组件自身样式集中在 `web/src/components/ui/ui.css` 与 `web/src/components/layout/{shell,page}.css`，页面族样式只在 `web/src/pages/<族>/*.css` 且必须使用 `--color-*` 等 token。

## 2. 语义色快照（浅色 / 深色）

| 语义 | 浅色 | 深色 |
| --- | --- | --- |
| 页面底色 `--color-bg` | `#f5f7fa` | `#0d151f` |
| 卡片/导航/输入 `--color-surface` | `#ffffff` | `#151f2b` |
| 弱表面 `--color-surface-muted` | `#f0f4f8` | `#1a2635` |
| 悬停/激活表面 | `#f7fafd` / `#eef4fc` | `#1c2a3a` / `#1b2e44` |
| 标题正文 `--color-text` | `#132438` | `#e4edf6` |
| 次要 `--color-text-secondary` | `#607186` | `#9baec2` |
| 12px 辅助 `--color-text-tertiary` | `#58697e` | `#abbdd1` |
| 边框 `--color-border` / `--color-border-subtle` | `#e1e7ee` / `#edf1f5` | `#2b3848` / `#22303f` |
| 强调（蓝）`--color-accent` | `#1463d5` | `color-mix(seed 58%, #fff)` |
| 成功 `--color-success` | `#078466` | `#48d8af` |
| 警告 `--color-warning` | `#99510a` | `#ffb35b` |
| 危险 `--color-danger` | `#cc4646` | `#ff8181` |
| 信息 `--color-info` | `#1463d5` | `#7ebaff` |

- 浅色警告特意加深到 `#99510a`、12px 辅助文字使用 `text-tertiary`，以保证小字可读；仅调整视觉变量，不得把状态语义改成颜色本身。状态徽标/提示必须带文字或可读名称。
- 主按钮用 `--color-primary`（浅色为 `--accent-strong`，默认 `#1463d5`，白字 `--color-primary-fg`）；深色主题的链接色 `--color-accent` 是提亮后的蓝，不得直接当白字按钮底色。
- 状态色一律经 `Badge`/`StatusBadge`/`InfoBar`/`ProgressBar`/`RatioRing` 与 `statusTone.ts` 的 tone 映射使用；不得用品牌色表达成功或普通强调。

## 3. 强调色（9 个，`[data-accent]`）

| `data-accent` | 浅色 seed / strong | hover / active |
| --- | --- | --- |
| `blue`（默认） | `#1463d5` / `#1463d5` | `#0d50b4` / `#0a4298` |
| `teal` | `#038387` / `#038387` | `#026c70` / `#02595c` |
| `green` | `#107c10` / `#107c10` | `#0d680d` / `#0a560a` |
| `gold` | `#986f0b` / `#916a0a` | `#7a5908` / `#624706` |
| `orange` | `#ca5010` / `#c44d0f` | `#a6410c` / `#87340a` |
| `red` | `#c50f1f` / `#c50f1f` | `#a70c1a` / `#890a15` |
| `pink` | `#c239b3` / `#c239b3` | `#b334a5` / `#982b8c`（active `#7f2375`） |
| `purple` | `#8764b8` / `#8160b1` | `#6e5098` / `#5b427e` |
| `gray` | `#69797e` / `#657579` | `#556367` / `#465255` |

- 表格内容以 `tokens.css` 的 `[data-accent]` 规则为准；`web/src/design/appearance.ts` 的 `ACCENT_PRESETS` 只保存 `id`/`seed`，并由 `appearance.test.ts` 校验 `tokens.css` 里有对应的 `[data-accent='<id>']` 块——新增/改名强调色时两处及 `types/appearance.ts` 同步修改。
- 深色主题下 accent 及其 hover、soft、border 由 `color-mix(...)` 派生；不要在 JS 里复制派生色值，读取主题色统一用 `web/src/utils/cssColor.ts` 的解析工具（供 ECharts 等 canvas 场景使用）。

## 4. 主题、环境背景与外观数据

外观数据模型在 `web/src/types/appearance.ts`，文档应用与保存语义在 `web/src/design/appearance.ts`；组件通过 `<html>` 上的 data 属性响应，不各自监听主题。

| 属性 | 取值 | 说明 |
| --- | --- | --- |
| `data-theme` | `light` / `dark` | 同时设置 `root.style.colorScheme` |
| `data-accent` | 9 个 id 之一 | 对应 `tokens.css` 的强调色块 |
| `data-background` | `preset` / `image` / `none` | `image` 时 `--app-backdrop: var(--panel-mica-thumb, none)`（仅环境画布，不是毛玻璃表面） |
| `data-preset` | `aurora` / `dusk` / `mist` / `slate` | `base.css` 的 `:root[data-background='preset'][data-preset='…']` 径向渐变背景 |
| `data-mica` | 保留旧值 | **仅为兼容旧设置数据**：`base.css` 对所有 `data-mica` 都强制 `--shell-surface: var(--color-surface)`、`--shell-blur: none`，无任何视觉效果、无 UI 开关 |

- `APPEARANCE_CACHE_KEY = 'panel.appearance.cache'` 只做首屏缓存，`GET/PUT /api/v1/settings/appearance` 是唯一真源；缓存读取做结构校验，非法值丢弃。
- 图片背景：服务端上传前客户端校验 `image/jpeg`/`image/png`，上限 8 MiB，长边超过 2560 时缩放；缩略图 data URL 写入 `--panel-mica-thumb`（变量名是历史兼容保留）。`appearance.ts` 的 save 流程为乐观更新、失败回滚并抛错给调用方走全局错误 Dialog（`UI-SET-013`）；只改 accent 时不提交 background，保留已上传图片。
- 旧 `lighthouse` / `ocean` 只在尚未初始化时一次性迁移到新预设/强调色，随后删除旧 localStorage 键。
- 主题/背景/强调色默认值为 `system` / `none` / `blue`；`system` 由 `prefers-color-scheme` 解析。新增外观字段必须同步后端契约、`types/appearance.ts`、`design/appearance.ts`、本文件与 `seamark-web.md`。

## 5. 表面、背景与阴影

- 常驻表面（卡片、导航、输入框、表格容器、弹层）为 `--color-surface` 实色 + 1px `--color-border`；`--shell-surface` 始终实色，**没有 Mica / 磨砂 / `backdrop-filter`**。`prefers-reduced-transparency` 与 `forced-colors` 在 `base.css` 中继续降级为实色/系统色。
- 大面积渐变只允许出现在 `base.css` 的环境背景（aurora/dusk/mist/slate 预设与图片背景）及登录/维护页背景（`--gradient-auth`/`--gradient-hero`）；不得给卡片、页头、侧栏加渐变。
- 常驻卡片无投影、无悬浮位移；阴影只用于浮层（`--shadow-overlay`）与登录卡（`--shadow-auth`）。
- 动效只用 `--duration-*` 与 `--ease-*`；`prefers-reduced-motion` 下关闭动画与过渡（`base.css`）。页面切换进场由 `.shell-page` 的 `shell-page-enter` 承担。

## 6. 校验与未验证

- `web/src/design/appearance.test.ts`（7 个用例，jsdom）读取 `tokens.css`/`base.css` 校验预设与强调色契约、主题 data 属性写入、图片校验、保存/回滚与旧值迁移；`i18n` 与页面测试见 [testing.md](testing.md)。
- 新 `web/` **没有**旧 `styles/tokenGuard.test.ts` / `tokensContrast.test.ts` 等价守卫，也没有浏览器截图或自动对比度扫描。新增/修改 token 时需人工核对对比度（尤其是 12px 小字）并在交付「已验证与未验证」如实说明。
- 2026-12-17 本次为纯文档重写，未运行测试/构建，未做浏览器视觉验证；以上 token 数值来自对 `tokens.css`、`base.css`、`appearance.ts` 的静态阅读。
