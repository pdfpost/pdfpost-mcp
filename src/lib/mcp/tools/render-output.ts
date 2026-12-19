import { lstat, mkdir, realpath, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import type { CallToolResult, ContentBlock } from '@modelcontextprotocol/sdk/types.js';
import type { ApiPdfResponse } from '../api-client';
import { createArtifact, sanitizePdfFilename } from '../artifact-store';
import type { ToolContext } from '../context';
import { McpToolError, pdfpostResultMeta } from '../result';

export interface RenderOutputOptions {
  templateId: string;
  requestedVersionId?: string;
  savePath?: string;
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
  delivery: string;
  downloadUrl?: string;
  downloadUrlExpiresAt?: string;
  savedTo?: string;
  embeddedPdf?: boolean;
}

function isStrictlyInside(base: string, target: string): boolean {
  const rel = path.relative(base, target);
  return rel !== '' && rel !== '..' && !rel.startsWith(`..${path.sep}`) && !path.isAbsolute(rel);
}

function resolveExplicitSavePath(ctx: ToolContext, savePath: string): string {
  if (savePath.includes('\u0000')) {
    throw new McpToolError('invalid_save_path', 'savePath must not contain NUL bytes.');
  }
  const resolved = path.isAbsolute(savePath)
    ? path.resolve(savePath)
    : path.resolve(ctx.config.outputDir, savePath);
  if (ctx.mode === 'http' && !isStrictlyInside(path.resolve(ctx.config.outputDir), resolved)) {
    throw new McpToolError(
      'invalid_save_path',
      'In HTTP mode, savePath must resolve to a file inside the configured output directory.',
    );
  }
  return resolved;
}

async function nearestExistingPath(target: string): Promise<string> {
  let current = target;
  for (;;) {
    try {
      await lstat(/* turbopackIgnore: true */ current);
      return current;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = path.dirname(current);
      if (parent === current) return current;
      current = parent;
    }
  }
}

/**
 * HTTP-mode `savePath` containment check. Runs before creating directories or
 * writing, resolving existing symlinked ancestors so `PDFPOST_MCP_ALLOW_LOCAL_SAVE=1`
 * cannot be used to escape the configured output directory.
 */
async function assertHttpSavePathContained(ctx: ToolContext, resolved: string): Promise<void> {
  const base = path.resolve(ctx.config.outputDir);
  await mkdir(/* turbopackIgnore: true */ base, { recursive: true });
  const baseReal = await realpath(/* turbopackIgnore: true */ base);
  const parent = path.dirname(resolved);

  const existingAncestor = await nearestExistingPath(parent);
  const ancestorReal = await realpath(/* turbopackIgnore: true */ existingAncestor).catch(() => undefined);
  if (
    ancestorReal !== baseReal &&
    !(ancestorReal && isStrictlyInside(baseReal, ancestorReal))
  ) {
    throw new McpToolError(
      'invalid_save_path',
      'In HTTP mode, savePath must resolve to a file inside the configured output directory (symlinked ancestors are not allowed).',
    );
  }

  await mkdir(/* turbopackIgnore: true */ parent, { recursive: true });
  const parentReal = await realpath(/* turbopackIgnore: true */ parent);
  if (parentReal !== baseReal && !isStrictlyInside(baseReal, parentReal)) {
    throw new McpToolError(
      'invalid_save_path',
      'In HTTP mode, savePath must resolve to a file inside the configured output directory.',
    );
  }

  try {
    const targetStat = await lstat(/* turbopackIgnore: true */ resolved);
    if (targetStat.isSymbolicLink()) {
      throw new McpToolError('invalid_save_path', 'In HTTP mode, savePath must not target a symbolic link.');
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
  }
}

/**
 * Validates output destinations before calling the billed render endpoint, so
 * a local path or storage problem never consumes PDF quota first.
 */
export async function preflightRenderOutput(ctx: ToolContext, savePath: string | undefined): Promise<void> {
  if (savePath) {
    if (ctx.mode === 'http' && !ctx.config.allowServerSave) {
      throw new McpToolError(
        'file_save_not_allowed',
        'savePath is not available on the shared HTTP MCP server. Omit savePath to receive a short-lived signed downloadUrl, or let the server operator set PDFPOST_MCP_ALLOW_LOCAL_SAVE=1.',
      );
    }
    const resolved = resolveExplicitSavePath(ctx, savePath);
    try {
      if (ctx.mode === 'http') {
        await assertHttpSavePathContained(ctx, resolved);
      } else {
        await mkdir(/* turbopackIgnore: true */ path.dirname(resolved), { recursive: true });
      }
    } catch (error) {
      if (error instanceof McpToolError) throw error;
      throw new McpToolError(
        'file_save_failed',
        `Cannot create the parent directory for savePath: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  if (ctx.mode === 'stdio') {
    if (!savePath) {
      try {
        await mkdir(/* turbopackIgnore: true */ ctx.config.outputDir, { recursive: true });
      } catch (error) {
        throw new McpToolError(
          'file_save_failed',
          `Cannot create the output directory (${ctx.config.outputDir}): ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    return;
  }

  // HTTP mode always stores an artifact so the caller gets a download URL.
  if (!ctx.publicUrl) {
    throw new McpToolError(
      'public_url_unavailable',
      'The HTTP MCP server could not determine its public origin. Set PDFPOST_MCP_PUBLIC_URL.',
    );
  }
  try {
    await mkdir(/* turbopackIgnore: true */ path.resolve(ctx.config.artifactDir), { recursive: true });
  } catch (error) {
    throw new McpToolError(
      'artifact_store_failed',
      `Cannot create the artifact directory: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function writeUniqueFile(dir: string, filename: string, bytes: Uint8Array): Promise<string> {
  const parsed = path.parse(filename);
  for (let attempt = 0; attempt < 500; attempt += 1) {
    const candidateName = attempt === 0 ? filename : `${parsed.name}-${attempt}${parsed.ext}`;
    const candidate = path.join(dir, candidateName);
    try {
      await writeFile(/* turbopackIgnore: true */ candidate, bytes, { flag: 'wx', mode: 0o600 });
      return candidate;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'EEXIST') continue;
      throw new McpToolError(
        'file_save_failed',
        `Could not write PDF to ${candidate}: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }
  throw new McpToolError('file_save_failed', 'Could not find an unused filename in the output directory.');
}

async function writeFileAt(resolvedPath: string, bytes: Uint8Array): Promise<void> {
  try {
    await writeFile(/* turbopackIgnore: true */ resolvedPath, bytes, { mode: 0o600 });
  } catch (error) {
    throw new McpToolError(
      'file_save_failed',
      `Could not write PDF to ${resolvedPath}: ${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * Delivers rendered PDF bytes according to transport:
 * - HTTP: always stores a short-lived artifact URL; optionally also writes `savePath` when allowed.
 * - stdio: writes `savePath` (or a unique file under the output directory).
 * - Both: optionally embeds an MCP `resource` block with base64 bytes when requested.
 */
export async function deliverRenderedPdf(
  ctx: ToolContext,
  res: ApiPdfResponse,
  options: RenderOutputOptions,
): Promise<CallToolResult> {
  const bytes = res.bytes;
  const filename = sanitizePdfFilename(res.pdf.filename ?? options.templateId);
  const meta = res.meta;
  const outputs: string[] = [];
  let downloadUrl: string | undefined;
  let downloadUrlExpiresAt: string | undefined;
  let savedTo: string | undefined;
  const content: ContentBlock[] = [];

  if (ctx.mode === 'http') {
    if (!ctx.publicUrl) {
      throw new McpToolError(
        'public_url_unavailable',
        'The HTTP MCP server could not determine its public origin. Set PDFPOST_MCP_PUBLIC_URL.',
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
    outputs.push('download_url');

    if (options.savePath) {
      if (!ctx.config.allowServerSave) {
        throw new McpToolError(
          'file_save_not_allowed',
          'savePath is not available on the shared HTTP MCP server.',
        );
      }
      const resolved = resolveExplicitSavePath(ctx, options.savePath);
      await writeFileAt(resolved, bytes);
      savedTo = resolved;
      outputs.push('saved_file');
    }
  } else if (options.savePath) {
    const resolved = resolveExplicitSavePath(ctx, options.savePath);
    await writeFileAt(resolved, bytes);
    savedTo = resolved;
    outputs.push('saved_file');
  } else {
    savedTo = await writeUniqueFile(ctx.config.outputDir, filename, bytes);
    outputs.push('saved_file');
  }

  const embedded = options.includePdfBase64 === true;
  if (embedded) outputs.push('embedded_resource');

  const resultMeta: RenderOutputMeta = {
    filename,
    templateId: options.templateId,
    templateVersionId: res.pdf.templateVersionId ?? options.requestedVersionId ?? null,
    pageCount: res.pdf.pageCount ?? null,
    renderMs: res.pdf.renderMs ?? null,
    pdfBytes: bytes.byteLength,
    billedPdf: res.pdf.billedPdf ?? null,
    idempotentReplay: res.pdf.idempotentReplay === true,
    delivery: outputs.join('+'),
    ...(downloadUrl ? { downloadUrl, downloadUrlExpiresAt } : {}),
    ...(savedTo ? { savedTo } : {}),
    ...(embedded ? { embeddedPdf: true } : {}),
  };

  const summary: string[] = [
    `PDF rendered: ${filename} (${bytes.byteLength} bytes${res.pdf.pageCount != null ? `, ${res.pdf.pageCount} page(s)` : ''}).`,
    `delivery: ${resultMeta.delivery}`,
  ];
  if (downloadUrl) {
    summary.push(`downloadUrl (expires ${downloadUrlExpiresAt}): ${downloadUrl}`);
    summary.push('The download URL is a short-lived capability; use it before it expires.');
  }
  if (savedTo) summary.push(`savedTo: ${savedTo}`);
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

  // Only HTTP mode has a fetchable URL; stdio callers already have the local path.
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
    const uri = downloadUrl ?? (savedTo ? pathToFileURL(savedTo).href : `urn:pdfpost:rendered-pdf:${meta.requestId ?? 'latest'}`);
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
