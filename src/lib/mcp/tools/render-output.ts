import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import type { ApiPdfResponse } from '../api-client';
import { createArtifact, sanitizePdfFilename } from '../artifact-store';
import type { ToolContext } from '../context';
import { McpToolError, pdfpostResultMeta } from '../result';

export type RenderOutputMode = 'stream' | 'artifact';

export interface RenderOutputOptions {
  templateId: string;
  requestedVersionId?: string;
  /** `stream` (default): return the PDF as an embedded MCP resource; `artifact`: signed URL. */
  output: RenderOutputMode;
  /** Artifact mode only: also embed the PDF bytes; stream mode always embeds. */
  includePdfBase64?: boolean;
}

export interface RenderOutputMeta {
  filename: string;
  templateId: string;
  templateVersionId: string | null;
  pageCount: number | null;
  renderMs: number | null;
  pdfBytes: number;
  billedPdf: number | null;
  idempotentReplay: boolean;
  delivery: 'embedded_resource' | 'download_url';
  downloadUrl?: string;
  downloadUrlExpiresAt?: string;
  embeddedPdf?: boolean;
}

/**
 * Validates artifact delivery prerequisites before calling the billed render
 * endpoint, so a server configuration/disk problem never consumes PDF quota
 * first. `stream` mode (embedded PDF resource) needs no artifact storage.
 */
export async function preflightRenderOutput(ctx: ToolContext, output: RenderOutputMode): Promise<void> {
  if (output !== 'artifact') return;
  if (!ctx.publicUrl) {
    throw new McpToolError(
      'public_url_unavailable',
      'The MCP server could not determine its public origin. Set PDFPOST_MCP_PUBLIC_URL or use output="stream".',
    );
  }
  try {
    await mkdir(/* turbopackIgnore: true */ path.resolve(ctx.config.artifactDir), {
      recursive: true,
      mode: 0o700,
    });
  } catch (error) {
    throw new McpToolError(
      'artifact_store_failed',
      `Cannot create the artifact directory: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Delivers a rendered PDF according to the MCP `output` mode:
 * - `stream` (default): returns the PDF bytes directly as an MCP embedded
 *   resource (`application/pdf`, base64) plus metadata; no storage or URL.
 * - `artifact` (interim): stores a short-lived artifact and returns a random-token
 *   download URL plus `resource_link`; optional `includePdfBase64` adds the
 *   embedded resource as well.
 */
export async function deliverRenderedPdf(
  ctx: ToolContext,
  res: ApiPdfResponse,
  options: RenderOutputOptions,
): Promise<CallToolResult> {
  const bytes = res.bytes;
  const filename = sanitizePdfFilename(res.pdf.filename ?? options.templateId);
  const meta = res.meta;
  const content: ContentBlock[] = [];
  const isStream = options.output === 'stream';

  let downloadUrl: string | undefined;
  let downloadUrlExpiresAt: string | undefined;
  if (!isStream) {
    if (!ctx.publicUrl) {
      throw new McpToolError(
        'public_url_unavailable',
        'The MCP server could not determine its public origin. Set PDFPOST_MCP_PUBLIC_URL or use output="stream".',
      );
    }
    let artifact;
    try {
      artifact = await createArtifact(ctx.config, ctx.publicUrl, bytes, filename);
    } catch (error) {
      throw new McpToolError(
        'artifact_store_failed',
        `PDF was rendered, but storing the download artifact failed. Check PDFPOST_MCP_ARTIFACT_DIR and disk space before retrying (retrying may consume quota again). ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    downloadUrl = artifact.url;
    downloadUrlExpiresAt = artifact.expiresAt;
  }

  const embedded = isStream || options.includePdfBase64 === true;
  const resultMeta: RenderOutputMeta = {
    filename,
    templateId: options.templateId,
    templateVersionId: res.pdf.templateVersionId ?? options.requestedVersionId ?? null,
    pageCount: res.pdf.pageCount ?? null,
    renderMs: res.pdf.renderMs ?? null,
    pdfBytes: bytes.byteLength,
    billedPdf: res.pdf.billedPdf ?? null,
    idempotentReplay: res.pdf.idempotentReplay === true,
    delivery: isStream ? 'embedded_resource' : 'download_url',
    ...(downloadUrl ? { downloadUrl, downloadUrlExpiresAt } : {}),
    ...(embedded ? { embeddedPdf: true } : {}),
  };

  const summary: string[] = [
    `PDF rendered: ${filename} (${bytes.byteLength} bytes${res.pdf.pageCount != null ? `, ${res.pdf.pageCount} page(s)` : ''}).`,
  ];
  if (isStream) {
    summary.push('delivery: embedded_resource');
    summary.push('The PDF bytes are attached as an MCP embedded resource (`application/pdf`, base64).');
  } else {
    summary.push('delivery: download_url');
    summary.push(`downloadUrl (expires ${downloadUrlExpiresAt}): ${downloadUrl}`);
    summary.push('The download URL is a short-lived capability; fetch it before it expires.');
    if (embedded) summary.push('The PDF is also attached as an MCP embedded resource (base64).');
  }
  if (meta.requestId) summary.push(`requestId: ${meta.requestId}`);
  if (meta.rateLimit) {
    const { limit, remaining, reset } = meta.rateLimit;
    summary.push(
      `rateLimit: remaining=${remaining ?? '?'} limit=${limit ?? '?'} reset=${reset ?? '?'}s`,
    );
  }
  summary.push(JSON.stringify(resultMeta, null, 2));

  content.push({ type: 'text', text: summary.join('\n') });

  if (downloadUrl) {
    content.push({
      type: 'resource_link',
      uri: downloadUrl,
      name: filename,
      description: `Rendered PDF (signed URL expires at ${downloadUrlExpiresAt})`,
      mimeType: 'application/pdf',
      size: bytes.byteLength,
    });
  }

  if (embedded) {
    const uri =
      downloadUrl ??
      `urn:pdfpost:pdf:${meta.requestId ?? `${options.templateId}:${filename}`}`;
    content.push({
      type: 'resource',
      resource: {
        uri,
        mimeType: 'application/pdf',
        blob: Buffer.from(bytes).toString('base64'),
      },
    });
  }

  return {
    content,
    structuredContent: {
      ...(resultMeta as unknown as Record<string, unknown>),
      ...(meta.requestId ? { requestId: meta.requestId } : {}),
      ...(meta.rateLimit ? { rateLimit: meta.rateLimit } : {}),
    },
    _meta: pdfpostResultMeta(meta),
  };
}
