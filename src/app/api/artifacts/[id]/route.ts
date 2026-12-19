import { getConfig } from '@/lib/config';
import { readArtifact } from '@/lib/mcp/artifact-store';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

function notFound(): Response {
  return new Response(JSON.stringify({ error: 'not_found', message: 'Artifact not found or its download link has expired.' }), {
    status: 404,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
}

function contentDisposition(filename: string): string {
  const ascii = filename.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
  return `attachment; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

async function resolveArtifact(request: Request, id: string): Promise<{ ok: true; artifact: Awaited<ReturnType<typeof readArtifact>> } | { ok: false; response: Response }> {
  let token: string | null = null;
  try {
    token = new URL(request.url).searchParams.get('token');
  } catch {
    return { ok: true, artifact: null };
  }
  try {
    return { ok: true, artifact: await readArtifact(getConfig(), id, token) };
  } catch (error) {
    console.error(
      `[pdfpost-mcp] artifact download failed: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      ok: false,
      response: new Response(
        JSON.stringify({ error: 'configuration_error', message: 'The PDFPost MCP server is misconfigured.' }),
        {
          status: 500,
          headers: {
            'Content-Type': 'application/json; charset=utf-8',
            'Cache-Control': 'no-store',
            'X-Content-Type-Options': 'nosniff',
          },
        },
      ),
    };
  }
}

/**
 * Expiring download endpoint for PDFs produced by `render_pdf` with
 * `output="artifact"`. The random id plus random token in the URL is the
 * capability (verified against a SHA-256 hash stored in the artifact sidecar);
 * no PDFPost API key is accepted or required here.
 */
export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await context.params;
  const resolved = await resolveArtifact(request, id);
  if (!resolved.ok) return resolved.response;
  const artifact = resolved.artifact;
  if (!artifact) return notFound();

  const body = new Blob([artifact.bytes as unknown as BlobPart], { type: 'application/pdf' });
  return new Response(body, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(artifact.bytes.byteLength),
      'Content-Disposition': contentDisposition(artifact.filename),
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Artifact-Expires-At': new Date(artifact.expiresAtEpoch * 1000).toISOString(),
    },
  });
}

export async function HEAD(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await context.params;
  const resolved = await resolveArtifact(request, id);
  if (!resolved.ok) return resolved.response;
  const artifact = resolved.artifact;
  if (!artifact) return notFound();

  return new Response(null, {
    status: 200,
    headers: {
      'Content-Type': 'application/pdf',
      'Content-Length': String(artifact.bytes.byteLength),
      'Content-Disposition': contentDisposition(artifact.filename),
      'Cache-Control': 'private, no-store, max-age=0',
      'X-Content-Type-Options': 'nosniff',
      'Referrer-Policy': 'no-referrer',
      'Content-Security-Policy': "default-src 'none'; sandbox",
      'X-Artifact-Expires-At': new Date(artifact.expiresAtEpoch * 1000).toISOString(),
    },
  });
}
