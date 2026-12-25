# PDFPost MCP Server (`@pdfpost/mcp`)

[![M8ven Score](https://m8ven.ai/badge/mcp/pdfpost/pdfpost-mcp?variant=verified)](https://m8ven.ai/mcp/pdfpost/pdfpost-mcp?s=readme)

> **Hosted remote MCP service.** This server wraps the PDFPost Open API (`/api/v1/*`) as a standard **Model Context Protocol** server for remote harness clients such as DeepSeek Harness, Claude Code, Codex CLI, Cursor, VS Code, Cline, and Windsurf/Devin.
>
> Current version: `0.1.0`. Stack: **Next.js 16.4.6 (App Router, Node runtime) + official `@modelcontextprotocol/sdk` 1.32.3**.
>
> **Product scope.** We operate a hosted Streamable HTTP service. Authentication is PDFPost API key only (`Authorization: Bearer ppk_...`). There is **no OAuth, no stdio server, and no local npm client package**.
>
> **Website:** https://pdfpost.app · **Docs:** https://pdfpost.app/docs · **Hosted MCP endpoint:** https://mcp.pdfpost.app/api/mcp
>
> **Privacy Policy:** https://pdfpost.app/en-US/privacy · **Terms of Service:** https://pdfpost.app/en-US/terms
>
> **Pair with the Agent Skill.** For the best results, use this MCP server together with the [PDFPost Skill](https://github.com/pdfpost/pdfpost-skill) — the skill teaches the agent the Scene JSON v2 layout, controlled Liquid bindings, computed formulas, and error-recovery workflows, while MCP gives it the tools.

---

## 1. Scope and boundaries

- **31 MCP tools map 1:1 to 31 Open API endpoints** — workspace introspection, overview, PDF/email template reads and draft authoring, relationship-scoped email attachment inspection, persistent R2 template asset uploads, versions, SVG previews, logs, validation, sync and batch rendering, single and batch delivery, and async job polling.
- **Hosted by us.** We handle deployment, scaling, and monitoring. Harnesses connect remotely to `https://mcp.pdfpost.app/api/mcp`; nothing needs to be installed locally.
- **Thin, decoupled adapter.** The server only talks to the public API at `PDFPOST_API_BASE_URL` using the caller's API key (`ppk_*`). It has no database access, no internal storage access, and no coupling to upstream service code.
- **API key authentication only.** Every MCP request must carry `Authorization: Bearer ppk_...` (or the fallback `X-PDFPost-API-Key`). The server validates the key format and forwards it in memory. It does not persist or log keys. There is **no OAuth flow, no cookie session, and no login page**.
- **Correct source attribution.** Every upstream request includes `X-PDFPost-Source: mcp` and `User-Agent: PDFPost-MCP/<version>`, so PDFPost audit and usage reporting classifies the traffic as an `agent` source.
- **Strict draft-only writes.** Matching the Open API exactly: the server can create template drafts and create or update draft versions. It has **no** publish, enable, disable, delete, duplicate, or routing-metadata capabilities. Rendering and delivery require an enabled template with a published version.
- **Stateless Streamable HTTP.** `POST /api/mcp` (alias `/mcp`), JSON responses, no sessions, no SSE (`GET`/`DELETE` return `405`). The service can scale horizontally.
- **PDF delivery.** `render_pdf` supports two `output` modes:
  - `stream` (default) asks PDFPost for `application/pdf` and returns the PDF directly as an MCP embedded resource (nothing written to disk, no URL produced).
  - `artifact` asks PDFPost for an upstream R2 artifact and passes the upstream 200 JSON (`downloadUrl`, `downloadFilename`, `artifactBytes`, `artifactExpiresAt`, and so on) through as `structuredContent`, together with an MCP `resource_link`.
  - **The MCP server never stores PDFs and never issues or hosts download URLs.** There is no `/api/artifacts` route. Batch render and delivery ZIPs also use short-lived PDFPost R2 links.
- **Out of scope.** No OAuth, no stdio or desktop local mode, no console publish workflow, no server-side API key storage, and no server-side persistence or relay of rendered artifacts.
- **Upstream `output` contract.** `POST /api/v1/render` accepts `output: "stream" | "artifact"` (`render` only; default `stream`; artifacts live for 24 hours and presigned URLs for 15 minutes). If R2 is not configured or a write fails, the API returns `503 asset_storage_not_configured` or `503 artifact_write_failed`. The MCP server passes this contract and the upstream `downloadUrl` through unchanged; it does not maintain its own artifact layer.

> This repository is the deployment repository for the hosted service only. It does not build or publish a local `pdfpost-mcp`/`npx` CLI. If the product shape changes, update this section first.

---

## 2. Quick start (server)

Requires **Node.js ≥ 20.9** (verified on Node 26; Docker uses Node 22).

```bash
cd pdfpost-mcp
npm install

# Development mode, defaults to http://127.0.0.1:3001
npm run dev

# Production mode
npm run build && npm start
```

Check the service:

```bash
curl -s http://127.0.0.1:3001/healthz
# {"status":"ok","service":"pdfpost-mcp","version":"0.1.0","transport":"streamable-http","endpoint":"/api/mcp"}
```

The upstream URL and runtime settings come from server environment variables (§6). **API keys are not configured on the server**; each client supplies its own key on connection:

```http
POST /api/mcp HTTP/1.1
Authorization: Bearer ppk_<43 base64url chars>
Content-Type: application/json
Accept: application/json, text/event-stream
```

- Users create API keys in the PDFPost console (Settings → API Keys) and select the scopes they need. `workspace:read` is added to every key as a baseline.
- The fallback header `X-PDFPost-API-Key: ppk_...` is supported for clients that cannot set `Authorization`. Prefer the standard `Authorization` header.
- Configure the upstream base URL with `PDFPOST_API_BASE_URL` (default `https://api.pdfpost.app/api/v1`). For local development use `http://127.0.0.1:8080/api/v1`.

See **[docs/clients.md](./docs/clients.md)** for per-client setup. Minimal DeepSeek Harness configuration:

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

Tools typically appear as `mcp__pdfpost__<tool>`. **Never commit a real API key to a repository or paste it into a chat.**

> For production, use `https://mcp.pdfpost.app` or your own domain. No artifact directory or public URL needs to be configured on the server.

**Recommended setup: MCP + Agent Skill.** Tools alone tell the agent what it can call, but not how to design a template. Install the [PDFPost Skill](https://github.com/pdfpost/pdfpost-skill) alongside this MCP server so the agent knows the Scene JSON v2 layout, controlled Liquid bindings, computed formulas, and error-recovery patterns. MCP handles the API calls; the skill handles the design judgment. See https://pdfpost.app/docs/ecosystem for the hosted setup guide.

---

## 3. Tool reference (31 tools)

| # | Tool | Open API | Required scope / plan | Notes |
| :---: | :--- | :--- | :--- | :--- |
| 1 | `get_workspace` | `GET /workspace` | `workspace:read` | Workspace, plan, quota, and key identity/scope handshake. Call this first. |
| 2 | `get_overview` | `GET /overview` | `workspace:overview` | KPIs, trends, source breakdown, alerts, template counts |
| 3 | `list_pdf_templates` | `GET /templates` | `templates:read` | Defaults to `status=enabled`; `status=all` includes drafts, disabled, and unpublished templates |
| 4 | `get_pdf_template` | `GET /templates/{id}` | `templates:read` | Template metadata, full `inputSchema`, 30-day metrics |
| 5 | `create_pdf_template` | `POST /templates` | `templates:write` | Creates an unpublished template plus its first draft (either `layout` or `sourceLibraryId`) |
| 6 | `list_pdf_template_versions` | `GET /templates/{id}/versions` | `templates:read` | Up to 25 most recent versions, drafts first |
| 7 | `get_pdf_template_version` | `GET /templates/{id}/versions/{version_id}` | `templates:read` | Full version content (`layout`/`variables`/`computed`/`sampleData`…) |
| 8 | `create_pdf_template_version` | `POST /templates/{id}/versions` | `templates:write` | Writes `layout` directly or clones `sourceVersionId`; one draft per template |
| 9 | `update_pdf_template_draft` | `PUT /templates/{id}/versions/{version_id}` | `templates:write` | Draft versions only; `layout` and `variables` are required |
| 10 | `preview_pdf_template_version` | `POST /templates/{id}/versions/{version_id}/preview` | `templates:read` | SVG-only preview, zero PDF quota; 30/hour per workspace |
| 11 | `create_pdf_template_asset_upload_token` | `POST /templates/assets/upload-token` | `templates:write` | Persistent template asset upload, step 1: issues a 120 s PUT URL (static `image/webp` / `image/svg+xml`, each ≤5 MiB; 30/minute per workspace) |
| 12 | `confirm_pdf_template_asset_upload` | `POST /templates/assets/confirm` | `templates:write` | Step 2: validates and deduplicates the upload and promotes it to `asset:<sha256>` (deletion is console-only) |
| 13 | `get_pdf_template_logs` | `GET /templates/{id}/logs` | `logs:read` | Up to 100 most recent audit entries |
| 14 | `list_email_templates` | `GET /email-templates` | `templates:read` + Pro+ | Defaults to `status=enabled`; Free plans return `plan_email_not_supported` |
| 15 | `get_email_template` | `GET /email-templates/{id}` | `templates:read` + Pro+ | Routing summary, email `inputSchema`, per-slot PDF attachment schemas, metrics |
| 16 | `create_email_template` | `POST /email-templates` | `templates:write` + Pro+ | Creates an unpublished email template plus its first draft |
| 17 | `list_email_template_versions` | `GET /email-templates/{id}/versions` | `templates:read` + Pro+ | Up to 25 most recent versions |
| 18 | `get_email_template_version` | `GET /email-templates/{id}/versions/{version_id}` | `templates:read` + Pro+ | Full version content (subject/body/variables/attachments…) |
| 19 | `create_email_template_version` | `POST /email-templates/{id}/versions` | `templates:write` + Pro+ | Direct write or clone; one draft per template |
| 20 | `update_email_template_draft` | `PUT /email-templates/{id}/versions/{version_id}` | `templates:write` + Pro+ | Draft versions only; full-replacement semantics below |
| 21 | `get_email_template_logs` | `GET /email-templates/{id}/logs` | `logs:read` + Pro+ | Up to 100 most recent entries; recipients are always masked |
| 22 | `list_email_template_attachments` | `GET /email-templates/{id}/attachments` | `email` / `templates:read` / `templates:write` + Pro+ | Relationship-scoped PDF attachment slot list, binding mode, deliverability, and per-slot schemas (email drafts require `templates:read` or `templates:write`; no PDF drafts) |
| 23 | `get_email_template_attachment` | `GET /email-templates/{id}/attachments/{pdf_template_id}` | `email` / `templates:read` / `templates:write` + Pro+ | Attached PDF template detail, binding slots, schema, and up to 25 published/active versions (404 if unattached; no PDF drafts) |
| 24 | `get_email_template_attachment_version` | `GET /email-templates/{id}/attachments/{pdf_template_id}/versions/{pdf_version_id}` | `email` / `templates:read` / `templates:write` + Pro+ | Full metadata and JSON payload for a published/active version of an attached PDF template (404 for PDF drafts or unattached PDFs) |
| 25 | `validate_render` | `POST /validate` | `render` or `templates:read` | Zero-cost dry run (single object or array); no audit entry written |
| 26 | `create_render_batch_token` | `POST /render/batch-token` | `render` | Temporary image upload slots (static `image/webp` / `image/svg+xml`, each ≤5 MiB, up to 200 images) |
| 27 | `render_pdf` | `POST /render` | `render` | Synchronous single PDF, costs 1 quota. Default `output=stream` returns an embedded PDF; `output=artifact` passes through the upstream R2 `downloadUrl` plus a `resource_link` |
| 28 | `render_pdf_batch` | `POST /render/batch` | `render` | Async batch render of a JSON array; returns `202` + `jobId` and produces a ZIP |
| 29 | `deliver_email` | `POST /deliver` | `email` + Pro+ | Async single-email delivery; returns `202` + `jobId` |
| 30 | `deliver_email_batch` | `POST /deliver/batch` | `email` + Pro+ | Async batch delivery; returns `202` + `jobId` |
| 31 | `get_job` | `GET /jobs/{job_id}` | `render` / `email` depending on job type | Render or delivery job status, progress, errors, billing, and download links |

**Full-replacement semantics:**

- `update_pdf_template_draft`: `layout` and `variables` are required. `computed` uses **replace semantics**: omitting it or passing `null` clears all computed formulas, so pass the current values to keep them. If `schemaVersion` is omitted it is treated as `2` (pass it explicitly if the current version is not 2). Omitting `sampleData` or `changelog` keeps the existing values.
- `update_email_template_draft`: `subject`, `bodyFormat`, `bodyContent`, and `variables` are required. Omitting `attachments` resets it to `[]`; omitting `sampleData` resets it to `{}`; omitting `changelog` resets it to an empty string. **Call `get_email_template_version` first and pass the existing fields back**, or you will clear attachments, sample data, and the changelog.
- `create_pdf_template_version` still validates and records `sourceVersionId` when writing `layout` directly (it defaults to the active version) as lineage, so a source version must exist and must not be a draft.
- `create_email_template_version` in direct-write mode requires at least one of `subject`, `bodyFormat`, `bodyContent`, `variables`, or `attachments`. Passing only `sampleData` is treated as clone mode.

**Recommended agent workflow:**

1. `get_workspace` to confirm the plan, quota, and key scopes.
2. PDF: `list_pdf_templates` → `get_pdf_template` (read `inputSchema`) → `validate_render` → `render_pdf` / `render_pdf_batch` → poll `get_job` for batch jobs.
3. Email: `list_email_templates` → `get_email_template` → `deliver_email` / `deliver_email_batch` → poll `get_job`.
4. Draft authoring: `get_*_template_version` → (if images must persist) `create_pdf_template_asset_upload_token` → PUT the image to `uploadUrl` → `confirm_pdf_template_asset_upload` → `update_*_draft` or `create_*_version` → `preview_pdf_template_version`. Publishing, enabling, and asset deletion still require a human in the console.

---

## 4. PDF delivery

### 4.1 Synchronous single PDF: `render_pdf`

The upstream `POST /api/v1/render` accepts `output: "stream" | "artifact"` (default `stream`). `render_pdf` passes the caller's `output` through in the upstream request body and returns the response in kind:

- **`output: "stream"` (default):** the upstream returns `application/pdf` bytes, which the MCP server returns as an MCP embedded resource (`type: "resource"`, `mimeType: "application/pdf"`, `blob` base64-encoded). It also returns a text summary and `structuredContent` metadata (`filename`, `templateId`, `templateVersionId`, `pageCount`, `renderMs`, `pdfBytes`, `billedPdf`, `idempotentReplay`, `requestId`, `rateLimit`, `delivery: "embedded_resource"`, `embeddedPdf: true`). **No `downloadUrl` or `resource_link` is produced, nothing is written to disk, and no server-side artifact configuration is required.**
  - This mode suits clients that handle MCP embedded resources. Clients such as DeepSeek Harness only show embedded resources as diagnostic text; if you need a URL, use `artifact` mode or a batch job.
- **`output: "artifact"`:** the upstream writes the PDF to R2 and returns `200 application/json`. The MCP server passes the upstream JSON through **unchanged** as `structuredContent` (no local fields or URLs added):
  - Fields: `requestId`, `templateId`, `templateVersionId`, `downloadFilename`, `artifactBytes`, `pageCount`, `renderMs`, `billedPdf`, `idempotentReplay`, `downloadUrl`, `downloadUrlExpiresInSecs`, `artifactExpiresAt`, `artifactExpired`.
  - An MCP `resource_link` is attached (`uri: downloadUrl`, `name: downloadFilename`, `mimeType: application/pdf`, `size: artifactBytes`). No embedded PDF is included.
  - `downloadUrl` is issued by PDFPost (an R2 presigned GET, valid for 15 minutes by default; the artifact object expires after 24 hours). **It is not an MCP-hosted URL.** The MCP server only checks that it is a non-empty http(s) string; if it is missing or malformed the tool returns `isError: true` with `error: "invalid_artifact_response"`.
  - The MCP server does not write to disk, cache PDFs, or proxy downloads. `GET /api/artifacts/...` does not exist (404).

> **Download URLs are short-lived capability credentials** (bearer-like) issued by the upstream R2. They work without an API key, so do not write them to public logs or share them with anyone who should not have the file. The server does not store API keys.

Optional `render_pdf` parameters:

- `output`: `"stream" | "artifact"`, default `"stream"`; passed through in the upstream request body.
- `idempotencyKey`: replays the original result for the same key and payload within 24 hours. Always reuse the same key when retrying a billed call.

The hosted service **does not write local files**: there is no `savePath`, no server-side artifact directory setting, no extra embedded-PDF parameter, and no stdio mode. In `stream` mode the client extracts the bytes from the embedded resource; in `artifact` mode the harness or agent fetches the upstream `downloadUrl` over HTTP and saves the file in its own workspace.

### 4.2 Batch jobs

`render_pdf_batch` and `deliver_email*` always return `202 + jobId`. `get_job` returns the status (`queued | processing | assembling | succeeded | partial_failed | failed`), progress, up to 100 errors, billing, delivery summary, and the ZIP download link. Poll with backoff instead of tight looping. For `deliver_email`, `messageId`, `channelId`, and `routingMatchedBy` are returned once the single job reaches a successful terminal state.

Batch ZIPs and synchronous `artifact` downloads both use short-lived PDFPost R2 `downloadUrl` links (15-minute presigned URL, 24-hour artifact lifetime). The MCP server does not copy or proxy large files.

---

## 5. Authentication, scopes, and errors

### 5.1 Authentication flow (API key only)

- **Only supported method:** the MCP request header `Authorization: Bearer ppk_<43 base64url>` (47 characters total) or the fallback `X-PDFPost-API-Key`.
- The server validates the format first (on failure it returns `401 unauthorized` with `WWW-Authenticate: Bearer realm="pdfpost-mcp"`), then forwards the key in memory as the upstream bearer token. Invalid, revoked, or expired keys are rejected by the upstream with 401 and surfaced to the agent as an MCP tool error.
- **No disk writes, no logging.** Server logs never print keys, and error messages and hints never include them. There are no cookies, no OAuth, and no login state.
- **Upstream redirects are rejected.** Requests use `redirect: 'error'` so the bearer key cannot be redirected to another host.
- **Trust boundary.** In the hosted model the user's API key transits our MCP service (TLS, memory-only forwarding, no persistence). This is a known boundary of the hosted product and must be described in the privacy/security terms. If keys must never pass through a third-party service, the product model would need to be re-evaluated.

### 5.2 Tool error contract

Expected errors **do not throw JSON-RPC exceptions**. They return an MCP tool result with `isError: true` so the session stays usable and the agent can self-correct:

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

- Covered: 401/403/404/409/422/429 and domain error codes. `hint` gives actionable advice for `insufficient_scope`, `plan_email_not_supported`, `rate_limit_exceeded`, `preview_rate_limit_exceeded`, `draft_already_exists`, `template_version_not_draft`, `template_disabled`, `template_schema_invalid`, `schema_validation_failed`, `batch_limit_exceeded`, `quota_exceeded`, `attachment_pdf_not_published`, `recipient_limit_exceeded`, `temp_*`, and others. Unknown codes fall back to a generic HTTP hint.
- Transport failures map to `upstream_timeout` / `upstream_network` / `upstream_aborted` / `upstream_invalid_response` and are marked `retryable`. When the HTTP client disconnects, `request.signal` aborts the in-flight upstream request. MCP `notifications/cancelled` aborts through each call's `extra.signal` (over stateless HTTP, a cancellation notification cannot be correlated with the same call across requests, so disconnects and client-side tool timeouts are the reliable signals).
- Successful JSON responses return both readable text (with `requestId` / `rateLimit` prefixes) and `structuredContent`. The two `render_pdf` delivery modes are described in §4.
- HTTP-layer errors (missing key, malformed key, rejected browser origin, internal failure) return JSON `{error,message}`, which MCP clients surface as connection or request failures.
- The server **never retries upstream requests automatically** (to avoid double billing). Render, batch, and delivery calls support `Idempotency-Key`; agents should reuse it on retry.

### 5.3 Main error codes

| HTTP | `error` | Suggested handling |
| :---: | :--- | :--- |
| 400 | `invalid_api_key_params` / `invalid_template_params` / `invalid_render_params` | Fix the payload using `message` and field errors; validation failures do not consume quota |
| 400 | `template_disabled` | Render and validation require an enabled template with a published version; publish it in the console |
| 401 | `unauthorized` / `invalid_api_key` / `api_key_revoked` / `api_key_expired` | Check key format, ownership, and revocation/expiry |
| 403 | `insufficient_scope` (with `requiredScope`) | Add the scope to the key in the console |
| 403 | `plan_email_not_supported` (with `upgradeUrl`) | Email features require Pro or Business |
| 403 | `forbidden_origin` (MCP layer) | Browser origin rejected; configure `PDFPOST_MCP_CORS_ORIGINS` or call from a CLI/server |
| 404 | `not_found` | Missing resource or wrong workspace; list resources again to confirm the id |
| 409 | `draft_already_exists` / `template_version_not_draft` | Each template has one draft; only drafts can be updated |
| 422 | `template_schema_invalid` | Template static validation failed (Scene JSON v2, restricted Shopify Liquid syntax, computed formulas, `maxLength <= 1024`, dynamic `object` disallowed); no quota consumed |
| 422 | `schema_validation_failed` | Fix `data` along the reported field path; no quota consumed |
| 429 | `rate_limit_exceeded` / `preview_rate_limit_exceeded` | Back off using `retryAfterSecs` / `Retry-After`; workspace RPM: Free 20 / Pro 45 / Business 90; previews 30/hour |
| 500 | `internal_error` / upstream 5xx | Check connectivity between the MCP server and the upstream; avoid blind retries of non-idempotent calls |
| 503 | `asset_storage_not_configured` / `artifact_write_failed` | R2 is not configured or the write failed for `artifact` mode; no charge, reservation released; use `output: "stream"` or retry |

The authoritative error catalog is the upstream Open API documentation at https://pdfpost.app/docs.

---

## 6. Configuration

### 6.1 Environment variables (server side only)

| Variable | Default | Description |
| :--- | :--- | :--- |
| `PDFPOST_API_BASE_URL` | `https://api.pdfpost.app/api/v1` | Upstream API base URL. A bare origin is normalized to `/api/v1`. Must be http(s) with no credentials or query string. |
| `PDFPOST_MCP_UPSTREAM_TIMEOUT_MS` | `60000` | Timeout for one upstream request (5000–600000 ms), covering connection and body read. Raise the client's tool timeout for large renders. |
| `PDFPOST_MCP_CORS_ORIGINS` | empty | Comma-separated browser origins allowed to call the endpoint. Empty rejects any request with an `Origin` header; `*` allows all. |
| `PDFPOST_MCP_MAX_BODY_BYTES` | `37748736` (36 MiB) | Maximum MCP request body size (1024–64 MiB). Batch render payloads can reach 32 MiB. |
| `NEXT_TELEMETRY_DISABLED` | — | Set to `1` in production. |

> **API keys are not server environment variables.** They are read from each MCP request's `Authorization` / `X-PDFPost-API-Key` header and are never written to Docker images or Git.

> Neither `render_pdf` output mode needs extra environment variables: `stream` passes PDF bytes through, and `artifact` passes through the upstream R2 link. The server has no artifact directory, TTL, or public URL settings, and no `/api/artifacts` route.

### 6.2 HTTP behavior

- `POST /api/mcp` (plus the rewrite alias `POST /mcp`): MCP Streamable HTTP with `enableJsonResponse: true` and no `Mcp-Session-Id`. The route's `maxDuration = 600` matches the upstream timeout ceiling; serverless platforms such as Vercel may enforce a lower limit, so standalone or Docker self-hosting is recommended for production.
- `GET` / `DELETE /api/mcp`: `405` (no SSE stream; stateless sessions cannot be terminated).
- `OPTIONS /api/mcp`: `204` according to the CORS configuration.
- `/api/artifacts/*`: does not exist (404). Sync render `downloadUrl` links come directly from the upstream R2 and do not pass through the MCP server.
- `GET /healthz`: health check (does not call the upstream and leaks no configuration).
- `GET /`: service description JSON.
- JSON responses generated by the service include `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` (except Next.js default 404 pages).

---

## 7. Security design

| Area | Control |
| :--- | :--- |
| API key | Per-request `Authorization` / `X-PDFPost-API-Key`; never persisted, logged, or included in error text; upstream redirects disabled; key format validated up front; no OAuth/cookie session |
| Tenant isolation | Fully delegated to the upstream API key's `workspace_id` and scope checks; no cache or session is shared across keys |
| Artifact links | Sync render `downloadUrl` is an R2 presigned URL issued by PDFPost (15 minutes); the MCP server only checks that it is a non-empty http(s) address and passes it through unchanged — no proxying, disk writes, or rewriting; `artifact` mode does not return an embedded PDF |
| Browser / CSRF | No cookies, no browser session; CORS rejects any `Origin` by default; when enabled it echoes the allowlist and sets `Vary: Origin` |
| Request surface | POST JSON-RPC only; configurable body limit; upstream timeout covers connect and body read; `redirect: 'error'`; no arbitrary URL proxy; client disconnect aborts the upstream call (`request.signal`) |
| Boundaries | No publish/enable/disable/delete tools; no console cookie endpoints; no internal APIs; no local file writes |
| Logging | stderr/Next logs record tool names and error messages only; no keys, `Authorization` headers, or payload bodies; `requestId` enables audit correlation |
| Data minimization | Tools forward only the caller-supplied `data`/`layout`; template content is not persisted server side; rendered artifacts are not stored (`stream` forwards bytes in memory; `artifact` returns only the upstream URL) |

If you expose the service publicly: terminate TLS, restrict admin access, configure `PDFPOST_MCP_CORS_ORIGINS` (only if browsers need direct access), run as a dedicated low-privilege user, set request body limits and rate limits, and monitor 4xx/5xx responses and upstream 429s.

---

## 8. Project layout

```text
pdfpost-mcp/
├── src/
│   ├── app/
│   │   ├── api/mcp/route.ts             # Streamable HTTP MCP entry (stateless)
│   │   ├── healthz/route.ts
│   │   └── route.ts                     # Service description
│   ├── lib/
│   │   ├── api-key.ts                   # ppk_ format validation / header extraction
│   │   ├── config.ts                    # Environment parsing, URL normalization, process cache
│   │   ├── version.ts
│   │   └── mcp/
│   │       ├── api-client.ts            # Upstream HTTP client, timeout/abort, error and header parsing
│   │       ├── context.ts               # Per-request ToolContext + upstream client
│   │       ├── http-utils.ts            # CORS / response headers / JSON errors
│   │       ├── instructions.ts          # MCP server instructions
│   │       ├── result.ts                # JSON/error/hint formatting
│   │       ├── server.ts                # createPdfpostMcpServer
│   │       └── tools/                   # 31 tools (workspace/pdf/email/render/deliver/jobs)
├── tests/                               # Vitest unit/protocol tests
├── scripts/e2e-http.mjs                 # E2E: real Next server + mock upstream + SDK client
├── docs/clients.md                      # Harness client configuration (remote HTTP only)
├── Dockerfile / docker-build.sh / .dockerignore
├── .env.example
├── agents.md
└── README.md
```

---

## 9. Development and verification

```bash
npm run typecheck     # tsc --noEmit
npm test              # Vitest: config, API key, API client, CORS, 31 tool routes, render delivery (stream/artifact), cancellation
npm run build         # next build (standalone)
npm run test:e2e      # rebuild and run scripts/e2e-http.mjs
```

`scripts/e2e-http.mjs` starts:

1. a local mock PDFPost upstream (implementing workspace/overview/templates/validate/render/batch/deliver and checking the received `Authorization`, `X-PDFPost-Source: mcp`, and `User-Agent`; `/render` returns PDF bytes or mock R2 JSON depending on the request `output`);
2. the real Next standalone server (temporary port, temporary TMPDIR, explicit CORS; no artifact directory or public URL configuration);
3. the official MCP SDK client over Streamable HTTP, verifying the 31 tools, successful calls, error passthrough, the default `stream` render (embedded PDF, upstream body includes `output: "stream"`), `artifact` mode passing through the mock R2 `downloadUrl` plus `resource_link` (upstream body includes `output: "artifact"`, no MCP-hosted URL, no PDF written to disk), `/api/artifacts/*` returning 404, client disconnect cancelling the upstream, CORS allowed origins, the fallback key, and the health endpoint.

Testing notes:

- Unit tests never touch the real network; `fetch` is injected via mocks and the MCP protocol uses the SDK's `InMemoryTransport`.
- Upstream field names and constraints follow the public Open API documentation at https://pdfpost.app/docs.

---

## 10. Deployment

```bash
# Build and run locally
npm run build
PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
npm start

# Or run standalone server.js
PORT=3001 HOSTNAME=0.0.0.0 \
PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
node .next/standalone/server.js
```

Docker:

```bash
./docker-build.sh pdfpost-mcp v0.1
docker run --rm -p 3001:3001 \
  -e PDFPOST_API_BASE_URL=https://api.pdfpost.app/api/v1 \
  pdfpost-mcp:v0.1
```

- The container runs as the non-root `nextjs` user and needs no writable artifact directory.
- Multiple replicas: the service is fully stateless, stores no artifacts, needs no shared volume, and any replica can serve any MCP request.
- Reverse proxy: forward `Host`/`X-Forwarded-*` as usual; set the request body limit to at least 36 MiB (batch payloads can reach 32 MiB).
- Health check: `GET /healthz` does not call the upstream and still returns 200 when the upstream is down; actual calls surface `upstream_*` errors in the tool result.
- Network egress: the MCP server must reach `PDFPOST_API_BASE_URL`. Clients access `downloadUrl` links (sync artifact and batch ZIP) on the upstream R2 directly; the MCP server needs neither proxying nor R2 access.
- Public domain: use `https://mcp.pdfpost.app` (or your own domain) with TLS, rate limiting/WAF, and log redaction.

---

## 11. Known limitations and roadmap

- **Streamable HTTP only (POST, JSON responses).** No SSE, no stdio, no local npm client. Old clients that only support local stdio cannot connect directly. `render_pdf` defaults to `stream`, which returns an MCP embedded resource; clients that do not consume embedded resources should pass `output: "artifact"` explicitly or use a batch job.
- **No OAuth.** The only credential is the PDFPost API key; there is no browser authorization, dynamic client registration, or token refresh.
- **API keys pass through the hosted service.** This is the trust boundary of the hosted model; the privacy/security terms and website must explain that keys are forwarded in memory only and never persisted.
- **Upstream artifact mode.** `POST /api/v1/render` with `output: "artifact"` returns an upstream R2 artifact (24-hour object, 15-minute presigned URL; 503 if R2 is not configured or the write fails). The MCP server only passes through the upstream `downloadUrl`; it stores no PDFs and hosts no download URLs. If R2 is not configured upstream, use `output: "stream"`.
- **Batch downloads.** Batch ZIPs are served by PDFPost R2 (15-minute presigned URL, 24-hour object); the MCP server does not copy them.
- **No tool `outputSchema`.** Outputs carry only `structuredContent` to stay compatible with upstream DTO evolution. If a strict output contract is needed later, add `outputSchema` per tool and pin a version.
- **Upstream contract drift.** Request fields in this repository are aligned with the current PDFPost implementation. New upstream fields or endpoints require matching updates to the tools and tests.
- **Security boundaries follow the upstream.** Publishing, enabling, disabling, and deleting drafts are console-only; MCP provides no bypass.

---

## 12. References

- **Site:** https://pdfpost.app
- **Documentation:** https://pdfpost.app/docs
- **Hosted MCP endpoint:** https://mcp.pdfpost.app/api/mcp
- **Privacy Policy:** https://pdfpost.app/en-US/privacy
- **Terms of Service:** https://pdfpost.app/en-US/terms
- **Agent Skill (use with MCP):** https://github.com/pdfpost/pdfpost-skill
- MCP client setup: [docs/clients.md](./docs/clients.md)
- Development guide: [agents.md](./agents.md)

---

*This repository is the deployment repository for the PDFPost managed MCP service. It is licensed under the MIT License; see [LICENSE](./LICENSE).*
