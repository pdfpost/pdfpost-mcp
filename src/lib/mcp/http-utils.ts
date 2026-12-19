import type { AppConfig } from '../config';

export interface CorsDecision {
  allowed: boolean;
  headers: Record<string, string>;
}

const ALLOWED_METHODS = 'POST, OPTIONS';
const ALLOWED_HEADERS =
  'Authorization, X-PDFPost-API-Key, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version, Last-Event-ID';
const EXPOSED_HEADERS =
  'Mcp-Session-Id, X-Request-Id, X-RateLimit-Limit, X-RateLimit-Remaining, X-RateLimit-Reset';

/**
 * Default-deny CORS for browser origins. CLI/harness clients do not send an
 * Origin header and are unaffected. Operators can allow explicit origins (or `*`)
 * through PDFPOST_MCP_CORS_ORIGINS.
 */
export function evaluateCors(origin: string | null | undefined, config: AppConfig): CorsDecision {
  if (!origin) return { allowed: true, headers: {} };
  const permitted = config.corsOrigins.includes('*') || config.corsOrigins.includes(origin);
  if (!permitted) return { allowed: false, headers: {} };
  return {
    allowed: true,
    headers: {
      'Access-Control-Allow-Origin': origin,
      Vary: 'Origin',
      'Access-Control-Allow-Methods': ALLOWED_METHODS,
      'Access-Control-Allow-Headers': ALLOWED_HEADERS,
      'Access-Control-Expose-Headers': EXPOSED_HEADERS,
      'Access-Control-Max-Age': '600',
    },
  };
}

/** Adds CORS and security headers to a Web Response without disturbing its body. */
export function withResponseHeaders(
  response: Response,
  extraHeaders: Record<string, string>,
): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(extraHeaders)) headers.set(key, value);
  if (!headers.has('Cache-Control')) headers.set('Cache-Control', 'no-store');
  if (!headers.has('X-Content-Type-Options')) headers.set('X-Content-Type-Options', 'nosniff');
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export function jsonHttpError(
  status: number,
  error: string,
  message: string,
  extraHeaders: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify({ error, message }), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Content-Type-Options': 'nosniff',
      ...extraHeaders,
    },
  });
}
