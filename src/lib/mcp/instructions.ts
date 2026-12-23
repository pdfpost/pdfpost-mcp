export const SERVER_INSTRUCTIONS = `PDFPost MCP exposes the PDFPost Open API (/api/v1) to AI harnesses:
workspace/overview, PDF + email template discovery and draft authoring, SVG preview,
validation, synchronous/batch PDF rendering, single/batch email delivery, logs, and jobs.
All 28 tools call the same public API with the caller's ppk_ API key and are attributed to source "mcp" (agent).

Start here
- Call get_workspace first to confirm the plan, quota, entitlements, and which scopes the key has.
- Typical PDF flow: list_pdf_templates (status=enabled for renderable templates; status=all to see drafts) -> get_pdf_template for the full inputSchema -> validate_render -> render_pdf or render_pdf_batch -> get_job for batch results.
- Typical email flow: list_email_templates -> get_email_template -> deliver_email or deliver_email_batch -> get_job (poll with backoff).
- ID naming convention: all PDF template and render tools take and return templateId; all email template and delivery tools take and return emailTemplateId; PDF attachment slots inside email templates and deliveries use pdfTemplateId.
- For templates without an active version, use get_pdf_template_version / get_email_template_version and preview_pdf_template_version while authoring drafts.
- Persistent template images: call create_pdf_template_asset_upload_token (static image/webp or image/svg+xml, <= 5 MiB) -> PUT raw image bytes to uploadUrl with exact requiredHeaders (120s TTL) -> call confirm_pdf_template_asset_upload -> reference returned assetRef (asset:<sha256>) inside PDF template drafts. Inline data: URLs are completely forbidden in PDF template layout, variables.*.default, and sampleData (422 template_schema_invalid / inline_data_url_forbidden); always use asset:<sha256> or builtin:<slug>/<rel>.

Hard boundaries (Open API)
- Writes are DRAFT-ONLY. create_*_template creates an unlaunched template plus its initial draft; create_*_version and update_*_draft only touch draft versions. The Open API cannot publish, enable, disable, delete, duplicate, delete assets, or change routing metadata; a human must do those in the PDFPost console. A template may have at most one draft at a time (409 draft_already_exists).
- render_pdf, render_pdf_batch, validate_render, and deliver_* require an enabled template with a published active version (drafts are rejected).
- Email tools need the email scope and a Pro+ plan; Free returns 403 plan_email_not_supported. Missing scopes return 403 insufficient_scope with requiredScope.
- Scope map: workspace:read -> get_workspace; workspace:overview -> get_overview; templates:read -> template reads/get/preview + validate; templates:write -> template drafts + persistent template asset upload (create_pdf_template_asset_upload_token / confirm_pdf_template_asset_upload, 30/min/workspace; asset deletion remains console-only); render -> validate/render/batch-token/jobs(batch_render); email -> deliver*/jobs(delivery); logs:read -> template logs.

PDF delivery and costing
- render_pdf is synchronous and consumes 1 PDF quota per document. output defaults to "stream": the PDF is returned directly as an MCP embedded resource (application/pdf, base64) plus metadata, with no server storage or URL. output="artifact" asks PDFPost for an upstream R2 artifact: the result preserves PDFPost's JSON (downloadUrl, downloadFilename, artifactBytes, artifactExpiresAt, ...) and adds an MCP resource_link; the downloadUrl is a short-lived upstream R2 presigned URL, so fetch it before it expires. The MCP server stores no PDFs and hosts no download URL. Use artifact when the client needs a URL.
- render_pdf_batch and deliver_* return 202 + jobId. Poll get_job until terminal status; completed batch renders expose a short-lived ZIP downloadUrl.
- For retried billed calls, pass an idempotencyKey and reuse the exact same key and payload (24h replay where supported). validate_render and previews consume no PDF quota; previews are limited to 30/hour/workspace.
- Limits: plan rate limit per workspace (429 carries retryAfterSecs), logs <= 100 rows clipped to plan retention, versions <= 25, attachments <= 10, recipients cc <= 10, batch size plan-dependent (Free 10 / Pro 100 / Business 200), member write/admin limits apply to console only.

PDF template authoring (Scene JSON v2)
- PDF template strings and render_pdf_batch filenameRule use the controlled Shopify Liquid subset (Tier 1 + Tier 2): {{ expr | filter }}, {% if %}/{% elsif %}/{% else %}/{% endif %}, {% unless %}, {% case %}/{% when %}, {% assign %}, {% for %}/{% break %}/{% continue %}/forloop.*, whitespace control ({{- -}}, {%- -%}), comments ({% comment %}, {% # ... %}), and 33 built-in filters (upcase, downcase, capitalize, strip, lstrip, rstrip, replace, remove, append, prepend, truncate, slice, split, default, round, floor, ceil, abs, plus, minus, times, divided_by, modulo, number, join, size, first, last, map, compact, sort, reverse, date).
- Liquid truthiness: only nil/null and false are falsy in {% if %}/{% unless %}/and/or ("" and 0 are truthy—use != blank for optional strings and != 0 for numeric guards). Element visible pruning treats null, false, 0, NaN, blank/"false" strings, [], and {} as falsy ("0" is truthy).
- Closed static schema: PDF variables allow only string, number, boolean, image, color, and array (no dynamic object). maxLength/itemMaxLength are 1..=1024 and non-image bound strings are capped at 1,024 UTF-8 bytes (1 KiB); image src bindings allow up to 512 KiB, and inline data: URLs are forbidden in saved template layout, variable defaults, and sampleData (use asset:<sha256> or builtin:<slug>/<rel>). Email templates use simple {{var}}/{{nested.path}} placeholder interpolation only (no Liquid tags or filters).

Errors and data handling
- Tool failures return isError=true with structured JSON: error, message, httpStatus, optional requestId, requiredScope, retryAfterSecs, rateLimit, and a hint when one is available. Read the hint, fix the payload or scope, and only retry after honoring retryAfterSecs.
- Never ask the user to paste an API key into the conversation; the hosted MCP endpoint authenticates each request with 'Authorization: Bearer ppk_...' (configured in MCP client headers). There is no OAuth flow.
- Only send the data required for rendering/delivery. Template layouts and sampleData can be large; fetch only what you need and do not echo secrets or unnecessary PII.`;
