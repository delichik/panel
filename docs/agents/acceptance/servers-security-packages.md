# 服务器、安全防护与软件包验收规范

本文约束 SSH 凭据、服务器登记、主机信任、系统探测、Panel Agent、UFW、fail2ban 和 APT 软件包维护。异步操作的 2xx 仅代表任务可靠创建或复用，不代表远端动作已完成。

## 1. 通用凭据（SSH / 镜像仓库）

- `CRED-API-001`：持有 `credentials.view` 的用户调用 `GET /api/v1/credentials` 时，接受 `page`、`pageSize`、`q`、`usage`（可选 `ssh|image_registry`），按创建时间倒序和 ID 稳定分页；行含 ID、名称、类型、用户名、适用场景 `usages` 和时间，不得选择或返回任何密文、密码、私钥或口令。
- `CRED-API-002`：`q` 必须只匹配名称或用户名并转义 LIKE 元字符；`usage` 非空时只返回包含该适用场景的凭据，非法值返回 `400 credential_usage_invalid`；空结果返回合法 `ListPage`，越界或非法分页按通用分页合同处理。
- `CRED-API-003`：创建/编辑凭据需 `credentials.manage`，必须要求非空名称、用户名、`password|private_key` 类型及合法非空 `usages`（缺省为 `["ssh"]`，合法值 `ssh`/`image_registry`，支持多选；`private_key` 不可包含 `image_registry`，否则返回 `400 credential_usage_incompatible`）；password 必须提供密码，private_key 必须提供私钥；验证失败不得写入记录。
- `CRED-API-004`：创建成功必须仅在 `credentials.secret_ciphertext` 保存经 secret store 加密的秘密 JSON；API、任务参数、日志和旧 `password_secret/private_key_path/passphrase_secret` 不得出现新明文。
- `CRED-API-005`：编辑同类型凭据时空 secret 表示保留旧秘密；非空 secret 才替换。切换类型时必须提供新类型必需秘密，并清除旧类型不再适用的秘密。凭据被服务器引用时不得移除 `ssh` 适用场景（返回 `409 credential_usage_in_use`）。
- `CRED-API-006`：`GET /credentials/{id}` 对私钥可返回算法、位数、SHA256 指纹和注释摘要；解密或摘要解析失败只省略摘要，仍不得返回私钥；不存在返回 404。
- `CRED-API-007`：删除未引用凭据成功后记录不可再读；被任一服务器引用时必须返回 409 `credential_in_use` 且保留凭据和引用。
- `CRED-MIG-001`：启动迁移旧秘密时必须先写入密文并验证可解密，再删除旧私钥文件，最后清空旧字段；任一步失败必须拒绝启动，重复执行不得丢失秘密；存量空 `usages_json` 自动回填 `["ssh"]`，存量自定义角色中的 `servers.credentials.manage` 自动迁移至 `credentials.manage` + `credentials.view`。

## 2. 服务器列表、登记与删除

- `SRV-API-001`：`GET /api/v1/servers` 只接受 `page`、`pageSize`、`q` 并返回 `ListPage<ServerSummary>`；摘要只含列表所需身份、IP/地址、可达性、credentialId及 Agent/UFW/权限信号、可选的 report 链路投影键 `agent.report.status` / `agent.report.stability` / `agent.report.disconnect_count_1h`（见 `AGT-RPT-006`），以及连接代理摘要键 `proxyMode`、`tunnelServerId`、`tunnelServerName`、`socks5Address`、`socks5Username`、`proxyInvalid`、`proxyError`（见 `SRV-PROXY-001`；摘要不得返回 `socks5PasswordSet` 或任何密码密文），不得读取或返回 notes、variables、完整 traits（含 `disconnect_events`）、Docker 配置、完整 OS/架构、指标或凭据秘密。
- `SRV-API-002`：`GET /servers/{id}` 才返回完整详情；纯读取列表或详情不得创建连通性、系统探测、Agent 部署或其他后台任务。
- `SRV-SAVE-001`：创建/更新必须要求名称、credentialId、1..65535 端口和非空 dockerHost；ipv4/ipv6 至少一个，且必须分别是对应族的 IP 字面量；客户端提交 `host` 必须以 `server_host_derived` 拒绝。
- `SRV-SAVE-002`：连接 host 必须由 ipv4 优先、否则 ipv6 派生；旧记录仅有 IP 字面量 host 时读取可回填对应族，非 IP hostname 不得伪造为新合法地址。
- `SRV-SAVE-003`：dockerHost 缺省展示值为 `unix:///var/run/docker.sock`，保存后必须用于 Agent 环境 `PANEL_AGENT_DOCKER_HOST`；Agent 通过 Docker Engine API 工作，不得改用 Docker CLI。
- `SRV-SAVE-004`：用户提交的 traits 必须忽略；系统 traits、架构、权限、Agent 和设施标记只由后端探测与协调更新。variables 和 notes按资源字段保存，秘密不得混入。
- `SRV-SAVE-005`：创建记录成功且 SSH executor 可用时必须创建并立即启动 `server_info_collect` bootstrap 任务，响应携带 `initialTaskId`；任务创建失败必须保留刚建记录并标记不可达/失败态，不得删除用户数据。
- `SRV-SAVE-006`：首次 bootstrap 只经 SSH探测发行版、结构化架构和非交互特权；初始信息采集失败必须把任务置失败、标记服务器不可达并记录具体错误，记录保留供用户重试、编辑或自行删除；之后 Agent 部署或完整信息刷新失败同样不得删除服务器。
- `SRV-SAVE-007`：更新必须先保存资源；随后的连通性探测失败只把节点标记不可达并记录错误，不得回滚更新或阻断 DNS 同步触发。
- `SRV-SAVE-008`：更新改变连接 host 且已配置 Agent 时，必须更新该服务器当前有效的 Agent endpoint、标记 incompatible、清除节点证书指纹/有效期并要求重部署。Agent endpoint 固定为 `https://host:9786`。
- `SRV-NAT-001`：**已废弃**（NAT 服务器能力已整体移除，无替代项）。服务器不再有 `kind` 字段，也不再有服务器类型选择；`server_kind_invalid` 错误码已删除。
- `SRV-NAT-002`：**已废弃**。`agentPublicPort` 已移除，Agent endpoint 固定为 `https://host:9786`。
- `SRV-NAT-003`：**已废弃**。反向代理不再需要拒绝 NAT 网关/源站；`reverse_proxy_server_nat_unsupported` 与 `reverse_proxy_origin_server_nat_unsupported` 错误码、以及切换类型时剥离 `agent.reverse_proxy.enabled` 的逻辑均已删除。
- `SRV-NAT-004`：**已废弃**。`GET/POST /servers/{id}/nat-ports` 与 `PUT/DELETE /servers/{id}/nat-ports/{mappingID}` 已删除，`nat_port_mappings` 表（含两个复合唯一索引与外键级联）与 `nat_port_*` 错误码一并删除。
- `SRV-NAT-005`：**已废弃**。面板不再记录任何 NAT 端口映射，因此也不存在“需开放端口”清单。
- `SRV-SAVE-009`：保存 IP 变化或删除服务器时必须异步触发引用该服务器的入口代理 DNS 同步；同步失败不回滚本地保存，且必须可由任务状态诊断。
- `SRV-DEL-001`：默认删除服务器（`DELETE /api/v1/servers/{id}`，未传 `cleanData` 或 `cleanData=false`/`0`）是纯本地控制面操作，不连接目标机并返回 `204`；目标机失联不得阻止本地删除。当用户显式传入 `?cleanData=true`（或 `1`）时走远端清理删除流程（见 `SRV-DEL-010`）。
- `SRV-DEL-002`：删除必须取消该服务器 queued、scheduled、failed_retryable 和可取消的 running 任务；已取消任务不得被迟到 worker 覆盖终态，正在执行的不可取消软件包升级不得被取消。
- `SRV-DEL-003`：同一 AppDB 事务内必须删除服务器、修剪应用 deployment server IDs、递增受影响应用 version并更新时间、移除概览卡片 serverIds；外键级联负责包/镜像缓存、实例和协调状态。
- `SRV-DEL-004`：AppDB 删除完成后必须清理 MetricsDB 的服务器指标；任一步失败必须返回错误，不得假称完整删除成功；再次删除不存在 ID 返回 404。
- `SRV-DEL-005`：AppDB 删除完成后应尽力删除该服务器的 Agent 节点证书资产（`agent-server-<serverID>`）；清理失败只记录告警日志，不得把已提交的删除报为失败，残留孤儿资产不得影响后续任何服务器的证书签发。
- `SRV-DEL-006`：删除服务器必须在同一事务内终结并删除该服务器的全部协调 Job。`jobs.server_id` 对 `servers(id)` 是 RESTRICT 外键，任何存活的 Job 行（包括永不清理的终态 Job）都会让删除失败，且失败必须表现为可识别的错误而不是未分类的 500 `internal_error`。活跃 Job（`pending`、`running`、`failed_retryable`）必须先置为 `cancelled` 并释放租约与冲突域锁，使活动日志留下一条取消结果；被删除 Job 对应的 `applications.job_id` 必须清空，不得留下悬空引用。删除不得因为目标机失联或存在 Job 历史而拒绝。
- `SRV-DEL-007`：同一事务内必须清理没有外键保护、却会让后续操作永久失败的服务器引用：删除该服务器在 `application_persistent_locations` 的记录（否则应用删除会因取不到节点而永远失败）、修剪入口代理设施的全局网关列表（`facility_app_configs.deployment_server_ids_json` 并递增 `version`）、修剪入口代理路由的源站与 AnyAccess 中继节点（`reverse_proxy_routes`）、修剪存储共享的存储节点（`storage_share_configs.servers_json`）并删除相关分区（`storage_share_partitions`）。修剪后源站为空的路由必须整条删除，不得留下没有后端的 upstream。
- `SRV-DEL-008`：服务器删除提交后，入口代理与存储共享必须按修剪后的配置重新收敛：重新渲染 nginx 配置、按剩余网关重算入口代理伪应用的启用状态与部署目标、重新下发存储导出。收敛失败只记录告警，不得把已提交的删除报为失败；也不得为已删除的节点创建协调 Job。
- `SRV-DEL-009`：因节点删除而失去全部部署目标的应用必须由系统自动停用，不得停留在“需要选择部署节点”的校验错误上。判定规则：`selected` 模式修剪后部署节点为空（同时清扫库内既有 0 节点仍启用的 `selected` 普通应用，排除设施应用）；`all` 模式面板内已无其他节点。只处理确实把被删节点当作部署目标的应用（显式列出该节点，或在该节点上仍有实例，以及库内残留的 `selected` 0 节点启用普通应用）。停用必须递增应用 `version` 与 `updated_at`，并在统一活动日志留下 `application.disabled` 事件（含被删节点与应用 ID）。停用后编排器按停用语义收敛该应用，用户重新选定节点并启用后恢复。仍有其他部署目标的应用不得被停用。
- `SRV-DEL-010`：删除服务器可选清除目标机数据（`DELETE /api/v1/servers/{id}?cleanData=true`）。查询参数 `cleanData` 仅接受 `""|false|0|true|1`，非法值返回 `400 server_delete_invalid`。为 `true`/`1` 时返回 `202 Accepted {"taskId"}`，异步执行 `server_cleanup_delete`（单服务器互斥冲突返回 `409 server_cleanup_delete_in_progress`）：先校验目标机 SSH 连通性与 root/免密 sudo 权限，并取消除自身外该服务器其他可取消任务与活跃 `application_deploy` 作业；随后经特权 SSH 在目标机仅清理 Panel 来源数据与 Agent——停止并移除 `panel-agent.service` 与 `/usr/local/bin/panel-agent`、删除带 `panel.application.managed=true` 标签的 Panel 托管容器与 `panel-apps` 网络、剥离 `/etc/exports` 中 `# panel-storage-share:managed` 段落（保持系统 `nfs-kernel-server` 运行）与清理已校验存储分区目录、删除 `/etc/panel-agent`（含证书）/ `/opt/panel` / `/var/lib/panel-agent` / `/tmp/panel-agent-*` / MPTCP sysctl 与 chrony drop-in 及存储配置 JSON。**不卸载** Docker、UFW、Chrony、NFS 等系统软件包，也**不停止**上述系统服务。远端特权检查或清理失败必须 fail-closed（`server_cleanup_failed`），**保留控制面服务器记录**以便排障或重试；远端清理成功后才执行 `SRV-DEL-002..009` 本地删除与凭据/指标/证书收敛（任务取消阶段排除当前清理任务自身），目标机若已提前外部删除则按幂等完成。

## 3. 连通性、特权与主机密钥

- `SSH-TOFU-001`：首次 SSH 连接必须以 `host:port` 身份把服务端公钥持久化到 `<dataRoot>/known_hosts`；后续公钥匹配才可继续，不得默认使用 InsecureIgnoreHostKey。
- `SSH-TOFU-002`：公钥变化必须失败关闭并返回 502 `ssh_host_key_mismatch`；服务器详情和摘要必须暴露 `hostKeyMismatch=true`，同时保留可能为重装或中间人攻击的安全提示语义。
- `SSH-TOFU-003`：known_hosts 读取、解析或写入失败必须返回 `ssh_host_key_verification_failed`；不得为了可用性跳过验证。
- `SSH-TOFU-004`：管理员调用 `POST /servers/{id}/trust-host-key` 时必须先进行明确危险确认；后端只在 TCP、SSH握手和凭据认证成功后替换该身份的 key，再复用连通性测试清除旧错误并返回更新服务器。
- `SSH-TOFU-005`：显式信任时网络/握手失败返回 `ssh_connection_failed`，凭据拒绝才返回 `ssh_auth_failed`，未启用 known_hosts 返回 `host_key_verification_disabled`；失败不得改写已有 key。
- `SSH-OPS-001`：`POST /servers/probe` 只对表单输入进行实时 SSH预检并返回 reachability、root/passwordless sudo、OS、架构和 traits，不得写服务器或创建任务。
- `SSH-OPS-002`：`POST /servers/{id}/test` 必须同步验证 SSH并持久化可达性与 privilege mode，不创建 execution run；失败也必须记录不可达、类型化 host-key 标志和安全摘要。瞬时特权探测失败只更新可达性，不得把已有 privilege mode 覆盖为 `none`；只有完整成功的探测才持久化 privilege mode 与检查时间。
- `SSH-OPS-003`：特权状态固定为 `root|passwordless_sudo|none`；UID 0 为 root，非 root 仅 `sudo -n` 成功才为 passwordless_sudo，派生 privileged 与时间必须一致。特权探测的传输/会话失败表示“未知”，不得落库 `none`；只有 `id -u` 成功且输出非 `0`、且 `sudo -n true` 明确以非零退出（无免密 sudo）时才可判定为 `none`。
- `SSH-OPS-004`：远程命令、连接和上传必须受运行时 timeout 或操作专用 timeout 控制；超时返回稳定 timeout错误，命令退出非零返回 `remote_command_failed`，不得把 stdout/stderr 中秘密写入对外错误。
- `SSH-OPS-005`：特权命令仅 root 直跑，其他允许路径使用非交互 sudo；软件包名、UFW 参数和远程路径必须经过白名单/结构化参数验证，禁止用户输入直接拼 shell。
- `SSH-OPS-006`：`POST /servers/{id}/restart` 必须经 `server_restart` 任务执行；任务须注册 Execute 并由 `CreateAndRun` 启动，以便 Panel 进程重启后可从 queued/running 恢复。节点须已确认可达且具备 root/免密 sudo；优先经兼容 Agent 的 `RestartSystem`，否则经特权 SSH 下发重启脚本。

## 4. 系统探测与 Agent 状态机

- `AGT-STATE-001`：Agent 状态只有 `compatible|incompatible|unavailable|undeployable`；只有 compatible 且 URL存在时，依赖 Agent 的探测、UFW/fail2ban、指标、软件包、Docker和应用运行时才可执行。
- `AGT-STATE-002`：Agent enabled 后读取和写入能力不得回退 SSH；恢复 Agent 本身的部署、证书同步和 bootstrap SSH 是唯一例外。
- `AGT-STATE-003`：健康检查必须验证 Panel/Agent 构建版本相同、Docker健康且报告的 Docker host 与服务器配置一致；版本不一致为 incompatible，网络/远端/Docker不可用为 unavailable。
- `AGT-STATE-004`：capabilities 和 gRPC contract hash 不作为通用兼容门槛；具体操作缺少必需 capability 时仅该操作失败或重试，不得因此无条件重装 Agent。
- `AGT-STATE-005`：周期 Agent 检查由 `server_agent_check` 任务承载（每 5 分钟一轮，按服务器各一个子任务，定义同时声明 `Hidden` 与 `Quiet`）。检查成功只写回服务器 traits（状态、版本、证书、检查时间），其执行事实按 `TASK-REG-003` 记为 `debug`，默认级别筛选下不进入事件与操作视图，也不产生右上角事件通知；检查失败（含证书时间错误导致的自动修复判定）仍记 `error` 并照常通知。降噪不得跳过状态写回、自动部署判定或失败可见性。
- `AGT-AUTO-001`：无 URL、URL 非默认地址、incompatible、版本不一致、证书过期/未生效/7天内到期或证书时间握手错误时，系统检查必须创建或复用 `server_agent_deploy`；普通 unavailable、连接拒绝、服务器失联或 Docker失败不得触发重装。
- `AGT-AUTO-002`：证书进入 7 天窗口时保持 compatible且不写错误，只静默刷新；系统自动复用任务必须尊重 `next_run_at` 和指数退避，不能借复用绕过。
- `AGT-AUTO-003`：同一服务器系统自动部署连续失败 2 次必须置 undeployable并停止周期自动尝试；手动部署解除阻止并重置退避基准；失败计数仅在连续 5 次健康检查成功后清零。手动部署失败不得计入自动部署失败次数（按任务的 `trigger_type=user` 判定；`triggered_by` 保存的是操作者名，不能作为判定依据），只有系统触发的失败才推进到 undeployable。
- `AGT-DEP-001`：手动 `POST /servers/{id}/agent/deploy` 必须创建或复用并启动任务，先标记 running再响应；任务 executor必须直到安装、健康检查和终态写入完成才返回。**若复用到的既有 `server_agent_deploy` 任务状态仍为 `running`，必须返回冲突 `agent_deploy_in_progress`（消息含 taskId 与 stage），不得返回成功**：`running` 的任务无法重启，返回成功只会让界面弹出「已受理」而实际什么都没发生（日志不变、没有新执行），操作者无从判断点击是否生效。`stage=uncertain` 的任务状态同样是 `running`，消息必须指向 `/executions`（或 toast 中的 taskId）作为唯一出路。系统自动触发路径不受此约束，仍按退避与复用语义返回任务。
- `AGT-DEP-006`：远端步骤因超时关闭 SSH 会话后，等待会话 goroutine 必须有界（`sessionCloseGrace`，15 秒）。远端进程不配合时执行器也不得永久阻塞：执行器不返回会让拥有它的任务永远停在 `running`，而 `running` 的任务会让之后每一次手动重新部署都变成静默无操作（见 `AGT-DEP-001`）。
- `AGT-DEP-002`：部署必须按持久化的 `architecture.os/arch` 选择固定 `/app/panel-agents/linux-amd64|linux-arm64/`，并同时要求构建期产出的 `panel-agent.gz` 与 `panel-agent.sha256` 存在且可读；缺架构时先 SSH探测并写回，文件缺失、平台不支持或 sha256 文件不是规范小写十六进制时返回 `agent_binary_unavailable`。Panel 不得在运行时压缩二进制或计算其哈希。
- `AGT-DEP-003`：完整安装必须先把压缩包投递到目标机（HTTP 下载或 SSH 回退），再执行共用安装段（`gzip -dc` 解压、sha256 校验、停 systemd 与残留进程、安装、启动并等待 `tcp/9786`）；仅证书续期或 URL修复时只重写证书/env/systemd 配置并重启，不重复传输二进制。下载与安装必须是两个独立的远端步骤，避免分类下载失败时重复执行已停过服务的安装逻辑。
- `AGT-DEP-004`：重启 Agent 前若能力包含 `prepare-restart`，必须最长等待10分钟至 ready；holdon 首次立即记录且最多每15秒记录一次进度；能力缺失、健康/流失败或超时可记录后继续，任务取消必须停止部署。
- `AGT-DEP-005`：远端部署必须停止 systemd和残留进程，写入 `/etc/panel-agent`、`--srv` service及端口9786，验证文件证书和实际服务证书指纹，失败日志包含 systemctl/journal诊断但不得包含私钥。两条投递路径都必须校验压缩包解压后的 sha256 与经本次 SSH 调用下发的期望值一致，不匹配必须终止安装。
- `AGT-DEP-007`：完整安装与仅重启两条部署路径都必须写入 `/etc/sysctl.d/99-panel-mptcp-mitigation.conf`（`net.mptcp.enabled = 0`、`net.ipv4.tcp_migrate_req = 0`），并在启动/重启 `panel-agent` 前尽力立即应用这两项；内核不提供对应 sysctl 键或写入失败时不得导致部署失败。该缓解收缩 CVE-2026-98432 的公开利用面，不替代已打补丁的内核。Panel/Agent Go 产物另由 `go.mod` 的 `godebug multipathtcp=0` 默认关闭 MPTCP listen（见 `ENG-BUILD-010`）。
- `AGT-DEP-008`：Agent 部署必须把系统 `ping` 作为环境前提一并确保：`runDeployAgent` 在防火墙与容器运行时之后、投递/安装 Agent 之前，对目标机执行只读探测（`command -v ping`），已有可执行 `ping` 时不得安装或改动任何包；缺失时通过现有有界 apt 安装段安装 `iputils-ping`（`DEBIAN_FRONTEND=noninteractive`、单次 apt 调用受 `panel_timeout` 约束、目标机侧最坏耗时 2×180s 严格小于 Panel 侧 10min 上限），安装后必须再次验证 `command -v ping`，失败以 `agent_ping_failed` 终止部署且不触碰既有 Agent。完整安装与仅重启两条路径都必须执行该步骤，使旧节点在下一次部署收敛。探测失败只影响部署任务、不得回退 SSH 执行业务；该前提服务于网络探测设施（`FAC-PRB-004`），Panel 不得在运行期由 Agent 自行安装包。
- `AGT-DEP-009`：Agent 部署必须把系统时钟同步作为环境前提：`runDeployAgent` 在防火墙、容器运行时与 `ping` 之后、签发节点证书与投递/安装 Agent 之前，通过已认证 SSH 确保目标机安装并启用 chrony。步骤为：一次只读探测（`command -v chronyc`、`systemctl is-active chrony`、`chronyc tracking` 的 `Leap status` 为 Normal 且 `System time` 偏移绝对值 ≤1 秒）→ 已安装、已启用且已同步时不得下发任何远端变更；否则用 `remoteops.APTInstallPrelude` 的固定非交互参数安装 `chrony`，写入 Panel 托管的 NTP 配置（`/etc/chrony/conf.d/panel-timesync.conf`，含 `ntp.aliyun.com`/`ntp.tencent.com` 与 `makestep`，不改写发行版默认 `chrony.conf`，并确保 `confdir /etc/chrony/conf.d` 生效），`systemctl enable chrony` 后重启服务，并在有界窗口内等待同步。目标机侧最坏耗时（2×180s apt + 同步等待窗口 + 服务操作）必须严格小于 Panel 侧 10min 上限，且必须有测试按实际常量断言该不等式；完整安装与仅重启两条路径都必须执行该步骤，使旧节点在下一次部署收敛；失败以 `agent_time_sync_failed` 终止部署且不触碰既有 Agent。该前提解决时钟漂移导致 Agent report stream 的 `sampleAt` 被 Panel 静默超时看门狗误判为断流的问题（`AGT-RPT-002`/`AGT-RPT-005`），探测/安装失败只影响部署任务，不得改用其它通道或回退 SSH 执行业务。
- `AGT-CERT-001`：`POST /servers/{id}/agent/certificate` 只作为高级手动安装兜底返回 CA、节点证书、私钥、监听地址、Agent URL 和 Docker host，不落库；响应必须受认证且不得进入日志或缓存。
- `AGT-CERT-002`：系统证书列表只展示已有元数据的 Agent CA、Panel client、节点 server证书和 Panel TLS链；系统资产不可通过普通 key asset API下载、导出、删除、重签或作为应用文件。
- `AGT-CERT-003`：重置 Panel Agent client 保留 CA并热加载共享 gRPC client；重置 Agent CA同时生成 client并为全部已配置服务器排队重部署；重置单节点证书复用节点部署任务。`agent-ca`/`agent-panel-client` 重置必须走注册了 Execute 的 `agent_certificate_reset` 任务（`CreateAndRun`，`ResourceID` 为证书 ID），以便进程重启后可恢复。`panel-ca`/`panel-tls` 重置必须走注册了 Execute 的 `panel_tls_reconcile`（`CreateAndRun`，参数标记 reset，`ResourceID` 为证书 ID），与周期协调共用并发键；自定义 Panel 证书选择不被静默替换。
- `AGT-CERT-004`：为服务器签发 Agent 证书时，节点证书材料持久化为 `key_assets` 中按 `agent-server-<serverID>` 命名的系统资产；资产名称必须包含稳定 serverID，服务器重名、删除后重建同名服务器或重复签发都不得违反 `key_assets.name` 唯一约束；重新签发必须按 serverID 原地更新同一资产，不产生重复资产。
- `AGT-DL-001`：目标机下载端点固定为 `GET /agent/{version}/{platform}/panel-agent.gz`，注册在主 Panel mux 且位于 `/api` 之外。`{version}` 取 `buildinfo` 版本号；仅当版本号不唯一（本地构建的 `dev`）时才使用内容寻址的 `dev-<sha256前12位>`，其中 sha256 取解压后二进制。`{platform}` 只接受 `linux-amd64`、`linux-arm64`。同一二进制对所有服务器必须产生同一个 URL。`agent.downloadBaseUrl` 为空时部署行为必须与引入本能力之前完全一致（只走 SSH 上传）。
- `AGT-DL-002`：端点不鉴权，且不得设置 `Set-Cookie`、不得读取或回显会话状态。命中响应必须为 200（Range 请求为 206）并带 `Content-Type: application/gzip`、`Cache-Control: public, max-age=31536000, immutable`、sha256 的强 `ETag`、`Accept-Ranges: bytes`、`X-Content-Type-Options: nosniff`，且不得带 `Content-Encoding`。必须支持 `Range` 请求。
- `AGT-DL-003`：`{version}` 与当前构建不匹配时必须 404 且带 `Cache-Control: no-store`，不得退化为「服务当前版本」，也不得把请求重写为另一个版本。`/agent/` 前缀下的其他路径必须 404，不得落到 SPA 静态兜底返回 200 HTML。
- `AGT-DL-004`：目标机安装前必须用同一次 SSH 调用下发的期望 sha256 校验解压后的二进制。**两条投递路径都必须校验**（SSH 回退路径此前没有校验）。校验和不匹配、解压失败或缺少 `gzip`/`sha256sum` 时必须终止安装，不得继续，也不得回退。
- `AGT-DL-005`：HTTP 下载失败的回退条件严格限定为可达性问题：目标机没有带总时限的 fetcher（curl，或 wget + `timeout`）、DNS 或连接失败、超时、HTTP 4xx/5xx。传输中断或截断、解压失败、哈希不匹配属于数据问题，必须直接失败且任务标记失败，不得回退 SSH 上传。回退时任务日志必须写明分类原因与「falling back to SSH upload」。
- `AGT-DL-012`：目标机没有可用 fetcher 时，部署必须**尝试在该机器上安装 `curl` 并重试下载一次**，不得直接回退——否则每个最小化镜像都会静默失去 HTTP 投递，功能等于默认不生效。约束：只有在已配置下载基址、且发行版受支持（`linux.Supported(server.OS)`）时才安装；安装必须使用固定的非交互 apt 参数（`DEBIAN_FRONTEND=noninteractive`、`-o Dpkg::Options::=--force-confdef`、`--force-confold`、`--no-install-recommends`），并复用 `remoteops.APTInstallPrelude` 以保持参数单一来源。**该步骤的任何失败（apt 到不了软件源、安装无效、超时、传输错误、不支持发行版）都只能导致回退 SSH 上传，绝不能让部署失败。** 该步骤必须与下载步骤分离并各有独立超时；其目标机侧最坏耗时（最多两次 apt 调用）必须严格小于 Panel 侧上限，使脚本总能自行结束并回报。重试只允许一次。
- `AGT-DL-006`：传输必须有界且可配置（`agent.transferTimeoutSeconds`，默认 300 秒，取值范围 60..3600）。Panel 侧与目标机侧都必须限时，且**目标机侧整个下载的最坏耗时**必须严格短于 Panel 侧：该最坏耗时等于「轮数 × 单轮上限 + 轮间延迟之和」，验收测试必须按脚本实际生成的参数断言这个乘积，不得只断言某个辅助函数的算术（早期版本正是因此让 `curl --retry` 把最坏耗时放大到 Panel 侧上限之外）。**下载脚本禁止使用 curl `--retry`/`--retry-delay`**：curl 的 `--max-time` 按次生效，每次重试都会重新获得完整时长。Panel 侧超时本身不可分类，不得作为回退依据；该情形一旦发生，失败会退化为不可分类的远端超时。
- `AGT-DL-013`：下载必须由**有限轮次的续传尝试**完成（curl `-C -`、wget `-c`），每轮受单轮上限约束、轮间有固定延迟，整体仍受 `AGT-DL-006` 的最坏耗时约束。比单轮预算更慢但可用的链路必须能跨轮收敛，而不是每轮从 0 重来。服务器明确拒绝 Range（curl 退出码 33）时必须丢弃残file 并按整轮重新下载，不得当作数据损坏；因此类截断而失败时，任务日志必须提示操作者可以调大传输超时。
- `AGT-DL-007`：`agent.downloadVerifyTls` 为 false（默认）时 fetcher 必须带 `-k` / `--no-check-certificate`，为 true 时不得带。关闭校验只影响传输保密性：完整性由 `AGT-DL-004` 的 sha256 锚定保证，因此该默认值不构成完整性降级，但必须在设置页文案中说明。
- `AGT-DL-008`：下载 URL 与期望 sha256 只能作为一次性命令参数出现，不得写入 `/etc/panel-agent/*`、不得进入服务器 traits、不得落库到任务参数之外的任何持久化位置，也不得出现在 agent 环境文件或 systemd 单元中；部署完成后目标机不得保留任何 Panel 地址。
- `AGT-DL-009`：镜像产物必须是 `panel-agent.gz` 与 `panel-agent.sha256`（解压后二进制的 sha256），`.gz` 必须用 `gzip -9 -n` 生成以免同一输入产生不同字节。Panel 运行时不得做实时压缩或实时计算哈希。
- `AGT-DL-010`：端点路径必须固定——`panel-agent.gz` 是注册 pattern 里的字面量而非路径参数；`{version}` 与 `{platform}` 只作为固定表查找键，任何请求数据都不得参与拼接文件系统路径。`..`、编码斜杠、反斜杠与非白名单平台一律不可服务。
- `AGT-DL-011`：脚本中所有插值必须经 `ShellQuote`；`agent.downloadBaseUrl` 保存时必须拒绝引号、空白、反斜杠与 shell 元字符，并限制为不含 path/query/fragment/userinfo 的 `http(s)://host[:port]` 源。
- `AGT-FW-001`：防火墙是 Agent 部署的**前提**，必须在触碰节点上任何东西之前执行（签发节点证书之后、二进制投递之前），且**完整安装与仅重启两条分支都要执行**，使本次改动前已加入的存量服务器在下次部署时收敛。任一步失败必须让部署任务失败，且**不得改动已在运行的 Agent**——节点上已有可用 Agent 时，防火墙步骤失败只能让它保持原样。
- `AGT-FW-002`：Panel 只通过 UFW 管理防火墙。发行版没有 UFW 适配器时必须在部署前以 `agent_firewall_unsupported` 失败：`SRV-SAVE-006` 的受支持发行版范围因此收窄为 Debian/Ubuntu，Agent 不再部署到其他发行版。发行版记录为空（首次信息采集尚未完成就手动部署）时必须先 SSH 探测再判定，不得因空记录直接拒绝。
- `AGT-FW-003`：放行的基础端口集合固定为 SSH 端口（`normalizedTCPPort(server.Port)`）、Agent 内网监听端口（`agentControlPort`）与反向代理 trait 为真时的 TCP 80/443 **以及 UDP 443**（HTTP/3 QUIC）；**基础集合内不得包含应用端口**。应用端口由 Agent 在 `RuntimeReconcile` 中按应用 spec 的 `openFirewall` 声明自行放行（`panel:application:<id>` 规则），UFW 处于 disabled 时规则仍保留，因此先前写入的应用规则会在本次启用时一并生效；`apply` 在 Ensure 之后若 reconcile 失败，必须 fail-closed 清理该应用已 ensure 的规则，不得长期残留新开端口。声明了宿主端口但 `openFirewall=false` 的应用会被阻断，必须在添加服务器的提示中写明。
- `AGT-FW-005`：只有一次 SSH 状态探测确认 UFW 已安装且已启用时才允许跳过远端变更，此时不得下发任何 `ufw --force ...` 或 apt 命令。需要启用时，`ufw --force enable` 之前必须先放行 SSH 端口与 Agent 端口；`UFWEnableScript` 是唯一允许触碰 SSH 端口的实现，该顺序必须有测试断言。防火墙步骤经 **SSH** 而非 Agent RPC 执行：首次安装时 Agent 尚不存在，且「恢复 Agent 自身」是 `AGT-STATE-002` 允许回退 SSH 的唯一例外。
- `AGT-FW-006`：安装步骤必须复用发行版适配器的固定 apt 参数（`DEBIAN_FRONTEND=noninteractive`、`--force-confdef`、`--force-confold`），并整体受 `ufwInstallTimeout` 约束；重复 `ufw allow` 必须幂等，步骤失败必须可由任务日志中的端口清单与远端输出定位。
- `AGT-DKR-001`：Docker 是 Agent 部署的第二个环境前提，在防火墙步骤之后、签发节点证书与投递二进制之前执行，**完整安装与仅重启两条分支都要执行**，使存量服务器在下次部署时收敛。任一步失败必须让部署任务失败，且不得改动已在运行的 Agent。
- `AGT-DKR-002`：自动安装只针对默认本机端点。仅当 `normalizeDockerHost(server.dockerHost)` 等于 `unix:///var/run/docker.sock` 时允许安装/启动本机 Docker；自定义端点（`tcp://...` 或其他 socket）视为操作者自管，步骤必须完全跳过且不得报错。
- `AGT-DKR-003`：步骤必须先用一次 SSH 状态探测（安装、服务、API 就绪）决定动作；已安装、已启用且 API 就绪时不得下发任何 apt/systemctl 变更。缺失时用 `remoteops.APTInstallPrelude` 的固定非交互 apt 参数安装 `docker.io`，未启用时 `systemctl enable --now docker`，随后在固定窗口内等待 `/var/run/docker.sock` 与 `docker.service` 就绪。**禁止**重启一个已在运行的 daemon，禁止删除任何 Docker 资源；步骤幂等，重复执行不得重装已安装的运行时。
- `AGT-DKR-004`：目标机侧最坏耗时（两次 apt 调用上限 + 就绪等待窗口）必须严格小于 Panel 侧 `agentDockerInstallTimeout`（10 分钟），且必须有测试按实际常量断言该不等式；失败以 `agent_docker_failed` 结束，任务日志必须保留安装、启动或等待阶段的原因行。发行版范围由 `AGT-FW-002` 保证，与防火墙一致为 Debian/Ubuntu 范围；自动部署触发条件不变（`AGT-AUTO-001`），常规 Docker 故障不触发重装。
- `AGT-RPT-001`：Panel 必须主动拨号打开 mTLS report stream，节点不得保存 Panel callback地址；stream状态仅写 `agent.report.*`，不得降级普通 Agent status。**运行时不变量**：已安装的 Agent 不得假设 Panel 可达，也不得主动连接 Panel。安装期例外仅限一次性的 `AGT-DL-001` 下载：目标机可以用命令参数里的 URL 拉取自己的二进制，连不上时必须按 `AGT-DL-005` 回退 SSH 上传，且不得因此在本机持久化任何 Panel 地址。
- `AGT-RPT-002`：流断开重连采用连续失败 5秒起至5分钟封顶退避；一旦该连接成功交付报告即重置退避，等待退避的连接不得被静默检测循环反复取消。
- `AGT-RPT-003`：指标、容器、镜像、软件包或网络探测结果的落库失败只记录日志，不中断流；容器保存失败不得触发应用 reconcile，空容器报告不得清空已有观察；旧 Agent 不上报网络探测结果时不得清空既有探测观测（`AGT-RPT-008`）。
- `AGT-RPT-004`：周期样本时间必须 Unix interval对齐；Docker事件触发的 `container_change` 可不对齐；重放补报的样本（`replayed=true`）不要求整点对齐，Panel 跳过对齐校验但仍 UTC 截断至秒（`AGT-RPT-007`）。缓存未齐或 CPU/内存/网络/系统状态任一超过15秒未成功采样时不提交指标，Panel保留旧值。**磁盘使用率例外**：磁盘使用率固定按5分钟节拍采样（`diskUsageSampleInterval`），不参与15秒完整性门槛（仅首次启动要求至少成功观测一次），未重新采样的轮次在 `MetricsSnapshotResponse.disk_usage_sampled=false`，Panel 把该样本磁盘用量/总量写0，旧Agent不填该字段（nil）时按“每次样本都带磁盘值”保留，不得把未采样样本的0解释为磁盘为空（`OBS-MET-007`）。网络速率必须是采集窗口内的平均字节数每秒：Agent 按固定节拍读取 `/proc/net/dev` 累计收发字节并在内存累加相邻读数差，上报整点消费累加值除以自上次提交以来读数窗口的实际时长，因此采集间隔为 N 秒时样本反映这 N 秒产生的流量平均值，不得上报单次 1 秒瞬时样本；读数之间计数器回退（网卡重建、计数器回绕）按 0 增量跳过，消费后没有新读数时不产出网络指标（整体保持不提交）。磁盘IO读写速率使用与网络相同的窗口累计口径（只汇总 `/sys/block` 列出的整盘设备、排除分区与 loop/ram/zram，`/proc/diskstats` 扇区差×512），属于可选能力：不参与15秒全量新鲜度门槛，`disk_io_available` 为 nil（旧Agent）或 false（未测得/超过15秒未更新）时两速率视为未知，不得写0（`OBS-MET-008`）。
- `AGT-RPT-005`：Panel 必须按**滚动 1 小时**窗口统计 Agent report stream 的真实断连边沿（仅 `connected`→`disconnected` 状态转换计入；从未连通的失败、重复写 disconnected、静默超时前本就未连通的情况不得计入）。每次 `RecordAgentReportStream` 与详情读投影都必须剪裁窗口外事件并写回/投影派生键：`agent.report.disconnect_events`（窗口内断连时间戳）、`agent.report.disconnect_count_1h`、`agent.report.stability`。稳定性等级阈值固定为：`excellent`（0 次）、`good`（1–2）、`fair`（3–5）、`poor`（6–10）、`critical`（≥11）。从未产生过 `agent.report.status` 且窗口内无断连事件时不得伪造等级。稳定性只反映链路抖动，**不得**改写或替代 `agent.status` / 综合主机状态。
- `AGT-RPT-006`：服务器列表摘要可投影 `agent.report.status`、`agent.report.stability`、`agent.report.disconnect_count_1h` 供界面展示；仍不得把完整 `disconnect_events` 或其它完整 traits 塞进 `ServerSummary`。详情 `GET /servers/{id}` 必须返回上述 report 稳定性字段（含按当前时间剪裁后的派生等级）。
- `AGT-RPT-007`：指标弱网补报（Agent 侧）。**触发入口**：Agent report stream 的 `Send` 失败（`internal/agent/rpc/report.go` 的 `reportHub`）。**前置**：失败报告与该 watcher 待发队列中的样本可能携带指标；缓冲只为进程内内存，容量12条、最老10分钟。**成功**：仅保留 `Metrics != nil` 且样本时间未超龄的报告入缓冲，并裁剪为纯指标报告（只保留 `sampleAt`/`reason`/`metrics`，不重放容器等陈旧观测）；新连接建立后、进入正常发送循环前按样本时间升序逐条补发，全部置 `replayed=true`；任一条发送失败则把剩余样本恢复回缓冲队首并返回错误，等待按 `AGT-RPT-002` 退避重连；Panel 对这些样本跳过整点对齐并按 `(server_id,time)` 幂等落库（`OBS-MET-009`）。**失败**：补发失败只记录日志，不中断后续周期上报，不得改用其他通道或伪造成功；Panel 保存失败不回滚已发送样本，重复发送由去重收敛。**边界**：非指标报告不入缓冲；缓冲满时丢弃最老的指标样本；缓冲随进程重启清空，丢失的只是尚未送达的内存样本，已落库样本不受影响；补报保留原采样时间，不重置整点节拍；补报只补缺，不覆盖同秒已有行。**验证点**：`internal/agent/rpc/report_test.go` 的容量/年龄/升序/失败恢复/仅指标缓存与裁剪测试；`internal/bootstrap/panel/agent_report_collector_test.go` 的 `replayed` 跳过对齐与失败仅日志测试；`metrics.Service.Save` 幂等测试。
- `AGT-RPT-008`：网络探测配置下发与结果上报。**触发入口**：Panel 在 report stream 下发 `AgentReportControl.probe`（`AgentProbeConfig`：enabled/intervalSeconds/pingCount/pingTimeoutSeconds/targets）；Agent 由探测采样协程上报 `AgentReport.probes`（`AgentProbeReport`）。**前置**：Agent 健康检查能力包含 `network-probe`（`internal/agent/contract/model.go` 的 `CapabilityNetworkProbe`，不进入 `RequiredCapabilities`；缺少该能力只让探测设施数据不更新，不得触发整节点重装或回退 SSH）。**成功**：Agent 整体替换探测配置（支持 disabled 或清空目标）；enabled 且 targets 非空时立即执行一次、之后按 `intervalSeconds` 周期执行（Panel 下发设施配置，默认 60 秒即 1 分钟、范围 60..3600 秒即 1..60 分钟，前端以分钟输入，见 `FAC-PRB-010`；旧 Panel 未下发或 ≤0 时 Agent 兜底默认 60 秒，**不再固定 60 秒**；Agent 对探测间隔不做上下界夹紧或改写：旧 Panel 若下发 10..59 秒则按原值执行（协议向后兼容），新 Panel 读取侧已把旧数据归一回 60 秒，不会再下发亚分钟值）；`pingCount`/`pingTimeoutSeconds` 来自设施配置（默认 3/2、范围 1..10），旧 Panel 不下发时按 0 处理并由 Agent 回退默认，旧 Agent 忽略这两个新字段并保持自身 3 包/2 秒口径（协议向后兼容，不得因新字段改变旧 Agent 行为）。Agent 侧用 `Options.Normalize` 夹紧（count 1..10 默认 3；timeout 1..10 默认 2），单目标兜底超时按 `Count*TimeoutSeconds+2s` 计算且不低于 3 秒，执行 `LC_ALL=C ping -n -c <pingCount> -W <pingTimeoutSeconds> <address>`，IPv6 目标使用 `-6`；并发上限 8；每个目标回报 `target_server_id`/`target_address`、平均延迟毫秒、丢包百分比、发送/接收计数和逐目标错误；单个目标 ping 失败不中断其他目标，也不影响指标上报；探测报告以 `reason=network_probe` 与上报时 UTC 截断到秒的当前时间作为 `sampleAt` 发送。**失败**：探测配置解析失败按无配置处理；ping 不可用/命令缺失/超时逐目标带 `Error` 返回，不得终止探测协程或中断指标流；Panel 侧保存探测结果失败只记录日志。**边界**：探测结果只广播给配置 `probe.enabled` 的 watcher，探测报告不进入指标补报缓冲；旧 Panel 不携带 `probe` 字段时 Agent 必须清空探测配置（不得沿用上一连接的目标）；旧 Agent 忽略 `probe` 且不上报 `probes`，Panel 不得据此清空既有观测（保持最后一次结果并按当前阈值标 stale，`FAC-PRB-005`）；无地址目标由 Panel 侧生成配置时跳过；Agent 不得自行放大 Panel 已归一化的参数：仅对 `pingCount`/`pingTimeoutSeconds` 做防御性夹紧，探测间隔只做缺失/≤0 兜底、不做上下界夹紧。**验证点**：`internal/agent/probe` 的 `Options.Normalize`、动态命令参数、`Count*TimeoutSeconds+2s` 兜底超时、并发与 `ParsePingOutput`（兼容 iputils 与 busybox 输出）测试；`reportHub` 配置解析（三参数默认/夹紧、探测间隔缺省或 ≤0 兜底 60 秒、旧 Panel 缺省）、整体替换、disabled 清空、旧 Panel 缺省清空与广播范围测试；`agent_report_collector` 的 `HasProbes` 保存、旧 Agent 不清空与失败仅日志测试。

## 5. UFW

- `UFW-API-001`：UFW读取和写入前必须确认服务器存在、支持发行版、可达且适配器支持UFW；无兼容 Agent 时还要求 root或免密sudo，兼容 Agent存在时按 Agent准入。
- `UFW-API-002`：`GET /servers/{id}/ufw` 必须返回 supported、installed、active、status、default policy及带稳定序号的 rules；启用 Agent 后只经 Agent读取，不得回退SSH。
- `UFW-API-003`：添加规则只接受 1..65535端口、`tcp|udp|any` 协议和合法来源；必须确认UFW已安装，成功后返回重新读取的状态。
- `UFW-API-004`：删除规则要求正整数规则号，成功后返回新状态；不存在/远端失败不得在UI本地假删。
- `UFW-API-005`：**已废弃（替代项 `AGT-FW-001..005`）**。UFW 安装与启用不再由用户触发，也不再各自创建任务；本能力改为 Agent 部署时的自动前提，因此不再有 `POST /ufw/install`、`POST /ufw/enable` 与 `server_ufw_install`、`server_ufw_enable` 任务类型。保留编号以维持引用稳定。
- `UFW-API-006`：开启防火墙前必须先放行 SSH端口，再按派生 reverse-proxy标记放行入口端口；该不变量现由 `AGT-FW-005` 在 Agent 部署路径上保证，并必须由测试断言顺序。
- `UFW-API-007`：状态读取与规则增删是防火墙页仅存的操作。页面不得再提供安装或启用入口，也不得把 `sys.ufw_installed`/`sys.ufw_supported` 用作按钮可用性判断；必须改为说明「安装与启用由 Agent 部署自动完成」（`securityPage.managedAutomatically`）。
- `UFW-API-008`：经兼容 Agent 的规则增删成功后，Agent 必须登记有界回滚定时器（默认 90s，持久化 pending）；Panel 必须用**新的** SSH 与 Agent 连接做事后通道核验，核验通过后调用 `UFWConfirmPending` 取消回滚；核验失败不得 Confirm，由定时器或 Agent 退出前回滚。Confirm/回滚/事后核验相关错误只记日志，不得阻断无关业务流程。无 Agent 的 SSH 删除路径在事后核验失败时必须尽力恢复刚删除的规则。
- `AGT-FW-007`：Agent 在 Allow/Delete/应用受管规则 Ensure（新增）与 Cleanup（删除）成功后必须 `ArmPending`；定时器到期、进程收到退出信号、或启动时发现未确认且已过期的 pending 文件时必须执行回滚；`UFWConfirmPending` 清空 pending。回滚失败只记日志。

## 6. fail2ban（已废弃）

- `F2B-API-001`..`F2B-API-007`、`F2B-VAL-001`：**已废弃（2026-11-24）**。为消除受管节点 Fail2ban 配置注入导致的 Root 命令执行面，Fail2ban 管理能力已从 Agent、Panel 后端（5 条 `/fail2ban*` 路由与 `server_fail2ban_apply`/`server_fail2ban_release` 任务、`fail2ban_configs` 表）及前端彻底移除；旧库启动时通过一次性迁移 `drop_legacy_fail2ban_configs` 清理 `fail2ban_configs` 表，遗留 `/servers/{id}?tab=fail2ban` 或 `subtab=fail2ban` 深链自动回落到防火墙视图。

## 7. APT 软件包

- `PKG-API-001`：`GET /servers/{id}/packages/updates` 返回 AppDB缓存、lastRefreshedAt与当前进程 refreshing；缓存缺失或超过10分钟可触发一次自动刷新，但列表响应不得等待 apt完成。
- `PKG-API-002`：只允许受支持发行版；刷新与升级在生产装配下必须经 compatible Agent和固定 apt参数执行，不回退SSH。
- `PKG-API-003`：手动 refresh创建或复用 `package_refresh` 任务并返回 taskId；30分钟周期批次对所有节点共享 operationId，10分钟内已有刷新任务时跳过重复创建。
- `PKG-API-004`：同一服务器刷新、升级选中和升级全部必须共享维护互斥；并发动作返回/记录 `package_maintenance_in_progress`，不得误标成功或并行运行apt。
- `PKG-API-005`：升级选中必须至少含一个非空包名并逐项通过安全字符白名单；缺失返回 `packages_required`，非法名返回 `package_name_invalid`，不得创建可执行任务。
- `PKG-API-006`：升级要求已确认 root/免密sudo准入；成功创建 `package_upgrade_selected|all`，选中名称持久化在 task params以供重启恢复，任务允许 retry/run-now。
- `PKG-API-007`：升级任务不可取消；Agent端 apt事务使用与RPC连接隔离的执行上下文和独立超时，Panel断线或重启不得中断正在进行的dpkg事务。
- `PKG-API-008`：升级成功后必须重新刷新缓存，再将任务置 completed；升级或刷新缓存任一步失败都置 failed且不能展示成功。
- `PKG-API-009`：缓存替换必须在单一事务中删除旧行、写全部新行并更新时间；失败保留可判定旧状态，不得留下半份列表。
- `PKG-API-010`：Agent推送 dpkg变化时可直接替换缓存；推送失败只记日志不终止报告流，30分钟主动刷新仍作为兜底。
- `PKG-API-011`：仅安全更新任务 `package_upgrade_security`。生产 Agent 路径下由 Panel 经 `UpgradePackages{SecurityOnly: true}` 委托 Agent 原生执行：Agent 先 `apt-get update`，再在临时 APT Pinning 隔离视图（`-o Dir::Etc::Preferences=<tmp> -o Dir::Etc::PreferencesParts=-`，安全源优先级 500、已安装包 `a=now` 优先级 100、其余非安全源 `version /.*/` 优先级 99）下预检 `apt-get -s upgrade --with-new-pkgs`；安全集合为空时直接返回 `"No security updates available"`，**绝不**退化为 `UpgradeAll`/`dist-upgrade`；非空时使用与 RPC 隔离的上下文（`PKG-API-007`）执行 `apt-get upgrade --with-new-pkgs -y`（带非交互与 `--force-confdef`/`--force-confold`），从而真正只从安全源升级、支持内核等新依赖包且不污染 `Auto-Installed` 标记，随后刷新包缓存（`PKG-API-008`）。必须与刷新/升级共用 per-server 维护互斥（`PKG-API-004`），任务不可取消（`PKG-API-007`）。自动更新协调任务按服务器串行触发本任务。
- `PKG-API-012`：软件包更新列表 API 必须暴露 `security` 与 `securityKnown` 布尔（`GET /servers/{id}/packages/updates` 的 `updates[].security/securityKnown`）：`security` 只有在 `securityKnown=true` 时才可信；`securityKnown=false` 表示当前 Agent 无法判定（例如旧 Agent 或模拟失败），Panel **不得**用 source 启发式回填，前端必须清晰区分安全更新、普通更新与未验证三种状态，并提供按类型筛选与计数摘要（`UI-SRV-018`），筛选/搜索不得改变语义。持久化 `package_updates.security/security_known`；旧 Agent 上报（无字段）→ `securityKnown=false`。
- `PKG-API-013`：Agent 系统定义的安全更新分类（判定依据必须与 `PKG-API-011` 执行口径完全一致，不得使用 `PackageUpdate.Source` 字符串）。Agent 动态从无参 `apt-cache policy` 提取本机实际启用的安全仓库 Release 元数据（`l=Debian-Security` 或 `a`/`n` 以 `-security` 结尾，兼容镜像站与 Ubuntu ESM），叠加 Debian/Ubuntu/Ubuntu ESM 官方安全源正则兜底，生成临时 APT Pin 文件（安全源 500 > `a=now` 100 > `version /.*/` 99），执行 `apt-get -s -o Dir::Etc::Preferences=<tmp> -o Dir::Etc::PreferencesParts=- upgrade --with-new-pkgs` 并解析 `Inst <pkg>` 集合：模拟成功则所有可升级包 `securityKnown=true`（命中 `Inst` 集合为 `security=true`，否则为普通更新 `security=false`）；临时文件创建或模拟命令失败/超时 → 全部保持 `securityKnown=false, security=false`，且不得让包列表刷新失败。proto `PackageUpdate.security/security_known` 与 `PackageUpgradeRequest.security_only` 均为向后兼容加法字段。验证：Debian/Ubuntu 镜像站 Release 提取、Pin 优先级顺序（500→100→99）、Ubuntu `-updates` 覆盖 `-security` 仍能准确识别、内核新包 `Inst` 解析、模拟失败保留包列表、空安全集短路不写、`UpgradePackages{SecurityOnly:true}` 命令参数。

## 8. Panel Agent 本机只读 CLI

- `AGT-CLI-MODE-001`：启动 `panel-agent` 必须显式选择首参数 `--srv` 或 `--cli`；无参数或未知首参数打印总用法到 stderr 并退出2，绝不能因裸命令误启动gRPC服务。
- `AGT-CLI-MODE-002`：`--srv` 是systemd使用的唯一服务模式，负责装配并运行Agent gRPC server；初始化或运行错误退出1，收到中断/SIGTERM后最多等待10秒优雅停止并正常退出，CLI命令不得装配该server。
- `AGT-CLI-MODE-003`：顶层 `-h|--help` 及CLI层 `help|-h|--help` 必须把对应帮助写stdout并退出0；缺少CLI命令、缺少apps子命令、未知命令或参数数量错误写stderr并退出2。
- `AGT-CLI-HOST-001`：`list`、`inspect`、`where` 的Docker host解析优先级固定为 `--docker-host` > `PANEL_AGENT_DOCKER_HOST` > `unix:///var/run/docker.sock`；flag可位于位置参数前后，未知flag或缺少flag值按用法错误退出2。
- `AGT-CLI-LIST-001`：`panel-agent --cli apps list` 必须只列出标签 `panel.application.managed=true` 的本机Docker容器，按规范化容器名稳定升序；无托管容器返回空表而不是错误，用户或第三方容器不得出现。
- `AGT-CLI-LIST-002`：list表格至少显示短ID、名称、应用/实例ID、镜像、state/status、端口和创建时间；ID显示截断不得改变JSON中的完整ID，输出写失败退出1。
- `AGT-CLI-LIST-003`：`apps list --json` 必须向stdout输出可解析的完整 `DockerContainer[]`，仍只含Panel托管容器且不夹杂表头/日志；额外位置参数或不支持flag退出2。
- `AGT-CLI-SEL-001`：inspect/where selector必须按“容器名（接受有无前导 `/`）> 精确实例ID > 精确应用ID”解析，并且只在已经过托管标签过滤的容器集合中匹配。
- `AGT-CLI-SEL-002`：空selector属于用法错误并退出2；未匹配或应用ID对应多个实例属于运行错误并退出1，歧义错误必须提示改用容器名或实例ID，不得任意选择一个实例。
- `AGT-CLI-INSP-001`：`apps inspect <selector>` 必须显示完整Docker详情、Panel关联标签（应用/实例ID、generation、spec hash、apply mode、managed-files hash/drift/error）及home、instance、persistent路径；路径解析失败退出1且不得伪造空路径为成功。
- `AGT-CLI-INSP-002`：`apps inspect <selector> --json` 必须输出单个可解析对象，保留完整Docker字段并增加结构化 `panel` 与 `paths`；表格和JSON必须来自同一已解析容器，不得出现选择器竞态导致对象不一致。
- `AGT-CLI-WHERE-001`：`apps where <selector>` 成功时stdout只能输出该应用home目录及换行；必须先确认容器带应用ID且目标路径存在并为目录，不存在、非目录或解析失败退出1。
- `AGT-CLI-EXIT-001`：退出码合同固定为0成功、1运行错误、2用法错误；Docker runtime创建失败、Docker不可达、列举失败、selector未找到/歧义、路径不可用或输出编码失败均为运行错误，诊断写stderr。
- `AGT-CLI-SEC-001`：CLI只能通过本机Docker runtime读取容器和计算既定应用路径，不连接Panel API、不调用Agent gRPC、不写数据库、Docker或应用目录，也不提供start/stop/restart/delete/purge等变更命令。
- `AGT-CLI-SEC-002`：CLI不得把“任意带相似应用ID的容器”视作Panel资源；托管标签过滤必须先于selector解析，未来新增子命令也必须维持只读与托管资源所有权边界。

## 9. 服务器连接代理模式（SSH 隧道 / SOCKS5）

本节约束 Panel 连接目标服务器时的代理链路：到目标服务器的 SSH 连接与到其 panel-agent 的 gRPC 连接必须经同一代理链。代理只作用于 Panel→服务器的出站连接，不改变目标机内 Agent 行为，也不放宽“服务器地址必须是 IP 字面量”等既有不变量。

- `SRV-PROXY-001`：`servers.proxy_mode` 只允许 `direct|ssh_tunnel|socks5`，缺省、旧数据与旧客户端缺省均等价 `direct`；创建/更新的 `proxyMode` 可缺省，非法值必须返回 `server_proxy_mode_invalid` 且不写库。`GET /servers` 摘要与 `GET /servers/{id}` 详情必须恒返回 `proxyMode`；`direct` 时 `tunnelServerId`、`tunnelServerName`、`socks5Address`、`socks5Username`、`proxyInvalid`、`proxyError` 为空或按缺省省略。验证点：旧库升级后读取、缺省创建、非法枚举提交均不产生部分写入。
- `SRV-PROXY-002`：保存 `proxyMode=direct` 时必须在同一事务内清空 `tunnel_server_id`、`socks5_address`、`socks5_username` 与已存 `socks5_password_ciphertext`；切回直连即丢弃代理配置与密钥，后续读取、详情与编辑回显不得出现旧值。任何清空失败必须整体保存失败，不得留下“直连模式但仍有密文”的半状态；再次切换为 `ssh_tunnel|socks5` 必须重新填写配置，不得复用已清除的密文。
- `SRV-PROXY-003`：`proxyMode=ssh_tunnel` 时 `tunnelServerId` 必填（否则 `server_proxy_tunnel_required`）、必须对应现存服务器（否则 `server_proxy_tunnel_missing`）、不得等于服务器自身（否则 `server_proxy_tunnel_self`，编辑时按保存后的服务器 ID 判定）。任一校验失败不得写库，也不得创建初始化任务。读取时 `tunnelServerName` 必须按 `tunnelServerId` 派生，找不到时为空并派生 `proxyInvalid=true`、`proxyError="tunnel_missing"`。验证点：创建与编辑两条入口都经过同样校验。
- `SRV-PROXY-004`：保存与探测带 `serverId` 的草稿都必须按“最终链路”做成环与层数校验：自引用或任意传递闭包成环返回 `server_proxy_cycle`；链路 hop 数超过 8 层返回 `server_proxy_chain_too_deep`（恰好 8 层允许、9 层拒绝）。校验必须按稳定服务器 ID 判定而非名称；同一输入同时命中多个拒绝条件时单次判定必须稳定返回同一错误码，便于断言。读取既有脏数据时必须派生 `proxyInvalid=true` 与稳定 `proxyError`，链路解析必须维护 visited 集合与层数上限，不得递归溢出、死循环或让读取请求挂起。
- `SRV-PROXY-005`：必须允许链式：隧道服务器自身也可以使用 `ssh_tunnel` 或 `socks5`，例如 A 经 B、B 经 C 或经 SOCKS5，只要不成环且不超过 8 层。链路解析顺序固定为“从最外层到目标”：目标 `direct` 无 hop；目标 `socks5` 为自身地址/凭据构成的单个 hop 并终止；目标 `ssh_tunnel T` 先按 T 自己的配置解析到 T，再以 `[ssh T]` 转发目标地址。每个 SSH hop 使用该服务器派生的 `Host`（IPv4 优先，与直连 SSH 相同）、记录中的端口/用户名/凭据，host key 继续按 `host:port` 身份做 known_hosts TOFU 校验；未配置代理时拨号行为必须与改动前完全一致。
- `SRV-PROXY-006`：`proxyMode=socks5` 时 `socks5Address` 必填（否则 `server_proxy_socks5_address_required`）且必须是合法 `host:port`（否则 `server_proxy_socks5_address_invalid`，含非空 host、1..65535 端口）；`socks5Username` 可为空，表示无认证代理；提交非空 `socks5Password` 而用户名为空必须返回 `server_proxy_socks5_username_required`。更新时 `socks5Password` 留空表示保留已存密文，非空才替换。校验失败不得写库，且错误文案与 `details` 不得包含密码明文。
- `SRV-PROXY-007`：SOCKS5 密码只接受写请求字段 `socks5Password`，必须经 secretstore 加密后存入 `servers.socks5_password_ciphertext`，associated data 固定为 `assetID=serverID`、`assetType="server_proxy"`、`field="socks5_password"`。明文永不落库、永不出 API；`ServerDto` 只返回布尔 `socks5PasswordSet`，`ServerSummary` 不返回该字段；日志、任务参数、运行事件与错误详情不得包含明文或密文。解密失败必须返回 `server_proxy_password_unavailable`，不得为“可连接”而回退明文、跳过加密或静默改用无认证。边界：密文与服务器 ID 绑定，重建或复用旧密文到其他服务器 ID 必须失败。
- `SRV-PROXY-008`：删除一台仍被其他服务器选作隧道服务器的节点必须允许删除，且不得改写依赖服务器配置、不得级联删除依赖服务器或静默改回直连。删除后依赖服务器保留原 `tunnelServerId`，读取时派生 `proxyInvalid=true`、`proxyError="tunnel_missing"`，列表/详情（如展示连接方式）必须据此提示重新指定；用户改选现存隧道服务器并保存成功后恢复正常。删除事务本身仍遵守 `SRV-DEL-006..009` 的既有引用清理语义。验证点：删除后 `GET /servers/{id}` 与再次保存两条路径。
- `SRV-PROXY-009`：`POST /servers/probe` 在原字段上接受 `proxyMode`、`tunnelServerId`、`socks5Address`、`socks5Username`、`socks5Password`，并增加探测专用可选 `serverId`：该字段只用于编辑时密码留空复用该服务器已存密文、以及把待保存服务器纳入成环检测，保存接口必须忽略它。探测目标地址仍是请求中的 ipv4/ipv6 + port，探测链路按请求的代理草稿解析，隧道服务器按自身已保存配置递归解析。探测失败只返回分类错误，不写服务器、不创建任务、不覆盖既有配置；不带 `serverId` 且密码为空时不得读取其他服务器密文，悬空或非法 `serverId` 必须按无历史密文处理且不得 500 或泄漏其他服务器信息。
- `SRV-PROXY-010`：SSH 执行器的 `Exec`、`ExecSudo`、`Upload`、`TrustHostKey` 等全部拨号必须经代理链；未配置代理时行为与改动前完全一致。探测、连通性测试、Agent 部署、软件包维护、设施 SSH 操作复用同一执行器，因此自动获得代理能力。代理配置变化视为连接方式变化，保存后必须重新探测并更新可达性与错误。经代理链建立连接失败映射为 `server_proxy_dial_failed`（502），错误与日志不得含密码/凭据明文；SSL 与 host key 错误沿用既有分类（`ssh_host_key_mismatch` 等）。验证点：执行器单测断言 SOCKS5/SSH hop 拨号与直连路径不变。
- `SRV-PROXY-011`：Panel→Agent 的 gRPC 拨号必须按“目标 agent 地址（`host:port`）”匹配服务器记录并取其代理链；匹配不到或为直连时使用默认 `net.Dialer`。agent 证书/SAN 与地址派生规则不变，`agent.url` 不因代理配置变化而被改写；代理链不可用或校验失败时按现有 Agent 不可用路径降级，不得回退 SSH（`AGT-STATE-002` 的例外范围不变）。验证点：客户端拨号单测覆盖匹配到 `ssh_tunnel`/`socks5` 服务器与不匹配时直连两条路径。
- `SRV-PROXY-012`：代理相关失败必须返回稳定错误码与英文消息，并补齐 zh-CN 翻译，不得用 `internal_error` 掩盖可判定校验失败：`server_proxy_mode_invalid`、`server_proxy_tunnel_required`、`server_proxy_tunnel_self`、`server_proxy_tunnel_missing`、`server_proxy_cycle`、`server_proxy_chain_too_deep`、`server_proxy_socks5_address_required`、`server_proxy_socks5_address_invalid`、`server_proxy_socks5_username_required`、`server_proxy_password_unavailable`、`server_proxy_dial_failed`，以及执行器未注入代理链解析器时的内部配置错误 `server_proxy_unavailable`（属于装配缺陷，不得伪装成用户配置错误或静默直连）。任何错误 message、`details`、任务参数与日志不得包含 SOCKS5 密码、私钥或凭据明文；前端必须按 `proxyError` 稳定码翻译，不得匹配英文消息文本。
- `SRV-PROXY-013`：`servers` 新增 `proxy_mode TEXT NOT NULL DEFAULT 'direct'`、`tunnel_server_id TEXT NOT NULL DEFAULT ''`、`socks5_address TEXT NOT NULL DEFAULT ''`、`socks5_username TEXT NOT NULL DEFAULT ''`、`socks5_password_ciphertext TEXT NOT NULL DEFAULT ''`；`tunnel_server_id` 不加外键，允许悬空以表达“隧道服务器已删除”。`tunnelServerName`、`proxyInvalid`、`proxyError` 为读取时派生、不得持久化。旧 alpha 数据由 AutoMigrate 增列并带默认值，无需数据迁移；升级后既有行读取等价 `direct`，既有服务器字段与行为不得被改写，备份/恢复沿用 `servers` 表既有清单。
- `SRV-PROXY-014`：验收证据。后端必须有不依赖外部网络与外部服务的单测覆盖：模式缺省与非法值、切直连清空配置与密文、隧道必填/存在性/自引用、成环与 8/9 层边界、链式解析（含 `socks5` 终止与 A→B→C）、密码留空保留与 associated data 绑定、删除隧道服务器后的派生 `tunnel_missing`、`probe` 的 `serverId` 复用与保存接口忽略、SSH 执行器与 Agent 客户端拨号经代理、`server_proxy_dial_failed` 脱敏。代理拨号链的测试使用进程内回环监听器（`127.0.0.1:0`）加最小 SOCKS5/SSH 测试桩完成真实握手，不访问外网、不依赖外部 SSH/SOCKS5 服务；secretstore 用例使用临时密钥与临时数据目录。前端证据见 `UI-SRV-021..024`。

## 10. 验收证据

- `SRV-EVD-001`：路由清单必须覆盖 credentials CRUD、servers CRUD/probe/test/trust/restart/agent、UFW（仅 `GET /ufw` 与规则增删）、fail2ban及packages全部路径，且与前端 typed client一致。
- `SRV-EVD-002`：测试必须证明列表不选择秘密/大字段、编辑空secret保留、主机key变化失败关闭、服务器删除事务清引用、删除时清理节点证书资产，以及删除不依赖远端可达。删除事务的引用清理必须覆盖协调 Job、持久位置、入口代理网关与源站、存储共享节点与分区，并证明存在协调 Job 时删除仍然成功；必须证明失去最后一个部署目标的应用被自动停用、仍有其他节点的应用保持启用，并留下 `application.disabled` 活动事件。
- `SRV-EVD-003`：任务测试必须证明同步executor才结束任务、相同资源重复触发的复用边界、自动部署退避/封禁/手动解封和不可取消升级语义。
- `SRV-EVD-004`：Agent替身必须验证生产能力不回退SSH、版本/Docker/证书状态转换、report stream空快照保护和失败不致断流；单元测试不得依赖真实SSH、apt、UFW或Docker。
- `SRV-EVD-007`：`AGT-FW-001..006` 必须各有单测：端口集合派生（SSH/Agent/反向代理 trait）、脚本顺序（安装 → 放行 → 启用，且 SSH 先于启用）、已安装且已启用时不下发任何变更、不支持发行版拒绝、以及「前提失败时不得上传二进制」的部署顺序断言。
- `SRV-EVD-005`：Agent 下载端点必须有独立于 `/api` 路由清单的**公开路由清单断言**（literal pattern 集合 + 哈希），且断言必须验证产物名是注册 pattern 的字面量、路由不在 `/api` 之下。端点测试必须覆盖未知版本/平台、`..` 与越权路径不服务、缓存头与 `ETag`、`Range` 返回 206、未命中不设置 `Set-Cookie`。
- `SRV-EVD-006`：Agent 投递测试必须覆盖：HTTP 下载成功时不上传；连不上、HTTP 4xx/5xx 时回退 SSH 上传且上传的是 `.gz`、带传输超时；传输中断时直接失败且不上传；`agent.downloadBaseUrl` 为空时只走 SSH 上传。下载脚本测试必须断言 TLS 开关、各分类退出码与回退判定表，并且**按脚本实际参数断言 `AGT-DL-006` 的最坏耗时**（轮数 × 单轮 + 延迟之和 < Panel 侧上限），同时断言脚本**不含** `--retry`、包含续传开关 `-C -` / `-c` 与拒绝 Range 的处理分支。`AGT-DL-012` 必须单独覆盖四种情形：缺 fetcher 且安装成功 → 重试成功且不上传；安装成功但重试仍缺 fetcher → 回退；安装失败 → 回退；发行版不受支持 → 完全不调用安装且回退。fetcher 安装脚本测试必须断言 apt 参数与非交互设置，并断言其目标机侧最坏耗时严格小于 Panel 侧上限。`AGT-DEP-001` 的 `running` 冲突与 `AGT-DEP-006` 的有界等待必须各有单测。`AGT-DEP-007` 必须断言完整安装与重启脚本均包含立即应用 `net.mptcp.enabled=0` / `net.ipv4.tcp_migrate_req=0` 的语句，以及 sysctl drop-in 内容与路径。`AGT-DEP-008` 必须覆盖已安装时只探测不安装、缺失时安装 `iputils-ping` 并验证二进制、探测/安装失败可见且目标机侧最坏耗时严格小于 Panel 侧上限，并断言部署顺序在防火墙与 Docker 之后。
- `SRV-EVD-008`：CLI测试必须覆盖显式模式门禁、三条apps命令的表格/JSON、Docker host优先级、selector优先级与歧义、退出码及非托管容器隔离；测试使用本地runtime替身，不依赖真实Docker。（本项此前误用 `SRV-EVD-005` 编号，与 Agent 下载端点的公开路由清单断言重号；`SRV-EVD-005` 保持原义不变。）

- `AGT-RPT-009`：SSH 访问记录采集与回填。Agent 在 `internal/agent/sshsessions` 解析 utmp（每 2 秒，新 watcher 接入或指纹变化立即上报、否则 30 秒心跳；指纹变化时同步做近 5 分钟 wtmp 增量补齐）、wtmp（先读 `.1` 再主文件，按 `(tty,pid)` 优先、`tty` 兜底配对 `DEAD_PROCESS`，遇 `BOOT_TIME` 或同 `tty` 复用时关闭旧会话，未配对 `logoutAt` 零值；`ut_addr_v6` 按 glibc 约定从前 4 字节解 IPv4）与失败登录（合并 `btmp`/`.1` 的 `LOGIN_PROCESS(6)`/`USER_PROCESS(7)` 与 `sshd`/`sshd-session`/`sshd-auth` 认证日志：优先 `journalctl --output=json`，不可用时回退 `/var/log/auth.log`/`.1`，按 `(user,source,unix_sec,pid)` 去重；每 3 秒持续增量轮询上报新失败，不再仅靠启动回填）；utmp 仅取 `USER_PROCESS`，同 tty 取最早登录，host 或地址非空 kind=`ssh` 否则 `local`；单次最多 2000 条、按 500 条分批、最早 7 天，超过上限保留最新并置 `truncated`。Panel 在每次建立 report stream 时固定计算一次 `AgentReportControl.ssh_sessions_since_unix` 下发回填下界（取最近会话与最近失败时间的较早者减 1 小时，空库取 `now-7d`，避免每秒推送变化游标触发回填风暴），Agent 缺省用 `now-7d`，回填完成后触发一次在线快照；`AgentReport` 新增 `ssh_sessions`(10)、`ssh_session_history`(11)、`ssh_failed_attempts`(12)；能力位 `ssh-sessions` 只进入健康能力，不进入 `RequiredCapabilities`，旧 Agent 不重装、旧 Panel 不因缺少字段清空记录。采集失败只记录日志，不终止采样或指标流；缺失 utmp 返回错误而非伪造空集。
- `SRV-SESS-001`：成功会话与失败尝试分别存于安全库 `ssh_access_sessions`、`ssh_access_attempts`；会话主键 `sha256(server|user|tty|pid|login_unix)`，失败主键 `sha256(server|user|host|addr|attempt_unix|pid)`，重复上报幂等。
- `SRV-SESS-002`：live 快照 upsert 只刷新最后在线时间/来源等字段，不清空已配对退出；快照中消失的会话由关闭扫描置 `logoutAt`、`logoutOrigin=live` 并按登录时间计算秒级时长。
- `SRV-SESS-003`：wtmp 回填优先：仅当既有 `logout_at IS NULL` 时补退出时间与时长并置 `logoutOrigin=wtmp`，不得覆盖 live 已给出的更晚退出时间；回填写入 `origin=backfill`。
- `SRV-SESS-004`：`GET /api/v1/servers/{id}/ssh-access/sessions|attempts` 接受 `state=open|closed|all`（仅会话）、`from`/`to`（RFC3339 或 unix 秒）、`user`、`source`、`q`、`page`、`pageSize`（默认 20/50、上限 200），返回 `{items,total,page,pageSize,coverage}`；权限沿用 `servers.view`；非法 state/page/time 分别返回 `ssh_access_state_invalid`/`ssh_access_page_invalid`/`ssh_access_time_invalid`（422）。
- `SRV-SESS-005`：列表按登录/尝试时间倒序；`source` 同时匹配 host 与地址；`q` 模糊匹配用户、来源、地址（会话另含 tty）；时间与时长以 UTC 存储、前端本地化展示。
- `SRV-SESS-006`：`coverage` 为 `live`（最近 90 秒有 live 上报）、`stale`（超过 90 秒，带 `lastLiveAt`）或 `unknown`（从未上报，含旧 Agent/不支持能力）；unknown 不得显示为空记录，前端必须提示能力可能不受支持。
- `SRV-SESS-007`：保留期用户可设：成功默认 30 天、失败默认 3 天，范围 1..3650；每小时清理只删除已关闭且 `logout_at` 过期的会话（在线会话永不自动删）与 `attempt_at` 过期的失败；每服务器失败行数上限 20 万，超出删最旧。
- `SRV-SESS-008`：服务器删除后安全库孤儿行由每小时清扫移除；`security.db` 与业务库物理隔离，安全记录膨胀不影响主库。
- `SRV-SESS-009`：本能力不提供导出、不记录 Panel 自身 Web 登录；失败尝试逐条保留来源与精确到秒的时间，不做分钟聚合。
