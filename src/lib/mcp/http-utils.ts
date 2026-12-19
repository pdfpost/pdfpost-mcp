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

function firstForwardedValue(raw: string | null): string | undefined {
  const first = raw?.split(',')[0]?.trim();
  return first || undefined;
}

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

/**
 * Determines the server's externally reachable origin for artifact URLs.
 * `PDFPOST_MCP_PUBLIC_URL` wins; otherwise forwarded/host headers from the MCP
 * client request are used (sufficient for direct harness connections and single
 * reverse proxies). Validate host characters to avoid header-injection.
 */
export function resolvePublicUrl(request: Request, config: AppConfig): string | undefined {
  if (config.publicUrl) return config.publicUrl;

  let fallback: URL;
  try {
    fallback = new URL(request.url);
  } catch {
    return undefined;
  }

  const forwardedProto = firstForwardedValue(request.headers.get('x-forwarded-proto'));
  const protocol = forwardedProto === 'https' || forwardedProto === 'http'
    ? forwardedProto
    : fallback.protocol.replace(':', '');
  if (protocol !== 'http' && protocol !== 'https') return fallback.origin;

  const forwardedHost = firstForwardedValue(request.headers.get('x-forwarded-host'));
  const hostHeader = firstForwardedValue(request.headers.get('host'));
  const candidateHost = forwardedHost ?? hostHeader ?? fallback.host;
  if (!candidateHost || !/^[A-Za-z0-9.\-:[\]]+$/.test(candidateHost)) return fallback.origin;

  return `${protocol}://${candidateHost}`;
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
