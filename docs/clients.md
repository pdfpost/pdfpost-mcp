# PDFPost MCP 客户端接入指南（托管服务）

PDFPost MCP 是**我们托管的远程 Streamable HTTP 服务**，不提供 stdio 本地模式，也不提供 OAuth。所有客户端通过 HTTPS 连接同一个 MCP 端点，并在请求头中携带自己的 PDFPost API Key。

把下面的 `https://mcp.pdfpost.app`、`ppk_...` 替换为实际域名与真实 Key；**不要把真实 API Key 提交到仓库或共享配置**。语法核对日期：2026-12-19。

## 连接信息

| 项目 | 值 |
| --- | --- |
| 端点 | `POST https://mcp.pdfpost.app/api/mcp`（本地/测试环境为 `http://<host>:3001/api/mcp`；别名 `/mcp`） |
| 传输 | Streamable HTTP（无状态、JSON 响应）；`GET`/`DELETE` 返回 405，不提供 SSE |
| 鉴权 | `Authorization: Bearer <ppk_...>`（回退头 `X-PDFPost-API-Key: ppk_...`）；**无 OAuth** |
| 客户端兼容 | 任何支持 Streamable HTTP 且能自定义请求头的 harness；仅支持 stdio 的客户端无法接入 |

- API Key 格式：`ppk_` + 43 位 base64url，共 47 字符；在 PDFPost 控制台 Settings → API Keys 创建，按需勾选 Scope。
- 服务端会为每个上游请求自动加 `X-PDFPost-Source: mcp` 与 `User-Agent: PDFPost-MCP/<version>`，PDFPost 统计归类为 `agent` 来源；客户端无需自行伪造。
- 工具名不带前缀（`get_workspace`、`render_pdf` 等 28 个）；在 DSH、Claude Code、Codex 等客户端中通常显示为 `mcp__pdfpost__<tool>`。
- `render_pdf` 默认 `output: "stream"`：PDF 作为 MCP embedded resource（`application/pdf`，base64）返回，不产生 URL；DSH 等不消费 embedded resource 的客户端应传 `output: "artifact"` 获取 PDFPost 上游 R2 的短时 `downloadUrl`（同时返回 `resource_link`），或使用 `render_pdf_batch` 走上游 R2 ZIP 链接。MCP 服务端不保存 PDF、不托管下载链接。
- 浏览器直连默认被 CORS 拒绝（`403 forbidden_origin`）；如确有浏览器型客户端，需由服务端配置 `PDFPOST_MCP_CORS_ORIGINS`。CLI/harness 不发送 `Origin`，不受影响。
- 服务不提供 OAuth，不要配置 `oauth` 字段；OAuth 与 `Authorization` 头不能同时存在。

## DeepSeek Harness（DSH）

使用 `@deepseek-ai/dsh-mcp-client`。把下面的 `- insert:` 条目合并进 profile 配置：`$DSH_HOME/profiles/<name>/cordis.patch.yml`（仅该 profile）或 `$DSH_HOME/cordis.patch.yml`（本机所有 profile）；也可存为 overlay 文件用 `dsh web --patch <file>` 临时加载（`DSH_HOME` 默认 `~/.dsh`）。

```yaml
- insert:
    - id: mcp-pdfpost
      name: '@deepseek-ai/dsh-mcp-client'
      config:
        serverName: pdfpost
        transport: streamable-http
        url: https://mcp.pdfpost.app/api/mcp
        headers:
          Authorization: 'Bearer ${credential:PDFPOST_API_KEY}'
        expandTemplates: true
        failOnStartupError: true
```

- `headers` 会随每个 MCP 请求发送。使用 `${credential:REF}` 必须同时设置 `expandTemplates: true`，否则模板字符串会原样发出（上游 401）；`REF` 需匹配 `[A-Za-z_][A-Za-z0-9_]*`。
- 模板引用依赖已加载的本地 credentials provider（默认组合自带），它按「凭据文件 → DSH 启动环境 → 项目 `.env` → `$DSH_HOME/.env`」解析 `PDFPOST_API_KEY`；存到 `~/.dsh/.credentials.yaml` 的 `refs:` 或启动 DSH 前 `export PDFPOST_API_KEY=...` 均可（启动环境为启动时快照，之后导出不生效）。
- 不要写 `oauth` 字段；OAuth 不能与 `Authorization` 头同时配置（DSH 会拒绝该组合）。
- 可选：`startupTimeoutMs`、`toolLoading: on-demand`；`failOnStartupError: true` 让首次连接失败直接报错。

## Claude Code

```bash
# Streamable HTTP（--header 可重复；Key 从环境变量读取）
claude mcp add --transport http pdfpost "https://mcp.pdfpost.app/api/mcp" \
  --header "Authorization: Bearer $PDFPOST_API_KEY"
```

- 命令默认写入 local scope（当前项目，`~/.claude.json`）；加 `--scope project` 写入项目根 `.mcp.json` 共享。
- 项目 `.mcp.json` 中远程条目必须有 `"type": "http"`（或别名 `"streamable-http"`），并可在 `headers` 中使用 `${PDFPOST_API_KEY}`（支持 `${VAR}` 与 `${VAR:-default}`）。
- 不提供 stdio 命令；不要配置 `command`/`args`。

## Codex CLI

配置写入 `~/.codex/config.toml`（全局）或受信任项目的 `.codex/config.toml`：

```toml
[mcp_servers.pdfpost]
url = "https://mcp.pdfpost.app/api/mcp"
bearer_token_env_var = "PDFPOST_API_KEY"  # 读取环境变量，发送 Authorization: Bearer <值>
# 备选（仅本地私有配置，勿提交密钥）：
# http_headers = { "Authorization" = "Bearer ppk_..." }
# env_http_headers = { "Authorization" = "PDFPOST_AUTH_HEADER" }
```

- `bearer_token_env_var` 读取 Codex 进程环境；变量须在启动 Codex 前导出，否则连接失败（`codex mcp list` 可查看已配置服务器）。
- 可选：`enabled = true`、`required = true`、`startup_timeout_sec = 20`、`tool_timeout_sec = 60`。
- 本服务不提供 OAuth，不要配置 OAuth 相关字段。

## Cursor

配置文件：项目 `.cursor/mcp.json` 或全局 `~/.cursor/mcp.json`（同名条目项目级优先）：

```json
{
  "mcpServers": {
    "pdfpost": {
      "url": "https://mcp.pdfpost.app/api/mcp",
      "headers": { "Authorization": "Bearer ${env:PDFPOST_API_KEY}" }
    }
  }
}
```

- Cursor 在 `url`、`headers` 中支持 `${env:NAME}`（未设置会展开为空串，导致 401）；远程条目只需 `url` + `headers`，不要配置 OAuth/`auth`。
- 不需要 `command`/`args`。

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
      "url": "https://mcp.pdfpost.app/api/mcp",
      "headers": { "Authorization": "Bearer ${input:pdfpost-api-key}" }
    }
  }
}
```

- `servers` 是 VS Code 编辑器托管（Local harness）格式，官方已标记弃用（Local harness 计划 2027-02 移除），现有配置仍可用；新的 Copilot 原生配置改读 `.mcp.json` / `~/.copilot/mcp-config.json` 的 `mcpServers`（portable 格式，`"type": "http"`，`headers` 中用 `${PDFPOST_API_KEY}`，`inputs` 不适用）。
- 本服务只支持远程 HTTP，不需要 `"type": "stdio"` 条目。

## Cline

配置文件：IDE 面板 MCP Servers → Configure MCP Servers，或 CLI `~/.cline/data/settings/cline_mcp_settings.json`，顶层 `mcpServers`：

```json
{
  "mcpServers": {
    "pdfpost": {
      "type": "streamableHttp",
      "url": "https://mcp.pdfpost.app/api/mcp",
      "headers": { "Authorization": "Bearer ppk_..." },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

- 远程条目必须显式写 `"type": "streamableHttp"`；省略会回退到旧版 SSE（本服务不支持 SSE，会失败）。
- 当前文档未说明 Cline `headers` 支持环境变量插值，请把设置文件保持为本地私有并限制权限。

## Windsurf（现 Devin Desktop）

配置文件：`~/.config/devin/mcp_config.json` 或 `.devin/mcp_config.json`（旧路径 `~/.codeium/windsurf/mcp_config.json` 仍兼容），顶层 `mcpServers`：

```json
{
  "mcpServers": {
    "pdfpost": {
      "url": "https://mcp.pdfpost.app/api/mcp",
      "headers": { "Authorization": "Bearer ${env:PDFPOST_API_KEY}" }
    }
  }
}
```

- 统一写 `url`（不要写旧字段 `serverUrl`）：Cascade 两者都识别，Devin Local 只认 `url`。
- Cascade 的 `headers` 支持 `${env:NAME}` / `${file:...}`（未设置会展开为空串，导致 401）；Devin Local 建议把个人密钥放进不提交的 `.devin/mcp_config.local.json`。

## 安全与排查

- **密钥管理**：优先用各客户端的 env / credential 引用（DSH `${credential:...}` + `expandTemplates: true`、Claude `${VAR}`、Cursor/Windsurf `${env:NAME}`、Codex `bearer_token_env_var`/`env_http_headers`、VS Code `inputs`/`${VAR}`）；无法引用的（Cline `headers`、Codex `http_headers`）只放本地私有配置（`chmod 600`），不要提交或粘贴到聊天。
- **Key 信任边界**：托管模式下 API Key 会经 PDFPost MCP 服务（TLS 传输、仅内存转发、不记录、禁止上游重定向）；如产品要求 Key 不经过托管服务，需要另行评估，本服务当前不提供本地 stdio 替代。
- **API Key scopes**：每个 Key 自动带 `workspace:read` 且至少选一个业务 scope。按需勾选：`render`（渲染/批量/上传槽/任务查询；`validate_render` 可用 `render` 或 `templates:read`）、`templates:read`（模板/版本读取与预览）、`templates:write`（创建/更新草稿）、`logs:read`（模板日志）、`workspace:overview`（`get_overview`）；`email` 用于 `deliver_email*` 且需 Pro+ 方案（邮件模板读写走 `templates:*` + Pro+）。缺 scope 时上游返回 `403 insufficient_scope`。
- **常见错误**：`401` → 检查 `Authorization: Bearer ppk_...` 是否为 47 位、无空白、未吊销/过期；`403 insufficient_scope` → 补 scope；`403 forbidden_origin` → 浏览器直连被 CORS 拒绝，改由服务端/CLI 调用；`429 rate_limit_exceeded` → 按 `Retry-After` 退避（工作空间 RPM：Free 20 / Pro 45 / Business 90）。
- **验证连接**：`claude mcp list`、`codex mcp list`、DSH 中检查 `mcp__pdfpost__get_workspace` 等工具；若失败，先确认 `https://mcp.pdfpost.app/api/mcp` 可从客户端网络访问、Key 有效且带所需 Scope。
- **产物下载**：`render_pdf` 默认 `output="stream"` 直接返回 embedded PDF，无 `downloadUrl`；`output="artifact"` 返回的 `downloadUrl` 是 PDFPost 上游 R2 预签名链接（默认 15 分钟有效，成品 24 小时过期），无需 API Key 即可下载，属短期能力凭证，不要公开分享；MCP 只透传该链接，不托管、不代理、不落盘（`/api/artifacts` 不存在）。批量任务 ZIP 同样由 PDFPost R2 直接返回短时下载链接。
