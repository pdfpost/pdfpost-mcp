import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import type { ApiPdfResponse, RateLimitInfo, UpstreamMeta } from '../api-client';
import { McpToolError, pdfpostResultMeta } from '../result';

export interface RenderResultOptions {
  templateId: string;
  requestedVersionId?: string;
}

export interface RenderStreamMeta {
  filename: string;
  templateId: string;
  templateVersionId: string | null;
  pageCount: number | null;
  renderMs: number | null;
  pdfBytes: number;
  billedPdf: number | null;
  idempotentReplay: boolean;
  delivery: 'embedded_resource';
  embeddedPdf: true;
  requestId?: string;
  rateLimit?: RateLimitInfo;
  [key: string]: unknown;
}

/** Limits a filename to a safe single path segment for display and resource URIs. */
export function sanitizePdfFilename(raw: string | undefined, fallback = 'document.pdf'): string {
  const base = (raw ?? '').trim().replace(/^.*[\\/]/, '');
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?\\/]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return fallback;
  const withExt = /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
  if (withExt.length <= 140) return withExt;
  return `${withExt.slice(0, 135)}.pdf`;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function metaSummary(meta: UpstreamMeta): string[] {
  const lines: string[] = [];
  if (meta.requestId) lines.push(`requestId: ${meta.requestId}`);
  if (meta.rateLimit) {
    const { limit, remaining, reset } = meta.rateLimit;
    lines.push(
      `rateLimit: remaining=${remaining ?? '?'} limit=${limit ?? '?'} reset=${reset ?? '?'}s`,
    );
  }
  return lines;
}

/**
 * Builds the `render_pdf` result for `output: "stream"`: the upstream
 * `application/pdf` bytes are returned as-is as an MCP embedded resource, with
 * metadata in the text summary and `structuredContent`. No storage or URL is
 * involved.
 */
export function streamRenderResult(res: ApiPdfResponse, options: RenderResultOptions): CallToolResult {
  const bytes = res.bytes;
  const filename = sanitizePdfFilename(res.pdf.filename ?? options.templateId);
  const meta = res.meta;
  const resultMeta: RenderStreamMeta = {
    filename,
    templateId: options.templateId,
    templateVersionId: res.pdf.templateVersionId ?? options.requestedVersionId ?? null,
    pageCount: res.pdf.pageCount ?? null,
    renderMs: res.pdf.renderMs ?? null,
    pdfBytes: bytes.byteLength,
    billedPdf: res.pdf.billedPdf ?? null,
    idempotentReplay: res.pdf.idempotentReplay === true,
    delivery: 'embedded_resource',
    embeddedPdf: true,
    ...(meta.requestId ? { requestId: meta.requestId } : {}),
    ...(meta.rateLimit ? { rateLimit: meta.rateLimit } : {}),
  };

  const summary: string[] = [
    `PDF rendered: ${filename} (${bytes.byteLength} bytes${res.pdf.pageCount != null ? `, ${res.pdf.pageCount} page(s)` : ''}).`,
    'delivery: embedded_resource',
    'The PDF bytes are attached as an MCP embedded resource (`application/pdf`, base64).',
    ...metaSummary(meta),
    JSON.stringify(resultMeta, null, 2),
  ];

  const uri = `urn:pdfpost:pdf:${meta.requestId ?? `${options.templateId}:${filename}`}`;
  const content: ContentBlock[] = [
    { type: 'text', text: summary.join('\n') },
    {
      type: 'resource',
      resource: {
        uri,
        mimeType: 'application/pdf',
        blob: Buffer.from(bytes).toString('base64'),
      },
    },
  ];

  return {
    content,
    structuredContent: resultMeta,
    _meta: pdfpostResultMeta(meta),
  };
}

interface ArtifactLink {
  uri: string;
  name: string;
  size?: number;
}

function parseArtifactResponse(data: unknown): { record: Record<string, unknown>; link: ArtifactLink } {
  if (!isRecord(data)) {
    throw new McpToolError(
      'invalid_artifact_response',
      'PDFPost API returned an unexpected artifact response (expected a JSON object). Retry or use output="stream".',
    );
  }
  const rawUrl = data.downloadUrl;
  if (typeof rawUrl !== 'string' || rawUrl.trim() === '') {
    throw new McpToolError(
      'invalid_artifact_response',
      'PDFPost API artifact response is missing a non-empty downloadUrl. Retry or use output="stream".',
    );
  }
  const uri = rawUrl.trim();
  let parsed: URL;
  try {
    parsed = new URL(uri);
  } catch {
    throw new McpToolError(
      'invalid_artifact_response',
      'PDFPost API artifact response contains a malformed downloadUrl. Retry or use output="stream".',
    );
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new McpToolError(
      'invalid_artifact_response',
      'PDFPost API artifact response contains a downloadUrl that is not an http(s) URL. Retry or use output="stream".',
    );
  }
  const rawName = data.downloadFilename;
  const name = typeof rawName === 'string' && rawName.trim() ? rawName.trim() : 'document.pdf';
  const rawSize = data.artifactBytes;
  const size =
    typeof rawSize === 'number' && Number.isFinite(rawSize) && rawSize >= 0 ? rawSize : undefined;
  return { record: data, link: { uri, name, ...(size !== undefined ? { size } : {}) } };
}

/**
 * Builds the `render_pdf` result for `output: "artifact"`: the upstream artifact
 * JSON (including the R2 presigned `downloadUrl`) is preserved as-is in
 * `structuredContent` and exposed as an MCP `resource_link`. The MCP server
 * neither stores the PDF nor hosts a download URL.
 */
export function artifactRenderResult(
  data: unknown,
  meta: UpstreamMeta,
): CallToolResult {
  const { record, link } = parseArtifactResponse(data);
  const filename = link.name;
  const bytes = typeof record.artifactBytes === 'number' ? record.artifactBytes : undefined;
  const pageCount = typeof record.pageCount === 'number' ? record.pageCount : undefined;
  const expires = record.downloadUrlExpiresInSecs;

  const summary: string[] = [
    `PDF artifact created: ${filename} (${bytes ?? '?'} bytes${pageCount != null ? `, ${pageCount} page(s)` : ''}).`,
    'delivery: upstream_r2_download_url',
    `downloadUrl${typeof expires === 'number' ? ` (expires in ${expires}s)` : ''}: ${link.uri}`,
    'The download URL is a short-lived R2 presigned link issued by PDFPost; fetch it before it expires.',
    ...metaSummary(meta),
    JSON.stringify(record, null, 2),
  ];

  const content: ContentBlock[] = [
    { type: 'text', text: summary.join('\n') },
    {
      type: 'resource_link',
      uri: link.uri,
      name: link.name,
      description: 'Rendered PDF artifact (short-lived upstream R2 download URL)',
      mimeType: 'application/pdf',
      ...(link.size !== undefined ? { size: link.size } : {}),
    },
  ];

  return {
    content,
    // Preserve the upstream JSON exactly: no locally invented fields or URLs.
    structuredContent: record,
    _meta: pdfpostResultMeta(meta),
  };
}
