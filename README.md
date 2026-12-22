# PDFPost MCP Server（`@pdfpost/mcp`）

> **我们托管的远程 MCP 服务**：把 PDFPost Open API（`/api/v1/*`）封装成标准 **Model Context Protocol** 服务，供 DeepSeek Harness、Claude Code、Codex CLI、Cursor、VS Code、Cline、Windsurf/Devin 等 harness 客户端远程连接。
>
> 当前版本：`0.1.0`。技术栈：**Next.js 16.4.6（App Router，Node runtime）+ 官方 `@modelcontextprotocol/sdk` 1.32.3**。
>
> **产品边界（已确认）**：只提供我们托管的 Streamable HTTP 服务；鉴权只使用 PDFPost API Key（`Authorization: Bearer ppk_...`）；**不提供 OAuth，不提供 stdio / 本地 npm 客户端包**。
>
> 上游契约：[architecture/apis/api_key.md](../architecture/apis/api_key.md)、[architecture/apis/open_api.md](../architecture/apis/open_api.md)（同时对齐 [pdf_template.md](../architecture/apis/pdf_template.md)、[email_template.md](../architecture/apis/email_template.md)、[pdf_template_engine.md](../architecture/designs/pdf_template_engine.md) 与 `pdfpost-api` 实际请求/响应结构）。

---

## 1. 定位与边界

- **28 个 MCP Tool ↔ 28 个 Open API 端点**：工作空间自省、概览、PDF/邮件模板读取与草稿创作、持久化 R2 模板素材上传、版本、SVG 预览、日志、校验、同步/批量渲染、单封/批量投递、异步任务查询，一一对应。
- **运行在我们服务器上**：由我们统一部署、扩缩容和监控；用户 harness 通过 `https://mcp.pdfpost.app/api/mcp`（示例域名）远程连接，无需安装本地包。
- **极薄、无内部耦合**：只通过公网 `PDFPOST_API_BASE_URL` + API Key（`ppk_*`）访问业务 API；不连接数据库、不读取内部存储、不依赖 `pdfpost-api` 私有代码。
- **API Key 鉴权（唯一鉴权方式）**：每个 MCP 请求必须携带 `Authorization: Bearer ppk_...`（回退 `X-PDFPost-API-Key`）；MCP 服务只做格式校验与内存转发，不持久化、不记录。**没有 OAuth 授权码流程、没有 Cookie 会话、没有登录页**。
- **来源正确归因**：每个上游请求自动附带 `X-PDFPost-Source: mcp` 与 `User-Agent: PDFPost-MCP/<version>`，PDFPost 审计/统计会将其归为 `agent` 来源（符合 `api_key.md` §4.2）。
- **严格草稿写边界**：与 Open API 完全一致——只允许创建模板草稿、创建/更新草稿版本；**不存在**发布、启用、停用、删除、复制、路由元数据修改等控制台能力。渲染与投递要求目标模板已启用且存在已发布版本。
- **无状态 Streamable HTTP**：`POST /api/mcp`（别名 `/mcp`），JSON 响应，无会话、无 SSE（`GET`/`DELETE` 返回 `405`）；可水平扩展。
- **PDF 产物**：`render_pdf` 支持 `output` 参数：默认 `stream` 向 PDFPost 请求 `application/pdf` 并直接把 PDF 作为 MCP embedded resource 返回（不落盘、不产生 URL）；`output: "artifact"` 向 PDFPost 请求上游 R2 artifact，把上游 200 JSON（`downloadUrl`、`downloadFilename`、`artifactBytes`、`artifactExpiresAt` 等）原样作为 `structuredContent` 返回，并附带 MCP `resource_link`。**MCP 服务端不保存 PDF、不生成也不托管下载 URL，没有 `/api/artifacts` 路由。** 批量渲染/投递的 ZIP 同样由 PDFPost R2 提供短时下载链接。
- **不做什么**：不提供 OAuth、不提供 stdio/桌面本地模式、不代管控制台发布流程、不在服务端保存 API Key、不在服务端持久化/中转渲染产物。
- **上游 `output` 契约**：`POST /api/v1/render` 支持 `output: "stream" | "artifact"`（仅 `render`；默认 `stream`；artifact 成品 24h、预签名 URL 15 分钟；R2 未配置/写入失败返回 `503 asset_storage_not_configured` / `503 artifact_write_failed`）。MCP 只透传该契约与上游 `downloadUrl`，不自建 artifact 层；契约见 [open_api.md §9.1](../architecture/apis/open_api.md)。

> 当前实现按“**只保留托管服务**”收敛：仓库是服务端部署仓库，不再构建或发布用户本地 `pdfpost-mcp`/`npx` CLI；如需调整产品形态，请先更新本节与架构文档。

---

## 2. 快速开始（服务端）

要求：**Node.js ≥ 20.9**（已在 Node 26 验证；Docker 使用 Node 22）。

```bash
cd pdfpost-mcp
npm install

# 开发模式，默认 http://127.0.0.1:3001
npm run dev

# 生产模式
npm run build && npm start
```

检查服务：

```bash
curl -s http://127.0.0.1:3001/api/healthz
# {"status":"ok","service":"pdfpost-mcp","version":"0.1.0","transport":"streamable-http","endpoint":"/api/mcp"}
```

上游地址与运行参数由服务端环境变量配置（见 §6）；**API Key 不配在服务端**，而是每个客户端连接时携带：

```http
POST /api/mcp HTTP/1.1
Authorization: Bearer ppk_<43 base64url chars>
Content-Type: application/json
Accept: application/json, text/event-stream
```

- 用户需在 PDFPost 控制台创建 API Key（Settings → API Keys），按需勾选 Scope；`workspace:read` 为每个 Key 自动补齐的基线。
- 兼容回退头 `X-PDFPost-API-Key: ppk_...`，供无法自定义 `Authorization` 的客户端使用；优先使用标准 `Authorization`。
- 上游 API 地址由服务端 `PDFPOST_API_BASE_URL` 配置，默认 `https://api.pdfpost.app/api/v1`；本地联调可设为 `http://127.0.0.1:8080/api/v1`。

**各 harness 客户端如何连接**见 **[docs/clients.md](./docs/clients.md)**。DSH 最小配置示例：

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
```

连接后工具通常显示为 `mcp__pdfpost__<tool>`。**不要把真实 API Key 提交到仓库或聊天中。**

> 生产上线建议使用 `https://mcp.pdfpost.app` 或贵司确定的自有域名；服务端无需配置产物目录或公网 URL。

---

## 3. 工具清单（28 个）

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
| 11 | `create_pdf_template_asset_upload_token` | `POST /templates/assets/upload-token` | `templates:write` | 持久化模板素材 R2 上传第 1 步：签发 120s PUT URL（静态 `image/webp` / `image/svg+xml`，均 ≤5 MiB；30 次/分/空间） |
| 12 | `confirm_pdf_template_asset_upload` | `POST /templates/assets/confirm` | `templates:write` | 持久化模板素材 R2 上传第 2 步：校验、去重并晋升为 `asset:<sha256>`（删除仅控制台） |
| 13 | `get_pdf_template_logs` | `GET /templates/{id}/logs` | `logs:read` | 最近 ≤100 条审计日志 |
| 14 | `list_email_templates` | `GET /email-templates` | `templates:read` + Pro+ | 默认 `status=enabled`；Free 返回 `plan_email_not_supported` |
| 15 | `get_email_template` | `GET /email-templates/{id}` | `templates:read` + Pro+ | 路由摘要、合并 `inputSchema`、附件、指标 |
| 16 | `create_email_template` | `POST /email-templates` | `templates:write` + Pro+ | 新建未上线邮件模板 + 初始草稿 |
| 17 | `list_email_template_versions` | `GET /email-templates/{id}/versions` | `templates:read` + Pro+ | 最近 ≤25 个版本 |
| 18 | `get_email_template_version` | `GET /email-templates/{id}/versions/{version_id}` | `templates:read` + Pro+ | 版本完整内容（subject/body/variables/attachments…） |
| 19 | `create_email_template_version` | `POST /email-templates/{id}/versions` | `templates:write` + Pro+ | 直写或克隆；单草稿约束 |
| 20 | `update_email_template_draft` | `PUT /email-templates/{id}/versions/{version_id}` | `templates:write` + Pro+ | 仅 draft 可写；全量替换语义见下 |
| 21 | `get_email_template_logs` | `GET /email-templates/{id}/logs` | `logs:read` + Pro+ | 最近 ≤100 条，收件人强制脱敏 |
| 22 | `validate_render` | `POST /validate` | `render` 或 `templates:read` | 零扣费干跑校验（单对象或数组），不写审计 |
| 23 | `create_render_batch_token` | `POST /render/batch-token` | `render` | 临时图片上传槽（静态 `image/webp` / `image/svg+xml`，均 ≤5 MiB，≤200 张） |
| 24 | `render_pdf` | `POST /render` | `render` | 同步单条 PDF，消耗 1 配额；默认 `output=stream` 返回 embedded PDF；`output=artifact` 透传上游 R2 `downloadUrl` + `resource_link` |
| 25 | `render_pdf_batch` | `POST /render/batch` | `render` | 异步 JSON 数组批量渲染，202 + `jobId`，产物为 ZIP |
| 26 | `deliver_email` | `POST /deliver` | `email` + Pro+ | 单封高优异步投递，202 + `jobId` |
| 27 | `deliver_email_batch` | `POST /deliver/batch` | `email` + Pro+ | 批量异步投递，202 + `jobId` |
| 28 | `get_job` | `GET /jobs/{job_id}` | 按任务类型：`render` / `email` | 查询批量渲染/投递任务、进度、错误、账单与下载链接 |

**全量替换语义提醒**：

- `update_pdf_template_draft`：`layout`、`variables` 必填；`computed` 为**替换语义**——省略或传 `null` 会清空 computed 公式，必须回传现有值才能保留；`schemaVersion` 省略时按 `2` 处理（若现有版本不是 2，请显式回传）；`sampleData`、`changelog` 省略时**保留**原值。
- `update_email_template_draft`：`subject`、`bodyFormat`、`bodyContent`、`variables` 必填；`attachments` 省略→`[]`，`sampleData` 省略→`{}`，`changelog` 省略→空串。**修改前先 `get_email_template_version` 并回传现有字段**，否则会清空附件/示例数据/变更说明。
- `create_pdf_template_version` 在直写（传 `layout`）模式下仍会校验并记录 `sourceVersionId`（省略时取 active 版本）作为血缘，因此它必须存在且不能是 draft。
- `create_email_template_version` 的直写模式要求至少传入 `subject`/`bodyFormat`/`bodyContent`/`variables`/`attachments` 之一；仅传 `sampleData` 会被后端视为克隆模式。

**推荐 Agent 工作流**：

1. `get_workspace` 确认方案、配额与 Key 的 Scope。
2. PDF：`list_pdf_templates` → `get_pdf_template`（读取 `inputSchema`）→ `validate_render` → `render_pdf` / `render_pdf_batch` →（批量）`get_job` 轮询。
3. 邮件：`list_email_templates` → `get_email_template` → `deliver_email` / `deliver_email_batch` → `get_job` 轮询。
4. 草稿创作：`get_*_template_version` →（如需持久化图片）`create_pdf_template_asset_upload_token` → PUT 图片至 `uploadUrl` → `confirm_pdf_template_asset_upload` → `update_*_draft` 或 `create_*_version` → `preview_pdf_template_version`；发布/启用/素材删除仍需人工在控制台完成。

---

## 4. PDF 产物交付

### 4.1 同步单条：`render_pdf`

上游 `POST /api/v1/render` 支持 `output: "stream" | "artifact"`（默认 `stream`）。`render_pdf` 把调用方的 `output` 原样放进上游请求体，并按响应形态透传：

- **`output: "stream"`（默认）**：上游返回 `application/pdf` 二进制，MCP 原样作为 MCP embedded resource 返回（`type: "resource"`、`mimeType: "application/pdf"`、`blob` 为 base64），同时返回文本摘要与 `structuredContent` 元数据（`filename`、`templateId`、`templateVersionId`、`pageCount`、`renderMs`、`pdfBytes`、`billedPdf`、`idempotentReplay`、`requestId`、`rateLimit`、`delivery: "embedded_resource"`、`embeddedPdf: true`）；**不产生 `downloadUrl`/`resource_link`，不落盘、不依赖任何服务端产物配置**。
  - 适合能处理 MCP embedded resources 的客户端；DSH 等客户端对 embedded resource 只显示诊断文本，若需要 URL 请用 `artifact` 模式或批量任务。
- **`output: "artifact"`**：上游把 PDF 写入 R2 并返回 `200 application/json`，MCP 将上游 JSON **原样**作为 `structuredContent` 返回（不添加本地字段或 URL）：
  - 字段：`requestId`、`templateId`、`templateVersionId`、`downloadFilename`、`artifactBytes`、`pageCount`、`renderMs`、`billedPdf`、`idempotentReplay`、`downloadUrl`、`downloadUrlExpiresInSecs`、`artifactExpiresAt`、`artifactExpired`；
  - 同时附带 MCP `resource_link`（`uri: downloadUrl`、`name: downloadFilename`、`mimeType: application/pdf`、`size: artifactBytes`）；不附加 embedded PDF；
  - `downloadUrl` 由 PDFPost 上游签发（R2 预签名 GET，默认 15 分钟有效；成品对象 24 小时过期），**不是 MCP 托管 URL**；MCP 只校验其为非空 http(s) 字符串，缺失或格式非法时返回 `isError: true`（`error: "invalid_artifact_response"`）；
  - MCP 服务端不写盘、不缓存 PDF、不代理下载；`GET /api/artifacts/...` 不存在（返回 404）。

> **下载 URL 是短期能力凭证**（bearer-like），由上游 R2 签发，无需 API Key 即可下载，请勿写入公开日志或转发给无关人员。服务端不保存 API Key。

`render_pdf` 可选参数：

- `output`：`"stream" | "artifact"`，默认 `"stream"`；原样进入上游请求体。
- `idempotencyKey`：24 小时内相同 Key + 相同载荷重放原结果；重试计费调用时务必复用同一 Key。

托管服务**不提供本地文件落盘**（没有 `savePath`、没有服务端产物目录配置、没有内嵌 PDF 附加参数、没有 stdio 模式）。`stream` 模式由客户端从 embedded resource 取二进制；`artifact` 模式由 harness/Agent 直接用 HTTP 拉取上游 `downloadUrl` 后保存到自己的工作区。

### 4.2 批量任务

`render_pdf_batch` / `deliver_email*` 固定返回 `202 + jobId`。`get_job` 会返回状态（`queued | processing | assembling | succeeded | partial_failed | failed`）、进度、前 100 条错误、账单、投递摘要与 ZIP 下载链接。请使用退避轮询，避免紧密循环。`deliver_email` 的 `messageId`/`channelId`/`routingMatchedBy` 在单封任务终态成功后返回。

批量 ZIP 与同步 `artifact` 模式均由 PDFPost R2 提供短时 `downloadUrl`（15 分钟，成品 24 小时过期）；MCP 服务不转存、不代理大文件。

---

## 5. 鉴权、Scope 与错误模型

### 5.1 鉴权流（API Key only）

- **唯一鉴权方式**：MCP 请求头 `Authorization: Bearer ppk_<43 base64url>`（总长 47）或回退 `X-PDFPost-API-Key`。
- MCP 服务端先做格式校验（失败直接 `401 unauthorized` + `WWW-Authenticate: Bearer realm="pdfpost-mcp"`），随后仅把该 Key 作为上游 Bearer 令牌在内存中转发。无效/吊销/过期 Key 由上游返回 401，并作为 MCP Tool 错误透传给 Agent。
- **不落盘、不记录**：服务端日志不打印 Key；错误消息与 hint 不包含 Key；无 Cookie、无 OAuth、无登录态。
- **上游重定向拒绝**：请求设置 `redirect: 'error'`，避免 Bearer Key 被重定向到其他 Host。
- **信任边界**：托管模式下用户的 API Key 会经过我们的 MCP 服务（TLS 传输、内存转发、不持久化）。这是本产品形态的已知边界，需在隐私/安全条款中向用户说明；如未来要求 Key 绝不经过第三方服务，需要重新评估产品形态（当前已按“只保留托管服务”收敛）。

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

- 覆盖：401/403/404/409/422/429 及领域错误码；`hint` 针对 `insufficient_scope`、`plan_email_not_supported`、`rate_limit_exceeded`、`preview_rate_limit_exceeded`、`draft_already_exists`、`template_version_not_draft`、`template_disabled`、`template_schema_invalid`、`schema_validation_failed`、`batch_limit_exceeded`、`quota_exceeded`、`attachment_pdf_not_published`、`recipient_limit_exceeded`、`variable_schema_conflict`、`temp_*` 等给出可执行建议；未知错误码回退通用 HTTP 提示。
- 传输故障映射为 `upstream_timeout` / `upstream_network` / `upstream_aborted` / `upstream_invalid_response`，并标记 `retryable`。HTTP 客户端断开连接会通过 `request.signal` 取消在途上游请求；MCP `notifications/cancelled` 通过每次调用的 `extra.signal` 取消（无状态 HTTP 下取消通知无法跨请求关联到同一调用，因此以连接断开/客户端工具超时为准）。
- 成功 JSON 响应同时返回可读文本（前缀 `requestId` / `rateLimit`）与 `structuredContent`；`render_pdf` 的 stream/artifact 两种交付形态见 §4。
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
| 422 | `template_schema_invalid` | 模板静态校验失败（Scene JSON v2、受控 Shopify Liquid 语法、计算公式、`maxLength <= 1024`、禁动态 `object`）；不扣配额 |
| 422 | `schema_validation_failed` | 按字段路径修正 `data`；不扣配额 |
| 429 | `rate_limit_exceeded` / `preview_rate_limit_exceeded` | 按 `retryAfterSecs` / `Retry-After` 退避；工作空间 RPM：Free 20 / Pro 45 / Business 90；预览 30/小时 |
| 500 | `internal_error` / 上游 5xx | 检查 MCP 服务与上游连通性；避免盲重试非幂等调用 |
| 503 | `asset_storage_not_configured` / `artifact_write_failed` | `artifact` 模式所需 R2 未配置或写入失败；不扣费/释放预占，改用 `output: "stream"` 或重试 |

完整错误码以上游 [open_api.md](../architecture/apis/open_api.md) §8、[pdf_template.md](../architecture/apis/pdf_template.md) §9、[email_template.md](../architecture/apis/email_template.md) §6 为准。

---

## 6. 配置项

### 6.1 环境变量（仅服务端）

| 变量 | 默认值 | 说明 |
| :--- | :--- | :--- |
| `PDFPOST_API_BASE_URL` | `https://api.pdfpost.app/api/v1` | 上游 API 基址；裸 origin 自动补 `/api/v1`；必须是 http(s)、无凭据/查询串 |
| `PDFPOST_MCP_UPSTREAM_TIMEOUT_MS` | `60000` | 单次上游请求超时（5000–600000 ms）；覆盖连接与响应体读取；大渲染请同步调大客户端工具超时 |
| `PDFPOST_MCP_CORS_ORIGINS` | 空 | 允许的浏览器 Origin，逗号分隔；空=拒绝带 `Origin` 的浏览器请求；`*` 允许全部 |
| `PDFPOST_MCP_MAX_BODY_BYTES` | `37748736`（36 MiB） | MCP 请求体上限（1024–64 MiB）；批量渲染载荷上限 32 MiB |
| `NEXT_TELEMETRY_DISABLED` | — | 建议生产设为 `1` |

> **API Key 不参与服务端环境变量配置**：只从每个 MCP 请求的 `Authorization` / `X-PDFPost-API-Key` 读取，不写入 Docker 镜像或 Git。

> `render_pdf` 的两种输出模式均无需额外环境变量：`stream` 直接透传 PDF 字节，`artifact` 透传上游 R2 链接。MCP 服务端没有产物目录、TTL 或公网 URL 配置，也没有 `/api/artifacts` 路由。

### 6.2 HTTP 行为

- `POST /api/mcp`（以及 rewrite 别名 `POST /mcp`）：MCP Streamable HTTP，`enableJsonResponse: true`，无 `Mcp-Session-Id`；路由 `maxDuration = 600` 与上游超时上限对齐（Vercel 等 Serverless 平台可能强制更低上限，因此生产推荐 standalone/Docker 自托管）。
- `GET` / `DELETE /api/mcp`：`405`（不提供 SSE 流；无状态会话不可终止）。
- `OPTIONS /api/mcp`：按 CORS 配置返回 `204`。
- `/api/artifacts/*`：不存在（返回 404）；同步渲染的 `downloadUrl` 由上游 R2 直接提供，不经过 MCP 服务。
- `GET /api/healthz`：健康检查（不访问上游、不泄漏配置）。
- `GET /`：服务描述 JSON。
- 本服务生成的 JSON 响应均带 `Cache-Control: no-store` 与 `X-Content-Type-Options: nosniff`（Next 自带的 404 页面除外）。

---

## 7. 安全设计

| 面向 | 措施 |
| :--- | :--- |
| API Key | 逐请求 `Authorization` / `X-PDFPost-API-Key`；不持久化、不写日志、不进错误文本；上游请求禁用重定向；Key 格式前置校验；无 OAuth/Cookie 会话 |
| 租户隔离 | 完全依赖上游 API Key 的 `workspace_id` 与 Scope 门控；MCP 不跨 Key 复用缓存或会话 |
| 产物链接 | 同步渲染的 `downloadUrl` 由上游 PDFPost 签发 R2 预签名 URL（15 分钟）；MCP 只校验其为非空 http(s) 地址后原样透传，不代理、不落盘、不重写；`artifact` 模式不返回 embedded PDF |
| 浏览器/CSRF | 无 Cookie、无浏览器会话；CORS 默认拒绝任何 `Origin`；开启时回显白名单并 `Vary: Origin` |
| 请求面 | 只支持 POST JSON-RPC；请求体上限可配；上游超时覆盖连接与响应体读取；`redirect: 'error'`；不提供任意 URL 代理；客户端断开即中止上游请求（`request.signal`） |
| 边界 | 无发布/启用/禁用/删除工具；不暴露控制台 Cookie 接口；不调用内部 API；无本地文件写入 |
| 日志 | stderr/Next 日志只记录工具名与错误消息；不记录 Key、Authorization、载荷正文；`requestId` 可供审计关联 |
| 数据最小化 | 工具只转交调用方提供的 `data`/`layout`；不在服务端持久化模板内容；不保存渲染产物（`stream` 仅在内存中转发字节，`artifact` 仅返回上游 URL） |

若在公网暴露，建议：TLS 终止、限制管理入口、配置 `PDFPOST_MCP_CORS_ORIGINS`（如确需浏览器）、使用独立低权限系统用户运行、设置请求体上限与速率限制、监控 4xx/5xx 与上游 429。

---

## 8. 项目结构

```text
pdfpost-mcp/
├── src/
│   ├── app/
│   │   ├── api/mcp/route.ts             # Streamable HTTP MCP 入口（无状态）
│   │   ├── api/healthz/route.ts
│   │   └── route.ts                     # 服务描述
│   ├── lib/
│   │   ├── api-key.ts                   # ppk_ 格式校验 / 头部提取
│   │   ├── config.ts                    # 环境变量、URL 规范化、进程级缓存
│   │   ├── version.ts
│   │   └── mcp/
│   │       ├── api-client.ts            # 上游 HTTP 客户端、超时/中止、错误与 header 解析
│   │       ├── context.ts               # 每请求 ToolContext + 上游客户端
│   │       ├── http-utils.ts            # CORS / 响应头 / JSON 错误
│   │       ├── instructions.ts          # MCP server instructions
│   │       ├── result.ts                # JSON/错误/提示格式化
│   │       ├── server.ts                # createPdfpostMcpServer
│   │       └── tools/                   # 28 个 tool（workspace/pdf/email/render/deliver/jobs）
├── tests/                               # Vitest 单元/协议测试
├── scripts/e2e-http.mjs                 # 真实 Next 服务 + 模拟上游 + SDK Client 的 E2E
├── docs/clients.md                      # 各 harness 客户端接入配置（仅远程 HTTP）
├── Dockerfile / docker-build.sh / .dockerignore
├── .env.example
├── agents.md
└── README.md
```

---

## 9. 开发与验证

```bash
npm run typecheck     # tsc --noEmit
npm test              # Vitest（71 项）：配置、API Key、API Client、CORS、26 工具路由、渲染交付（stream/artifact）与取消
npm run build         # next build（standalone）
npm run test:e2e      # 重新构建并运行 scripts/e2e-http.mjs
```

`scripts/e2e-http.mjs` 会启动：

1. 本地模拟 PDFPost 上游（实现 workspace/overview/templates/validate/render/batch/deliver 等必要端点，并校验收到的 `Authorization`、`X-PDFPost-Source: mcp`、`User-Agent`；`/render` 按请求体 `output` 返回 PDF 字节或 mock R2 JSON）；
2. 真实 Next standalone 服务（临时端口、临时 TMPDIR、显式 CORS；无产物目录/公网 URL 配置）；
3. 官方 MCP SDK 客户端通过 Streamable HTTP 连接，验证：28 个 Tool、成功调用、错误透传、`render_pdf` 默认 stream 返回 embedded PDF（上游请求体含 `output: "stream"`）、artifact 模式透传上游 R2 `downloadUrl` 与 `resource_link`（上游请求体含 `output: "artifact"`、无 MCP 托管 URL/本地 PDF 落盘）、`/api/artifacts/*` 返回 404、客户端断连取消上游请求、CORS 允许来源与回退 Key、服务健康。

测试设计说明：

- 单元测试不访问真实网络；`fetch` 通过注入 mock；MCP 协议使用 SDK `InMemoryTransport`。
- 上游字段名/约束依据 [architecture/apis/open_api.md](../architecture/apis/open_api.md) 与 `pdfpost-api` 实际 `serde(rename_all = "camelCase")` 请求结构核对（如有出入以 `pdfpost-api` 实现为准，并同步更新本仓库）。

---

## 10. 部署

```bash
# 本地构建并运行
npm run build
PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
npm start

# 或 standalone server.js
PORT=3001 HOSTNAME=0.0.0.0 \
PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
node .next/standalone/server.js
```

Docker：

```bash
./docker-build.sh pdfpost-mcp v0.1
docker run --rm -p 3001:3001 \
  -e PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
  pdfpost-mcp:v0.1
```

- 运行用户为非 root `nextjs`；镜像内无需可写产物目录。
- 多副本：服务完全无状态，不保存产物、不需要共享卷；所有 MCP 请求可任意路由。
- 反向代理：按常规传递 `Host`/`X-Forwarded-*`；请求体上限至少 36 MiB（批量载荷可能 32 MiB）。
- 健康检查：`GET /api/healthz` 不访问上游；上游不可用时仍返回 200，实际调用会在 Tool Result 中呈现 `upstream_*` 错误。
- 网络出口：MCP 服务需能访问 `PDFPOST_API_BASE_URL`；同步 artifact 与批量 ZIP 的 `downloadUrl` 由客户端直接访问上游 R2，MCP 服务无需代理或访问 R2。
- 对外域名：建议使用 `https://mcp.pdfpost.app`（或贵司确认的域名）并配置 TLS、限流/WAF 与日志脱敏。

---

## 11. 已知限制与后续

- **只支持 Streamable HTTP（仅 POST、JSON 响应）**：无 SSE、无 stdio、无本地 npm 客户端；仅支持本地 stdio 的旧客户端无法直接接入。`render_pdf` 默认 `stream` 返回 MCP embedded resource，不支持 embedded resource 的客户端需显式传 `output: "artifact"` 或使用批量任务。
- **无 OAuth**：唯一鉴权是 PDFPost API Key；没有浏览器授权、动态客户端注册或 token 刷新流程。
- **API Key 经过托管服务**：这是托管形态的信任边界；需在隐私/安全条款与官网上向用户说明 Key 仅在内存中转发、不持久化。
- **上游 artifact 模式**：`POST /api/v1/render` 的 `output: "artifact"` 返回上游 R2 artifact（成品 24h、预签名 URL 15 分钟；R2 未配置/写入失败返回 503）。MCP 只透传上游 `downloadUrl`，不保存 PDF、不托管下载 URL；若上游未配置 R2，可改用 `output: "stream"`。
- **批量任务下载**：批量 ZIP 由 PDFPost R2 提供（15 分钟预签名、24 小时成品），MCP 不转存。
- **工具输出无 `outputSchema`**：为保持与上游 DTO 演进兼容，仅返回 `structuredContent`；如后续需要严格输出契约，可按工具补充并锁定版本。
- **上游契约漂移**：本仓库的请求字段与 `pdfpost-api` 当前实现对齐；上游新增字段/端点时需同步更新工具与测试。
- **安全边界随上游**：草稿发布/启停/删除完全由控制台人工完成；MCP 不提供绕过路径。

---

## 12. 参考

- [API 密钥与数据面鉴权限流规范](../architecture/apis/api_key.md)
- [开放 API 总览（26 端点、7 类 Scope、草稿边界）](../architecture/apis/open_api.md)
- [PDF 模板引擎与受控 Liquid 设计规范](../architecture/designs/pdf_template_engine.md)
- [PDF 模板 API 契约](../architecture/apis/pdf_template.md)
- [邮件模板与投递 API 契约](../architecture/apis/email_template.md)
- [生态集成架构（MCP/n8n）](../architecture/07-api-contracts-and-frontend-integration.md)
- [部署与可观测性](../architecture/08-deployment-observability-and-evolution.md)
- [各 harness 客户端接入指南](./docs/clients.md)
- [项目开发指南](./agents.md)

---

*本仓库为 PDFPost 托管 MCP 服务的部署仓库，当前未声明开源许可证；对外提供托管服务前请补充隐私/安全条款（含 API Key 处理说明）并复核部署配置。*
