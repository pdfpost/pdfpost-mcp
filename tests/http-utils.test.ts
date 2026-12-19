import { describe, expect, it } from 'vitest';
import {
  evaluateCors,
  jsonHttpError,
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
