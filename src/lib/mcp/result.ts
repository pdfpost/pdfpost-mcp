import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  PdfpostApiError,
  PdfpostTransportError,
  type UpstreamMeta,
} from './api-client';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** A local tool failure that is not an upstream API error (bad path, file IO, etc.). */
export class McpToolError extends Error {
  readonly code: string;
  readonly details?: Record<string, unknown>;

  constructor(code: string, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'McpToolError';
    this.code = code;
    this.details = details;
  }
}

function metaLine(meta: UpstreamMeta): string {
  const parts: string[] = [];
  if (meta.requestId) parts.push(`requestId=${meta.requestId}`);
  if (meta.rateLimit) {
    const { limit, remaining, reset } = meta.rateLimit;
    const values = [
      remaining !== undefined ? `remaining=${remaining}` : undefined,
      limit !== undefined ? `limit=${limit}` : undefined,
      reset !== undefined ? `reset=${reset}s` : undefined,
    ].filter(Boolean);
    if (values.length > 0) parts.push(`rateLimit(${values.join(', ')})`);
  }
  if (meta.retryAfterSecs !== undefined) parts.push(`retryAfter=${meta.retryAfterSecs}s`);
  return parts.join(' · ');
}

export function pdfpostResultMeta(meta: UpstreamMeta): Record<string, unknown> {
  return { pdfpost: { ...meta } };
}

/** Formats a successful JSON response as human-readable text plus structured content. */
export function jsonResult(data: unknown, meta: UpstreamMeta): CallToolResult {
  const prefix = metaLine(meta);
  const json = JSON.stringify(data, null, 2);
  const result: CallToolResult = {
    content: [{ type: 'text', text: prefix ? `${prefix}\n${json}` : json }],
    _meta: pdfpostResultMeta(meta),
  };
  if (isRecord(data)) result.structuredContent = data;
  return result;
}

interface ErrorHintContext {
  code: string;
  status?: number;
  body: Record<string, unknown>;
}

function errorHint({ code, status, body }: ErrorHintContext): string | undefined {
  switch (code) {
    case 'unauthorized':
      return 'Send a PDFPost API key as `Authorization: Bearer ppk_...` on the MCP request.';
    case 'invalid_api_key':
      return 'The API key is unknown. Check that it belongs to this PDFPost deployment and has not been deleted.';
    case 'api_key_revoked':
      return 'This API key was revoked or its workspace was deleted. Use another active API key.';
    case 'api_key_expired':
      return 'This API key has expired. Create a new key in the PDFPost console.';
    case 'insufficient_scope': {
      const required = typeof body.requiredScope === 'string' ? body.requiredScope : 'the required scope';
      return `Add scope \`${required}\` to this API key in the PDFPost console, or use a key that has it.`;
    }
    case 'plan_email_not_supported':
      return 'Email templates and delivery require a Pro or Business plan. Upgrade in the PDFPost console.';
    case 'rate_limit_exceeded':
    case 'preview_rate_limit_exceeded': {
      const retry = typeof body.retryAfterSecs === 'number' ? body.retryAfterSecs : undefined;
      return retry !== undefined
        ? `Wait ${retry} second(s) before retrying; do not loop immediately.`
        : 'Wait for the rate-limit window to reset before retrying.';
    }
    case 'draft_already_exists':
      return 'A draft already exists. Update that draft, or publish/delete it in the console before creating a new one.';
    case 'template_version_not_draft':
      return 'Only draft versions can be changed through the Open API. Create a new draft version first.';
    case 'template_disabled':
      return 'Rendering and validation require an enabled template with a published active version. A human must publish it in the console.';
    case 'not_found':
      return 'The resource does not exist in this workspace. List templates/jobs again and re-check the id.';
    case 'invalid_template_params':
    case 'invalid_render_params':
      return 'Fix the parameter values described above; no quota was consumed for a validation failure.';
    case 'template_schema_invalid': {
      const errs = Array.isArray(body.errors) ? body.errors : [];
      const hasInlineDataUrl = errs.some(
        (e) => isRecord(e) && e.code === 'inline_data_url_forbidden',
      );
      if (hasInlineDataUrl) {
        return 'Inline `data:` URLs are forbidden in PDF template layout, variable defaults, and sampleData. Upload static image/webp or image/svg+xml (<= 5 MiB) via create_pdf_template_asset_upload_token + confirm_pdf_template_asset_upload and reference `asset:<sha256>` (or `builtin:<slug>/<rel>`), then retry; no quota was consumed.';
      }
      return 'Fix the static validation errors reported in `errors` (Scene JSON v2 schema, controlled Shopify Liquid syntax, computed formulas, maxLength <= 1024, no dynamic object types, no inline `data:` URLs) and retry; no quota was consumed.';
    }
    case 'schema_validation_failed':
      return 'Fix the data fields reported in `fields`/`errors`, then retry; schema validation failures consume no quota.';
    case 'variable_schema_conflict':
      return 'An email variable conflicts with an attachment variable of the same name. Rename it or map the attachment data with the attachment slot `dataPath`.';
    case 'batch_limit_exceeded':
      return 'Reduce the number of data objects/recipients to at most the plan maxBatchSize (check get_workspace entitlements.maxBatchSize) and retry.';
    case 'quota_exceeded':
    case 'template_quota_exceeded':
    case 'mail_channel_quota_exceeded':
      return 'The workspace quota is exhausted for the current cycle. Check get_workspace quota or upgrade before retrying.';
    case 'attachment_pdf_not_published':
      return 'Each attachment PDF template must be enabled and have a published active version. Publish it in the console, or omit the attachment/pdfVersionId.';
    case 'attachments_size_exceeded':
      return 'Rendered PDF attachments exceed the 18 MiB combined limit. Reduce attachment count/size or simplify the PDFs.';
    case 'recipient_limit_exceeded':
      return 'A single delivery allows at most 11 recipients total (to + up to 10 cc). Split the delivery or use deliver_email_batch.';
    case 'invalid_deliver_routing':
      return 'Set only one of channelId or routingRuleId; pass neither to use the email template routing binding.';
    case 'email_template_disabled':
    case 'email_template_has_no_active_version':
      return 'Delivery requires the email template to be enabled with a published active version; a human must publish it in the console.';
    case 'email_template_routing_required':
      return 'Bind the email template to a mail channel or routing rule in the console before delivering.';
    case 'template_version_not_published':
      return 'Render requires an active/published version. Omit versionId to use the active version, or use a published version id.';
    case 'template_has_no_active_version':
      return 'The PDF template has no published active version; publish one in the console before rendering/validating.';
    case 'typst_inline_forbidden':
      return 'Inline typst/scene payloads are forbidden on the Open API; reference a published templateId instead.';
    case 'render_batch_token_invalid':
      return 'The batchToken is missing/invalid or does not belong to this workspace. Call create_render_batch_token again and use the returned token.';
    case 'temp_asset_invalid_webp':
    case 'temp_asset_etag_mismatch':
    case 'temp_asset_too_large':
    case 'temp_asset_protocol_forbidden':
      return 'Temporary images must be uploaded through create_render_batch_token as static image/webp or image/svg+xml (<=5 MiB / 5242880 bytes) with the exact headers/ETag, and referenced via tmp:{batchId}/{fileId}.{webp|svg}.';
    case 'render_timeout':
    case 'render_failed':
      return 'The render failed or timed out upstream. Check the template/data and retry with an idempotencyKey if appropriate.';
    case 'asset_invalid_format':
      return 'Use a supported image MIME type (static image/webp or image/svg+xml) and ensure the uploaded bytes match the declared contentType and contentLength.';
    case 'asset_too_large':
      return 'Template assets allow up to 5 MiB (5242880 bytes) for both image/webp and image/svg+xml. Compress or resize the image and retry.';
    case 'asset_upload_token_invalid':
      return 'The uploadToken is invalid, expired (120s TTL), from another channel, or issued by a different API key/workspace. Call create_pdf_template_asset_upload_token again.';
    case 'asset_upload_not_found':
      return 'No object was found at the staging uploadUrl. PUT the raw image bytes with the exact requiredHeaders before calling confirm_pdf_template_asset_upload.';
    case 'asset_not_found':
      return 'The referenced asset:<sha256> does not exist in this workspace (or was deleted). Upload it with create_pdf_template_asset_upload_token and confirm_pdf_template_asset_upload first.';
    case 'asset_storage_not_configured':
      return 'The PDFPost API deployment has no R2 object storage configured for artifacts or persistent template assets. For render_pdf use output="stream", or ask the operator to configure R2.';
    case 'artifact_write_failed':
      return 'PDFPost rendered the PDF but could not store the artifact; the quota reservation was released. Retry (prefer an idempotencyKey) or use output="stream".';
    default:
      if (status === 401) return 'Check the PDFPost API key.';
      if (status === 403) return 'The API key or plan is not permitted to perform this action.';
      if (status === 429) return 'Slow down and honor retryAfterSecs before retrying.';
      return undefined;
  }
}

/** Formats a non-2xx PDFPost API response as an MCP tool error (`isError: true`). */
export function apiErrorResult(error: PdfpostApiError): CallToolResult {
  const meta = error.meta;
  const bodyRecord = isRecord(error.body)
    ? error.body
    : { error: error.code, message: error.message };
  const hint = errorHint({ code: error.code, status: error.status, body: bodyRecord });

  const structured: Record<string, unknown> = {
    ...bodyRecord,
    httpStatus: error.status,
  };
  if (meta.requestId && !('requestId' in structured)) structured.requestId = meta.requestId;
  if (meta.rateLimit) structured.rateLimit = meta.rateLimit;
  if (meta.retryAfterSecs !== undefined) structured.retryAfterSecs = meta.retryAfterSecs;
  if (hint) structured.hint = hint;

  const headerParts = [`HTTP ${error.status}`, error.code];
  if (meta.requestId) headerParts.push(`requestId=${meta.requestId}`);
  const lines = [`PDFPost API error (${headerParts.join(', ')})`];
  if (metaLine(meta) && !meta.requestId) lines.push(metaLine(meta));
  if (hint) lines.push(`hint: ${hint}`);
  lines.push(JSON.stringify(structured, null, 2));

  return {
    isError: true,
    content: [{ type: 'text', text: lines.join('\n') }],
    structuredContent: structured,
    _meta: pdfpostResultMeta(meta),
  };
}

/** Formats a transport failure (timeout, network, invalid response) as an MCP tool error. */
export function transportErrorResult(error: PdfpostTransportError, toolName: string): CallToolResult {
  const retryable = error.kind !== 'aborted';
  const hint =
    error.kind === 'timeout'
      ? 'The upstream call timed out. Retry once; for large renders, raise PDFPOST_MCP_UPSTREAM_TIMEOUT_MS and the client tool timeout together.'
      : error.kind === 'network'
        ? 'Check that the PDFPost API is reachable from the MCP server, then retry. Avoid blind retries for non-idempotent submissions.'
        : error.kind === 'aborted'
          ? 'The call was cancelled; it may or may not have reached PDFPost. Check jobs before retrying billed submissions.'
          : 'The PDFPost API returned an unexpected response. Check PDFPOST_API_BASE_URL and the API deployment.';
  const structured: Record<string, unknown> = {
    error: `upstream_${error.kind}`,
    message: error.message,
    tool: toolName,
    retryable,
    hint,
  };
  if (error.meta) {
    structured.httpStatus = error.meta.httpStatus;
    if (error.meta.requestId) structured.requestId = error.meta.requestId;
  }
  const text = [
    `PDFPost MCP transport error (${error.kind}) in ${toolName}`,
    `hint: ${hint}`,
    JSON.stringify(structured, null, 2),
  ].join('\n');
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: structured,
    ...(error.meta ? { _meta: pdfpostResultMeta(error.meta) } : {}),
  };
}

/** Formats a local MCP-level failure as a tool error. */
export function toolErrorResult(error: McpToolError): CallToolResult {
  const structured: Record<string, unknown> = {
    error: error.code,
    message: error.message,
    ...(error.details ?? {}),
  };
  const text = [
    `PDFPost MCP error (${error.code})`,
    error.message,
    JSON.stringify(structured, null, 2),
  ].join('\n');
  return {
    isError: true,
    content: [{ type: 'text', text }],
    structuredContent: structured,
  };
}

/**
 * Runs a tool body and maps all expected failure types to MCP `isError` results,
 * so agents can inspect structured errors and self-correct instead of receiving
 * an opaque JSON-RPC failure.
 */
export async function runTool(toolName: string, fn: () => Promise<CallToolResult>): Promise<CallToolResult> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof PdfpostApiError) return apiErrorResult(error);
    if (error instanceof PdfpostTransportError) return transportErrorResult(error, toolName);
    if (error instanceof McpToolError) return toolErrorResult(error);
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[pdfpost-mcp] unexpected error in tool ${toolName}: ${message}`);
    return toolErrorResult(
      new McpToolError('internal_error', 'Unexpected error while running the tool. Check server logs for details.'),
    );
  }
}
