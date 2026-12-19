# PDFPost MCP Server（`@pdfpost/mcp`）

> 把 PDFPost Open API（`/api/v1/*`）封装成标准 **Model Context Protocol** 服务，供 DeepSeek Harness、Claude Code、Codex CLI、Cursor、VS Code、Cline、Windsurf/Devin 等 harness 客户端直接调用。
>
> 当前版本：`0.1.0`。技术栈：**Next.js 16.4.6（App Router，Node runtime）+ 官方 `@modelcontextprotocol/sdk` 1.32.3**；同时提供 Streamable HTTP 服务端与 stdio 入口。
>
> 上游契约：[architecture/apis/api_key.md](../architecture/apis/api_key.md)、[architecture/apis/open_api.md](../architecture/apis/open_api.md)（同时对齐 [pdf_template.md](../architecture/apis/pdf_template.md)、[email_template.md](../architecture/apis/email_template.md) 与 `pdfpost-api` 实际请求/响应结构）。

---

## 1. 定位与边界

- **26 个 MCP Tool ↔ 26 个 Open API 端点**：工作空间自省、概览、PDF/邮件模板读取与草稿创作、版本、SVG 预览、日志、校验、同步/批量渲染、单封/批量投递、异步任务查询，一一对应。
- **极薄、无内部耦合**：只通过公网 `PDFPost_API_BASE_URL` + API Key（`ppk_*`）访问业务 API；不连接数据库、不读取内部存储、不依赖 `pdfpost-api` 私有代码。
- **来源正确归因**：每个上游请求自动附带 `X-PDFPost-Source: mcp` 与 `User-Agent: PDFPost-MCP/<version>`，PDFPost 审计/统计会将其归为 `agent` 来源（符合 `api_key.md` §4.2）。
- **严格草稿写边界**：与 Open API 完全一致——只允许创建模板草稿、创建/更新草稿版本；**不存在**发布、启用、停用、删除、复制、路由元数据修改等控制台能力。渲染与投递要求目标模板已启用且存在已发布版本。
- **无状态 Streamable HTTP**：`POST /api/mcp`（别名 `/mcp`），JSON 响应，无会话、无 SSE、无 OAuth；API Key 由客户端通过 `Authorization: Bearer ppk_...` 逐请求传入，MCP 服务端不持久化密钥。
- **stdio 入口**：`node dist/stdio.js`（npm bin：`pdfpost-mcp`），密钥来自 `PDFPOST_API_KEY`，适合只支持 stdio 或希望本机落盘 PDF 的客户端。
- **不做什么（当前版本）**：不做 OAuth 授权服务器、不做 MCP Resources/Prompts（`render_pdf` 可按需回传 embedded resource）、不代管控制台发布流程、不在服务端保存 API Key、不做跨实例会话共享。

> Next.js 目前只是 HTTP 传输/部署外壳：核心逻辑位于 `src/lib/mcp/`，不依赖 Next.js；后续更换为其他 Node 框架或独立进程时只需替换 `src/app/api/*` 薄路由。stdio 入口已验证可独立打包运行。

---

## 2. 快速开始

要求：**Node.js ≥ 20.9**（已在 Node 26 验证；Docker 使用 Node 22）。

```bash
cd pdfpost-mcp
npm install

# 运行 Streamable HTTP MCP 服务（默认 http://127.0.0.1:3001）
npm run dev
# 或生产模式
npm run build && npm start
```

检查服务：

```bash
curl -s http://127.0.0.1:3001/api/healthz
# {"status":"ok","service":"pdfpost-mcp","version":"0.1.0","transport":"streamable-http","endpoint":"/api/mcp"}
```

HTTP 端点的鉴权不是服务端环境变量，而是**每个客户端请求携带的 PDFPost API Key**：

```http
POST /api/mcp HTTP/1.1
Authorization: Bearer ppk_<43 base64url chars>
Content-Type: application/json
Accept: application/json, text/event-stream
```

- 在 PDFPost 控制台创建 API Key（Settings → API Keys），按需勾选 Scope；`workspace:read` 为每个 Key 自动补齐的基线。
- 也支持回退头 `X-PDFPost-API-Key: ppk_...`，供无法自定义 `Authorization` 的客户端使用。
- 上游 API 地址由服务端 `PDFPOST_API_BASE_URL` 配置，默认 `https://api.pdfpost.app/api/v1`；本地联调设为 `http://127.0.0.1:8080/api/v1`。

stdio 入口：

```bash
npm run build:stdio
PDFPOST_API_KEY=ppk_... node dist/stdio.js
# 当前包为 private（未发布 npm）；本地用 node dist/stdio.js 或 npm link。
# 正式发布后可用：pdfpost-mcp / npx -y @pdfpost/mcp
```

`--help`、`--version`、`--api-key`、`--api-base-url`、`--output-dir` 可用；**stdout 专用于 MCP JSON-RPC**，诊断信息只写 stderr。

> 各 harness 客户端的完整配置（DSH / Claude Code / Codex CLI / Cursor / VS Code / Cline / Windsurf）见 **[docs/clients.md](./docs/clients.md)**。DSH 最小配置示例：
>
> ```yaml
> - insert:
>     - id: mcp-pdfpost
>       name: '@deepseek-ai/dsh-mcp-client'
>       config:
>         serverName: pdfpost
>         transport: streamable-http
>         url: http://<host>:3001/api/mcp
>         headers:
>           Authorization: 'Bearer ${credential:PDFPOST_API_KEY}'
>         expandTemplates: true
> ```
>
> 连接后工具通常显示为 `mcp__pdfpost__<tool>`。**不要把真实 API Key 提交到仓库或聊天中。**

---

## 3. 工具清单（26 个）

| # | Tool | Open API | 所需 Scope / 方案 | 说明 |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `get_workspace` | `GET /workspace` | `workspace:read` | 工作空间、方案、配额、Key 身份/Scope 握手；建议首先调用 |
| 2 | `get_overview` | `GET /overview` | `workspace:overview` | KPI、趋势、三来源占比、告警、模板计数 |
| 3 | `list_pdf_templates` | `GET /templates` | `templates:read` | 默认 `status=enabled`；`status=all` 含草稿/停用/未上线 |
| 4 | `get_pdf_template` | `GET /templates/{id}` | `templates:read` | 模板元数据、完整 `inputSchema`、30 天指标 |
| 5 | `create_pdf_template` | `POST /templates` | `templates:write` | 新建未上线模板 + 初始草稿（`layout` 或 `sourceLibraryId` 二选一） |
| 6 | `list_pdf_template_versions` | `GET /templates/{id}/versions` | `templates:read` | 最近 ≤25 个版本，草稿优先 |
| 7 | `get_pdf_template_version` | `GET /templates/{id}/versions/{version_id}` | `templates:read` | 版本完整内容（`layout`/`variables`/`computed`/`sampleData`…） |
| 8 | `create_pdf_template_version` | `POST /templates/{id}/versions` | `templates:write` | 直写 `layout` 或克隆 `sourceVersionId`；单草稿约束 |
| 9 | `update_pdf_template_draft` | `PUT /templates/{id}/versions/{version_id}` | `templates:write` | 仅 draft 可写；`layout`/`variables` 必填 |
| 10 | `preview_pdf_template_version` | `POST /templates/{id}/versions/{version_id}/preview` | `templates:read` | 纯 SVG 预览，0 PDF 配额；30 次/小时/空间 |
| 11 | `get_pdf_template_logs` | `GET /templates/{id}/logs` | `logs:read` | 最近 ≤100 条审计日志 |
| 12 | `list_email_templates` | `GET /email-templates` | `templates:read` + Pro+ | 默认 `status=enabled`；Free 返回 `plan_email_not_supported` |
| 13 | `get_email_template` | `GET /email-templates/{id}` | `templates:read` + Pro+ | 路由摘要、合并 `inputSchema`、附件、指标 |
| 14 | `create_email_template` | `POST /email-templates` | `templates:write` + Pro+ | 新建未上线邮件模板 + 初始草稿 |
| 15 | `list_email_template_versions` | `GET /email-templates/{id}/versions` | `templates:read` + Pro+ | 最近 ≤25 个版本 |
| 16 | `get_email_template_version` | `GET /email-templates/{id}/versions/{version_id}` | `templates:read` + Pro+ | 版本完整内容（subject/body/variables/attachments…） |
| 17 | `create_email_template_version` | `POST /email-templates/{id}/versions` | `templates:write` + Pro+ | 直写或克隆；单草稿约束 |
| 18 | `update_email_template_draft` | `PUT /email-templates/{id}/versions/{version_id}` | `templates:write` + Pro+ | 仅 draft 可写；全量替换语义见下 |
| 19 | `get_email_template_logs` | `GET /email-templates/{id}/logs` | `logs:read` + Pro+ | 最近 ≤100 条，收件人强制脱敏 |
| 20 | `validate_render` | `POST /validate` | `render` 或 `templates:read` | 零扣费干跑校验（单对象或数组），不写审计 |
| 21 | `create_render_batch_token` | `POST /render/batch-token` | `render` | 临时 WebP 上传槽（仅 `image/webp`，≤512 KiB，≤200 张） |
| 22 | `render_pdf` | `POST /render` | `render` | 同步单条 PDF，消耗 1 配额；返回下载 URL 或本地文件 |
| 23 | `render_pdf_batch` | `POST /render/batch` | `render` | 异步 JSON 数组批量渲染，202 + `jobId`，产物为 ZIP |
| 24 | `deliver_email` | `POST /deliver` | `email` + Pro+ | 单封高优异步投递，202 + `jobId` |
| 25 | `deliver_email_batch` | `POST /deliver/batch` | `email` + Pro+ | 批量异步投递，202 + `jobId` |
| 26 | `get_job` | `GET /jobs/{job_id}` | 按任务类型：`render` / `email` | 查询批量渲染/投递任务、进度、错误、账单与下载链接 |

**全量替换语义提醒**：

- `update_pdf_template_draft`：`layout`、`variables` 必填；`computed` 为**替换语义**——省略或传 `null` 会清空 computed 公式，必须回传现有值才能保留；`schemaVersion` 省略时按 `2` 处理（若现有版本不是 2，请显式回传）；`sampleData`、`changelog` 省略时**保留**原值。
- `update_email_template_draft`：`subject`、`bodyFormat`、`bodyContent`、`variables` 必填；`attachments` 省略→`[]`，`sampleData` 省略→`{}`，`changelog` 省略→空串。**修改前先 `get_email_template_version` 并回传现有字段**，否则会清空附件/示例数据/变更说明。
- `create_pdf_template_version` 在直写（传 `layout`）模式下仍会校验并记录 `sourceVersionId`（省略时取 active 版本）作为血缘，因此它必须存在且不能是 draft。
- `create_email_template_version` 的直写模式要求至少传入 `subject`/`bodyFormat`/`bodyContent`/`variables`/`attachments` 之一；仅传 `sampleData` 会被后端视为克隆模式。

**推荐 Agent 工作流**：

1. `get_workspace` 确认方案、配额与 Key 的 Scope。
2. PDF：`list_pdf_templates` → `get_pdf_template`（读取 `inputSchema`）→ `validate_render` → `render_pdf` / `render_pdf_batch` →（批量）`get_job` 轮询。
3. 邮件：`list_email_templates` → `get_email_template` → `deliver_email` / `deliver_email_batch` → `get_job` 轮询。
4. 草稿创作：`get_*_template_version` → `update_*_draft` 或 `create_*_version` → `preview_pdf_template_version`；发布/启用仍需人工在控制台完成。

---

## 4. PDF 产物交付

### 4.1 Streamable HTTP（远程服务）

`render_pdf` 上游返回二进制 PDF；MCP 结果以文本/JSON 为主，因此服务端会：

1. 把 PDF 写入 `PDFPOST_MCP_ARTIFACT_DIR`（默认 `os.tmpdir()/pdfpost-mcp-artifacts`），随机 32 位 hex id + HMAC-SHA256 签名令牌；
2. 返回 `structuredContent.downloadUrl`（默认 10 分钟有效，`PDFPOST_MCP_ARTIFACT_TTL_SECONDS`）、`downloadUrlExpiresAt`、`filename`、`pageCount`、`renderMs`、`billedPdf`、`requestId` 等；
3. 同时附带一个 MCP `resource_link` 内容块，便于支持资源链接的客户端展示；
4. `GET /api/artifacts/{id}?token=...` 校验 id、HMAC 与过期时间后返回 PDF（`Content-Disposition: attachment`、`nosniff`、CSP sandbox、`Cache-Control: private, no-store`）；`HEAD` 可用于检查可用性。

> 下载 URL 是**短期能力凭证**（bearer-like），请勿写入公开日志或转发给无关人员。服务端不保存 API Key；下载该 URL 不需要 API Key。

`render_pdf` 可选参数：

- `savePath`：**HTTP 模式默认拒绝**（`file_save_not_allowed`），除非运维显式设置 `PDFPOST_MCP_ALLOW_LOCAL_SAVE=1`；即使开启，也必须解析到 `PDFPOST_MCP_OUTPUT_DIR` 内的文件（词法路径 + 符号链接祖先均校验，越界返回 `invalid_save_path`）。它在 MCP 服务器本机落盘，远程客户端仍应使用 `downloadUrl`。
- `includePdfBase64: true`：额外附带 MCP `resource`（`application/pdf`，base64）。**可能很大**，仅在客户端支持 embedded resources 时使用（DSH 等以文本/图片为主的客户端会降级为诊断文本）。
- `idempotencyKey`：24 小时内相同 Key + 相同载荷重放原结果；重试计费调用时务必复用同一 Key。

### 4.2 stdio（本地进程）

- 默认保存到 `PDFPOST_MCP_OUTPUT_DIR`（未配置时为启动目录下 `pdfpost-mcp-output/`），同名文件自动追加 `-1`、`-2`…，不覆盖已有文件；文件权限 `0600`。
- `savePath` 可指定相对（相对输出目录）或绝对路径；显式路径会覆盖同名文件。stdio 是本地用户进程，绝对路径可指向输出目录之外；HTTP 远端写入则受输出目录约束（见 §4.1）。
- 返回 `structuredContent.savedTo` 与文本摘要；可选 `includePdfBase64`。
- 批量渲染与投递仍为异步任务：`get_job` 返回 PDFPost R2 的短时 ZIP `downloadUrl`（15 分钟，成品 24 小时过期）；MCP 服务不转存大文件。

### 4.3 批量任务

`render_pdf_batch` / `deliver_email*` 固定返回 `202 + jobId`。`get_job` 会返回状态（`queued | processing | assembling | succeeded | partial_failed | failed`）、进度、前 100 条错误、账单、投递摘要与 ZIP 下载链接。请使用退避轮询，避免紧密循环。`deliver_email` 的 `messageId`/`channelId`/`routingMatchedBy` 在单封任务终态成功后返回。

---

## 5. 鉴权、Scope 与错误模型

### 5.1 鉴权流

- **HTTP**：`Authorization: Bearer ppk_<43 base64url>`（总长 47）或 `X-PDFPost-API-Key`。MCP 服务端先做格式校验（失败直接 `401 unauthorized` + `WWW-Authenticate: Bearer realm="pdfpost-mcp"`），随后仅把该 Key 作为上游 Bearer 令牌转发。无效/吊销/过期 Key 由上游返回 401，并作为 MCP Tool 错误透传给 Agent。
- **stdio**：`PDFPOST_API_KEY` 或 `--api-key`；缺失/格式错误时进程以非零码退出并写 stderr，不会启动半可用服务。
- **不落盘、不记录**：服务端日志不打印 Key；错误消息与 hint 不包含 Key；不设置 Cookie，不提供 OAuth。API Key 只存在于当前请求/进程内存。
- **上游重定向拒绝**：请求设置 `redirect: 'error'`，避免 Bearer Key 被重定向到其他 Host。

### 5.2 工具错误契约

预期错误**不抛 JSON-RPC 异常**，而是返回 `isError: true` 的 MCP Tool Result，保留 MCP 会话可用，便于 Agent 自纠：

```json
{
  "isError": true,
  "structuredContent": {
    "error": "insufficient_scope",
    "message": "This API key is missing the required `render` scope.",
    "requiredScope": "render",
    "httpStatus": 403,
    "requestId": "01936a8b-...",
    "rateLimit": { "limit": 45, "remaining": 44, "reset": 30 },
    "hint": "Add scope `render` to this API key in the PDFPost console, or use a key that has it."
  },
  "content": [{ "type": "text", "text": "PDFPost API error (HTTP 403, insufficient_scope, requestId=...)\nhint: ...\n{...}" }]
}
```

- 覆盖：401/403/404/409/422/429 及领域错误码；`hint` 针对 `insufficient_scope`、`plan_email_not_supported`、`rate_limit_exceeded`、`preview_rate_limit_exceeded`、`draft_already_exists`、`template_version_not_draft`、`template_disabled`、`schema_validation_failed`、`batch_limit_exceeded`、`quota_exceeded`、`attachment_pdf_not_published`、`recipient_limit_exceeded`、`variable_schema_conflict`、`temp_*` 等给出可执行建议；未知错误码则回退到通用 HTTP 提示。
- 传输故障映射为 `upstream_timeout` / `upstream_network` / `upstream_aborted` / `upstream_invalid_response`，并标记 `retryable`。HTTP 模式下，客户端断开连接会通过 `request.signal` 取消在途上游请求；stdio 与 MCP `notifications/cancelled` 通过每次调用的 `extra.signal` 取消。注意无状态 HTTP 下取消通知无法跨请求关联到同一调用，因此以连接断开/客户端工具超时为准。
- 成功 JSON 响应同时返回可读文本（前缀 `requestId` / `rateLimit`）与 `structuredContent`；二进制 PDF 的元数据与交付方式见 §4。
- HTTP 层错误（未带 Key、Key 格式错误、浏览器 Origin 被拒、内部异常）返回 JSON `{error,message}`；MCP 客户端会将其显示为连接/请求失败。
- 不在服务端自动重试任何上游请求（避免重复扣费）；批量/投递/渲染支持 `Idempotency-Key`，由 Agent 在重试时复用。

### 5.3 主要错误码

| HTTP | `error` | 处理建议 |
| :---: | :--- | :--- |
| 400 | `invalid_api_key_params` / `invalid_template_params` / `invalid_render_params` | 按 `message`/字段修正载荷；校验失败不扣配额 |
| 400 | `template_disabled` | 渲染/校验要求模板已启用且有已发布版本；需人工在控制台发布 |
| 401 | `unauthorized` / `invalid_api_key` / `api_key_revoked` / `api_key_expired` | 检查 Key 格式、归属、吊销/过期状态 |
| 403 | `insufficient_scope`（附 `requiredScope`） | 在控制台为 Key 增加对应 Scope |
| 403 | `plan_email_not_supported`（附 `upgradeUrl`） | 邮件能力需 Pro/Business |
| 403 | `forbidden_origin`（MCP 层） | 浏览器直连被拒；配置 `PDFPOST_MCP_CORS_ORIGINS` 或改用 CLI/服务端调用 |
| 404 | `not_found` | 资源不存在或跨工作空间；重新列举核对 id |
| 409 | `draft_already_exists` / `template_version_not_draft` | 每模板仅 1 个草稿；仅 draft 可更新 |
| 422 | `schema_validation_failed` | 按字段路径修正 `data`；不扣配额 |
| 429 | `rate_limit_exceeded` / `preview_rate_limit_exceeded` | 按 `retryAfterSecs` / `Retry-After` 退避；工作空间 RPM：Free 20 / Pro 45 / Business 90；预览 30/小时 |
| 500 | `internal_error` / 上游 5xx | 检查 MCP 服务与上游连通性；避免盲重试非幂等调用 |

完整错误码以上游 [open_api.md](../architecture/apis/open_api.md) §8、[pdf_template.md](../architecture/apis/pdf_template.md) §9、[email_template.md](../architecture/apis/email_template.md) §6 为准。

---

## 6. 配置项

### 6.1 环境变量

| 变量 | 默认值 | 适用 | 说明 |
| :--- | :--- | :---: | :--- |
| `PDFPOST_API_BASE_URL` | `https://api.pdfpost.app/api/v1` | HTTP + stdio | 上游 API 基址；裸 origin 自动补 `/api/v1`；必须是 http(s)、无凭据/查询串 |
| `PDFPOST_API_KEY` | — | stdio | 必填；47 位 `ppk_...` |
| `PDFPOST_MCP_UPSTREAM_TIMEOUT_MS` | `60000` | 两者 | 单次上游请求超时（5000–600000 ms）；大渲染请同步调大客户端工具超时 |
| `PDFPOST_MCP_PUBLIC_URL` | 从请求推导 | HTTP | 生成 `downloadUrl` 的外网基址；反向代理/多级代理/自定义域名时强烈建议显式配置 |
| `PDFPOST_MCP_ARTIFACT_DIR` | `os.tmpdir()/pdfpost-mcp-artifacts` | HTTP | PDF 产物目录；多副本部署需共享卷 |
| `PDFPOST_MCP_ARTIFACT_TTL_SECONDS` | `600` | HTTP | 下载链接有效期（60–86400 秒） |
| `PDFPOST_MCP_ARTIFACT_SECRET` | 进程内随机生成 | HTTP | 产物 URL 的 HMAC 密钥；**多副本/重启后仍需访问旧链接时必须显式配置相同值** |
| `PDFPOST_MCP_OUTPUT_DIR` | `./pdfpost-mcp-output` | stdio | 默认 PDF 落盘目录 |
| `PDFPOST_MCP_ALLOW_LOCAL_SAVE` | `0` | HTTP | 设为 `1` 才允许 HTTP 调用方的 `savePath` 在服务器本机写文件 |
| `PDFPOST_MCP_CORS_ORIGINS` | 空 | HTTP | 允许的浏览器 Origin，逗号分隔；空=拒绝带 `Origin` 的浏览器请求；`*` 允许全部 |
| `PDFPOST_MCP_MAX_BODY_BYTES` | `37748736`（36 MiB） | HTTP | MCP 请求体上限（1024–64 MiB）；批量渲染载荷上限 32 MiB |
| `NEXT_TELEMETRY_DISABLED` | — | HTTP | 建议生产设为 `1` |

> `PDFPOST_API_KEY` 不参与 HTTP 服务端配置；HTTP 端点只使用每个客户端请求的 API Key。不要把 Key 写进 Docker 镜像或提交到 Git。

### 6.2 stdio CLI

```text
pdfpost-mcp [options]
  --api-key <ppk_...>       API Key（或 PDFPOST_API_KEY）
  --api-base-url <url>      上游 API 基址（或 PDFPOST_API_BASE_URL）
  --output-dir <dir>        PDF 输出目录（或 PDFPOST_MCP_OUTPUT_DIR）
  -h, --help                帮助
  -v, --version             版本
```

### 6.3 HTTP 行为

- `POST /api/mcp`（以及 rewrite 别名 `POST /mcp`）：MCP Streamable HTTP，`enableJsonResponse: true`，无 `Mcp-Session-Id`；路由 `maxDuration = 600` 与上游超时上限对齐（Vercel 等 Serverless 平台可能强制更低上限，因此生产推荐 standalone/Docker 自托管）。
- `GET` / `DELETE /api/mcp`：`405`（不提供 SSE 流；无状态会话不可终止）。
- `OPTIONS /api/mcp`：按 CORS 配置返回 `204`。
- `GET /api/artifacts/{id}?token=...`：签名 PDF 下载；`HEAD` 同理。
- `GET /api/healthz`：健康检查（不访问上游、不泄漏配置）。
- `GET /`：服务描述 JSON。
- 本服务生成的 JSON/artifact 响应均带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`（Next 自带的 404 页面除外）。

---

## 7. 安全设计

| 面向 | 措施 |
| :--- | :--- |
| API Key | 逐请求 `Authorization` / stdio 环境变量；不持久化、不写日志、不进错误文本；上游请求禁用重定向；Key 格式前置校验 |
| 租户隔离 | 完全依赖上游 API Key 的 `workspace_id` 与 Scope 门控；MCP 不跨 Key 复用缓存或会话 |
| 远程写文件 | `savePath` 默认禁用；需 `PDFPOST_MCP_ALLOW_LOCAL_SAVE=1` 显式开启；HTTP 模式强制落在 `PDFPOST_MCP_OUTPUT_DIR` 内（含符号链接祖先与目标检查）；stdio 本地用户可按需绝对路径 |
| 产物链接 | 32 hex 随机 id + HMAC-SHA256(secret, `id:expires`) + TTL；恒定时间比较；文件名净化；`attachment` + `nosniff` + CSP sandbox；文件 `0600`；过期惰性清理 |
| 浏览器/CSRF | 无 Cookie、无浏览器会话；CORS 默认拒绝任何 `Origin`；开启时回显白名单并 `Vary: Origin` |
| 请求面 | 只支持 POST JSON-RPC；请求体上限可配；上游超时覆盖连接与响应体读取；`redirect: 'error'`；不提供任意 URL 代理；客户端断开即中止上游请求（`request.signal`） |
| 边界 | 无发布/启用/禁用/删除工具；不暴露控制台 Cookie 接口；不调用内部 API |
| 日志 | stderr/Next 日志只记录工具名与错误消息；不记录 Key、Authorization、载荷正文；`requestId` 可供审计关联 |
| 数据最小化 | 工具只转交调用方提供的 `data`/`layout`；不在服务端持久化模板内容；Artifact 只保存最终 PDF 短期副本 |

若在公网暴露，建议：TLS 终止、限制管理入口、设置 `PDFPOST_MCP_PUBLIC_URL`、配置 `PDFPOST_MCP_CORS_ORIGINS`（如确需浏览器）、使用独立低权限系统用户运行、为 artifact 目录设置配额/清理策略、监控 4xx/5xx 与上游 429。

---

## 8. 项目结构

```text
pdfpost-mcp/
├── src/
│   ├── app/
│   │   ├── api/mcp/route.ts             # Streamable HTTP MCP 入口（无状态）
│   │   ├── api/artifacts/[id]/route.ts  # 签名 PDF 下载
│   │   ├── api/healthz/route.ts
│   │   └── route.ts                     # 服务描述
│   ├── lib/
│   │   ├── api-key.ts                   # ppk_ 格式校验 / 头部提取
│   │   ├── config.ts                    # 环境变量、URL 规范化、进程级缓存
│   │   ├── version.ts
│   │   └── mcp/
│   │       ├── api-client.ts            # 上游 HTTP 客户端、超时/中止、错误与 header 解析
│   │       ├── artifact-store.ts        # 签名 artifact 存储
│   │       ├── context.ts               # 每会话 ToolContext
│   │       ├── http-utils.ts            # CORS / public URL / 响应头
│   │       ├── instructions.ts          # MCP server instructions
│   │       ├── result.ts                # JSON/错误/提示格式化
│   │       ├── server.ts                # createPdfpostMcpServer
│   │       └── tools/                   # 26 个 tool（workspace/pdf/email/render/deliver/jobs）
│   └── stdio.ts                         # stdio 入口（tsup → dist/stdio.js）
├── tests/                               # Vitest 单元/协议测试
├── scripts/e2e-http.mjs                 # 真实 Next 服务 + 模拟上游 + SDK Client 的 E2E
├── docs/clients.md                      # 各 harness 客户端接入配置
├── Dockerfile / docker-build.sh / .dockerignore
├── .env.example
├── agents.md
└── README.md
```

---

## 9. 开发与验证

```bash
npm run typecheck     # tsc --noEmit
npm test              # Vitest（76 项）：配置、API Key、API Client、Artifact、CORS、26 工具路由、渲染交付与取消/路径约束
npm run build         # build:stdio + next build（standalone）
npm run test:e2e      # 重新构建并运行 scripts/e2e-http.mjs
```

`scripts/e2e-http.mjs` 会启动：

1. 本地模拟 PDFPost 上游（实现 workspace/overview/templates/validate/render/batch/deliver 等必要端点，并校验收到的 `Authorization`、`X-PDFPost-Source: mcp`、`User-Agent`）；
2. 真实 Next standalone 服务（临时端口、临时 artifact 目录、显式 CORS/Public URL）；
3. 官方 MCP SDK 客户端通过 Streamable HTTP 与 stdio 连接，验证：26 个 tool、成功调用、错误透传、签名下载链接、篡改拒绝（过期由单元测试覆盖）、embedded resource、客户端断连取消上游请求、CORS 允许来源与回退 Key、stdio 落盘与缺失 Key 退出。

测试设计说明：

- 单元测试不访问真实网络；`fetch` 通过注入 mock；MCP 协议使用 SDK `InMemoryTransport`。
- 上游字段名/约束依据 [architecture/apis/open_api.md](../architecture/apis/open_api.md) 与 `pdfpost-api` 实际 `serde(rename_all = "camelCase")` 请求结构核对（如有出入以 `pdfpost-api` 实现为准，并同步更新本仓库）。

---

## 10. 部署

```bash
# 本地构建并运行
npm run build
PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
PDFPOST_MCP_PUBLIC_URL=https://mcp.example.com \
PDFPOST_MCP_ARTIFACT_SECRET="$(openssl rand -hex 32)" \
npm start

# 或 standalone server.js
PORT=3001 HOSTNAME=0.0.0.0 \
PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
PDFPOST_MCP_PUBLIC_URL=https://mcp.example.com \
PDFPOST_MCP_ARTIFACT_SECRET="$(openssl rand -hex 32)" \
node .next/standalone/server.js
```

Docker：

```bash
./docker-build.sh pdfpost-mcp v0.1
docker run --rm -p 3001:3001 \
  -e PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
  -e PDFPOST_MCP_PUBLIC_URL=https://mcp.example.com \
  -e PDFPOST_MCP_ARTIFACT_SECRET="$(openssl rand -hex 32)" \
  -e PDFPOST_MCP_ARTIFACT_DIR=/tmp/pdfpost-mcp-artifacts \
  pdfpost-mcp:v0.1
```

- 运行用户为非 root `nextjs`；`/tmp/pdfpost-mcp-artifacts` 与 `/app/output` 可在镜像内写。
- 多副本：artifact 目录需共享卷（或改用单副本/调整 `PUBLIC_URL` 指向同实例）；`PDFPOST_MCP_ARTIFACT_SECRET` 必须所有副本一致；无状态 MCP 请求本身可任意路由。
- 反向代理：保留 `Host`、`X-Forwarded-Proto/Host`，或显式设置 `PDFPOST_MCP_PUBLIC_URL`；请求体上限至少 36 MiB（批量载荷可能 32 MiB）。
- 健康检查：`GET /api/healthz` 不访问上游；上游不可用时仍返回 200，实际调用会在 Tool Result 中呈现 `upstream_*` 错误。
- 网络出口：MCP 服务需能访问 `PDFPOST_API_BASE_URL`；上游返回的批量 ZIP `downloadUrl` 由客户端直接访问 R2，MCP 服务无需代理。

---

## 11. 已知限制与后续

- **无 OAuth / 无多租户会话**：API Key 由客户端逐请求提供；OAuth 或服务器端托管密钥可后续在网关/代理层增加。
- **HTTP 仅 JSON 响应、无 SSE**：`GET` 返回 405；不支持服务端推送/任务进度通知；通过 `get_job` 轮询。
- **artifact 本地存储**：非共享卷多副本或 serverless 环境下，下载 URL 可能落到无文件的实例；生产建议共享卷或粘性路由。
- **`PDFPOST_MCP_ARTIFACT_SECRET` 未配置时**为进程内随机值：重启后旧链接失效（TTL 内也一样），多副本必须显式配置。
- **`savePath` 的远程语义**：HTTP 服务端文件对远程客户端不可见；默认禁用，推荐使用 `downloadUrl`。stdio 模式才是本地落盘路径。
- **批量任务下载**：批量 ZIP 由 PDFPost R2 提供（15 分钟预签名、24 小时成品），MCP 不转存。
- **包发布**：当前 `private: true`，stdio bin 通过 `dist/stdio.js` 或 `npm link` 使用；正式发布 `@pdfpost/mcp` 前需确认包名、license、依赖拆分（Next 依赖对纯 stdio 用户偏重）与 npm 发布流程。
- **工具输出无 `outputSchema`**：为保持与上游 DTO 演进兼容，仅返回 `structuredContent`；如后续需要严格输出契约，可按工具补充并锁定版本。
- **上游契约漂移**：本仓库的请求字段与 `pdfpost-api` 当前实现对齐；上游新增字段/端点时需同步更新工具与测试。
- **安全边界随上游**：草稿发布/启停/删除完全由控制台人工完成；MCP 不提供绕过路径。

---

## 12. 参考

- [API 密钥与数据面鉴权限流规范](../architecture/apis/api_key.md)
- [开放 API 总览（26 端点、7 类 Scope、草稿边界）](../architecture/apis/open_api.md)
- [PDF 模板 API 契约](../architecture/apis/pdf_template.md)
- [邮件模板与投递 API 契约](../architecture/apis/email_template.md)
- [生态集成架构（MCP/n8n）](../architecture/07-api-contracts-and-frontend-integration.md)
- [部署与可观测性](../architecture/08-deployment-observability-and-evolution.md)
- [各 harness 客户端接入指南](./docs/clients.md)
- [项目开发指南](./agents.md)

---

*当前为内部/预发布实现，未声明开源许可证；对外发布前请补充 LICENSE 并复核安全配置。*
