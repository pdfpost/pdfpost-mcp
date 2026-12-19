import { describe, expect, it } from 'vitest';
import {
  evaluateCors,
  jsonHttpError,
  resolvePublicUrl,
  withResponseHeaders,
} from '../src/lib/mcp/http-utils';
import { testConfig } from './helpers';

describe('evaluateCors', () => {
  it('allows non-browser clients that send no Origin', () => {
    const decision = evaluateCors(null, testConfig());
    expect(decision).toEqual({ allowed: true, headers: {} });
  });

  it('denies browser origins by default', () => {
    const decision = evaluateCors('https://evil.example', testConfig());
    expect(decision.allowed).toBe(false);
    expect(decision.headers).toEqual({});
  });

  it('allows configured origins and echoes them with Vary', () => {
    const config = testConfig({ corsOrigins: ['https://allowed.example'] });
    const decision = evaluateCors('https://allowed.example', config);
    expect(decision.allowed).toBe(true);
    expect(decision.headers['Access-Control-Allow-Origin']).toBe('https://allowed.example');
    expect(decision.headers.Vary).toBe('Origin');
    expect(decision.headers['Access-Control-Allow-Headers']).toContain('Authorization');
    expect(decision.headers['Access-Control-Expose-Headers']).toContain('Mcp-Session-Id');
  });

  it('allows any origin when configured with *', () => {
    const config = testConfig({ corsOrigins: ['*'] });
    expect(evaluateCors('https://any.example', config).allowed).toBe(true);
  });
});

describe('resolvePublicUrl', () => {
  it('prefers the configured public URL', () => {
    const config = testConfig({ publicUrl: 'https://mcp.example.com/base' });
    const request = new Request('http://internal:3001/api/mcp', { headers: { host: 'internal:3001' } });
    expect(resolvePublicUrl(request, config)).toBe('https://mcp.example.com/base');
  });

  it('derives from Host and forwarded headers', () => {
    const config = testConfig();
    const direct = new Request('http://127.0.0.1:3001/api/mcp', {
      headers: { host: '127.0.0.1:3001' },
    });
    expect(resolvePublicUrl(direct, config)).toBe('http://127.0.0.1:3001');

    const proxied = new Request('http://internal:3001/api/mcp', {
      headers: {
        'x-forwarded-proto': 'https, http',
        'x-forwarded-host': 'mcp.pdfpost.app, internal:3001',
      },
    });
    expect(resolvePublicUrl(proxied, config)).toBe('https://mcp.pdfpost.app');
  });

  it('falls back to the request origin on a malformed host header', () => {
    const config = testConfig();
    const request = new Request('http://127.0.0.1:3001/api/mcp', {
      headers: { host: 'evil.example/path?x=1' },
    });
    expect(resolvePublicUrl(request, config)).toBe('http://127.0.0.1:3001');
  });
});

describe('response helpers', () => {
  it('adds CORS and no-store headers without dropping the body', async () => {
    const original = new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
    const wrapped = withResponseHeaders(original, { 'Access-Control-Allow-Origin': 'https://allowed.example' });
    expect(wrapped.status).toBe(200);
    expect(wrapped.headers.get('Access-Control-Allow-Origin')).toBe('https://allowed.example');
    expect(wrapped.headers.get('Cache-Control')).toBe('no-store');
    expect(wrapped.headers.get('X-Content-Type-Options')).toBe('nosniff');
    await expect(wrapped.json()).resolves.toEqual({ ok: true });
  });

  it('builds JSON errors with no-store and custom headers', async () => {
    const response = jsonHttpError(401, 'unauthorized', 'Missing key', { 'WWW-Authenticate': 'Bearer' });
    expect(response.status).toBe(401);
    expect(response.headers.get('WWW-Authenticate')).toBe('Bearer');
    expect(response.headers.get('Cache-Control')).toBe('no-store');
    await expect(response.json()).resolves.toEqual({ error: 'unauthorized', message: 'Missing key' });
  });
});
