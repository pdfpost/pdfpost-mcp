import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { AppConfig } from '../src/lib/config';
import { loadConfig } from '../src/lib/config';

export const TEST_API_KEY = `ppk_${'A'.repeat(43)}`;
export const TEST_API_KEY_2 = `ppk_${'b'.repeat(43)}`;

export const PDF_BYTES = new TextEncoder().encode(
  '%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n',
);

export function jsonResponse(
  body: unknown,
  options: { status?: number; headers?: Record<string, string> } = {},
): Response {
  return new Response(JSON.stringify(body), {
    status: options.status ?? 200,
    headers: {
      'content-type': 'application/json; charset=utf-8',
      'x-request-id': 'req-test-1',
      'x-ratelimit-limit': '45',
      'x-ratelimit-remaining': '44',
      'x-ratelimit-reset': '30',
      ...options.headers,
    },
  });
}

export function pdfResponse(
  bytes: Uint8Array = PDF_BYTES,
  options: { headers?: Record<string, string> } = {},
): Response {
  return new Response(new Blob([bytes as unknown as BlobPart], { type: 'application/pdf' }), {
    status: 200,
    headers: {
      'content-type': 'application/pdf',
      'content-disposition': 'attachment; filename="invoice-001.pdf"',
      'x-request-id': 'req-pdf-1',
      'x-template-version-id': 'VtestVersion',
      'x-render-ms': '37',
      'x-page-count': '2',
      'x-pdf-bytes': String(bytes.byteLength),
      'x-billed-pdf': '1',
      'x-ratelimit-limit': '45',
      'x-ratelimit-remaining': '43',
      'x-ratelimit-reset': '12',
      ...options.headers,
    },
  });
}

export interface FetchCall {
  url: URL;
  method: string;
  headers: Headers;
  body: unknown;
  signal: AbortSignal | null | undefined;
  redirect: RequestRedirect | undefined;
}

export type FetchResponder = (call: FetchCall) => Response | Promise<Response>;

/** Builds a `fetch` mock that records calls and returns canned responses. */
export function mockFetch(responder: FetchResponder | Response): {
  fetchImpl: typeof fetch;
  calls: FetchCall[];
} {
  const calls: FetchCall[] = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const url = input instanceof URL ? input : new URL(String(input));
    const method = (init?.method ?? 'GET').toUpperCase();
    const headers = new Headers(init?.headers);
    let body: unknown;
    if (typeof init?.body === 'string' && init.body.length > 0) {
      try {
        body = JSON.parse(init.body);
      } catch {
        body = init.body;
      }
    }
    const call: FetchCall = { url, method, headers, body, signal: init?.signal, redirect: init?.redirect };
    calls.push(call);
    if (responder instanceof Response) return responder.clone();
    return responder(call);
  }) as typeof fetch;
  return { fetchImpl, calls };
}

export async function makeTempDir(prefix = 'pdfpost-mcp-test-'): Promise<string> {
  return mkdtemp(path.join(os.tmpdir(), prefix));
}

export async function removeTempDir(dir: string): Promise<void> {
  await rm(dir, { recursive: true, force: true });
}

export function testConfig(overrides: Partial<AppConfig> = {}): AppConfig {
  return {
    ...loadConfig({
      PDFPOST_API_BASE_URL: 'http://upstream.test/api/v1',
      PDFPOST_MCP_ARTIFACT_SECRET: 'test-secret-0123456789abcdef0123456789abcdef',
      PDFPOST_MCP_ARTIFACT_DIR: path.join(os.tmpdir(), 'pdfpost-mcp-test-artifacts-unused'),
      PDFPOST_MCP_OUTPUT_DIR: path.join(os.tmpdir(), 'pdfpost-mcp-test-output-unused'),
    }),
    ...overrides,
  };
}
