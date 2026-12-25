# PDFPost MCP Client Setup Guide (Hosted Service)

PDFPost MCP is a **hosted remote Streamable HTTP service**. It does not provide a local stdio mode or OAuth. Every client connects to the same MCP endpoint over HTTPS and sends its own PDFPost API key in the request headers.

Replace `https://mcp.pdfpost.app` and `ppk_...` below with your actual domain and real key. **Never commit a real API key to a repository or shared configuration.** Syntax checked on 2026-12-19.

## Connection details

| Item | Value |
| --- | --- |
| Endpoint | `POST https://mcp.pdfpost.app/api/mcp` (local/test: `http://<host>:3001/api/mcp`; alias `/mcp`) |
| Transport | Streamable HTTP (stateless, JSON responses); `GET`/`DELETE` return 405; no SSE |
| Auth | `Authorization: Bearer <ppk_...>` (fallback header `X-PDFPost-API-Key: ppk_...`); **no OAuth** |
| Client compatibility | Any harness that supports Streamable HTTP and custom request headers; stdio-only clients cannot connect |

- API key format: `ppk_` + 43 base64url characters, 47 characters total. Create keys in the PDFPost console under Settings → API Keys and select only the scopes you need.
- The server automatically adds `X-PDFPost-Source: mcp` and `User-Agent: PDFPost-MCP/<version>` to every upstream request, so PDFPost analytics classify the traffic as an `agent` source; clients do not need to set these headers.
- Tool names have no prefix (`get_workspace`, `render_pdf`, and so on — 31 tools total). In DSH, Claude Code, Codex, and similar clients they usually appear as `mcp__pdfpost__<tool>`.
- `render_pdf` defaults to `output: "stream"`: the PDF is returned as an MCP embedded resource (`application/pdf`, base64) with no URL. Clients such as DSH that do not consume embedded resources should pass `output: "artifact"` to get a short-lived upstream PDFPost R2 `downloadUrl` (plus a `resource_link`), or use `render_pdf_batch` to get an upstream R2 ZIP link. The MCP server stores no PDFs and hosts no download links.
- Browser-origin requests are rejected by CORS by default (`403 forbidden_origin`). If you really need a browser client, configure `PDFPOST_MCP_CORS_ORIGINS` on the server. CLI/harness clients send no `Origin` and are unaffected.
- The service does not offer OAuth; do not configure an `oauth` field. OAuth and the `Authorization` header cannot be used together.

## DeepSeek Harness (DSH)

Use `@deepseek-ai/dsh-mcp-client`. Merge the `- insert:` entry below into your profile configuration: `$DSH_HOME/profiles/<name>/cordis.patch.yml` (that profile only) or `$DSH_HOME/cordis.patch.yml` (all profiles on this machine). You can also save it as an overlay file and load it temporarily with `dsh web --patch <file>` (`DSH_HOME` defaults to `~/.dsh`).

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

- `headers` are sent with every MCP request. When using `${credential:REF}`, you must also set `expandTemplates: true`; otherwise the template string is sent verbatim and the upstream returns 401. `REF` must match `[A-Za-z_][A-Za-z0-9_]*`.
- Template references rely on the loaded local credentials provider (included in the default composition). It resolves `PDFPOST_API_KEY` in this order: credentials file → DSH startup environment → project `.env` → `$DSH_HOME/.env`. You can store the key under `refs:` in `~/.dsh/.credentials.yaml` or run `export PDFPOST_API_KEY=...` before starting DSH (the startup environment is captured at launch; exporting afterwards has no effect).
- Do not add an `oauth` field. OAuth cannot be configured alongside the `Authorization` header; DSH rejects that combination.
- Optional: `startupTimeoutMs`, `toolLoading: on-demand`; `failOnStartupError: true` makes a failed first connection fail immediately.

## Claude Code

```bash
# Streamable HTTP (--header can be repeated; the key is read from the environment)
claude mcp add --transport http pdfpost "https://mcp.pdfpost.app/api/mcp" \
  --header "Authorization: Bearer $PDFPOST_API_KEY"
```

- By default the command writes to local scope (current project, `~/.claude.json`). Add `--scope project` to write a shared `.mcp.json` at the project root.
- Remote entries in a project `.mcp.json` must have `"type": "http"` (or the alias `"streamable-http"`) and can reference `${PDFPOST_API_KEY}` in `headers` (supports `${VAR}` and `${VAR:-default}`).
- No stdio command is provided; do not configure `command` or `args`.

## Codex CLI

Configuration goes in `~/.codex/config.toml` (global) or a trusted project's `.codex/config.toml`:

```toml
[mcp_servers.pdfpost]
url = "https://mcp.pdfpost.app/api/mcp"
bearer_token_env_var = "PDFPOST_API_KEY"  # reads the env var and sends Authorization: Bearer <value>
# Alternative (keep in local private config only; never commit keys):
# http_headers = { "Authorization" = "Bearer ppk_..." }
# env_http_headers = { "Authorization" = "PDFPOST_AUTH_HEADER" }
```

- `bearer_token_env_var` reads the Codex process environment. Export the variable before starting Codex or the connection will fail (`codex mcp list` shows configured servers).
- Optional: `enabled = true`, `required = true`, `startup_timeout_sec = 20`, `tool_timeout_sec = 60`.
- The service does not offer OAuth; do not configure OAuth-related fields.

## Cursor

Configuration file: project `.cursor/mcp.json` or global `~/.cursor/mcp.json` (project-level entries take precedence for the same name):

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

- Cursor supports `${env:NAME}` in `url` and `headers` (if unset it expands to an empty string, causing a 401). Remote entries need only `url` and `headers`; do not configure OAuth or `auth`.
- No `command`/`args` needed.

## VS Code

Use `.vscode/mcp.json` (project) or the profile's `mcp.json` with a top-level `servers` object; prompt for the key with `inputs`:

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

- `servers` is the VS Code editor-hosted (Local harness) format, now marked deprecated (Local harness is scheduled for removal in 2027-02); existing configurations still work. Newer native Copilot configuration reads `mcpServers` from `.mcp.json` / `~/.copilot/mcp-config.json` (portable format, `"type": "http"`, `${PDFPOST_API_KEY}` in `headers`, `inputs` not applicable).
- This service supports remote HTTP only; no `"type": "stdio"` entry is needed.

## Cline

Configuration file: IDE panel MCP Servers → Configure MCP Servers, or the CLI file `~/.cline/data/settings/cline_mcp_settings.json`, with a top-level `mcpServers` object:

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

- Remote entries must explicitly set `"type": "streamableHttp"`. Omitting it falls back to legacy SSE, which this service does not support and which will fail.
- Cline's documentation does not currently describe environment-variable interpolation in `headers`, so keep the settings file private and permission-restricted.

## Windsurf (now Devin Desktop)

Configuration file: `~/.config/devin/mcp_config.json` or `.devin/mcp_config.json` (the legacy path `~/.codeium/windsurf/mcp_config.json` is still supported), with a top-level `mcpServers` object:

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

- Always use `url` (not the legacy `serverUrl` field): Cascade recognizes both, but Devin Local only accepts `url`.
- Cascade supports `${env:NAME}` / `${file:...}` in `headers` (if unset they expand to empty strings, causing a 401). For Devin Local, keep personal keys in an uncommitted `.devin/mcp_config.local.json`.

## Security and troubleshooting

- **Key management.** Prefer each client's env/credential references (DSH `${credential:...}` + `expandTemplates: true`, Claude `${VAR}`, Cursor/Windsurf `${env:NAME}`, Codex `bearer_token_env_var`/`env_http_headers`, VS Code `inputs`/`${VAR}`). Where references are not available (Cline `headers`, Codex `http_headers`), keep keys in local private configuration (`chmod 600`) and never commit them or paste them into chat.
- **Key trust boundary.** In hosted mode the API key transits the PDFPost MCP service (TLS, memory-only forwarding, no logging, upstream redirects disabled). If the product must keep keys away from the hosted service, that needs a separate evaluation; this service does not currently offer a local stdio alternative.
- **API key scopes.** Every key automatically includes `workspace:read` and at least one business scope. Select as needed: `render` (rendering, batch, upload slots, job queries; `validate_render` accepts `render` or `templates:read`), `templates:read` (template/version reads and previews), `templates:write` (draft creation and updates), `logs:read` (template logs), `workspace:overview` (`get_overview`). `email` is used by `deliver_email*` and requires a Pro+ plan; email template reads/writes use `templates:*` plus Pro+. A missing scope returns upstream `403 insufficient_scope`.
- **Common errors.** `401`: check that `Authorization: Bearer ppk_...` is 47 characters with no whitespace and that the key is not revoked or expired. `403 insufficient_scope`: add the scope. `403 forbidden_origin`: a browser-origin request was rejected by CORS; call from a CLI or server instead. `429 rate_limit_exceeded`: back off per `Retry-After` (workspace RPM: Free 20 / Pro 45 / Business 90).
- **Verifying the connection.** Use `claude mcp list`, `codex mcp list`, or check for tools such as `mcp__pdfpost__get_workspace` in DSH. If it fails, first confirm that `https://mcp.pdfpost.app/api/mcp` is reachable from the client network and that the key is valid and has the required scopes.
- **Artifact downloads.** `render_pdf` defaults to `output="stream"` and returns an embedded PDF with no `downloadUrl`. With `output="artifact"`, the returned `downloadUrl` is a PDFPost upstream R2 presigned link (15 minutes by default, artifact 24 hours), downloadable without an API key, so treat it as a short-lived capability credential and do not share it publicly. The MCP server only passes the link through; it does not host, proxy, or store it (there is no `/api/artifacts`). Batch job ZIPs are likewise served directly by PDFPost R2 via short-lived download links.
