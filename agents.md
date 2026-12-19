# pdfpost-mcp — PDFPost MCP Server 指南

> **项目定位**：PDFPost 对外 **MCP（Model Context Protocol）服务端**，把 Open API（`/api/v1/*`）封装成 26 个标准 Tool，供 DeepSeek Harness、Claude Code、Codex CLI、Cursor、VS Code、Cline、Windsurf/Devin 等 harness 客户端使用。
> **技术栈**：Next.js 16.4.6（App Router / Node runtime，Turbopack）+ 官方 `@modelcontextprotocol/sdk` 1.32.3 + TypeScript 5.9 + Zod 3.25；stdio 入口由 `tsup` 打包为 `dist/stdio.js`。
> **默认地址**：HTTP `http://127.0.0.1:3001`，MCP 端点 `POST /api/mcp`（别名 `/mcp`）。

---

## 1. 架构边界

- **极薄外部适配层**：只通过 `PDFPOST_API_BASE_URL` + API Key（`ppk_*`）访问 `/api/v1/*`；不连接数据库、不读内部表、不调用控制台 Cookie 接口、不耦合 `pdfpost-api` 代码。
- **HTTP 无状态**：每个 POST 创建独立的 `McpServer` + `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`；API Key 来自请求头 `Authorization: Bearer ppk_...`（或回退 `X-PDFPost-API-Key`），逐请求转发上游；不持久化、不记录、无 Cookie/OAuth。`request.signal`（客户端断开）与每次调用的 `extra.signal` 都会中止在途上游请求。
- **stdio 独立入口**：`src/stdio.ts` → `dist/stdio.js`（npm bin `pdfpost-mcp`）；`PDFPOST_API_KEY` 来自环境或 `--api-key`。stdout 仅用于 MCP JSON-RPC，日志走 stderr。
- **来源归因**：`PdfpostApiClient` 固定发送 `X-PDFPost-Source: mcp` 与 `User-Agent: PDFPost-MCP/<version>`；上游归类为 `agent`。
- **产物交付**：HTTP 模式 `render_pdf` 将 PDF 存入 `PDFPOST_MCP_ARTIFACT_DIR`，返回 HMAC 签名、带 TTL 的 `/api/artifacts/{id}?token=...` 下载链接与 MCP `resource_link`；stdio 模式落盘到 `PDFPOST_MCP_OUTPUT_DIR`（或 `savePath`）。
- **核心不依赖 Next.js**：`src/lib/mcp/**` 可在其他 Node 框架或独立进程中复用；`src/app/**` 仅做路由/HTTP 适配。不要在这层引入业务规则或内部 API。

---

## 2. 目录结构

| 路径 | 职责 |
| :--- | :--- |
| `src/app/api/mcp/route.ts` | Streamable HTTP 入口：鉴权、CORS、无状态 transport、`POST`/`GET`/`DELETE`/`OPTIONS` |
| `src/app/api/artifacts/[id]/route.ts` | 签名 PDF 下载（`GET`/`HEAD`），校验 id/HMAC/TTL，设置安全响应头 |
| `src/app/api/healthz/route.ts`、`src/app/route.ts` | 健康检查与服务描述 JSON |
| `src/lib/api-key.ts` | `ppk_<43 base64url>`（47 字符）格式校验与 Header 提取 |
| `src/lib/config.ts` | 环境变量解析、URL 规范化、进程级缓存（artifact secret 稳定） |
| `src/lib/mcp/api-client.ts` | 上游 `fetch`：Authorization/来源头、超时/中止、JSON/PDF、错误与限流 header 解析；**不重试** |
| `src/lib/mcp/artifact-store.ts` | 签名 artifact 存储/读取/过期清理；文件名净化；文件 `0600` |
| `src/lib/mcp/result.ts` | 成功/API 错误/传输错误/本地错误 → MCP `CallToolResult`，含 `isError`、`structuredContent`、`hint` |
| `src/lib/mcp/http-utils.ts` | CORS 默认拒绝、Public URL 推导、响应头与 JSON 错误 |
| `src/lib/mcp/server.ts`、`instructions.ts` | MCP Server 元数据与 instructions（≤32 KiB） |
| `src/lib/mcp/tools/{workspace,pdf,email,render,deliver,jobs}.ts` | 26 个 Tool 注册：Zod 严格输入 schema + 调用上游 |
| `src/lib/mcp/tools/render-output.ts` | `render_pdf` 产物交付（HTTP artifact / stdio 文件 / embedded resource） |
| `src/stdio.ts` | stdio CLI、PID 信号处理、启动校验 |
| `tests/` | Vitest：config、api-key、api-client、artifact-store、http-utils、tools（InMemory MCP 协议） |
| `scripts/e2e-http.mjs` | 真实 Next 服务 + 模拟上游 + SDK Client 的 HTTP/stdio 端到端测试 |
| `docs/clients.md` | 各 harness 客户端连接配置（DSH / Claude Code / Codex / Cursor / VS Code / Cline / Windsurf） |

---

## 3. 关键约束（改前必读）

1. **26 个 Tool 与 Open API 端点严格对应**：新增/删除端点时必须同时更新工具、README 工具表、`docs/clients.md`、测试中的 `EXPECTED_TOOLS` 与路由表，以及根 `agents.md`。当前工具名与 Scope 映射见 README §3。
2. **草稿写边界不可放松**：禁止新增发布/启用/禁用/删除/复制/路由元数据修改类 Tool；`create_*_template` 只创建未上线模板 + 初始草稿；`update_*_draft` 只允许 `draft`。渲染/校验/投递要求已启用且已发布版本。
3. **API Key 安全红线**：绝不写日志、回显、放入 URL、错误消息或 structuredContent；不要记录 `Authorization`；不要新增将 Key 存入磁盘/数据库/全局缓存的逻辑；上游请求 `redirect: 'error'`。
4. **不自动重试非幂等请求**：渲染/投递/建模板可能扣配额；重试由 Agent 复用 `Idempotency-Key` 完成。`api-client.ts` 单次 `fetch`；超时覆盖响应体读取，客户端断开/取消信号会中止上游请求。
5. **错误要可自纠**：预期错误返回 `isError: true` + 结构化 JSON（保留上游 `error`/`requiredScope`/`retryAfterSecs` 等并补 `httpStatus`、`hint`；`result.ts` 对常见领域码给可执行 hint，未知码回退通用提示），不要抛 JSON-RPC 异常导致会话不可用。
6. **HTTP 无状态/无 SSE**：`GET`/`DELETE` 返回 405；不要引入会话内存；如未来支持 SSE，需重新评估 DSH/Claude/Codex 兼容性与 artifact 生命周期。
7. **CORS 默认拒绝**：只有配置 `PDFPOST_MCP_CORS_ORIGINS` 的浏览器 Origin 才放行；CLI/harness 不带 Origin，不受影响。不要默认 `*`。
8. **artifact 安全**：id 必须匹配 `^[a-f0-9]{32}$`；token 必须 `expires.sig` 且 HMAC 恒定时间比较；文件路径只能由 id 派生，禁止用户路径；下载响应必须 `attachment` + `nosniff` + `no-store`；文件权限 `0600`。`PDFPOST_MCP_ARTIFACT_SECRET` 必须进程内稳定（`getConfig()` 缓存）。
9. **`savePath` 默认仅 stdio**：HTTP 模式必须 `PDFPOST_MCP_ALLOW_LOCAL_SAVE=1` 才可写服务端文件，且必须落在 `PDFPOST_MCP_OUTPUT_DIR` 内（`render-output.ts` 做词法 + 符号链接祖先/目标校验，越界返回 `invalid_save_path`）；stdio 本地用户允许绝对路径。必须在调用计费渲染**之前**完成输出预检（`preflightRenderOutput`），避免先扣配额再失败。
10. **全量替换语义**：`update_pdf_template_draft` 的 `computed` 省略/传 `null` 会清空 computed 公式，`schemaVersion` 省略按 `2`，`sampleData`/`changelog` 省略时保留；`update_email_template_draft` 的 `attachments`/`sampleData`/`changelog` 省略时分别清空为 `[]`/`{}`/`""`。工具描述、schema description 与 README 必须保持这一事实；不要误写为“省略保留”。新增/修改字段前先核对 `pdfpost-api/src/**/versions.rs`。
11. **上游字段以 `pdfpost-api` 实际 serde 为准**：字段均为 camelCase；`SaveDraftVersionRequest.layout/variables` 必填；`SaveEmailDraftRequest.subject/bodyFormat/bodyContent/variables` 必填；`filenameRule` 硬上限 240 字符（`render_pdf_batch` 与附件槽均已对齐）；`pdfVersionId`（附件槽）不是 `versionId`；直写 `layout` 时 `sourceVersionId` 仍会被校验并记录为血缘。修改工具前先核对 `pdfpost-api/src/**/data_plane.rs`、`versions.rs`、`pdf_render.rs` 与 `schema_merger.rs`。
12. **stdio 日志纪律**：stdout 只能输出 MCP 帧；`--help`/`--version` 除外。任何 `console.log` 都会破坏 stdio 协议。
13. **`render_pdf` 结果**：HTTP 必须同时生成 artifact URL（除非未来明确设计替代）与 `resource_link`；stdio 必须落盘并返回 `savedTo`；`includePdfBase64` 仅按需附加，不能默认开启（大 PDF 会炸上下文）。
14. **Node 版本**：要求 ≥20.9（`AbortSignal`/Web Standard APIs / Next 16 要求）；Docker 使用 Node 22。

---

## 4. 常用命令

```bash
# 在 pdfpost-mcp/ 目录下执行
npm install
npm run dev          # http://127.0.0.1:3001
npm run typecheck
npm test             # 76 个单元/协议测试
npm run build        # tsup stdio + next build（standalone）
npm run test:e2e     # 重新构建并跑真实 HTTP/stdio 端到端
npm start            # next start -p 3001
```

环境变量见 README §6 与 `.env.example`。本地联调上游：

```bash
PDFPOST_API_BASE_URL=http://127.0.0.1:8080/api/v1 npm run dev
```

stdio 本地调试：

```bash
npm run build:stdio
PDFPOST_API_KEY=ppk_... PDFPOST_API_BASE_URL=http://127.0.0.1:8080/api/v1 node dist/stdio.js
```

---

## 5. 测试与验收要点

- `tests/tools.test.ts`：26 个工具注册与 annotations、JSON 工具的路由/查询/请求体/幂等头映射、严格 schema 与 240 字符 filenameRule、错误映射、请求信号取消、会话可恢复、`render_pdf` 的 stdio/HTTP 交付、HTTP `savePath` 越界/符号链接拒绝。
- `tests/api-client.test.ts`：鉴权/来源/UA 头、JSON/PDF 响应、错误元数据、429、超时/取消/网络失败、不重试。
- `tests/artifact-store.test.ts`：URL 签名、篡改/过期/错 id 拒绝、清理、文件名净化、权限。
- `scripts/e2e-http.mjs`：必须同时覆盖真实 Next standalone、`/mcp` 别名、401/403/405、CORS 允许来源、`X-PDFPost-API-Key` 回退、26 工具列表、成功与错误调用、签名下载与篡改拒绝、embedded resource、客户端断连取消上游、stdio 落盘与缺失 Key 退出；mock 上游需校验 `X-PDFPost-Source: mcp`。
- 涉及 `pdfpost-api` 契约变化时：先核对上游源码/文档，再更新工具与测试，最后跑 `npm run typecheck && npm test && npm run build && npm run test:e2e`。

---

## 6. 配置与部署要点

- HTTP 不需要 `PDFPOST_API_KEY` 环境变量；只配置 `PDFPOST_API_BASE_URL`、`PDFPOST_MCP_PUBLIC_URL`、artifact 目录/密钥、CORS 等（见 README §6）。
- 多副本：artifact 目录共享卷 + 相同 `PDFPOST_MCP_ARTIFACT_SECRET`；MCP 请求本身无状态可任意路由。
- 反向代理：设置 `PDFPOST_MCP_PUBLIC_URL`（或正确传递 Host / X-Forwarded-*）；请求体上限 ≥36 MiB（批量载荷可到 32 MiB）；`maxDuration = 600` 与上游超时上限对齐，Serverless 平台可能强制更低。
- 浏览器直连：默认拒绝；如确需，设置 `PDFPOST_MCP_CORS_ORIGINS` 并在客户端带上 `Authorization`。不要开启 Cookie 凭证。
- Docker：`./docker-build.sh`；镜像非 root 运行，`/tmp/pdfpost-mcp-artifacts` 为默认产物目录。
- 包当前 `private: true`；发布 npm 前需评估 Next 依赖拆分、license 与 `bin` 打包（`dist/stdio.js` 仍依赖 SDK/zod 等 dependencies）。

---

## 7. 关联入口

- 工作区总览：[../agents.md](../agents.md)
- 上游契约：[../architecture/apis/api_key.md](../architecture/apis/api_key.md)、[../architecture/apis/open_api.md](../architecture/apis/open_api.md)
- 模块细节：[../architecture/apis/pdf_template.md](../architecture/apis/pdf_template.md)、[../architecture/apis/email_template.md](../architecture/apis/email_template.md)
- 生态定位：[../architecture/07-api-contracts-and-frontend-integration.md](../architecture/07-api-contracts-and-frontend-integration.md) §5、[../architecture/08-deployment-observability-and-evolution.md](../architecture/08-deployment-observability-and-evolution.md)
- 客户端配置：[docs/clients.md](./docs/clients.md)
- 使用说明：[README.md](./README.md)
