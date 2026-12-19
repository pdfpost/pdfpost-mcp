import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { extractApiKeyFromHeaders } from '@/lib/api-key';
import { getConfig } from '@/lib/config';
import { createToolContext } from '@/lib/mcp/context';
import {
  evaluateCors,
  jsonHttpError,
  resolvePublicUrl,
  withResponseHeaders,
} from '@/lib/mcp/http-utils';
import { createPdfpostMcpServer } from '@/lib/mcp/server';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 600;

const BEARER_CHALLENGE = 'Bearer realm="pdfpost-mcp"';

type Preflight =
  | { ok: true; config: ReturnType<typeof getConfig>; origin: string | null; cors: ReturnType<typeof evaluateCors> }
  | { ok: false; response: Response };

function preflight(request: Request): Preflight {
  try {
    const config = getConfig();
    const origin = request.headers.get('origin');
    const cors = evaluateCors(origin, config);
    return { ok: true, config, origin, cors };
  } catch (error) {
    console.error(
      `[pdfpost-mcp] invalid server configuration: ${error instanceof Error ? error.message : String(error)}`,
    );
    return {
      ok: false,
      response: jsonHttpError(
        500,
        'configuration_error',
        'The PDFPost MCP server is misconfigured. Check server logs and environment variables.',
      ),
    };
  }
}

/**
 * Streamable HTTP MCP endpoint (stateless).
 *
 * The caller's `Authorization: Bearer ppk_...` API key authenticates this MCP
 * request and is forwarded to PDFPost only as an upstream Bearer token. No
 * session state is kept, so the service can run behind a plain load balancer.
 */
export async function POST(request: Request): Promise<Response> {
  const pre = preflight(request);
  if (!pre.ok) return pre.response;
  const { config, origin, cors } = pre;
  if (!cors.allowed) {
    return jsonHttpError(403, 'forbidden_origin', 'This browser origin is not allowed to call the PDFPost MCP endpoint.');
  }

  const auth = extractApiKeyFromHeaders(request.headers);
  if (!auth.ok) {
    return jsonHttpError(401, 'unauthorized', auth.message, {
      'WWW-Authenticate': BEARER_CHALLENGE,
      ...cors.headers,
    });
  }

  const publicUrl = resolvePublicUrl(request, config);
  const ctx = createToolContext({
    mode: 'http',
    apiKey: auth.key,
    config,
    publicUrl,
    // Abort in-flight upstream calls when the HTTP client disconnects. MCP
    // cancellation notifications still arrive via the per-call extra.signal,
    // but in stateless mode they cannot be correlated across a new request.
    signal: request.signal,
  });

  const server = createPdfpostMcpServer(ctx);
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: config.maxBodyBytes,
  });

  try {
    await server.connect(transport);
    const response = await transport.handleRequest(request);
    return withResponseHeaders(response, cors.headers);
  } catch (error) {
    console.error(
      `[pdfpost-mcp] MCP HTTP request failed${origin ? ` (origin=${origin})` : ''}: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
    return jsonHttpError(500, 'internal_error', 'The PDFPost MCP server failed to process the request.', cors.headers);
  } finally {
    await server.close().catch(() => undefined);
  }
}

/** GET SSE is not offered: this server is stateless JSON-response only. */
export async function GET(request: Request): Promise<Response> {
  const pre = preflight(request);
  if (!pre.ok) return pre.response;
  const { cors } = pre;
  if (!cors.allowed) {
    return jsonHttpError(403, 'forbidden_origin', 'This browser origin is not allowed to call the PDFPost MCP endpoint.');
  }
  return jsonHttpError(405, 'method_not_allowed', 'Use POST with Streamable HTTP JSON-RPC messages. SSE streams are not offered.', {
    Allow: 'POST, OPTIONS',
    ...cors.headers,
  });
}

/** Sessions are stateless, so there is nothing to terminate. */
export async function DELETE(request: Request): Promise<Response> {
  const pre = preflight(request);
  if (!pre.ok) return pre.response;
  const { cors } = pre;
  if (!cors.allowed) {
    return jsonHttpError(403, 'forbidden_origin', 'This browser origin is not allowed to call the PDFPost MCP endpoint.');
  }
  return jsonHttpError(405, 'method_not_allowed', 'Stateless MCP sessions cannot be terminated; simply stop sending requests.', {
    Allow: 'POST, OPTIONS',
    ...cors.headers,
  });
}

export async function OPTIONS(request: Request): Promise<Response> {
  const pre = preflight(request);
  if (!pre.ok) return pre.response;
  const { origin, cors } = pre;
  if (origin && !cors.allowed) {
    return jsonHttpError(403, 'forbidden_origin', 'This browser origin is not allowed to call the PDFPost MCP endpoint.');
  }
  return new Response(null, {
    status: 204,
    headers: {
      Allow: 'POST, OPTIONS',
      'Cache-Control': 'no-store',
      ...cors.headers,
    },
  });
}
