import { USER_AGENT } from '../version';

export interface RateLimitInfo {
  limit?: number;
  remaining?: number;
  reset?: number;
}

/** Non-body metadata captured from an upstream PDFPost API response. */
export interface UpstreamMeta {
  httpStatus: number;
  requestId?: string;
  rateLimit?: RateLimitInfo;
  retryAfterSecs?: number;
}

export interface ApiJsonResponse<T = unknown> {
  status: number;
  data: T;
  meta: UpstreamMeta;
  headers: Headers;
}

export interface PdfBinaryMeta {
  templateVersionId?: string;
  renderMs?: number;
  pageCount?: number;
  billedPdf?: number;
  idempotentReplay?: boolean;
  filename?: string;
}

export interface ApiPdfResponse {
  bytes: Uint8Array;
  contentType: string;
  meta: UpstreamMeta;
  pdf: PdfBinaryMeta;
}

export type QueryValue = string | number | boolean | undefined | null;

export interface ApiRequestOptions {
  query?: Record<string, QueryValue>;
  body?: unknown;
  idempotencyKey?: string;
  signal?: AbortSignal;
  timeoutMs?: number;
}

export interface PdfpostApiClientOptions {
  baseUrl: string;
  apiKey: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
  /** Optional request-scoped signal (for example the HTTP request abort signal). */
  signal?: AbortSignal;
}

/** Thrown for a non-2xx PDFPost API response; tool handlers turn it into an MCP `isError` result. */
export class PdfpostApiError extends Error {
  readonly status: number;
  readonly code: string;
  readonly body: unknown;
  readonly meta: UpstreamMeta;

  constructor(status: number, body: unknown, meta: UpstreamMeta) {
    const record = isRecord(body) ? body : undefined;
    const code = typeof record?.error === 'string' && record.error ? record.error : `http_${status}`;
    const message =
      typeof record?.message === 'string' && record.message
        ? record.message
        : `PDFPost API returned HTTP ${status}.`;
    super(message);
    this.name = 'PdfpostApiError';
    this.status = status;
    this.code = code;
    this.body = body;
    this.meta = meta;
  }
}

export type TransportErrorKind = 'timeout' | 'network' | 'aborted' | 'invalid_response';

/** Thrown when the MCP server cannot obtain a valid response from PDFPost. */
export class PdfpostTransportError extends Error {
  readonly kind: TransportErrorKind;
  readonly meta?: UpstreamMeta;

  constructor(kind: TransportErrorKind, message: string, meta?: UpstreamMeta) {
    super(message);
    this.name = 'PdfpostTransportError';
    this.kind = kind;
    this.meta = meta;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseInteger(value: string | null): number | undefined {
  if (value === null) return undefined;
  const trimmed = value.trim();
  if (!/^-?\d+$/.test(trimmed)) return undefined;
  const parsed = Number(trimmed);
  return Number.isSafeInteger(parsed) ? parsed : undefined;
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  const seconds = parseInteger(trimmed);
  if (seconds !== undefined) return Math.max(0, seconds);
  const date = Date.parse(trimmed);
  if (Number.isNaN(date)) return undefined;
  return Math.max(0, Math.ceil((date - Date.now()) / 1000));
}

export function parseUpstreamMeta(status: number, headers: Headers): UpstreamMeta {
  const meta: UpstreamMeta = { httpStatus: status };
  const requestId = headers.get('x-request-id')?.trim();
  if (requestId) meta.requestId = requestId;

  const limit = parseInteger(headers.get('x-ratelimit-limit'));
  const remaining = parseInteger(headers.get('x-ratelimit-remaining'));
  const reset = parseInteger(headers.get('x-ratelimit-reset'));
  if (limit !== undefined || remaining !== undefined || reset !== undefined) {
    meta.rateLimit = { limit, remaining, reset };
  }

  const retryAfter = parseRetryAfter(headers.get('retry-after'));
  if (retryAfter !== undefined) meta.retryAfterSecs = retryAfter;
  return meta;
}

function parseContentDispositionFilename(header: string | null): string | undefined {
  if (!header) return undefined;
  // RFC 5987 extended value first, then the quoted/unquoted fallback.
  const extended = /filename\*\s*=\s*(?:UTF-8|utf-8)''([^;]+)/.exec(header);
  if (extended?.[1]) {
    try {
      return decodeURIComponent(extended[1].trim());
    } catch {
      // fall through to the plain filename parameter
    }
  }
  const quoted = /filename\s*=\s*"((?:[^"\\]|\\.)*)"/i.exec(header);
  if (quoted?.[1]) return quoted[1].replace(/\\(.)/g, '$1');
  const plain = /filename\s*=\s*([^;]+)/i.exec(header);
  if (plain?.[1]) return plain[1].trim().replace(/^"|"$/g, '');
  return undefined;
}

function parsePdfHeaders(headers: Headers): PdfBinaryMeta {
  const pdf: PdfBinaryMeta = {};
  const templateVersionId = headers.get('x-template-version-id')?.trim();
  if (templateVersionId) pdf.templateVersionId = templateVersionId;
  const renderMs = parseInteger(headers.get('x-render-ms'));
  if (renderMs !== undefined) pdf.renderMs = renderMs;
  const pageCount = parseInteger(headers.get('x-page-count'));
  if (pageCount !== undefined) pdf.pageCount = pageCount;
  const billedPdf = parseInteger(headers.get('x-billed-pdf'));
  if (billedPdf !== undefined) pdf.billedPdf = billedPdf;
  if (headers.get('x-idempotent-replay')?.trim().toLowerCase() === 'true') pdf.idempotentReplay = true;
  const filename = parseContentDispositionFilename(headers.get('content-disposition'));
  if (filename) pdf.filename = filename;
  return pdf;
}

function buildUrl(baseUrl: string, path: string, query?: Record<string, QueryValue>): URL {
  if (!path.startsWith('/')) throw new Error('API path must start with `/`.');
  const url = new URL(`${baseUrl}${path}`);
  for (const [key, value] of Object.entries(query ?? {})) {
    if (value === undefined || value === null || value === '') continue;
    url.searchParams.set(key, String(value));
  }
  return url;
}

interface AbortContext {
  signal: AbortSignal;
  timedOut: () => boolean;
  callerAborted: () => boolean;
  cleanup: () => void;
}

/**
 * Combines the MCP request cancellation signal with a per-request deadline.
 * The deadline stays armed while the response body is being read, not just
 * until headers arrive, so a stalled body cannot hang a tool call forever.
 */
function createAbortContext(
  callerSignals: Array<AbortSignal | undefined>,
  timeoutMs: number,
): AbortContext {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const activeSignals = callerSignals.filter((s): s is AbortSignal => Boolean(s));
  const onCallerAbort = () => controller.abort();

  for (const signal of activeSignals) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', onCallerAbort, { once: true });
  }

  timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, timeoutMs);
  // Do not keep a CLI process alive solely because of a pending timeout.
  timer.unref?.();

  return {
    signal: controller.signal,
    timedOut: () => timedOut,
    callerAborted: () => activeSignals.some((signal) => signal.aborted),
    cleanup: () => {
      if (timer) clearTimeout(timer);
      for (const signal of activeSignals) signal.removeEventListener('abort', onCallerAbort);
    },
  };
}

function describeFetchError(error: unknown, fallback: string): string {
  if (error instanceof Error) {
    const cause = (error as Error & { cause?: unknown }).cause;
    if (cause instanceof Error && cause.message && cause.message !== error.message) {
      return `${error.message}; ${cause.message}`;
    }
    return error.message || fallback;
  }
  return fallback || 'unknown fetch error';
}

export class PdfpostApiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;
  private readonly baseSignal?: AbortSignal;

  constructor(options: PdfpostApiClientOptions) {
    this.baseUrl = options.baseUrl;
    this.apiKey = options.apiKey;
    this.timeoutMs = options.timeoutMs;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.baseSignal = options.signal;
  }

  async requestJson<T = unknown>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    options: ApiRequestOptions = {},
  ): Promise<ApiJsonResponse<T>> {
    return this.execute(method, path, options, 'application/json', async (response, meta) => {
      const headers = response.headers;
      const contentType = headers.get('content-type')?.toLowerCase() ?? '';

      if (response.status === 204) {
        return { status: response.status, data: {} as T, meta, headers };
      }

      const text = await response.text();
      if (!text.trim()) {
        return { status: response.status, data: {} as T, meta, headers };
      }

      if (
        !contentType.includes('json') &&
        !text.trimStart().startsWith('{') &&
        !text.trimStart().startsWith('[')
      ) {
        throw new PdfpostTransportError(
          'invalid_response',
          `Expected JSON from PDFPost API but received ${contentType || 'an unknown content type'}.`,
          meta,
        );
      }

      try {
        const data = JSON.parse(text) as T;
        return { status: response.status, data, meta, headers };
      } catch {
        throw new PdfpostTransportError(
          'invalid_response',
          'The PDFPost API returned a malformed JSON body.',
          meta,
        );
      }
    });
  }

  async requestPdf(path: string, options: ApiRequestOptions = {}): Promise<ApiPdfResponse> {
    return this.execute('POST', path, options, 'application/pdf', async (response, meta) => {
      const headers = response.headers;
      const contentType = headers.get('content-type')?.toLowerCase() ?? '';

      if (!contentType.includes('application/pdf')) {
        throw new PdfpostTransportError(
          'invalid_response',
          `Expected an application/pdf response but received ${contentType || 'an unknown content type'}.`,
          meta,
        );
      }

      const buffer = await response.arrayBuffer();
      const bytes = new Uint8Array(buffer);
      if (bytes.byteLength === 0) {
        throw new PdfpostTransportError('invalid_response', 'The PDFPost API returned an empty PDF body.', meta);
      }

      return {
        bytes,
        contentType,
        meta,
        pdf: parsePdfHeaders(headers),
      };
    });
  }

  /**
   * Runs one upstream request and consumes its body while the timeout signal is
   * still armed. All errors are normalized to PdfpostApiError or
   * PdfpostTransportError; no retries are attempted.
   */
  private async execute<T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    options: ApiRequestOptions,
    accept: string,
    consume: (response: Response, meta: UpstreamMeta, headers: Headers) => Promise<T>,
  ): Promise<T> {
    const url = buildUrl(this.baseUrl, path, options.query);
    const headers = new Headers();
    headers.set('Authorization', `Bearer ${this.apiKey}`);
    headers.set('Accept', accept);
    headers.set('X-PDFPost-Source', 'mcp');
    headers.set('User-Agent', USER_AGENT);
    if (options.body !== undefined) headers.set('Content-Type', 'application/json');
    if (options.idempotencyKey) headers.set('Idempotency-Key', options.idempotencyKey);

    const timeoutMs = options.timeoutMs ?? this.timeoutMs;
    const abort = createAbortContext([options.signal, this.baseSignal], timeoutMs);
    const init: RequestInit = {
      method,
      headers,
      signal: abort.signal,
      redirect: 'error',
    };
    if (options.body !== undefined) init.body = JSON.stringify(options.body);

    const classifyAbort = (meta?: UpstreamMeta): PdfpostTransportError | undefined => {
      if (abort.callerAborted()) {
        return new PdfpostTransportError('aborted', 'The request was cancelled by the MCP client.', meta);
      }
      if (abort.timedOut()) {
        return new PdfpostTransportError(
          'timeout',
          `PDFPost API did not respond within ${timeoutMs} ms.`,
          meta,
        );
      }
      return undefined;
    };

    try {
      let response: Response;
      try {
        response = await this.fetchImpl(url, init);
      } catch (error) {
        const classified = classifyAbort();
        if (classified) throw classified;
        const detail = error instanceof Error ? error.message : String(error);
        throw new PdfpostTransportError(
          'network',
          `Could not reach the PDFPost API (${describeFetchError(error, detail)}).`,
        );
      }

      const meta = parseUpstreamMeta(response.status, response.headers);

      if (!response.ok) {
        let body: unknown;
        try {
          const text = await response.text();
          if (text.trim()) {
            try {
              body = JSON.parse(text);
            } catch {
              body = { error: `http_${response.status}`, message: text.slice(0, 2000) };
            }
          } else {
            body = {
              error: `http_${response.status}`,
              message: response.statusText || `PDFPost API returned HTTP ${response.status}.`,
            };
          }
        } catch (readError) {
          const classified = classifyAbort(meta);
          if (classified) throw classified;
          void readError;
          body = {
            error: `http_${response.status}`,
            message: response.statusText || `PDFPost API returned HTTP ${response.status}.`,
          };
        }
        throw new PdfpostApiError(response.status, body, meta);
      }

      try {
        return await consume(response, meta, response.headers);
      } catch (error) {
        if (error instanceof PdfpostTransportError || error instanceof PdfpostApiError) throw error;
        const classified = classifyAbort(meta);
        if (classified) throw classified;
        throw new PdfpostTransportError(
          'network',
          'The PDFPost API response was interrupted while being read.',
          meta,
        );
      }
    } finally {
      abort.cleanup();
    }
  }
}
