# @friday-ai-codes/mcp

[Friday AI](https://github.com/friday-ai-codes/friday-ai) 的 MCP（Model Context Protocol）server。把 Friday 的代码索引、Graph RAG、编码计划与 PR / MR 工具暴露给 Cursor / Claude Code / Codex 等 AI 编码助手。

下文命令使用版本 `0.8.0`。发布前可在对应的父仓库递归检出后，进入 `mcp/` 运行 `pnpm install --frozen-lockfile && pnpm build`，用 `node dist/cli.js doctor` 检查本地构建。

## 配置（一条命令）

在 Friday Web 控制台「个人资料 → 访问令牌」创建 PAT（明文只显示一次），然后：

```bash
npx -y @friday-ai-codes/mcp@0.8.0 setup
```

交互式中文向导一条龙：凭证问答 → 自动注册进本机 agent → 连通性测速（延迟 ms 高亮）→ 能力演示（随机介绍一个已索引仓库）。

脚本 / CI 场景用命令式 `init`：

```bash
npx -y @friday-ai-codes/mcp@0.8.0 init --base-url https://friday.example.com --token <你的访问令牌>
```

配置写入 `~/.friday/config.json`（权限 0600）。也可以用环境变量 `FRIDAY_BASE_URL` / `FRIDAY_ACCESS_TOKEN` 覆盖。

运行 `npx -y @friday-ai-codes/mcp@0.8.0 doctor` 可查看客户端和服务端版本、契约版本及清单 SHA-256。
`exact` 表示契约完全匹配，`additive` 表示服务端有兼容扩展，两者退出码均为 0。
`incompatible` 会列出缺失或变更的工具并以非零状态退出。
`unauthorized` 表示令牌被拒绝，`manifest_unavailable` 表示部署缺少清单接口，
`network_error` 和 `malformed_manifest` 分别表示网络故障和无效清单。

## 注册到 IDE

一条命令，自动探测已安装的 agent 并幂等注册：

```bash
npx -y @friday-ai-codes/mcp@0.8.0 register
```

- Cursor：写入 `~/.cursor/mcp.json`（`--project` 时写 `./.cursor/mcp.json`）
- Claude Code：执行 `claude mcp add friday -- npx -y @friday-ai-codes/mcp@0.8.0 serve --toolsets recall,project`
- Codex：追加 `[mcp_servers.friday]` 到 `~/.codex/config.toml`

只新增 `friday` 条目，不覆盖既有配置；已注册则跳过。用 `--agent cursor|claude-code|codex`（可重复）指定目标，`--all` 注册全部。

## 命令

| 命令 | 作用 |
| --- | --- |
| `friday-mcp`（无参数） | 启动 stdio MCP server |
| `friday-mcp setup` | 交互式中文向导：凭证 → 注册 → 测速 → 能力演示 |
| `friday-mcp init` | 写入配置（带 `--base-url` / `--token` 为命令式，否则交互式问答） |
| `friday-mcp register [--agent <name>] [--all] [--project]` | 把 friday MCP server 注册进 agent 配置（幂等） |
| `friday-mcp doctor` | 查看注册状态、服务端契约差异及请求耗时 |

## 工具集

95 个工具对应 Friday `/api/mcp/tools/*` 端点，按用途分成四组，启动时只暴露开启的组：

| 工具集 | 内容 | 默认 |
| --- | --- | --- |
| `recall` 代码召回 | `find_code`（一句话找代码：选仓 + 精确 / 语义检索 + 排序）、`describe_api`（接口路径 → 后端仓、路由、实现、请求 / 响应字段）、`expand_code_context`（某段代码的调用方 / 被调用方 / 类型）、`route_repositories`、`get_repository`、`list_repository_files`、`get_repository_file`、`grep_repository`、`search_rag_chunks` | 开 |
| `project` 项目上下文 | 按分支召回项目（`lookup_project_by_branch`）、项目文档与记忆、交付知识图谱、学习案例、会话知识、代码图谱分析（`graph_query` / `impact_analysis` / `trace_call_path` 等） | 开 |
| `sop` 可编程工作流 | 21 个 `sop_*` 工具：节点契约与空间资产发现、草稿编排与局部合并、静态校验与启动前体检、隔离草稿试运行（`sop_draft_run`）、运行日志/事件/脱敏产物与控制、显式授权发布与触发器管理 | 关 |
| `delivery` 交付执行 | 分析与编码计划、容器化执行、MR、飞书工作项、技术蓝图全流程（向后兼容自动包含 `sop`） | 关 |

选择方式：
- **单空间工作流 Agent 接口令牌（`kind="api"`）**：仅被服务端允许调用 `sop_*` 工具，请使用 `serve --toolsets sop`（或 `FRIDAY_MCP_TOOLSETS=sop`），精确暴露 21 个 SOP 工具；
- **个人全局令牌（`kind="personal"`）**：SOP 开发可设 `serve --toolsets recall,project,sop`，全功能交付可设 `serve --toolsets all`（或 `FRIDAY_MCP_TOOLSETS=all`）。

`register` 新注册时写入 `--toolsets recall,project`，不改动已有注册。调用没开启的工具会直接返回 `tool_not_enabled`，不访问服务端。在新版 npm 包发布前（当前 npm 已发布版本为 `0.8.0`，尚未包含新增的 12 个可编程 SOP 工具与 `sop` 工具集），请在本地仓库 `mcp/` 目录运行 `pnpm install --frozen-lockfile && pnpm build`，并将 MCP Server 启动命令指向 `node /path/to/friday-ai/mcp/dist/cli.js serve --toolsets sop`（或使用 `npm pack` 生成的本地 tarball）。

要用 `friday-sop` 技能，请开启 `--toolsets sop`（或 `recall,project,sop`）；要用 `friday-code` / `friday-feishu` / `friday-solution` 等交付技能，把注册里的参数改成 `--toolsets all`。

`find_code` 会自动带上当前仓：MCP 从启动目录的 `git remote get-url origin` 推出项目路径（也可用 `FRIDAY_REPOSITORY` 指定），`doctor` 会显示 `current_repository` 和已开启的工具集。

每个工具都带 MCP 标准 `annotations`（中文 `title` 按「阶段 · 动作」分组 + `readOnlyHint` / `idempotentHint` / `openWorldHint` 行为提示）。

配合 [Friday AI skills](https://github.com/friday-ai-codes/skills) 使用效果最佳。默认安装核心包（`friday` / `friday-dev` / `friday-memory` / `friday-recall` 和 `friday-research` 子代理），交付类技能用 `--pack delivery` 追加：

```bash
npx @friday-ai-codes/skills
```

## 错误结果

工具调用失败（缺配置、401/403、非 2xx、网络错误、超时、响应不符合契约、本地节流等）时，适配器返回 `isError: true` 的结果，不会抛异常：

- `_meta["friday/error"]`：机读错误信封 `{ error_code, http_status, retryable, run_id }`，蓝图诊断工具带服务端给出的 `retry_scope` 时一并保留。所有工具都提供这一字段，客户端应以它为准读取错误码。
- 文本内容：中文说明，其中包含错误码。
- `structuredContent`：仅当工具的 outputSchema 声明了错误分支（蓝图诊断工具、`start_technical_blueprint`、`get_blueprint_operation`）时才携带同一信封；其他工具的 outputSchema 只描述成功形状，而 MCP SDK 客户端即使对 `isError` 结果也按 outputSchema 校验 `structuredContent`，因此这些工具的错误结果不带 `structuredContent`，避免客户端报 `-32602` 而丢失错误码。

## 蓝图轮询节流

服务端对蓝图轮询入口按用户限流，超限时返回 HTTP 429 `throttled`。适配器把重试时长（毫秒）放进工具结果的 `_meta["friday/retry_after_ms"]`（与 `_meta["friday/error"]` 并存），文本内容中也带 `retry_after_ms=…`：优先取响应体的 `retry_after_ms`，其次取 `Retry-After` 头 × 1000，只接受正整数并限制在 1–300000；缺失或无法解析时按 5000 毫秒退避。

`get_blueprint_status`、`get_blueprint_operation` 和其他蓝图诊断工具（`get_blueprint_events`、`get_blueprint_review` 等）在本地按 `(工具, session_id | operation_id | artifact_id)` 节流：下次允许发送的时间为上次发送时刻加上 `poll_after_ms` 与 `retry_after_ms` 中的较大者。提前到达的同键调用不会发往服务端，直接返回 `throttled`，其中 `http_status` 为 `null`，`_meta["friday/retry_after_ms"]` 为剩余毫秒数。

- `poll_after_ms` 为 0 表示已到终态，应停止轮询。
- 同一会话上的改动性工具（审批、退回、重试、仓库确认等）调用成功后，该会话的节流状态立即清除，可以马上查询最新状态。
- 适配器从不自动重发请求，也不在后台轮询。其他工具不受本地节流影响。

## 蓝图交接文件

`get_confirmed_blueprint_handoff` 校验服务端响应与调用参数的四个确认坐标一致、状态为 `confirmed` 且仓库任务非空后，把完整交接包按服务端字节原样写入系统临时目录下的 `friday-mcp-handoffs/`，只向模型返回文件路径、SHA-256、仓库任务数、确认坐标和不含正文的元数据。坐标不一致返回 `handoff_binding_invalid`，目录不属于当前用户或权限不是 0700 返回 `handoff_write_failed`，两种情况都不写文件。目录权限为 0700，文件先以 `wx` + 0600 写入临时文件再原子 `rename`。

每次交接成功写入后会清理该目录中较早的交接文件：

- 只处理该目录的直接子项，且名称必须是本工具生成的 `blueprint-handoff-<artifact>-<version>-<uuid>.json`（或对应的 `.json.tmp`）；其他文件、子目录、符号链接和不属于当前用户的文件一律保留。
- 刚写入的文件永不删除。先删除修改时间超过保留期的文件，再按修改时间从新到旧保留不超过数量上限（含刚写入的文件）；超过 1 小时的孤儿 `.tmp` 文件直接删除。
- 清理失败只在 stderr 输出失败计数，不影响当次交接结果。其他工具不会写盘，也不会触发清理。

| 环境变量 | 默认值 | 取值范围 | 含义 |
| --- | --- | --- | --- |
| `FRIDAY_MCP_HANDOFF_RETENTION_DAYS` | `7` | 1–90 | 交接文件保留天数 |
| `FRIDAY_MCP_HANDOFF_MAX_FILES` | `50` | 1–500 | 目录内最多保留的交接文件数 |

非整数或越界的取值会回落到默认值。

Windows 没有 POSIX 属主与权限位，适配器在 Windows 上不强校验 0700 / 0600 与文件属主，只依赖用户临时目录自身的 ACL 隔离；需要更强隔离时请在 macOS / Linux 上运行。

## License

MIT
