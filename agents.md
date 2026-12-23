# pdfpost-mcp — PDFPost Hosted MCP Server Guide

> **What this is:** PDFPost's hosted **Model Context Protocol** server, exposing the PDFPost Open API (`/api/v1/*`) as 28 standard tools for remote harness clients such as DeepSeek Harness, Claude Code, Codex CLI, Cursor, VS Code, Cline, and Windsurf/Devin.
> **Product scope:** a hosted Streamable HTTP service only. Authentication is PDFPost API key only. There is **no OAuth, no stdio server, and no local npm client package**.
> **Stack:** Next.js 16.4.6 (App Router / Node runtime) + official `@modelcontextprotocol/sdk` 1.32.3 + TypeScript 5.9 + Zod 3.25.
> **Default address:** `http://127.0.0.1:3001`, MCP endpoint `POST /api/mcp` (alias `/mcp`). Production example: `https://mcp.pdfpost.app/api/mcp`.

---

## 1. Architecture boundaries

- **Thin external adapter.** It reaches `/api/v1/*` only through `PDFPOST_API_BASE_URL` and the caller's API key (`ppk_*`). It does not connect to a database, read internal tables, call console cookie endpoints, or depend on upstream service code.
- **Stateless over HTTP.** Each POST creates an independent `McpServer` plus `WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })`. The API key comes from the request header `Authorization: Bearer ppk_...` (or fallback `X-PDFPost-API-Key`) and is forwarded upstream per request. Nothing is persisted or logged, and there are no cookies or OAuth. Both `request.signal` (client disconnect) and each call's `extra.signal` abort in-flight upstream requests.
- **Source attribution.** `PdfpostApiClient` always sends `X-PDFPost-Source: mcp` and `User-Agent: PDFPost-MCP/<version>`; upstream reporting classifies the traffic as `agent`.
- **Delivery modes.** `render_pdf` forwards `output` unchanged to upstream `POST /api/v1/render`. Default `output: "stream"`: the upstream returns PDF bytes and the MCP server returns them as an embedded resource (`application/pdf`, base64) without writing to disk or producing a URL. `output: "artifact"`: the upstream writes to R2 and returns `200 application/json`; the MCP server passes the upstream JSON through unchanged as `structuredContent` (`downloadUrl`, `downloadFilename`, `artifactBytes`, `artifactExpiresAt`, and so on) and attaches a `resource_link`. **The server stores no PDFs and neither generates nor hosts download URLs.** There is no `savePath`, no extra embedded-PDF parameter, no `/api/artifacts`, and no local file/artifact mode. `downloadUrl` is an upstream R2 presigned link (15 minutes; artifact 24 hours); the server only checks that it is a non-empty http(s) string.
- **Next.js-independent core.** `src/lib/mcp/**` can be reused from another Node framework or a standalone process; `src/app/**` only handles routing/HTTP adaptation. Do not add business rules or internal API calls there.
- **Trust boundary.** In hosted mode the user's API key transits this service (TLS, memory-only forwarding, no logging). No change may write keys to disk, logs, URLs, or caches; the privacy/security terms must describe this.

---

## 2. Project layout

| Path | Responsibility |
| :--- | :--- |
| `src/app/api/mcp/route.ts` | Streamable HTTP entry: auth, CORS, stateless transport, `POST`/`GET`/`DELETE`/`OPTIONS` |
| `src/app/api/healthz/route.ts`, `src/app/route.ts` | Health check and service description JSON |
| `src/lib/api-key.ts` | `ppk_<43 base64url>` (47 characters) format validation and header extraction |
| `src/lib/config.ts` | Environment parsing, URL normalization, process-level cache |
| `src/lib/mcp/api-client.ts` | Upstream `fetch`: Authorization/source headers, timeouts/abort (including body reads), JSON/PDF handling, error and rate-limit header parsing; **no retries** |
| `src/lib/mcp/result.ts` | Success/API error/transport error/local error → MCP `CallToolResult`, with `isError`, `structuredContent`, `hint` |
| `src/lib/mcp/http-utils.ts` | Default-deny CORS, response headers, JSON errors |
| `src/lib/mcp/server.ts`, `instructions.ts` | MCP server metadata and instructions (≤32 KiB) |
| `src/lib/mcp/tools/{workspace,pdf,email,render,deliver,jobs}.ts` | 28 tool registrations: strict Zod input schemas + upstream calls |
| `src/lib/mcp/tools/render-result.ts` | `render_pdf` result builder: `stream` → embedded PDF resource; `artifact` → upstream R2 JSON + `resource_link` (validates `downloadUrl`) |
| `tests/` | Vitest: config, api-key, api-client, http-utils, tools (InMemory MCP protocol) |
| `scripts/e2e-http.mjs` | HTTP end-to-end test: real Next standalone server + mock upstream + SDK client |
| `docs/clients.md` | Per-harness client configuration (DSH / Claude Code / Codex / Cursor / VS Code / Cline / Windsurf) |

---

## 3. Key rules (read before changing anything)

1. **The 28 tools map strictly to Open API endpoints.** When adding or removing an endpoint, update the tools, the README tool table, `docs/clients.md`, `EXPECTED_TOOLS` and the route table in tests, and this guide together. Current tool names and scope mapping are in README §3.
2. **Draft write boundary.** Do not add publish/enable/disable/delete/duplicate/routing-metadata tools. `create_*_template` creates an unpublished template plus its first draft; `update_*_draft` accepts drafts only. Rendering, validation, and delivery require an enabled template with a published version.
3. **API key security.** Never log, echo, put in a URL, error message, or `structuredContent`; never log `Authorization`; never add code that stores keys on disk, in a database, or in global caches. Upstream requests use `redirect: 'error'`. **API key is the only auth method; no OAuth, cookies, or sessions.**
4. **No automatic retries of non-idempotent requests.** Rendering, delivery, and template creation may consume quota; agents retry by reusing `Idempotency-Key`. `api-client.ts` issues a single `fetch`; the timeout covers body reads, and client disconnect or cancellation aborts upstream requests.
5. **Self-correcting errors.** Expected errors return `isError: true` with structured JSON (keeping upstream `error`/`requiredScope`/`retryAfterSecs` and adding `httpStatus`, `hint`; `result.ts` gives actionable hints for common domain codes and a generic fallback for unknown ones). Do not throw JSON-RPC exceptions that break the session.
6. **Stateless, no SSE.** `GET`/`DELETE` return 405. Do not introduce session memory or artifact storage. Supporting SSE later means re-evaluating client compatibility (DSH/Claude/Codex) and artifact delivery. **No stdio entry point.**
7. **CORS is deny-by-default.** Only browser origins listed in `PDFPOST_MCP_CORS_ORIGINS` are allowed; CLI/harness clients send no `Origin` and are unaffected. Never default to `*`.
8. **Artifact delivery security.** The server stores no PDFs, exposes no `/api/artifacts`, and never proxies or rewrites download links. In `artifact` mode the `downloadUrl` must be issued by upstream PDFPost and passed through unchanged; validate only that it is a non-empty http(s) URL, returning `isError` (`invalid_artifact_response`) if missing or malformed. Never log or print full signed URLs. `structuredContent` must preserve the upstream JSON; do not invent local fields or URLs.
9. **`render_pdf` output modes.** `output` goes into the upstream request body unchanged. Default `output: "stream"` must return the upstream PDF bytes as an embedded resource (`delivery: "embedded_resource"`, `embeddedPdf: true`; no `downloadUrl`/`resource_link`, nothing written to disk). `output: "artifact"` must call upstream `requestJson` and pass through upstream JSON plus `resource_link` (`uri`/`name`/`mimeType`/`size` from `downloadUrl`/`downloadFilename`/`artifactBytes`), with no embedded PDF. Do not add local file writes, `savePath`, extra embedded-PDF parameters, or stdio disk output.
10. **Replace semantics.** For `update_pdf_template_draft`, omitting `computed` or passing `null` clears all computed formulas, omitted `schemaVersion` defaults to `2`, and omitted `sampleData`/`changelog` keep existing values. For `update_email_template_draft`, omitted `attachments`/`sampleData`/`changelog` reset to `[]`/`{}`/`""` respectively. Tool descriptions, schema descriptions, and the README must state these semantics; do not describe omitted fields as "kept". Check the current Open API reference before changing tool fields.
11. **Upstream fields are camelCase.** `SaveDraftVersionRequest.layout/variables` are required; `SaveEmailDraftRequest.subject/bodyFormat/bodyContent/variables` are required; `filenameRule` is capped at 240 characters (both `render_pdf_batch` and attachment slots); the attachment slot field is `pdfVersionId`, not `versionId`; when writing `layout` directly, `sourceVersionId` is still validated and recorded as lineage. Check the current Open API reference before changing tools.
12. **Node version.** Requires ≥20.9 (Next 16 and Web Standard APIs); Docker uses Node 22.
13. **No local client package.** This is a server deployment repository (`private: true` in `package.json`). Do not add `bin`/`tsup`/stdio packaging or `npx` instructions. Expose only the remote `POST /api/mcp`.
14. **Upstream `output` contract.** `POST /api/v1/render` supports `output: "stream" | "artifact"` (`render` only; default `stream`; artifacts live 24 hours and presigned URLs 15 minutes; `preview` is unsupported; failures include `503 asset_storage_not_configured` / `503 artifact_write_failed`). The MCP server passes this contract and the upstream `downloadUrl` through; it keeps no artifact storage or URL of its own.

---

## 4. Common commands

```bash
# Run from the pdfpost-mcp/ directory
npm install
npm run dev          # http://127.0.0.1:3001
npm run typecheck
npm test             # 80 unit/protocol tests
npm run build        # next build (standalone)
npm run test:e2e     # rebuild and run the real HTTP end-to-end test
npm start            # next start -p 3001
```

Environment variables are documented in README §6 and `.env.example`. Local upstream development:

```bash
PDFPOST_API_BASE_URL=http://127.0.0.1:8080/api/v1 npm run dev
```

Connectivity check:

```bash
curl -s http://127.0.0.1:3001/api/healthz
curl -s -o /dev/null -w '%{http_code}\n' -X POST http://127.0.0.1:3001/api/mcp \
  -H 'Authorization: Bearer <ppk_...>' \
  -H 'Content-Type: application/json' \
  -H 'Accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"curl","version":"1"}}}'
```

---

## 5. Testing and acceptance points

- `tests/tools.test.ts`: 28 tool registrations and annotations; JSON tool route/query/body/idempotency-header mapping; strict schemas and the 240-character `filenameRule`; persistent R2 template asset upload validation and hints; error mapping; request signal cancellation; session recovery; `render_pdf` stream mode (`output: "stream"`, embedded PDF, no URL/storage, filename sanitization) and artifact mode (`output: "artifact"`, upstream JSON passed through unchanged, `resource_link`, invalid `downloadUrl` → `isError`, no embedded PDF/local storage, rejects `includePdfBase64`/`savePath`).
- `tests/api-client.test.ts`: auth/source/UA headers, JSON/PDF responses, error metadata, 429, timeout (including stuck response body)/cancellation/network failure, `redirect: 'error'`, no retries.
- `scripts/e2e-http.mjs` must cover the real Next standalone server, the `/mcp` alias, 401/403/405, allowed CORS origins, `X-PDFPost-API-Key` fallback, `/api/artifacts/*` 404, the 28-tool list, persistent R2 template asset upload tools, successful and error calls, default stream embedded PDF (upstream body includes `output: "stream"`), artifact mode passing through the mock R2 `downloadUrl` plus `resource_link` (upstream body includes `output: "artifact"`, no MCP-hosted URL, no local PDF write), client disconnect cancelling the upstream, and service health. The mock upstream must verify `X-PDFPost-Source: mcp`.
- When the upstream contract changes, update the tools and tests against the public Open API reference, then run `npm run typecheck && npm test && npm run build && npm run test:e2e`.

---

## 6. Configuration and deployment notes

- Server configuration covers `PDFPOST_API_BASE_URL`, upstream timeout, CORS, and body limits (see README §6). **API keys arrive in every client request and are not environment variables.** There are no artifact directory, TTL, public URL, or signing secret settings.
- Multiple replicas: the service is fully stateless, stores no artifacts, and needs no shared volume; requests can route to any replica.
- Reverse proxy: forward `Host`/`X-Forwarded-*` normally; set the body limit to at least 36 MiB (batch payloads up to 32 MiB); `maxDuration = 600` matches the upstream timeout ceiling, though serverless platforms may enforce a lower limit.
- Browser access: denied by default. If needed, set `PDFPOST_MCP_CORS_ORIGINS` and have the client send `Authorization`. Never enable cookie credentials.
- Docker: `./docker-build.sh`; the image runs as a non-root user and needs no writable artifact directory.
- Public domain: use `https://mcp.pdfpost.app` with TLS, rate limiting/WAF, log redaction, and privacy/security terms explaining that API keys are forwarded in memory only and never persisted.
- The package is `private: true` and is a server deployment repository; do not publish it as an `npx` local CLI.

---

## 7. Related documents

- Client configuration: [docs/clients.md](./docs/clients.md)
- Usage overview: [README.md](./README.md)
- Public API documentation: https://pdfpost.app/docs
- License: [LICENSE](./LICENSE)
