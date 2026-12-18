# GitHub Actions 发布流程模块

> [!WARNING]
> 本文是非规范的历史实现说明，已由 [工程质量、构建与发布验收规范](../acceptance/engineering-release.md) 替代。后续改动以稳定验收编号为准。

## 范围

- `.github/workflows/docker-release.yml` 负责发布容器镜像。
- 不再使用 `version.json`；正式版本号由推送形如 `v<major>.<minor>.<patch>` 的 Git tag 显式提供，且 tag 必须指向 `main` 可达提交。
- 正式发布由上述 tag 的 `push` 事件触发，workflow 不再创建、移动或推送 tag；`main` 分支 push 不触发发布。开发发布仅允许在 `dev*` 分支通过 `workflow_dispatch` 手动触发，其他分支或标签会被拒绝。
- 正式发布在镜像打包、multi-arch manifest 发布和 inspect 都成功后，为触发发布的同一个 tag 创建 GitHub Release。
- dev 发布生成形如 `v<major>.<minor>.<patch>.<yyyyMMddHHmmss>` 的构建版本（以最高正式 tag 为基线，无正式 tag 时为 `v0.0.0`），但不创建 Git tag 或 GitHub Release，只覆盖 `dev` 镜像标签。

## 关键流程

- `resolve-version` 校验触发来源：tag push 必须匹配正式语义版本且指向 `origin/main` 可达提交，输出 tag 名作为正式版本号；手动触发必须位于 `dev*` 分支，拉取远端 tag 后取最高正式版本作为基线（无正式 tag 时为 `0.0.0`），追加 UTC 时间戳后输出构建版本号。
- 正式 tag 发布在同一发布 concurrency group 中串行执行且不取消进行中发布；`dev*` 手动构建使用独立 dev group，新构建可以取消同组尚未完成的旧构建。
- 编译阶段在 `resolve-version` 之后直接并行产出平台无关和平台相关 artifact：
  - `build-web` 只构建一次前端 `web/dist`，不区分目标平台。
  - Go 编译 job（`build-agent-bundle`、`build-target-binary`）不再依赖前置串行 `prepare-go-cache` job，改为共享 `go.sum` 键的 `go-mod` 缓存（仅 `build-target-binary` 的 `linux-amd64` 在未命中时下载并回写，其余 job 只读恢复）以及按目标拆分的 `go-build` 缓存。
  - `build-agent-bundle` 只构建一次完整 agent bundle，当前包含 `linux-amd64/panel-agent` 与 `linux-arm64/panel-agent`。
  - `build-target-binary` 只按 `linux/amd64` / `linux/arm64` 做平台矩阵；每个平台 job 必须在同一个任务内连续编译 `panel` 和 `panel-init`，并分别上传 `panel-<platform>` 与 `panel-init-<platform>` artifact。
- 所有 Go 编译 job 都会把解析出的版本、发布通道（`release` 或 `dev`）、`${{ github.repository }}` 和 commit SHA 通过 Go `ldflags` 注入 `internal/platform/buildinfo`。
- Docker 镜像打包阶段由 `package-image` 在 `linux/amd64` 和 `linux/arm64` 上并行执行，只把前一阶段产出的 artifact 复制进镜像并按 digest 推送到 GHCR；CI 使用 Dockerfile 的 `runtime-from-artifacts` target，且不配置 Buildx `type=gha` 缓存（避免每次构建写入一次性 layer blob），并通过 `COPY --chown/--chmod` 直接设置文件属主与权限。镜像打包在产物复制后、推送前执行 Panel 监督参数解析冒烟（`ENG-BUILD-009`），参数不匹配时构建失败。本地默认 `docker build` 仍会通过 Dockerfile 内置阶段自行构建前端、目标平台 `panel` / `panel-init` 和完整 agent bundle。
- 运行时镜像通过 `PANEL_LISTEN_ADDRESS=0.0.0.0:8443` 暴露 Panel HTTPS；Docker `EXPOSE` 和健康检查必须保持 `8443`，健康检查使用 `https://127.0.0.1:8443/` 并跳过内置自签名 CA 校验。`8080` 仅保留给本地开发代理，不得用于容器运行时探活。
- Docker 镜像同时包含主服务 `/app/panel` 和独立 agent bundle `/app/panel-agents/`。每个架构的镜像都必须携带完整 agent bundle，且 agent 二进制必须注入与 Panel 相同的版本信息；构建期就把 bundle 压成 `panel-agent.gz` 并写出解压后二进制的 `panel-agent.sha256`（`gzip -9 -n`，随后回验解压哈希），镜像内不保留裸二进制，Panel 运行时既不压缩也不计算哈希。Panel 部署 agent 时按目标服务器架构读取对应文件：默认把压缩包经 HTTP 下发给目标机自行下载（便于 CDN 缓存复用），连不上时回退为经 SSH 上传同一份压缩包。Go 编译在编译 Panel 和两种架构 Agent 前先生成被忽略的 `internal/agent/contract/contract_hash_generated.go`，确保三个二进制引用同一个 gRPC contract hash；Agent 是否需要重部署由健康检查返回的版本号与当前 Panel 版本是否完全一致决定，不再由能力列表或 gRPC contract hash 决定。
- `publish-manifest` 汇总两个架构的 digest，发布以下镜像标签：
  - 正式 tag 发布：与触发 tag 相同的版本号、`latest` 和 commit sha。
  - `dev*` 手动构建：只发布并覆盖 `dev`，不发布版本号、commit sha 或 `latest`。
- dev 的 manifest 发布并 inspect 成功后，会清理同一 GHCR container package 中旧的开发版本：保留当前 `dev`、正式版本号标签、`latest` 和本轮多架构 manifest 依赖的当前平台 digest，删除其他未受保护的 package version，包括旧的无标签 digest 和 sha-only 版本。
- 正式 tag 发布的 `publish-manifest` 末尾使用 `softprops/action-gh-release` 为触发发布的同一个 tag 创建 GitHub Release，并启用自动 release notes；dev 跳过该步骤。

## 修改注意事项

- 发布正式版本时手动创建并推送指向 `main` 可达提交的 tag，例如 `v0.2.1`；不要新增 `version.json` 或让 workflow 自动生成/推送 tag。
- 不要把发布触发器改为 `release` 事件；推送正式 tag 或在 `dev*` 分支手动触发会发布对应通道。
- 顶层 `permissions` 为只读 `contents`，推送 GHCR 镜像需要 `packages: write`；仅 `publish-manifest` 保留 `contents: write` 用于创建 GitHub Release，不要扩大顶层写权限。
- 不要移除正式发布的串行 concurrency；manifest 发布及版本标签覆盖需要按正式发布系列顺序执行。
- dev 通道不得创建 tag、Release，或覆盖 `latest`、正式版本号和 commit sha 标签；dev 清理只能在 `dev` manifest 已成功发布并 inspect 后运行，且必须保护本轮 `/tmp/digests` 中的当前平台 digest，避免删除当前多架构 manifest 仍引用的镜像内容。
- 如果新增 release 附件，必须确保附件生成和上传步骤在创建 GitHub Release 之前完成，且失败时不要创建 release。
- 发布构建必须保持 `PANEL_VERSION`、`PANEL_CHANNEL`、`PANEL_REPOSITORY`、`PANEL_COMMIT` 注入一致；`PANEL_CHANNEL` 在正式 tag 发布为 `release`、`dev*` 手动构建为 `dev`，未注入或无效值按开发通道处理。
- 修改发布流程后同步更新本文档和模块索引。

## 检查和测试范围

- 只改 GitHub Actions YAML 或本文档时，没有对应的 `task build:*` / `task test:*` 本地检查项；应重点复核 YAML 结构、权限和 job 依赖顺序。
- 如果发布流程引入应用构建命令，再按受影响范围执行对应的 `task build:*` 或 `task test:*`。
