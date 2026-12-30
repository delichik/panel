# 容器入口平台访问认证验收合同

本文约束“开启平台访问认证的入口域名”从浏览器访问、Panel 登录、跨节点换码到网关放行与吊销的完整行为。实现不得向业务容器透传 Seamark 身份，也不要求业务容器接入平台账号体系。稳定编号 `GWA-*` 与入口代理、身份、Agent 与页面域的关联条目共同适用。

## 1. 总体边界

- 认证策略按**域名记录**配置（`reverse_proxy_routes.auth_enabled`），默认关闭；存量路由关闭时行为与改动前完全相同。首期不提供域名级授权名单，有效平台账号登录即放行所有开启认证的入口。
- 开启认证的域名下不得存在单条路径降级公开；确需公开资源时只能拆分独立域名。`/_platform/auth/callback` 固定保留给平台回调，不得与任何业务路径规则冲突。
- 认证只保护经过 Seamark 入口代理的 HTTP(S) 访问与 WebSocket 握手；已建立的长连接/WebSocket 首期不因退出或吊销中断。平台会话只使用受路径限制的 `__Host-Panel-SSO`，管理 API 继续只接受 `Authorization: Bearer`，临时访问凭证不得生成该 Cookie。
- 业务源站不得收到任何 `__Host-PGW-*` Cookie，也不得通过 `Set-Cookie` 写入、覆盖或删除该前缀；业务自己的 Cookie、`Authorization`、401/403 与 `WWW-Authenticate` 保持原语义。

## 2. 平台登录与授权

- `GWA-AUTH-001`：常规账号 `POST /api/v1/auth/login` 成功后，响应在既有 Bearer token 之外设置 `Set-Cookie: __Host-Panel-SSO=<session JWT>; Path=/api/v1/gateway-auth/authorize; Secure; HttpOnly; SameSite=Lax`。该 Cookie 不接受临时凭据登录、不得发送给其它 `/api/v1/*` 路径，也不得被管理 API 当作认证来源。退出、自助改密、重置密码、强制登出、账号禁用与重置 `jwt-secret` 后，该 Cookie 与网关凭证均不得继续生效；更新/退出响应尽力以同 Path/Max-Age=0 清除它。验证点：登录/退出 Handler Cookie 属性测试、Validate 只接受 kind=session JWT、资料/密钥代次回归测试。
- `GWA-AUTH-002`：`GET /api/v1/gateway-auth/authorize?tx_id=...` 不要求 Bearer；浏览器仅凭该路径上的有效 `__Host-Panel-SSO` 即可被识别。无 Cookie、过期、签名/代次错误或账号已禁用时必须 `302` 到 `/login?redirect=<编码后的授权地址>`（登录页成功登录后用整页跳转回到授权地址，不能用前端路由内部跳转为 404 页面）；有效会话必须为已登记事务生成一次性 code 并 `302` 到精确的 `https://<登记域名>/_platform/auth/callback?code=...&state=...`。登录跳转与回调响应带 `Cache-Control: no-store` 和 `Referrer-Policy: no-referrer`。失败不得回显 token、code 或账号存在性。验证点：Handler 测试覆盖无 Cookie/禁用/有效/未知事务及两个响应头。
- `GWA-AUTH-003`：节点发起登录时生成随机 `state` 与 PKCE `code_verifier`（challenge = SHA-256 code_verifier 的 base64url），经既有 Panel→Agent mTLS 双向流请求 Panel 创建内存事务；事务 5 分钟过期，返回不透明 `tx_id`。网关向浏览器写短期 `__Host-PGW-Txn` HttpOnly/Secure/SameSite=Lax Cookie 并 302 到 `panel_authorize_url?tx_id=...`。`panel_authorize_url` 必须由 Panel 配置提供，不得从请求 Host、`X-Forwarded-*` 或客户端参数拼接；回调地址固定为 `https://<登记域名>/_platform/auth/callback`。验证点：PKCE S256、事务过期/未知节点/非该域名网关拒绝、合法事务 302 与 Cookie 属性。
- `GWA-AUTH-004`：授权码 60 秒过期且一次性；跨节点回调（A 创建事务、B 命中回调）也可经流向 Panel 换码。Panel 必须核验节点 B 对该域名的网关归属、事务与 state 匹配、code hash、PKCE verifier、事务未过期且授权时会话仍有效，并在互斥下原子消费 code；重复、过期、state/PKCE 错误或会话失效都被拒绝，且不能产生第二次签发。授权码只能存放内存，不落数据库。验证点：正确赎回、重复 code、过期 code、错 state、错 verifier、失效会话、非网关 B 与并发赎回测试。
- `GWA-AUTH-005`：服务访问凭证使用独立 RS256 密钥（与 Panel HS256 `jwt-secret` 完全分离），JWT header 必含 `alg=RS256`、`kid`；payload 必含 `typ=pgw+jwt`、`iss=seamark`、`aud=origin=规范化域名`、`ver=该域名当前 auth_ver`、`iat`、`exp`、`jti`。`exp` 不超过签发后 30 分钟，也不超过平台会话剩余有效期。成功换码后网关本地验签通过才写 `Set-Cookie: __Host-PGW-<shortId>=<JWT>; Path=/; Secure; HttpOnly; SameSite=Lax; Max-Age=1800`，清除事务 Cookie，303 回到原请求的站内相对路径与查询串；最终 URL 不含 code/JWT。回跳仅允许原始站内相对路径，拒绝外部 URL、`//`、反斜杠、控制字符和编码歧义。验证点：JWT 声明/过期上限/RS256 签名、Cookie 属性、回跳净化、成功回调 303。
- `GWA-AUTH-006`：`gateway_auth_tokens` 仅存 jti 索引（jti、user_id、ug、origin、expires_at、revoked_at），不存原始 JWT；`gateway_auth_signing_keys` 存 RS256 公钥与经 secretStore 加密的私钥密文，节点只收公钥。触发退出/账号禁用/改密/重置密码/强制登出时按用户吊销全部未吊销 jti；重置 `jwt-secret` 时吊销全部。吊销经双向流实时推送（在线节点目标 ≤5 秒确认）；Agent 校验 jti 撤销且按域名 `auth_ver` 校验。`auth_ver` 在普通保存/编辑/整表替换时必须保留现值，只有显式“使当前域名全部已签发凭证失效”才原子递增并触发受影响网关 reload。验证点：app.db 索引表迁移/不存 JWT、按用户与全量吊销、流推送与撤销拒绝、普通编辑不复位 auth_ver、显式失效递增与 reload。

## 3. 网关验证、Cookie 隔离与协同

- `GWA-GW-001`：受管网关由 Panel 管理，镜像线为 OpenResty（同步入口代理镜像检查/自动补丁更新与 `FAC-RP-014` 的版本采集命令）；Agent 使用宿主 `/run/panel-gateway-auth/auth.sock`（容器同路径 bind mount）提供只允许 `Verify`、`BeginLogin`、`Callback` 的内部服务。Agent 启动/重启在未取得一致策略与公钥快照前所有受保护入口 fail-closed；策略未就绪、密钥缺失、Agent 超时一律拒绝转发并返回 503，不得放行或回退匿名访问。旧 Agent 缺少可选能力 `gateway-auth` 时 Panel 不得下发开启认证的路由，状态显示节点能力不足。验证点：镜像/命令/mount 渲染测试、能力声明与节点状态、无快照 Verify 503、超时/缺密钥 503。
- `GWA-GW-002`：`Verify` 对每个受保护请求校验：签名与 kid、claims（typ/iss/aud/origin/ver/exp/iat）、节点与 Panel 时钟偏差 ≤30 秒（否则 ACK 标记失败并拒绝验签）、jti 未撤销、`ver` 等于该域名当前策略、同名 `__Host-PGW-*` Cookie 不得重复且受管 Cookie 数量超限直接拒绝。凭证有效时返回 204，并在响应头给出剔除全部 `__Host-PGW-*` 后保留业务 Cookie 的 `Cookie` 值；网关只向业务上游发送该过滤值，并保持 `Authorization` 原样。响应方向网关必须过滤业务上游 `Set-Cookie` 中所有保留前缀，保留其余多条业务 `Set-Cookie`；不得误删 Agent 写出的 PGW Cookie。AnyAccess 中继转发给同样开启认证的 origin 网关时属于网关间内部转发：relay 仍需执行 Verify，但必须保留 PGW Cookie 供 origin 本地验签，不得在 relay→origin 环节剥离或过滤 Set-Cookie，避免 origin 401 循环；只有 origin 转发业务容器时才执行双向剥离。验证点：有效/过期/错误 aud/ver/撤销/重复 Cookie/超限、时钟偏差、请求与响应双向过滤、多业务 Set-Cookie 保留、relay→origin 保留凭证与 origin→业务剥离。
- `GWA-GW-003`：无凭证或凭证无效时，只有可确认的顶层 `GET` 页面导航（`Accept` 含 `text/html` 且 `Sec-Fetch-Mode: navigate` 或 `Sec-Fetch-Dest: document`）才由 `@pgw_login` 经 `BeginLogin` 发起 302 登录跳转；不得让 `auth_request` 子请求直接返回 302。静态资源、XHR/Fetch、无法确认类型、POST/PUT/DELETE/上传等缺失凭证返回 401，不返回登录 HTML、不缓存或重放请求体；WebSocket/SSE 握手按同一凭证规则校验，已建立连接不被首期吊销切断。受保护路由强制 `proxy_cache off` 并禁用共享缓存；写操作与 WebSocket 握手校验 `Origin` 必须与规范化域名一致（错误 Origin 拒绝）。验证点：导航/Accept/Sec-Fetch 矩阵、XHR/POST 401、WebSocket 握手与 Origin、`proxy_cache off` 渲染。
- `GWA-GW-004`：受保护 `location` 与回调 `location` 继续通过 `WriteNginxHTTPRouteOptionsWithInherited` 继承 `server` 级 HSTS/Alt-Svc/安全响应头；保留 `error_page 502 503 504 @panel_upstream_unavailable`，auth_request 将 Agent 503/超时折叠为 500 时映射为 `error_page 500 =503 @panel_upstream_unavailable` fail-closed 页，且不得吞掉业务源站自身返回的 401/403/500 或 `WWW-Authenticate`。`/_platform/auth/callback` 关闭访问日志或使用不含查询串格式，stdout 与 Panel 日志不得出现 code/state/JWT。Agent 登录流程响应携带 `X-PGW-Auth-Result: denied`，Nginx `log_format main` 记录 `pgw=$upstream_http_x_pgw_auth_result`；`proxy_security` 对带 `pgw=denied` 的未登录 401/403 不归类为 `auth_bruteforce`/`forbidden_probe`，但路径扫描等其他分类仍生效。`custom_server_directives` 不得移除/覆盖 `error_page 401 = @pgw_login`、500→503 映射、`error_page 502 503 504`、认证内部 location 与回调精确 location，也不得新增能吞掉回调的业务 location。验证点：安全头继承、源站 401/403/500/WWW-Authenticate 透传、回调日志脱敏、pgw 标记防误封与路径扫描保留、自定义指令隔离。
- `GWA-GW-005`：离线宽限默认 5 分钟，敏感入口可配置“断连即拒绝”；离线截止取 JWT `exp` 与“最近一次确认连通 + 宽限”较早者；严格模式在双向流断开时立即拒绝。Panel 失联、Agent 重启与流重连期间不得扩大可用窗口；连接恢复后重新取得策略、公钥与撤销列表再放行。Agent 发现时钟偏差 >30 秒必须告警并拒绝验签，不得自行放宽阈值。验证点：普通宽限/严格断连/exp 取早/断连重连/时钟偏差测试。
- `GWA-GW-006`：签名密钥在缺少活跃密钥时自动生成（旧 app.db 或密钥/凭证索引表被清空/丢失后可自动重签）；新密钥先以 `pending` 发布公钥，待所有在线且具备 `gateway-auth` 能力的网关节点 ACK 携带该公钥的快照后才切为 `active` 开始签名，旧密钥保留到旧凭证 TTL 之后（无在线目标节点时可直接切签）；未完成切换前旧 active 继续签发，节点未收到新公钥导致的新凭证验证失败保持 fail-closed 并由下一次快照收敛。消息重复、乱序或回滚不得产生未授权放行，也不得让 `auth_ver` 回退或已吊销凭证复活；Agent 对旧/重复策略必须按单调版本与当前快照处理，不能把旧 `ver` 重新写回。验证点：密钥自动重建/轮换确认顺序、乱序重复消息、失效版本回退测试。

## 4. 数据与迁移

- `GWA-DATA-001`：`reverse_proxy_routes` 追加 `auth_enabled`（NOT NULL DEFAULT 0）、`auth_ver`（NOT NULL DEFAULT 1）、`auth_strict_offline`（NOT NULL DEFAULT 0）；app.db 新增 `gateway_auth_tokens` 与 `gateway_auth_signing_keys` 两表（产品决策：随 app.db 与现有系统热备一起保留，不放入 security.db）。两模型进入 AppModels；旧 alpha 库通过 ORM AutoMigrate 增列/建表，旧行默认关闭认证且 `auth_ver=1`，不要求重建库，不改写既有路由字段。若中间开发库曾在 security.db 创建同名表，则由“只保留已知表”裁剪清理，新表为空并自动重建密钥、用户重访重签。密钥密文使用既有秘密存储主密钥，密文/私钥/原始 JWT 永不进入 API 响应、日志或普通导出；短期事务与授权码只在内存，不因 app.db 热备而持久化。验证点：models 表清单/表数、旧 schema 升级测试、迁移默认值、无秘密泄漏测试。

## 5. 管理界面

- `GWA-UI-001`：入口代理设施域名记录编辑器与应用程序反代编辑器提供简洁「平台访问认证」区块：`要求平台认证` Switch（默认关；`effectiveHttps=false` 时禁用并提示先启用 HTTPS）、离线策略（默认 5 分钟 / 断连即拒绝）、`使当前域名全部已签发凭证失效`（已有已保存域名才可用，需显式确认；成功后回显递增的 `authVer`）。节点状态列表展示每个网关的已生效/同步中/节点能力不足/离线或落后/失败及原因，仅据本地状态读取，不在 GET 中触发远端调用。普通保存/取消不得意外递增 `authVer`。验证点：前后端字段往返、HTTPS 禁用、失效确认与回显、状态枚举/i18n 渲染与断言。
