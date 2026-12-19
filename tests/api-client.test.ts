import { describe, expect, it, vi } from 'vitest';
import {
  PdfpostApiClient,
  PdfpostApiError,
  PdfpostTransportError,
  parseUpstreamMeta,
} from '../src/lib/mcp/api-client';
import {
  PDF_BYTES,
  TEST_API_KEY,
  jsonResponse,
  mockFetch,
  pdfResponse,
} from './helpers';

function makeClient(fetchImpl: typeof fetch, timeoutMs = 5_000): PdfpostApiClient {
  return new PdfpostApiClient({
    baseUrl: 'http://upstream.test/api/v1',
    apiKey: TEST_API_KEY,
    timeoutMs,
    fetchImpl,
  });
}

describe('PdfpostApiClient.requestJson', () => {
  it('builds the URL, query, auth, source, and user-agent headers', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ items: [], nextCursor: null }));
    const client = makeClient(fetchImpl);
    const res = await client.requestJson('GET', '/templates', {
      query: { q: 'invoice', status: 'all', limit: 10, cursor: undefined, empty: '' },
    });

    expect(calls).toHaveLength(1);
    const call = calls[0]!;
    expect(call.url.toString()).toBe(
      'http://upstream.test/api/v1/templates?q=invoice&status=all&limit=10',
    );
    expect(call.method).toBe('GET');
    expect(call.headers.get('authorization')).toBe(`Bearer ${TEST_API_KEY}`);
    expect(call.headers.get('x-pdfpost-source')).toBe('mcp');
    expect(call.headers.get('user-agent')).toMatch(/^PDFPost-MCP\/\d+\.\d+\.\d+/);
    expect(call.headers.get('accept')).toBe('application/json');
    expect(call.headers.get('content-type')).toBeNull();
    expect(call.headers.get('idempotency-key')).toBeNull();
    expect(call.redirect).toBe('error');

    expect(res.status).toBe(200);
    expect(res.data).toEqual({ items: [], nextCursor: null });
    expect(res.meta).toMatchObject({
      httpStatus: 200,
      requestId: 'req-test-1',
      rateLimit: { limit: 45, remaining: 44, reset: 30 },
    });
  });

  it('encodes JSON bodies and forwards Idempotency-Key without leaking it into the body', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ jobId: 'J1' }, { status: 202 }));
    const client = makeClient(fetchImpl);
    await client.requestJson('POST', '/render/batch', {
      body: { templateId: 'K1', data: [{ a: 1 }] },
      idempotencyKey: 'idem-123',
    });

    const call = calls[0]!;
    expect(call.method).toBe('POST');
    expect(call.headers.get('content-type')).toBe('application/json');
    expect(call.headers.get('idempotency-key')).toBe('idem-123');
    expect(call.body).toEqual({ templateId: 'K1', data: [{ a: 1 }] });
  });

  it('returns empty objects for 204 and empty bodies', async () => {
    const { fetchImpl } = mockFetch(new Response(null, { status: 204 }));
    const client = makeClient(fetchImpl);
    await expect(client.requestJson('POST', '/anything')).resolves.toMatchObject({ status: 204, data: {} });
  });

  it('maps a structured API error to PdfpostApiError with metadata', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse(
        {
          error: 'insufficient_scope',
          message: 'This API key is missing the required `render` scope.',
          requiredScope: 'render',
          requestId: 'req-err-1',
        },
        { status: 403, headers: { 'x-request-id': 'req-err-1' } },
      ),
    );
    const client = makeClient(fetchImpl);
    const error = await client.requestJson('GET', '/templates/K1').catch((e: unknown) => e);

    expect(error).toBeInstanceOf(PdfpostApiError);
    const apiError = error as PdfpostApiError;
    expect(apiError.status).toBe(403);
    expect(apiError.code).toBe('insufficient_scope');
    expect(apiError.message).toContain('render');
    expect(apiError.body).toMatchObject({ requiredScope: 'render' });
    expect(apiError.meta).toMatchObject({ httpStatus: 403, requestId: 'req-err-1' });
    expect(apiError.message).not.toContain(TEST_API_KEY);
    expect(JSON.stringify(apiError.body)).not.toContain(TEST_API_KEY);
  });

  it('wraps a non-JSON error body as http_<status>', async () => {
    const { fetchImpl } = mockFetch(
      new Response('Bad gateway from proxy', { status: 502, headers: { 'content-type': 'text/plain' } }),
    );
    const client = makeClient(fetchImpl);
    const error = (await client.requestJson('GET', '/workspace').catch((e: unknown) => e)) as PdfpostApiError;
    expect(error).toBeInstanceOf(PdfpostApiError);
    expect(error.status).toBe(502);
    expect(error.code).toBe('http_502');
    expect(error.body).toMatchObject({ message: 'Bad gateway from proxy' });
  });

  it('parses retry-after and request id on rate-limit errors', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse(
        { error: 'rate_limit_exceeded', message: 'slow down', retryAfterSecs: 17, limitRpm: 45, billed: false },
        { status: 429, headers: { 'retry-after': '17', 'x-request-id': 'req-429' } },
      ),
    );
    const client = makeClient(fetchImpl);
    const error = (await client.requestJson('GET', '/workspace').catch((e: unknown) => e)) as PdfpostApiError;
    expect(error.status).toBe(429);
    expect(error.code).toBe('rate_limit_exceeded');
    expect(error.meta.retryAfterSecs).toBe(17);
    expect(error.meta.requestId).toBe('req-429');
  });

  it('treats malformed 2xx JSON as an invalid upstream response', async () => {
    const { fetchImpl } = mockFetch(
      new Response('{"broken":', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const client = makeClient(fetchImpl);
    const error = (await client.requestJson('GET', '/workspace').catch((e: unknown) => e)) as PdfpostTransportError;
    expect(error).toBeInstanceOf(PdfpostTransportError);
    expect(error.kind).toBe('invalid_response');
  });

  it('does not retry failed requests', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ error: 'internal' }, { status: 500 }));
    const client = makeClient(fetchImpl);
    await expect(client.requestJson('GET', '/workspace')).rejects.toBeInstanceOf(PdfpostApiError);
    expect(calls).toHaveLength(1);
  });

  it('maps a timeout to PdfpostTransportError(timeout)', async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(new DOMException('The operation was aborted.', 'AbortError'));
          });
        }),
    ) as unknown as typeof fetch;
    const client = makeClient(fetchImpl, 25);
    const error = (await client.requestJson('GET', '/workspace').catch((e: unknown) => e)) as PdfpostTransportError;
    expect(error).toBeInstanceOf(PdfpostTransportError);
    expect(error.kind).toBe('timeout');
    expect(error.message).toContain('25 ms');
  });

  it('keeps the timeout armed while reading a stalled response body', async () => {
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        const stream = new ReadableStream({
          start(controller) {
            init?.signal?.addEventListener('abort', () => {
              controller.error(new DOMException('The operation was aborted.', 'AbortError'));
            });
          },
        });
        return new Response(stream, {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      },
    ) as unknown as typeof fetch;
    const client = makeClient(fetchImpl, 25);
    const error = (await client.requestJson('GET', '/workspace').catch((e: unknown) => e)) as PdfpostTransportError;
    expect(error).toBeInstanceOf(PdfpostTransportError);
    expect(error.kind).toBe('timeout');
  });

  it('maps caller cancellation to PdfpostTransportError(aborted)', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError')));
        }),
    ) as unknown as typeof fetch;
    const client = makeClient(fetchImpl, 5_000);
    const pending = client.requestJson('GET', '/workspace', { signal: controller.signal });
    controller.abort();
    const error = (await pending.catch((e: unknown) => e)) as PdfpostTransportError;
    expect(error).toBeInstanceOf(PdfpostTransportError);
    expect(error.kind).toBe('aborted');
  });

  it('maps network failures without exposing the API key', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const client = makeClient(fetchImpl);
    const error = (await client.requestJson('GET', '/workspace').catch((e: unknown) => e)) as PdfpostTransportError;
    expect(error).toBeInstanceOf(PdfpostTransportError);
    expect(error.kind).toBe('network');
    expect(error.message).toContain('Could not reach the PDFPost API');
    expect(error.message).not.toContain(TEST_API_KEY);
  });
});

describe('PdfpostApiClient.requestPdf', () => {
  it('returns PDF bytes and parsed binary headers', async () => {
    const { fetchImpl, calls } = mockFetch(pdfResponse());
    const client = makeClient(fetchImpl);
    const res = await client.requestPdf('/render', { body: { templateId: 'K1', data: { a: 1 } } });

    expect(calls[0]!.method).toBe('POST');
    expect(calls[0]!.headers.get('accept')).toBe('application/pdf');
    expect(calls[0]!.headers.get('x-pdfpost-source')).toBe('mcp');
    expect(res.bytes).toEqual(PDF_BYTES);
    expect(res.contentType).toBe('application/pdf');
    expect(res.meta).toMatchObject({ httpStatus: 200, requestId: 'req-pdf-1' });
    expect(res.pdf).toMatchObject({
      templateVersionId: 'VtestVersion',
      renderMs: 37,
      pageCount: 2,
      billedPdf: 1,
      filename: 'invoice-001.pdf',
    });
    expect(res.pdf.idempotentReplay).toBeUndefined();
  });

  it('flags idempotent replays', async () => {
    const { fetchImpl } = mockFetch(pdfResponse(undefined, { headers: { 'x-idempotent-replay': 'true', 'x-billed-pdf': '0' } }));
    const client = makeClient(fetchImpl);
    const res = await client.requestPdf('/render', { body: { templateId: 'K1', data: {} } });
    expect(res.pdf.idempotentReplay).toBe(true);
    expect(res.pdf.billedPdf).toBe(0);
  });

  it('throws PdfpostApiError for a JSON error returned from the render endpoint', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse(
        { error: 'template_disabled', message: 'Template is disabled.', requestId: 'req-x' },
        { status: 400 },
      ),
    );
    const client = makeClient(fetchImpl);
    const error = (await client
      .requestPdf('/render', { body: { templateId: 'K1', data: {} } })
      .catch((e: unknown) => e)) as PdfpostApiError;
    expect(error).toBeInstanceOf(PdfpostApiError);
    expect(error.status).toBe(400);
    expect(error.code).toBe('template_disabled');
  });

  it('rejects a 200 response that is not application/pdf', async () => {
    const { fetchImpl } = mockFetch(
      new Response('{"ok":true}', { status: 200, headers: { 'content-type': 'application/json' } }),
    );
    const client = makeClient(fetchImpl);
    const error = (await client
      .requestPdf('/render', { body: { templateId: 'K1', data: {} } })
      .catch((e: unknown) => e)) as PdfpostTransportError;
    expect(error).toBeInstanceOf(PdfpostTransportError);
    expect(error.kind).toBe('invalid_response');
    expect(error.meta?.httpStatus).toBe(200);
  });
});

describe('parseUpstreamMeta', () => {
  it('handles missing rate-limit headers and HTTP-date retry-after', () => {
    expect(parseUpstreamMeta(200, new Headers())).toEqual({ httpStatus: 200 });
    const future = new Date(Date.now() + 65_000).toUTCString();
    const meta = parseUpstreamMeta(429, new Headers({ 'retry-after': future, 'x-request-id': 'r1' }));
    expect(meta.requestId).toBe('r1');
    expect(meta.retryAfterSecs).toBeGreaterThan(55);
    expect(meta.retryAfterSecs).toBeLessThanOrEqual(65);
  });
});
