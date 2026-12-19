import { mkdir } from 'node:fs/promises';
import path from 'node:path';
import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import type { ApiPdfResponse } from '../api-client';
import { createArtifact, sanitizePdfFilename } from '../artifact-store';
import type { ToolContext } from '../context';
import { McpToolError, pdfpostResultMeta } from '../result';

export interface RenderOutputOptions {
  templateId: string;
  requestedVersionId?: string;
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
  delivery: 'download_url';
  downloadUrl: string;
  downloadUrlExpiresAt: string;
  embeddedPdf?: boolean;
}

/**
 * Validates the artifact store before calling the billed render endpoint, so a
 * server configuration/disk problem never consumes PDF quota first.
 */
export async function preflightRenderOutput(ctx: ToolContext): Promise<void> {
  if (!ctx.publicUrl) {
    throw new McpToolError(
      'public_url_unavailable',
      'The MCP server could not determine its public origin. Set PDFPOST_MCP_PUBLIC_URL.',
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
 * Hosted delivery for a rendered PDF: stores a short-lived artifact and returns
 * a signed download URL (plus an MCP resource_link and optional embedded resource).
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

  if (!ctx.publicUrl) {
    throw new McpToolError(
      'public_url_unavailable',
      'The MCP server could not determine its public origin. Set PDFPOST_MCP_PUBLIC_URL.',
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

  const embedded = options.includePdfBase64 === true;
  const resultMeta: RenderOutputMeta = {
    filename,
    templateId: options.templateId,
    templateVersionId: res.pdf.templateVersionId ?? options.requestedVersionId ?? null,
    pageCount: res.pdf.pageCount ?? null,
    renderMs: res.pdf.renderMs ?? null,
    pdfBytes: bytes.byteLength,
    billedPdf: res.pdf.billedPdf ?? null,
    idempotentReplay: res.pdf.idempotentReplay === true,
    delivery: 'download_url',
    downloadUrl: artifact.url,
    downloadUrlExpiresAt: artifact.expiresAt,
    ...(embedded ? { embeddedPdf: true } : {}),
  };

  const summary: string[] = [
    `PDF rendered: ${filename} (${bytes.byteLength} bytes${res.pdf.pageCount != null ? `, ${res.pdf.pageCount} page(s)` : ''}).`,
    `downloadUrl (expires ${artifact.expiresAt}): ${artifact.url}`,
    'The download URL is a short-lived capability; fetch it before it expires.',
  ];
  if (embedded) summary.push('The PDF is also attached as an MCP embedded resource (base64).');
  if (meta.requestId) summary.push(`requestId: ${meta.requestId}`);
  if (meta.rateLimit) {
    const { limit, remaining, reset } = meta.rateLimit;
    summary.push(
      `rateLimit: remaining=${remaining ?? '?'} limit=${limit ?? '?'} reset=${reset ?? '?'}s`,
    );
  }
  summary.push(JSON.stringify(resultMeta, null, 2));

  content.push({ type: 'text', text: summary.join('\n') });
  content.push({
    type: 'resource_link',
    uri: artifact.url,
    name: filename,
    description: `Rendered PDF (signed URL expires at ${artifact.expiresAt})`,
    mimeType: 'application/pdf',
    size: bytes.byteLength,
  });

  if (embedded) {
    content.push({
      type: 'resource',
      resource: {
        uri: artifact.url,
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
