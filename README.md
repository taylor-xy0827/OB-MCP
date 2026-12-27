# OB-MCP

OB-MCP 是一个用 Node.js 实现的 [Model Context Protocol（MCP）](https://modelcontextprotocol.io/) 服务，让 ChatGPT 在 Obsidian 笔记库里搜索、读取、新建和编辑 Markdown。对话中可以先预览改动，确认后再提交。编辑时服务会核对整篇笔记的版本，防止旧提案覆盖已更新的内容。

[本地试用](#本地试用) · [工具接口](#工具接口) · [VPS 部署](#vps-部署) · [系统架构](ARCHITECTURE.md) · [发布工作流](.github/workflows/deploy.yml)

## 本地试用

准备 Node.js 22、npm、Docker Engine 和支持 Compose 的 Docker CLI。以下流程在全新检出的仓库中运行，使用自带模拟笔记即可完成读写测试。请确保回环端口 38471 空闲，并在测试前清除指向真实库的环境变量。

```sh
git clone https://github.com/taylor-xy0827/OB-MCP.git
cd OB-MCP
npm ci --ignore-scripts
node scripts/fixtures.mjs
docker compose -p ob-mcp-demo up -d --build mcp
docker compose -p ob-mcp-demo ps
```

容器启动后运行回归测试。脚本会通过 MCP SDK 连接 `http://127.0.0.1:38471/mcp`，在 `sandbox/para` 内创建和修改样本。终端应输出多条 `PASS` 并正常退出。

```sh
node scripts/check.mjs
docker compose -p ob-mcp-demo down
```

遇到 `ECONNREFUSED` 时先用 `docker compose -p ob-mcp-demo logs mcp` 检查启动状态。Linux 上容器以 UID 1000 运行，需对模拟目录有写入权限。停止容器后，样本保留在本机。

## 工具接口

| 工具 | 用途 | 关键参数 |
| --- | --- | --- |
| `list_directory` | 列出直接子目录与 Markdown | `directory` 默认为根目录 |
| `search_notes` | 递归检索路径和正文，返回标题、行号与片段 | `query`，可选 `directory`、`tag`、`date` |
| `read_note` | 读取正文、大纲、小节或块，返回整篇版本 | `path`，可选 `mode`、`heading` 或 `block_id` |
| `get_vault_instructions` | 读取笔记库的 `AGENTS.md`，了解目录结构、笔记格式和操作规则 | 空对象 |
| `create_note` | 在已有目录新建笔记，拒绝同名覆盖 | `path`、`body` |
| `edit_note` | 追加、插入或替换内容 | `path`、`version`、`operation`、`text`，按需传 `anchor` |

每个对话首次访问此笔记库前，客户端助手先调用 `get_vault_instructions`，包括列目录、搜索和读笔记。助手根据返回的指南选择路径和搜索词，并在同一对话中复用指南。用户要求刷新、指南已变更或上下文中已无指南时，重新读取。

用户明确要求跳过时，助手只对指定的只读操作跳过这一步。读取指南失败时，助手简要说明原因，继续只读查询。新建或编辑笔记前，助手必须已成功读取当前指南，否则暂停写入。调用顺序由客户端助手执行。

列表和搜索每页默认 20 条，最多 50 条。把返回的 `nextOffset` 作为下一次的 `offset`，直到返回 null。日期采用 `YYYY-MM-DD` 标题。重名小节可用从外到内的标题数组定位。块定位和标题定位互斥。

例如，向已连接的 MCP 客户端提供以下 `read_note` 参数即可读取模拟笔记的一个小节。

```json
{
  "path": "02-Areas/自我记录/自我记录.md",
  "heading": "2026-12-24"
}
```

写入前展示目标路径、位置和拟写入的原文，等待用户确认。编辑时传入最近一次读取返回的 `version`。`append` 省略锚点，`insert_before`、`insert_after` 和 `replace` 要求锚点在选定范围内唯一。发生 `VERSION_CONFLICT` 时重新读取、预览并确认。

## VPS 部署

当前部署采用一台 Ubuntu 24.04 x86_64 VPS，Docker Compose 管理三个服务。

- **tunnel** 主动向 OpenAI Secure MCP Tunnel 轮询，将请求转发到 `http://mcp:3000/mcp`。
- **mcp** 读取和编辑挂载到 `/notes` 的文件。
- **headless** 将同一目录挂载到 `/vault`，通过 Obsidian Sync 与其他设备双向同步。

VPS 配置移除了宿主机业务端口。ChatGPT 端的预览与确认由客户端执行，直接访问 MCP 的程序可调用写入工具。请将服务限定在受信任的网络内。VPS 管理员可以读取同步副本。

### 验证 VPS 模式

在仓库根目录执行以下命令。它们构建本地应用镜像，在临时模拟目录里运行与 CI 相同的读写测试。需要空闲的回环端口 38472。

```sh
docker build -t ob-mcp:check .
bash deploy/check-image.sh ob-mcp:check
```

正式部署依赖独立的远端笔记库授权、运行密钥、主机上的 Compose 配置和更新脚本。请按 [部署与切换顺序](ARCHITECTURE.md#部署与切换顺序) 先完成模拟验收。复用到其他仓库时，检查 [工作流](.github/workflows/deploy.yml)、[拉取脚本](deploy/update.sh) 和 [登录脚本](deploy/login-ghcr.sh) 中的 GHCR 包名、摘要校验与账号。

### 发布和验证

推送到 `main` 后，GitHub Actions 构建 Linux AMD64 镜像，测试通过后发布到 GitHub Container Registry（GHCR）。VPS 定时拉取镜像，按摘要更新 MCP。检查失败时尝试恢复上一版。Headless、隧道和宿主机部署文件需单独维护。

在已配置的 VPS 上查看最近一次部署及实际运行的提交。

```sh
sudo systemctl is-active ob-mcp-update.timer
sudo journalctl -u ob-mcp-update.service -n 20 --no-pager
sudo docker inspect -f '{{index .Config.Labels "org.opencontainers.image.revision"}}' ob-mcp-mcp-1
```

## 开发入口

| 要修改的行为 | 从这里开始 |
| --- | --- |
| 工具参数、确认提示和错误返回 | [src/server.mjs](src/server.mjs) |
| 目录边界、搜索、读写和并发 | [src/notes.mjs](src/notes.mjs) |
| 标题、块与局部编辑 | [src/markdown.mjs](src/markdown.mjs) |
| 测试样本和回归用例 | [fixtures.mjs](scripts/fixtures.mjs) · [check.mjs](scripts/check.mjs) |
| 部署检查和自动回滚 | [health.mjs](deploy/health.mjs) · [update.sh](deploy/update.sh) |

新增或更名工具时，同步调整健康检查中的工具清单，补充模拟回归用例，并在 ChatGPT 端刷新工具。凭据、真实笔记和同步状态保存在仓库之外。
