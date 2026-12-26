# OB-MCP 系统架构

[返回 README](README.md) · [运行时配置](compose.vps.yaml) · [部署与切换顺序](#部署与切换顺序) · [发布与回滚](#发布与回滚)

## 请求和数据流

```mermaid
flowchart TB
    chat["ChatGPT · Obsidian Anywhere"] <--> control["OpenAI Secure MCP Tunnel"]
    subgraph host["Ubuntu VPS · Docker Compose"]
        client["tunnel"] <-->|"POST /mcp"| server["mcp · Node.js 22"]
        server <-->|"/notes"| files[("sandbox/headless")]
        sync["headless"] <-->|"/vault"| files
        sync <-->|"/state"| state[("headless-state")]
    end
    client <-->|"HTTPS 长轮询"| control
    sync <-->|"双向同步"| remote["Obsidian Sync"]
    remote <--> devices["桌面和手机 Obsidian"]
```

1. VPS 上的隧道客户端主动建立出站连接，领取 ChatGPT 的工具请求。Docker 内部 DNS 将服务名 `mcp` 解析到应用容器。
2. MCP SDK 在 `POST /mcp` 上处理 Streamable HTTP。应用读取本机文件，将结果沿请求链路返回。
3. Headless 独立监听目录变化并同步。返回 `UPDATED` 时 VPS 已替换文件，其他设备何时收到变更取决于同步进度。

## 运行时配置

| 配置层 | 作用 |
| --- | --- |
| [compose.yaml](compose.yaml) | 本地默认挂载模拟库的指定子目录，规则文件单独只读挂载，调试端口绑定回环地址 |
| [compose.vps.yaml](compose.vps.yaml) | 移除端口映射，改挂整个指定副本，开启整库模式，三个容器设置 `unless-stopped` |
| [deploy/compose.images.yaml](deploy/compose.images.yaml) | MCP 使用 `OB_MCP_IMAGE` 指定的预构建镜像，拉取由更新脚本负责 |

正式机使用 `/opt/ob-mcp` 作为工作目录，Compose 项目名为 `ob-mcp`。三个文件须按表中顺序叠加。使用支持 `!reset` 和 `!override` 的 Compose 版本。在已部署的主机上用以下只读命令核对服务。

```sh
sudo -i
cd /opt/ob-mcp
export OB_MCP_IMAGE="$(cat state/current)"
docker compose -p ob-mcp -f compose.yaml -f compose.vps.yaml \
  -f deploy/compose.images.yaml --profile sync --profile openai ps
docker inspect -f '{{.Name}} {{range .Mounts}}{{.Source}} -> {{.Destination}} {{end}}' \
  ob-mcp-mcp-1 ob-mcp-headless-1
exit
```

| 数据或配置 | 使用者 | 生命周期 |
| --- | --- | --- |
| `sandbox/para` | 模拟 MCP | 测试样本，可从脚本生成 |
| `sandbox/headless` | 正式 MCP 与 Headless | 宿主机上的可读笔记副本，独立于容器 |
| `headless-state` | Headless | Docker 命名卷，保存登录与同步状态 |
| `.env` | Compose | 指定隧道 ID 和手动启动时的数据目录 |
| `.tunnel.key` | tunnel | 只读挂载到 `/run/secrets/tunnel_key` |
| `state/` | 更新脚本 | 模式标记、当前摘要、拒绝列表和并发锁 |

## 写入和权限边界

```mermaid
sequenceDiagram
    actor U as 用户
    participant C as ChatGPT
    participant M as MCP
    participant D as VPS 文件
    C->>M: 获取规则并读取目标
    M-->>C: 正文和整篇版本
    C->>U: 展示路径、位置与改动
    alt 用户确认
        C->>M: edit_note 携带 version
        M->>D: 排队后重读文件
        alt 版本一致且定位唯一
            M->>D: 写临时文件并重命名替换
            M-->>C: UPDATED 和新版本
        else 版本已变
            M-->>C: VERSION_CONFLICT
            C->>U: 重新读取后请求确认
        end
    else 用户取消
        C-->>U: 结束操作
    end
```

- **确认和鉴权**。ChatGPT 负责交互确认。应用接口本身没有独立的用户认证与确认回执校验，能直接访问它的程序具有写入能力。隔离 Docker 网络，避免将业务端口暴露到公网。
- **路径与内容**。普通工具拒绝隐藏路径、路径穿越、符号链接和根目录的 `AGENTS.md`。规则工具单独读取规则。整库模式默认额外拒绝根目录 `03-Resources`。仅支持 UTF-8 Markdown，单篇上限 2 MiB，单次输入文本上限 64,000 个 UTF-16 代码单元。
- **并发**。即使只读一个小节，版本仍取整篇文件的 SHA-256。新建使用独占创建。编辑按规范化路径在进程内排队，重新检查版本并替换文件。其他进程和同步客户端不参与此队列。跨设备同时编辑仍可能冲突。
- **失败处理**。定位歧义时缩小标题范围或询问用户。版本冲突后检查写入意图是否仍成立，避免重复追加。出现 I/O 错误时先读回现状。

## 部署与切换顺序

### 1. 准备主机与模拟库

使用 Linux AMD64 主机并安装 Docker Engine、Compose、Git、Bash 和 systemd。把 Compose 文件、`deploy/`、`scripts/` 和 [Dockerfile.headless](Dockerfile.headless) 放在受限的工作目录。预建 `sandbox/para`、空的 `sandbox/headless` 和仅管理员可写的 `state`。让容器用户 UID 1000 可以读写对应数据目录。

先在开发机执行 [本地试用](README.md#本地试用)，只将生成的模拟样本复制到新机的 `sandbox/para`，确认根目录有模拟规则文件。创建 `state/simulation`，在 `.env` 设置 `OB_MCP_DATA_DIR=./sandbox/para`。模拟与正式标记只能存在一个。

### 2. 准备辅助镜像与测试隧道

在 VPS 工作目录构建 Headless。官方隧道客户端按已验证的提交构建，服务使用本地镜像名。

```sh
docker compose -p ob-mcp -f compose.yaml -f compose.vps.yaml --profile sync build headless
git init tunnel-src
git -C tunnel-src fetch --depth=1 https://github.com/openai/tunnel-client.git b3d4fd1adf038b7fa239a2cd8d026aa77b47ab33
git -C tunnel-src checkout --detach FETCH_HEAD
docker build --target runtime -f tunnel-src/Dockerfile.runtime -t ob-mcp-tunnel:local tunnel-src
```

在 OpenAI 工作区配置独立测试隧道。将 `CONTROL_PLANE_TUNNEL_ID` 写入主机的 `.env`，运行密钥通过安全交互方式放入 `.tunnel.key`。为隧道容器用户授予读取权限，当前镜像使用 UID 65532。密钥仅需隧道读取和使用权限。[上游接入说明](https://github.com/openai/tunnel-client/blob/master/docs/onboarding.md)

### 3. 上线模拟实例

确认目标 GHCR 包已发布。安装 [service](deploy/ob-mcp-update.service) 和 [timer](deploy/ob-mcp-update.timer) 到 `/etc/systemd/system/` 并执行 `systemctl daemon-reload`。配置 root 的 GHCR 只读登录。仓库的 [登录脚本](deploy/login-ghcr.sh) 会立即启动更新服务并启用定时器，执行前先核对账号和数据模式。

首次检查通过后，用 `state/current` 设置 `OB_MCP_IMAGE`，按前述三层配置启用 openai 和 sync 两个 profile。以下命令在 VPS 的管理员 Bash、工作目录内执行，每次新会话重新定义函数。

```bash
ob_mcp_compose() {
  OB_MCP_IMAGE="$(cat state/current)" docker compose -p ob-mcp \
    -f compose.yaml -f compose.vps.yaml -f deploy/compose.images.yaml \
    --profile sync --profile openai "$@"
}
ob_mcp_compose up -d --no-deps tunnel
ob_mcp_compose exec -T tunnel wget -qO- http://127.0.0.1:8080/readyz
ob_mcp_compose exec -T tunnel wget -qO- http://127.0.0.1:8080/health/control-plane
```

确认返回 ready 且控制面正常轮询，再用测试插件验证读写、取消确认和版本冲突。业务端口只在容器内可见。

### 4. 关联远端库并切换

先用独立测试库演练。正式迁移需获得授权、确认备份和同步范围。暂停更新定时器，等待正在运行的任务结束，停止测试隧道与 MCP。保留原有数据和状态卷。确保目标目录为空，且没有其他同步进程操作它。

```bash
ob_mcp_compose run --rm --no-deps headless login
ob_mcp_compose run --rm --no-deps headless sync-list-remote
ob_mcp_compose run --rm --no-deps headless sync-list-local
```

核对远端身份与唯一名称。以下命令以已创建的独立测试库为例。

```bash
vault_name="OB-MCP-Test"
ob_mcp_compose run --rm --no-deps headless sync-setup --vault "$vault_name" --path /vault --device-name OB-MCP-VPS
ob_mcp_compose run --rm --no-deps headless sync-config --path /vault \
  --mode bidirectional --excluded-folders 03-Resources --conflict-strategy conflict --configs ""
ob_mcp_compose run --rm -T --no-deps --entrypoint node headless - "$vault_name" < scripts/disable-headless-attachments.cjs
ob_mcp_compose run --rm --no-deps headless sync-config --path /vault --json
```

Headless 0.0.14 的空文件类型参数会恢复默认附件类型。[附件设置脚本](scripts/disable-headless-attachments.cjs) 只适用于首次同步前的空目录。复查 `fileTypes` 和 `configs` 都是空数组、排除目录正确，才执行 `ob_mcp_compose run --rm --no-deps headless sync --path /vault`。检查规则文件、笔记数量与内容，确认排除目录未落盘，再开启持续同步。

正式切换前停止旧客户端，避免同一隧道有两个接收端。把 `.env` 的数据目录设为 `./sandbox/headless`，配置正式隧道 ID，确保密钥获授权。将 `state/simulation` 重命名为 `state/production`。核对挂载后依次启动 Headless、MCP，执行健康检查，通过后再接入隧道。

```bash
ob_mcp_compose up -d --no-deps headless
ob_mcp_compose up -d --no-build --no-deps mcp
ob_mcp_compose exec -T mcp node --input-type=module < deploy/health.mjs
```

检查通过后运行 `ob_mcp_compose up -d --no-deps --force-recreate tunnel`，复查轮询、网页读取和正式挂载。最后恢复 `ob-mcp-update.timer`。[Headless 使用说明](https://obsidian.md/help/sync/headless)

## 发布与回滚

```mermaid
flowchart TD
    push["推送 main"] --> ci["Actions 构建 linux/amd64"]
    ci --> test{"模拟库回归通过？"}
    test -->|"否"| stop["停止发布"]
    test -->|"是"| registry["GHCR · 提交标签"]
    registry -->|"仍为最新提交"| tag["更新 main 标签"]
    tag -->|"VPS 定时拉取"| digest{"新摘要且未被拒绝？"}
    digest -->|"是"| update["仅替换 mcp"]
    update --> check{"只读健康检查"}
    check -->|"通过"| save["写入 state/current"]
    check -->|"失败且有上一版"| rollback["记录拒绝摘要并恢复旧版"]
```

[工作流](.github/workflows/deploy.yml) 只发布 MCP 应用镜像。[更新脚本](deploy/update.sh) 在开机约 30 秒后首次由定时器触发，每次任务结束约 60 秒后再次检查。它用文件锁避免并发更新，根据模式标记选择数据目录。正式模式还检查排除目录和配置目录。若版本相同且 MCP 正在运行，直接结束。

[健康检查](deploy/health.mjs) 验证六个工具、规则读取和禁止访问的路径。最多尝试 12 次。首次发布失败时停止 MCP。后续候选失败时，脚本尝试恢复原镜像并记录失败摘要，回滚成功仍会报告本次发布失败。单实例切换存在短暂中断。

应用回滚只影响镜像。笔记误改需核对副本和同步历史。更新部署脚本、辅助镜像或 Compose 配置时，另行核对主机文件和挂载，并重新验证完整调用链。
