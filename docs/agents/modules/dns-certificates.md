# DNS 与证书模块

> [!WARNING]
> 本文是非规范的历史实现说明，已由 [DNS、证书与密钥资产验收规范](../acceptance/dns-certificates-key-assets.md) 替代。后续改动以稳定验收编号为准。

## List And Snapshot Contracts

- Domain certificates, self-signed certificates, and key assets return `ListPage` responses. List rows omit private material, file paths, metadata, and reference detail.
- 自签证书列表（`GET /api/v1/self-signed-certificates`）与普通密钥资产列表（`GET /api/v1/key-assets`）只返回用户资产；Panel 内置的 Agent CA/TLS（`systemManaged` / `agent_tls`）不会出现在这些列表中，仍由「设置 → 系统证书」页面（`GET /api/v1/key-assets/system`）管理。Panel HTTPS 的 `panel-ca`/`panel-tls`（`systemManaged` / `panel_tls`）同样不进入普通分页列表，但 `panel-tls` 会通过统一的 TLS 选择接口提供为可用的只读选项。
- DNS record GET reads `dns_record_snapshots` only and returns `items`, `observedAt`, `stale`, `refreshing`, optional `refreshTaskId`, and optional `lastRefreshError`; it never calls a DNS provider.
- Record refresh is an async POST returning `202` and `taskId`; the frontend waits for completion and reloads the snapshot.
- `GET /api/v1/dns/domains` is a paginated local summary query with optional `q`; provider credentials and provider access checks are excluded from the list path.

## 适用场景

修改 DNS 域名管理、Cloudflare 集成、ACME 签发、证书存储、自动续签、证书变量或应用与反向代理证书联动时，先读本文档。

## 关键入口

- DNS 服务与 handler：`internal/modules/certificates/dns/`
- Cloudflare provider：`internal/modules/certificates/dns/cloudflare.go`
- 证书服务与 handler：`internal/modules/certificates/certs/`
- ACME 集成：`internal/modules/certificates/certs/acme.go`
- 周期续签：`internal/modules/certificates/certs/tasks.go` 注册周期输入，由 `internal/modules/tasks/` 内部 worker 驱动
- 前端 DNS 页面：`web/src/pages/dns/DnsPage.tsx`（对话框 `DnsDialogs.tsx`、模型 `model.ts`）
- 域名证书、自签证书与密钥资产页面：`web/src/pages/certificates/CertificatesPage.tsx`（`CertificateDialogs.tsx`、`SecretRevealDialog.tsx`、`assetImportEditor.ts`、`model.ts`）
- API：`web/src/api/dns.ts`、`web/src/api/certificates.ts`、`web/src/api/keyAssets.ts`
- 类型：`web/src/types/dns.ts`、`web/src/types/certificates.ts`、`web/src/types/keyAssets.ts`

## API 范围

- DNS 域名：`GET/POST /api/v1/dns/domains`，`PUT/DELETE /api/v1/dns/domains/{id}`
- DNS 记录：`GET/POST /api/v1/dns/domains/{id}/records`，`PUT/DELETE /api/v1/dns/domains/{id}/records/{recordId}`
- 域名证书：`GET/POST /api/v1/certificates`，`DELETE /api/v1/certificates/{id}`
- 立即续签：`POST /api/v1/certificates/{id}/renew`
- Agent 与 Panel HTTPS 系统内置证书由服务器模块提供：`GET /api/v1/key-assets/system`，重置使用 `POST /api/v1/key-assets/system/{id}/reset`。Panel 默认链为独立的 RSA-2048 `panel-ca` -> `panel-tls`，不复用 Agent 的 Ed25519 CA。
- 自签证书：`GET/POST /api/v1/self-signed-certificates`，`POST /api/v1/self-signed-cas`，`POST /api/v1/self-signed-certificates/{id}/renew`，`DELETE /api/v1/self-signed-certificates/{id}`
- 统一密钥资产：`GET /api/v1/key-assets`，`GET /api/v1/key-assets/{id}`，`POST /api/v1/key-assets/ca|tls|ssh/generate|import|exports`，`POST /api/v1/key-assets/imports/preflight`，`POST /api/v1/key-assets/imports/{planId}/execute`，`POST /api/v1/key-assets/{id}/reissue|regenerate`，`DELETE /api/v1/key-assets/{id}`，下载路径 `/api/v1/key-assets/{id}/files/{kind}` 与 `/api/v1/key-assets/exports/{taskId}/download`。Panel HTTPS 选择器使用统一的 `GET /api/v1/key-assets/tls`，返回同一 `key_assets` 表中具备完整证书和私钥、通过监听兼容性校验的 TLS 资产，包含 ACME、用户资产和 Panel 内置 `panel-tls`，排除 Agent 专用证书，不传域名也不按 SAN 筛选。

## Cloudflare 认证

- Cloudflare provider 使用 REST API v4 和 Bearer API Token。
- 域名配置只接收域名、provider 和 API Token；Account ID 不属于业务配置。
- Token 至少需要目标 Zone 的读取权限以及 DNS 记录读写权限。
- provider 通过域名查询 Zone ID，不要求用户输入 Zone ID 或 Account ID。
- `dns_domains` 使用 `provider_config_json` 保存非敏感 provider 配置，使用 `provider_secret_ciphertext` 保存经 `secretstore` 加密的凭据 JSON。
- 新 schema 不包含 `api_token_secret`、`account_id` 等厂商专用列。
- 升级旧数据库时，启动流程在主密钥加载后加密旧 Token，并事务重建 `dns_domains` 表以删除旧列。
- 旧客户端提交的 `accountId` 会被 JSON 解码忽略。
- 新增或编辑域名时，后端先使用最终生效的 Token 和域名访问 Cloudflare，验证失败不得写入本地记录。
- Cloudflare provider 与 ACME 客户端在未显式传入 `http.Client` 时使用带 30s 超时的默认客户端，避免远端请求挂起阻塞 handler 或签发任务。
- 升级迁移：仅存在 legacy `account_id` 列、无 token 来源且无已有 ciphertext 时保留空凭据并正常完成迁移，不阻塞启动；该域名实际使用时返回明确的凭据缺失错误。

## DNS 行为

- DNS 记录不落本地数据库，实时读写 Cloudflare。
- 记录列表按 `result_info.total_pages` 读取全部分页。
- 记录名可以是 `@`、相对名称或 Zone 内完整名称，发送前统一规范化。
- Cloudflare 错误优先解析官方 envelope 中的错误码和消息。
- 切换域名时立即清空旧记录并展示加载状态，只接受当前域名请求的响应。
- 域名左侧选择行只负责切换域名；编辑和删除操作放在右侧已选域名详情标题区，不在选择行中显示更多菜单。
- 前端 DNS 记录表和证书列表在桌面端作为满高表格卡片展示；表格体独立滚动并吸收剩余高度，分页固定在卡片底部。域名/证书详情操作和记录行操作使用 `AppActionButton` / `AppActionGroup`；记录行编辑、删除使用带文字的小按钮，刷新和新增记录位于记录标题区。
- `GET /api/v1/dns/domains/{domainId}/records` 只读取 `dns_record_snapshots`，不得同步访问 DNS Provider。`POST .../records/refresh` 创建 `dns_records_refresh` 任务并异步替换快照；首次未刷新返回空数组。记录创建、更新、删除仍同步调用 Provider，成功后重建本地快照。新增记录前，后端会先拉取目标 zone 现有记录做主机名冲突预检：目标主机名已存在同类型记录（如 CNAME）时自动改为更新该已有记录，不阻塞新增流程；CNAME 与 A/AAAA 互斥的跨类型冲突仍返回“该主机名已存在 CNAME 记录”等友好提示；预检拉取失败不阻断原创建流程。
- 入口代理与 DNS 联动通过 `dns.SyncProxyRecords` 实现：按 zone 聚合期望记录，默认同步只增删改带 `comment=panel:reverse-proxy` 标记的记录，不修改用户自建记录；每个目标 zone 独立尝试，单 zone 失败不阻断其他 zone。记录类型为 A（IPv4）和 AAAA（IPv6），TTL 默认 120、`proxied=false`。创建 A/AAAA 前会预检目标主机名是否已有用户自建 CNAME，冲突时不创建并标记该 zone 失败、显示冲突原因。显式 `Takeover`（经 `confirmTakeover`）可删除同主机非托管 A/AAAA/CNAME 后再写入托管记录，TXT/MX 等无关类型保留。
- Cloudflare 返回 81054（主机名已存在 CNAME）时统一映射为友好冲突错误。
- 同步失败不会回滚入口代理配置；失败信息写入 `facility_app_configs.dns_sync_json` 的对应域名状态，并可经 `dns_proxy_records_sync` 任务或 `POST /api/v1/facility-apps/reverse-proxy/dns-sync` 重试。

## 证书行为

- `key_assets` 是所有 CA/TLS/SSH 材料的统一存储表，证书链、指纹、有效期和私钥都按统一资产模型保存并加密；材料来源通过资产 metadata 标识，ACME 资产使用 `origin=acme`，不在普通密钥资产列表中重复展示。
- `certificates` 只保存 ACME 生命周期字段（域名、申请范围、状态、续签计划和错误）及 `asset_id` 关联，不保存证书内容。ACME 签发/续签成功后原子更新对应 key asset，失败保留上一份可用材料。
- ACME key asset 仅供域名证书服务内部读取和删除；普通 key-assets API 对其详情、文件下载、导出和删除统一返回不存在，避免同一证书在两个工作流中被重复管理。
- 旧版本 `certificate_path`/`private_key_path` 仅用于启动期迁移和兼容读取，不再由新流程写入；迁移完成后文件会清理。旧的 `key_asset:` TLS 引用和 `certificate:` 引用继续可读，新的 ACME 证书使用 `certificate:<id>:certificate|private_key`。

- ACME 使用 DNS-01 challenge；challenge 创建后，无论后续步骤成功或失败都必须尝试清理。
- ACME 账户私钥持久化在数据目录中并跨签发复用；使用同一密钥注册时如果 ACME 服务端返回账户已存在，必须通过 `GetReg` 恢复现有账户后继续创建订单，不能把正常的账户复用当作签发失败。
- 证书签发按用户提交的前缀列表生成 SAN：`@` 表示根域名，普通前缀追加到托管域名前，`*` 或 `*.name` 只覆盖对应位置下一层标签；签发成功后更新 key asset 中的材料、有效期，并在生命周期记录中保存续签时间。
- 已签发的域名 HTTPS 证书通过应用侧内部文件 registry 注册为 `certificate:<cert-id>:certificate|private_key`，可被应用 `panel_file` 挂载；未签发证书不进入目录，也不能读取。
- 续签或重新签发成功后重新部署受影响应用并同步反向代理；普通应用刷新和反向代理协调必须分别尝试，某个应用刷新失败不能阻断入口网关证书更新尝试。失败时保留上一份可用文件。
- 签发、失败和续签记录任务日志；ACME 执行过程通过任务日志和步骤 metadata 展示账号、订单、DNS-01 challenge、授权等待、清理和 finalize 阶段；自动续期失败写入证书 `lastError`。
- 证书签发接口先持久化任务并返回 `taskId`，同时主动交给任务 manager 异步执行；后台 worker 只负责进程恢复和兜底唤醒，正常签发不得依赖轮询才开始运行。
- 自签证书页面只管理用户 CA/TLS。系统内置 CA/TLS 位于独立的“设置 → 系统证书”页面，使用左侧选择器和右侧详情，仅提供查看状态与允许的重置操作；系统资产不能通过普通 key asset API 删除、重签、下载、导出或导入覆盖。Panel 自定义监听证书保存前必须是 RSA-2048+、覆盖 Panel 域名、包含 ServerAuth 且链签名使用常见 RSA 算法。
- 自签证书与密钥页面的类型（CA/叶子、CA 证书/TLS 证书/SSH 密钥对）、下载文件类型和 CA 下拉标签均通过 i18n 提供，随界面语言切换。
- 新 `web/` 不再使用旧 `AppMasterDetailWorkspace`/`AppSelectorPanel`，也不再使用已归档的 `ConsolePage` 模板；使用 `Page`/`PageHeader`/`PageBody` 与共享 UI kit 组合页面，并保持桌面内部滚动。
- 域名证书、自签证书和密钥资产必须通过路由子页呈现不同工作流，不能退回通用 `CollectionPage` 或同一参数化列表。
- 自签证书和密钥的新增/生成是页面主操作或详情区操作；导入资产、导出和批量导入预检必须明确展示任务/冲突反馈，真实 API 不存在的能力必须禁用并说明，不能用 Mock 伪装成功。
- 单个密钥资产导入使用 large Dialog：SSH 只编辑私钥材料，CA/TLS 通过私钥/证书 tab 切换并且只挂载当前 plain CodeMirror。tab 只属于本地展示状态，不进入导入 DTO；材料不会自动格式化或保存，导入失败必须在弹窗内可见并保留正文。

## 验证

- 后端 DNS 或证书行为改动运行 `task test:backend` 或 `task build:backend`。
- 前端页面、API 类型或交互改动运行 `task test:web` 或 `task build:web`。
- 同时修改前后端契约时验证两侧。

## 文档更新触发

新增 DNS provider、DNS 记录字段、认证参数、证书字段、ACME 行为、续签规则、证书变量或相关 API 时，必须更新本文档。
