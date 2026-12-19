# PDFPost MCP 客户端接入指南

把 PDFPost MCP Server 接入常见 AI Harness 的配置示例。文中 `http://<host>:3001`、`ppk_...`、`/abs/path/to/...` 均为占位符，请替换为真实值；**不要把真实 API Key 提交到仓库或共享配置**。语法核对日期：2026-12-19。

## 连接信息

| 方式 | 入口 | 鉴权 / 配置 |
| --- | --- | --- |
| Streamable HTTP（推荐） | `http://<host>:3001/api/mcp`（别名 `http://<host>:3001/mcp`） | 请求头 `Authorization: Bearer <ppk_...>`；无 OAuth |
| stdio | `node /abs/path/to/pdfpost-mcp/dist/stdio.js`（npm bin：`pdfpost-mcp`） | 环境变量 `PDFPOST_API_KEY=ppk_...` |

- 远程部署或反向代理后，把 URL 换成 `https://<domain>/api/mcp`；`/mcp` 是 Next.js rewrite 到 `/api/mcp` 的别名，优先使用 `/api/mcp`。HTTP 端点无状态、仅接受 `POST`（`GET`/`DELETE` 返回 405），不提供 SSE 流。
- stdio 环境变量：`PDFPOST_API_KEY`（必填，`ppk_` + 43 位 base64url，共 47 字符）；`PDFPOST_API_BASE_URL`（可选，默认 `https://api.pdfpost.app/api/v1`；裸 origin 会自动补 `/api/v1`；本地联调可用 `http://127.0.0.1:8080/api/v1`）。HTTP 模式下 `PDFPOST_API_BASE_URL` 配在 MCP 服务端，不在客户端。
- 启动：`cd pdfpost-mcp && npm install && npm run build`；HTTP 服务用 `npm run dev` 或 `npm start`（默认端口 3001），仅 stdio 用 `npm run build:stdio` 生成 `dist/stdio.js`（要求 Node.js >= 20.9）。
- `@pdfpost/mcp` 当前为私有本地包（`"private": true`），尚未发布 npm；发布前请统一用 `node /abs/path/to/pdfpost-mcp/dist/stdio.js`，不要用 `npx -y @pdfpost/mcp`。
- 工具名不带前缀（`get_workspace`、`render_pdf` 等 26 个）；在 DSH、Claude Code、Codex 等客户端中通常显示为 `mcp__pdfpost__<tool>`。
- 极少数无法自定义 `Authorization` 的 HTTP 客户端可用回退头 `X-PDFPost-API-Key: ppk_...`；优先使用标准 `Authorization`。

## DeepSeek Harness（DSH）

DSH 用 `@deepseek-ai/dsh-mcp-client` 连接。把下面的 `- insert:` 条目合并进 profile 配置：`$DSH_HOME/profiles/<name>/cordis.patch.yml`（仅该 profile）或 `$DSH_HOME/cordis.patch.yml`（本机所有 profile）；也可存为 overlay 文件用 `dsh web --patch <file>` 临时加载（`DSH_HOME` 默认 `~/.dsh`）。

### Streamable HTTP

```yaml
- insert:
    - id: mcp-pdfpost
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pdfpost
        transport: streamable-http
        url: http://<host>:3001/api/mcp
        headers:
          Authorization: 'Bearer ${credential:PDFPOST_API_KEY}'
        expandTemplates: true
        failOnStartupError: true
```

- `headers` 会随每个 MCP 请求发送。使用 `${credential:REF}` 必须同时设置 `expandTemplates: true`，否则模板字符串会原样发出（上游 401）；`REF` 需匹配 `[A-Za-z_][A-Za-z0-9_]*`。
- 模板引用依赖已加载的本地 credentials provider（默认组合自带），它按「凭据文件 → DSH 启动环境 → 项目 `.env` → `$DSH_HOME/.env`」解析 `PDFPOST_API_KEY`；存到 `~/.dsh/.credentials.yaml` 的 `refs:` 或启动 DSH 前 `export PDFPOST_API_KEY=...` 均可（启动环境为启动时快照，之后导出不生效）。
- OAuth 不能与 `Authorization` 头同时配置（DSH 会拒绝该组合）；PDFPost MCP 无 OAuth，不要写 `oauth` 字段。
- 可选：`startupTimeoutMs`、`toolLoading: on-demand`；`failOnStartupError: true` 让首次连接失败直接报错。

### stdio

```yaml
- insert:
    - id: mcp-pdfpost
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pdfpost
        transport: stdio
        command: node
        args: ['/abs/path/to/pdfpost-mcp/dist/stdio.js']
        env:
          PDFPOST_API_KEY: '${credential:PDFPOST_API_KEY}'
          PDFPOST_API_BASE_URL: 'https://api.pdfpost.app/api/v1'
        expandTemplates: true
```

- DSH 启动 stdio 子进程会剔除名称匹配 `KEY|PASSWORD|SECRET|TOKEN` 的父环境变量和 `DSH_*`，所以父进程的 `PDFPOST_API_KEY` 不会自动继承，必须显式写进 `config.env`；优先用上面的凭据模板，或写 `PDFPOST_API_KEY: !!js process.env.PDFPOST_API_KEY`，避免明文密钥进 YAML。
- 连上后工具以 `mcp__pdfpost__*` 出现；确认能看到 `mcp__pdfpost__get_workspace` 等。

## Claude Code

```bash
# Streamable HTTP（--header 可重复）
claude mcp add --transport http pdfpost "http://<host>:3001/api/mcp" \
  --header "Authorization: Bearer $PDFPOST_API_KEY"

# stdio（--env 是官方参数；包未发布时用 node 绝对路径）
claude mcp add --env PDFPOST_API_KEY="$PDFPOST_API_KEY" --transport stdio pdfpost \
  -- node /abs/path/to/pdfpost-mcp/dist/stdio.js
# 发布到 npm 后：把上一行 `-- node ...` 换成 `-- npx -y @pdfpost/mcp`
```

- 命令默认写入 local scope（当前项目，`~/.claude.json`）；加 `--scope project` 写入项目根 `.mcp.json` 共享。`--env` 不要紧挨服务器名（用 `--transport stdio` 隔开），否则服务器名会被当作第二个 `KEY=value`。
- `.mcp.json` 中远程条目必须有 `"type": "http"`（或别名 `"streamable-http"`；只有 `url` 无 `type` 会被判为配置错误），并可在 `headers` 中使用 `${PDFPOST_API_KEY}`（支持 `${VAR}` 与 `${VAR:-default}`）；stdio 条目用 `"command"`/`"args"`/`"env"`。

## Codex CLI

配置写入 `~/.codex/config.toml`（全局）或受信任项目的 `.codex/config.toml`。

```toml
# HTTP
[mcp_servers.pdfpost]
url = "http://<host>:3001/api/mcp"
bearer_token_env_var = "PDFPOST_API_KEY"  # 读取环境变量，发送 Authorization: Bearer <值>
# 备选（仅本地私有配置，勿提交密钥）：
# http_headers = { "Authorization" = "Bearer ppk_..." }
# env_http_headers = { "Authorization" = "PDFPOST_AUTH_HEADER" }  # 值取自名为 PDFPOST_AUTH_HEADER 的环境变量
```

```toml
# stdio
[mcp_servers.pdfpost]
command = "node"
args = ["/abs/path/to/pdfpost-mcp/dist/stdio.js"]
env_vars = ["PDFPOST_API_KEY"]  # 从启动 Codex 的父环境转发；也可用 env = { "PDFPOST_API_KEY" = "ppk_..." }
```

- `bearer_token_env_var` 读取 Codex 进程环境；变量须在启动 Codex 前导出，否则连接失败（`codex mcp list` 可查看已配置服务器）。
- 可选：`enabled = true`、`required = true`、`startup_timeout_sec = 20`、`tool_timeout_sec = 60`。

## Cursor

配置文件：项目 `.cursor/mcp.json` 或全局 `~/.cursor/mcp.json`（同名条目项目级优先）。

Streamable HTTP：

```json
{
  "mcpServers": {
    "pdfpost": {
      "url": "http://<host>:3001/api/mcp",
      "headers": { "Authorization": "Bearer ${env:PDFPOST_API_KEY}" }
    }
  }
}
```

stdio：

```json
{
  "mcpServers": {
    "pdfpost": {
      "command": "node",
      "args": ["/abs/path/to/pdfpost-mcp/dist/stdio.js"],
      "env": { "PDFPOST_API_KEY": "${env:PDFPOST_API_KEY}" }
    }
  }
}
```

- Cursor 在 `command`、`args`、`env`、`url`、`headers` 中支持 `${env:NAME}`（未设置会展开为空串，导致 401）；远程条目只需 `url` + `headers`，不要配置 OAuth/`auth`。

## VS Code

`.vscode/mcp.json`（项目）或 profile 的 `mcp.json` 使用顶层 `servers`，密钥用 `inputs` 提示输入：

```json
{
  "inputs": [
    { "type": "promptString", "id": "pdfpost-api-key", "description": "PDFPost API Key (ppk_...)", "password": true }
  ],
  "servers": {
    "pdfpost": {
      "type": "http",
      "url": "http://<host>:3001/api/mcp",
      "headers": { "Authorization": "Bearer ${input:pdfpost-api-key}" }
    }
  }
}
```

stdio 时把 `servers.pdfpost` 替换为：

```json
{
  "type": "stdio",
  "command": "node",
  "args": ["/abs/path/to/pdfpost-mcp/dist/stdio.js"],
  "env": { "PDFPOST_API_KEY": "${input:pdfpost-api-key}" }
}
```

- `servers` 是 VS Code 编辑器托管（Local harness）格式，官方已标记弃用（Local harness 计划 2027-02 移除），现有配置仍可用；新的 Copilot 原生配置改读 `.mcp.json` / `~/.copilot/mcp-config.json` 的 `mcpServers`（portable 格式，`"type": "http"`/`"stdio"`，`headers`/`env` 中用 `${PDFPOST_API_KEY}`，`inputs` 不适用）。

## Cline

配置文件：IDE 面板 MCP Servers → Configure MCP Servers，或 CLI `~/.cline/data/settings/cline_mcp_settings.json`，顶层 `mcpServers`：

```json
{
  "mcpServers": {
    "pdfpost": {
      "type": "streamableHttp",
      "url": "http://<host>:3001/api/mcp",
      "headers": { "Authorization": "Bearer ppk_..." },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

stdio：把条目换成 `"command": "node"`、`"args": ["/abs/path/to/pdfpost-mcp/dist/stdio.js"]`、`"env": { "PDFPOST_API_KEY": "ppk_..." }`（同样保留 `disabled`/`autoApprove`）。

- 远程条目必须显式写 `"type": "streamableHttp"`；省略会回退到旧版 SSE（本服务不支持 SSE，会失败）。
- 当前文档未说明 Cline `headers` 支持环境变量插值，远程方式请把设置文件保持为本地私有并限制权限，或改用 stdio 把密钥放 `env`。

## Windsurf（现 Devin Desktop）

配置文件：`~/.config/devin/mcp_config.json` 或 `.devin/mcp_config.json`（旧路径 `~/.codeium/windsurf/mcp_config.json` 仍兼容），顶层 `mcpServers`：

```json
{
  "mcpServers": {
    "pdfpost": {
      "url": "http://<host>:3001/api/mcp",
      "headers": { "Authorization": "Bearer ${env:PDFPOST_API_KEY}" }
    }
  }
}
```

stdio：把条目换成 `"command": "node"`、`"args": ["/abs/path/to/pdfpost-mcp/dist/stdio.js"]`、`"env": { "PDFPOST_API_KEY": "${env:PDFPOST_API_KEY}" }`。

- 统一写 `url`（不要写旧字段 `serverUrl`）：Cascade 两者都识别，Devin Local 只认 `url`。
- Cascade 的 `headers` 支持 `${env:NAME}` / `${file:...}`（未设置会展开为空串，导致 401）；Devin Local 建议把个人密钥放进不提交的 `.devin/mcp_config.local.json`。

## 安全与排查

- **密钥不落盘、不入库**：优先用各客户端的 env / credential 引用（DSH `${credential:...}` + `expandTemplates: true`、Claude `${VAR}`、Cursor/Windsurf `${env:NAME}`、Codex `bearer_token_env_var`/`env_vars`、VS Code `inputs`/`${VAR}`）；无法引用的（Cline `headers`、Codex `http_headers`）只放本地私有配置（`chmod 600`），不要提交或粘贴到聊天。
- **来源标记**：服务端调上游时自动加 `X-PDFPost-Source: mcp` 和 `User-Agent: PDFPost-MCP/<version>`，PDFPost 统计归类为 agent 来源；客户端无需也不应自行伪造该头。
- **API Key scopes**：每个 Key 自动带 `workspace:read` 且至少选一个业务 scope。按需勾选：`render`（渲染/批量/上传槽/任务查询；`validate_render` 可用 `render` 或 `templates:read`）、`templates:read`（模板/版本读取与预览）、`templates:write`（创建/更新草稿）、`logs:read`（模板日志）、`workspace:overview`（`get_overview`）；`email` 用于 `deliver_email*` 且需 Pro+ 方案（邮件模板读写走 `templates:*` + Pro+）。缺 scope 时上游返回 `403 insufficient_scope`。
- **常见错误**：`401` → 检查 `Authorization: Bearer ppk_...` 或 stdio 的 `PDFPOST_API_KEY` 是否为 47 位、无空白、未吊销/过期；`403 insufficient_scope` → 补 scope；`429 rate_limit_exceeded` → 按 `Retry-After` 退避（工作空间 RPM：Free 20 / Pro 45 / Business 90）；浏览器直连被 `403 forbidden_origin` → CORS 默认关闭，改由服务端/CLI 调用（`PDFPOST_MCP_CORS_ORIGINS` 可配置）。
- **验证连接**：`claude mcp list`、`codex mcp list`、DSH 中检查 `mcp__pdfpost__get_workspace` 等工具；若失败，先确认 HTTP 服务监听 3001 且 `/api/mcp` 可达、stdio 入口可由客户端以绝对路径启动。
