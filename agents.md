# pdfpost-mcp — PDFPost 托管 MCP Server 指南

> **项目定位**：PDFPost 对外 **托管 MCP（Model Context Protocol）服务端**，把 Open API（`/api/v1/*`）封装成 26 个标准 Tool，供 DeepSeek Harness、Claude Code、Codex CLI、Cursor、VS Code、Cline、Windsurf/Devin 等 harness 客户端远程连接。
> **产品边界（已确认）**：只提供我们托管的 Streamable HTTP 服务；鉴权只走 PDFPost API Key；**不提供 OAuth，不提供 stdio / 本地 npm 客户端包**。
> **技术栈**：Next.js 16.4.6（App Router / Node runtime，Turbopack）+ 官方 `@modelcontextprotocol/sdk` 1.32.3 + TypeScript 5.9 + Zod 3.25。
> **默认地址**：HTTP `http://127.0.0.1:3001`，MCP 端点 `POST /api/mcp`（别名 `/mcp`）；生产示例 `https://mcp.pdfpost.app/api/mcp`。

---

## 1. 架构边界

- **极薄外部适配层**：只通过 `PDFPOST_API_BASE_URL` + API Key（`ppk_*`）访问 `/api/v1/*`；不连接数据库、不读内部表、不调用控制台 Cookie 接口、不耦合 `pdfpost-api` 代码。
- **HTTP 无状态**：每个 POST 创建独立的 `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`；API Key 来自请求头 `Authorization: Bearer ppk_...`（或回退 `X-PDFPost-API-Key`），逐请求转发上游；不持久化、不记录、无 Cookie/OAuth。`request.signal`（客户端断开）与每次调用的 `extra.signal` 都会中止在途上游请求。
- **来源归因**：`PdfpostApiClient` 固定发送 `X-PDFPost-Source: mcp` 与 `User-Agent: PDFPost-MCP/<version>`；上游归类为 `agent`。
- **产物交付（两种 output 模式）**：`render_pdf` 默认 `output: "stream"`，直接把 PDF 作为 MCP embedded resource（`application/pdf`，base64）返回，不写盘、不生成 URL、不依赖 `PDFPOST_MCP_PUBLIC_URL`；`output: "artifact"` 为过渡模式，将 PDF 存入 `PDFPOST_MCP_ARTIFACT_DIR`，返回随机 token 校验、带 TTL 的 `/api/artifacts/{id}?token=...` 下载链接与 `resource_link`（可选 `includePdfBase64`）。**没有 `savePath`、没有 stdio 落盘、没有本地文件模式。** `artifact` 层是 Open API `stream | artifact` TODO 落地前的过渡兼容实现，见 [../architecture/apis/open_api.md §9](../architecture/apis/open_api.md)；上游支持 `output: "artifact"` 后改为透传 `downloadUrl` 并移除本层。
- **核心不依赖 Next.js**：`src/lib/mcp/**` 可在其他 Node 框架或独立进程中复用；`src/app/**` 仅做路由/HTTP 适配。不要在这层引入业务规则或内部 API。
- **信任边界**：托管模式下用户的 API Key 会经过本服务（TLS、仅内存转发、不记录）；任何改动不得把 Key 写入磁盘、日志、URL 或缓存；隐私/安全条款需说明这一点。

---

## 2. 目录结构

| 路径 | 职责 |
| :--- | :--- |
| `src/app/api/mcp/route.ts` | Streamable HTTP 入口：鉴权、CORS、无状态 transport、`POST`/`GET`/`DELETE`/`OPTIONS` |
| `src/app/api/artifacts/[id]/route.ts` | `artifact` 模式 PDF 下载（`GET`/`HEAD`），校验 id/token 哈希/TTL，设置安全响应头 |
| `src/app/api/healthz/route.ts`、`src/app/route.ts` | 健康检查与服务描述 JSON |
| `src/lib/api-key.ts` | `ppk_<43 base64url>`（47 字符）格式校验与 Header 提取 |
| `src/lib/config.ts` | 环境变量解析、URL 规范化、进程级缓存 |
| `src/lib/mcp/api-client.ts` | 上游 `fetch`：Authorization/来源头、超时/中止（含请求体读取）、JSON/PDF、错误与限流 header 解析；**不重试** |
| `src/lib/mcp/artifact-store.ts` | 过渡 artifact 存储/读取/过期清理：随机 token 哈希（SHA-256）校验、文件名净化、文件 `0600` |
| `src/lib/mcp/result.ts` | 成功/API 错误/传输错误/本地错误 → MCP `CallToolResult`，含 `isError`、`structuredContent`、`hint` |
| `src/lib/mcp/http-utils.ts` | CORS 默认拒绝、Public URL 推导、响应头与 JSON 错误 |
| `src/lib/mcp/server.ts`、`instructions.ts` | MCP Server 元数据与 instructions（≤32 KiB） |
| `src/lib/mcp/tools/{workspace,pdf,email,render,deliver,jobs}.ts` | 26 个 Tool 注册：Zod 严格输入 schema + 调用上游 |
| `src/lib/mcp/tools/render-output.ts` | `render_pdf` 交付：`stream` → embedded PDF resource；`artifact` → 下载 URL / resource_link / 可选 embedded resource |
| `tests/` | Vitest：config、api-key、api-client、artifact-store、http-utils、tools（InMemory MCP 协议） |
| `scripts/e2e-http.mjs` | 真实 Next standalone 服务 + 模拟上游 + SDK Client 的 HTTP 端到端测试 |
| `docs/clients.md` | 各 harness 客户端远程接入配置（DSH / Claude Code / Codex / Cursor / VS Code / Cline / Windsurf） |

---

## 3. 关键约束（改前必读）

1. **26 个 Tool 与 Open API 端点严格对应**：新增/删除端点时必须同时更新工具、README 工具表、`docs/clients.md`、测试中的 `EXPECTED_TOOLS` 与路由表，以及根 `agents.md`。当前工具名与 Scope 映射见 README §3。
2. **草稿写边界不可放松**：禁止新增发布/启用/禁用/删除/复制/路由元数据修改类 Tool；`create_*_template` 只创建未上线模板 + 初始草稿；`update_*_draft` 只允许 `draft`。渲染/校验/投递要求已启用且已发布版本。
3. **API Key 安全红线**：绝不写日志、回显、放入 URL、错误消息或 structuredContent；不要记录 `Authorization`；不要新增将 Key 存入磁盘/数据库/全局缓存的逻辑；上游请求 `redirect: 'error'`。**API Key 是唯一鉴权方式，不引入 OAuth/Cookie/Session。**
4. **不自动重试非幂等请求**：渲染/投递/建模板可能扣配额；重试由 Agent 复用 `Idempotency-Key` 完成。`api-client.ts` 单次 `fetch`；超时覆盖响应体读取，客户端断开/取消信号会中止上游请求。
5. **错误要可自纠**：预期错误返回 `isError: true` + 结构化 JSON（保留上游 `error`/`requiredScope`/`retryAfterSecs` 等并补 `httpStatus`、`hint`；`result.ts` 对常见领域码给可执行 hint，未知码回退通用提示），不要抛 JSON-RPC 异常导致会话不可用。
6. **HTTP 无状态/无 SSE**：`GET`/`DELETE` 返回 405；不要引入会话内存；如未来支持 SSE，需重新评估 DSH/Claude/Codex 兼容性与 artifact 生命周期。**不提供 stdio 入口。**
7. **CORS 默认拒绝**：只有配置 `PDFPOST_MCP_CORS_ORIGINS` 的浏览器 Origin 才放行；CLI/harness 不带 Origin，不受影响。不要默认 `*`。
8. **artifact 安全（过渡期）**：id 必须匹配 `^[a-f0-9]{32}$`；下载 token 为 256-bit 随机值（43 位 base64url），sidecar 只保存其 SHA-256 哈希，校验使用恒定时间比较；**不设全局签名 secret**；文件路径只能由 id 派生，禁止用户路径；下载响应必须 `attachment` + `nosniff` + CSP sandbox + `no-store`；文件权限 `0600`；多副本使用共享 artifact 目录即可（token 哈希随 sidecar 共享）。
9. **`render_pdf` 输出模式**：默认 `output: "stream"` 必须返回 embedded PDF（不写盘、不生成 URL、不需要 public URL）；`output: "artifact"`（过渡期）必须生成 artifact URL 与 `resource_link`，`includePdfBase64` 仅按需附加。不新增本地文件写入/`savePath`/stdio 落盘逻辑。仅 `artifact` 模式需要在调用计费渲染**之前**完成 `preflightRenderOutput`，避免先扣配额再失败。上游引入 `output: "artifact"` 后，改为透传上游 `downloadUrl`，不保留 MCP 自建 URL。
10. **全量替换语义**：`update_pdf_template_draft` 的 `computed` 省略/传 `null` 会清空 computed 公式，`schemaVersion` 省略按 `2`，`sampleData`/`changelog` 省略时保留；`update_email_template_draft` 的 `attachments`/`sampleData`/`changelog` 省略时分别清空为 `[]`/`{}`/`""`。工具描述、schema description 与 README 必须保持这一事实；不要误写为“省略保留”。新增/修改字段前先核对 `pdfpost-api/src/**/versions.rs`。
11. **上游字段以 `pdfpost-api` 实际 serde 为准**：字段均为 camelCase；`SaveDraftVersionRequest.layout/variables` 必填；`SaveEmailDraftRequest.subject/bodyFormat/bodyContent/variables` 必填；`filenameRule` 硬上限 240 字符（`render_pdf_batch` 与附件槽均已对齐）；`pdfVersionId`（附件槽）不是 `versionId`；直写 `layout` 时 `sourceVersionId` 仍会被校验并记录为血缘。修改工具前先核对 `pdfpost-api/src/**/data_plane.rs`、`versions.rs`、`pdf_render.rs` 与 `schema_merger.rs`。
12. **Node 版本**：要求 ≥20.9（Next 16 与 Web Standard APIs）；Docker 使用 Node 22。
13. **不发布本地客户端包**：当前仓库是服务端部署仓库（`private: true`）；不要再添加 `bin`/`tsup`/stdio 打包或 `npx` 使用说明。对外只暴露远程 `POST /api/mcp`。
14. **上游 TODO 对齐**：`pdfpost-api` 已定 `output: "stream" | "artifact"` 参数（仅 `render`；默认 `stream`；artifact 成品 24h、预签名 URL 15 分钟；`preview` 本轮不支持；失败码含 `503 artifact_write_failed`），设计/验收见 [../architecture/apis/open_api.md §9](../architecture/apis/open_api.md)，尚待实现。MCP 已同步支持 `output` 参数（默认 stream → embedded PDF；artifact → 过渡 artifact 层）；上游上线后切换到透传 `downloadUrl` 并移除本层，避免把 MCP 自建 URL 固化为对外契约。

---

## 4. 常用命令

```bash
# 在 pdfpost-mcp/ 目录下执行
npm install
npm run dev          # http://127.0.0.1:3001
npm run typecheck
npm test             # 74 个单元/协议测试
npm run build        # next build（standalone）
npm run test:e2e     # 重新构建并跑真实 HTTP 端到端
npm start            # next start -p 3001
```

环境变量见 README §6 与 `.env.example`。本地联调上游：

```bash
PDFPOST_API_BASE_URL=http://127.0.0.1:8080/api/v1 npm run dev
```

连通性检查：

```bash
curl -s http://127.0.0.1:3001/api/healthz
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/api/mcp \
  -H 'Authorization: Bearer <ppk_...>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

---

## 5. 测试与验收要点

- `tests/tools.test.ts`：26 个工具注册与 annotations、JSON 工具的路由/查询/请求体/幂等头映射、严格 schema 与 240 字符 filenameRule、错误映射、请求信号取消、会话可恢复、`render_pdf` 的 stream（embedded PDF，无 URL/存储）与 artifact（artifact URL、resource_link、includePdfBase64、缺少 public origin/旧 `savePath` 拒绝）交付。
- `tests/api-client.test.ts`：鉴权/来源/UA 头、JSON/PDF 响应、错误元数据、429、超时（含响应体卡住）/取消/网络失败、`redirect: 'error'`、不重试。
- `tests/artifact-store.test.ts`：随机 token 哈希校验、sidecar 不保存明文 token、篡改/过期/错 id 拒绝、清理、文件名净化、权限、跨配置实例（无进程 secret）验证。
- `scripts/e2e-http.mjs`：必须覆盖真实 Next standalone、`/mcp` 别名、401/403/405、CORS 允许来源、`X-PDFPost-API-Key` 回退、26 工具列表、成功与错误调用、`render_pdf` 默认 stream 的 embedded PDF、artifact 模式下载与篡改拒绝、artifact embedded resource、客户端断连取消上游、服务健康；mock 上游需校验 `X-PDFPost-Source: mcp`。
- 涉及 `pdfpost-api` 契约变化时：先核对上游源码/文档，再更新工具与测试，最后跑 `npm run typecheck && npm test && npm run build && npm run test:e2e`。

---

## 6. 配置与部署要点

- 服务端只配置 `PDFPOST_API_BASE_URL`、`PDFPOST_MCP_PUBLIC_URL`（仅 artifact 模式）、artifact 目录/TTL（仅 artifact 模式）、CORS 等（见 README §6）；**API Key 来自每个客户端请求，不配环境变量**；无需 artifact 签名 secret。
- 多副本：`artifact` 模式需共享 artifact 目录（token 哈希随 sidecar 存储，无需共享 secret）；`stream` 模式不依赖目录；MCP 请求本身无状态可任意路由。
- 反向代理：设置 `PDFPOST_MCP_PUBLIC_URL`（或正确传递 Host / X-Forwarded-*）；请求体上限 ≥36 MiB（批量载荷可到 32 MiB）；`maxDuration = 600` 与上游超时上限对齐，Serverless 平台可能强制更低。
- 浏览器直连：默认拒绝；如确需，设置 `PDFPOST_MCP_CORS_ORIGINS` 并在客户端带上 `Authorization`。不要开启 Cookie 凭证。
- Docker：`./docker-build.sh`；镜像非 root 运行，`/tmp/pdfpost-mcp-artifacts` 为默认产物目录。
- 对外域名：建议 `https://mcp.pdfpost.app`，配 TLS、限流/WAF、日志脱敏与隐私/安全条款（说明 API Key 经托管服务内存转发、不持久化）。
- 包当前 `private: true`，定位为服务端部署仓库；不要发布为 `npx` 本地 CLI。

---

## 7. 关联入口

- 工作区总览：[../agents.md](../agents.md)
- 上游契约：[../architecture/apis/api_key.md](../architecture/apis/api_key.md)、[../architecture/apis/open_api.md](../architecture/apis/open_api.md)
- 模块细节：[../architecture/apis/pdf_template.md](../architecture/apis/pdf_template.md)、[../architecture/apis/email_template.md](../architecture/apis/email_template.md)
- 生态定位：[../architecture/07-api-contracts-and-frontend-integration.md](../architecture/07-api-contracts-and-frontend-integration.md) §5、[../architecture/08-deployment-observability-and-evolution.md](../architecture/08-deployment-observability-and-evolution.md)
- 客户端配置：[docs/clients.md](./docs/clients.md)
- 使用说明：[README.md](./README.md)
