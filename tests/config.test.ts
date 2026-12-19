import { afterEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_API_BASE_URL,
  DEFAULT_MAX_BODY_BYTES,
  DEFAULT_UPSTREAM_TIMEOUT_MS,
  getConfig,
  loadConfig,
  normalizeApiBaseUrl,
  resetConfigCache,
} from '../src/lib/config';

afterEach(() => {
  resetConfigCache();
});

describe('normalizeApiBaseUrl', () => {
  it('uses the production default when unset or blank', () => {
    expect(normalizeApiBaseUrl(undefined)).toBe(DEFAULT_API_BASE_URL);
    expect(normalizeApiBaseUrl('   ')).toBe(DEFAULT_API_BASE_URL);
    expect(DEFAULT_API_BASE_URL).toBe('https://api.pdfpost.app/api/v1');
  });

  it('upgrades a bare origin to /api/v1 and strips trailing slashes', () => {
    expect(normalizeApiBaseUrl('http://127.0.0.1:8080')).toBe('http://127.0.0.1:8080/api/v1');
    expect(normalizeApiBaseUrl('https://api.pdfpost.app/')).toBe('https://api.pdfpost.app/api/v1');
    expect(normalizeApiBaseUrl('https://api.pdfpost.app/api/v1///')).toBe('https://api.pdfpost.app/api/v1');
  });

  it('preserves a custom API path', () => {
    expect(normalizeApiBaseUrl('https://gateway.example.com/pdfpost/api/v1')).toBe(
      'https://gateway.example.com/pdfpost/api/v1',
    );
  });

  it.each([
    'not a url',
    'ftp://api.pdfpost.app/api/v1',
    'https://user:pass@api.pdfpost.app/api/v1',
    'https://api.pdfpost.app/api/v1?x=1',
    'https://api.pdfpost.app/api/v1#frag',
  ])('rejects invalid base URL %s', (value) => {
    expect(() => normalizeApiBaseUrl(value)).toThrow(/PDFPOST_API_BASE_URL/);
  });
});

describe('loadConfig', () => {
  it('applies documented defaults', () => {
    const config = loadConfig({});
    expect(config.apiBaseUrl).toBe(DEFAULT_API_BASE_URL);
    expect(config.upstreamTimeoutMs).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    expect(config.maxBodyBytes).toBe(DEFAULT_MAX_BODY_BYTES);
    expect(config.corsOrigins).toEqual([]);
    expect(Object.keys(config).sort()).toEqual([
      'apiBaseUrl',
      'corsOrigins',
      'maxBodyBytes',
      'upstreamTimeoutMs',
    ]);
  });

  it('reads env overrides and parses origins', () => {
    const config = loadConfig({
      PDFPOST_API_BASE_URL: 'http://127.0.0.1:8080',
      PDFPOST_MCP_UPSTREAM_TIMEOUT_MS: '120000',
      PDFPOST_MCP_CORS_ORIGINS: 'https://allowed.example, http://localhost:3000',
      PDFPOST_MCP_MAX_BODY_BYTES: '1000000',
    });
    expect(config.apiBaseUrl).toBe('http://127.0.0.1:8080/api/v1');
    expect(config.upstreamTimeoutMs).toBe(120000);
    expect(config.corsOrigins).toEqual(['https://allowed.example', 'http://localhost:3000']);
    expect(config.maxBodyBytes).toBe(1000000);
  });

  it('exposes only the documented config keys (no artifact/public-URL configuration)', () => {
    const config = loadConfig({
      PDFPOST_MCP_UNKNOWN_LIMIT: '10',
      UNRELATED_FLAG: 'true',
    });
    expect(config).not.toHaveProperty('publicUrl');
    expect(config).not.toHaveProperty('artifactDir');
    expect(config).not.toHaveProperty('artifactTtlSeconds');
    expect(Object.keys(config).sort()).toEqual([
      'apiBaseUrl',
      'corsOrigins',
      'maxBodyBytes',
      'upstreamTimeoutMs',
    ]);
  });

  it('ignores malformed integer env values and clamps out-of-range ones', () => {
    const config = loadConfig({
      PDFPOST_MCP_UPSTREAM_TIMEOUT_MS: 'soon',
      PDFPOST_MCP_MAX_BODY_BYTES: '999999999',
    });
    expect(config.upstreamTimeoutMs).toBe(DEFAULT_UPSTREAM_TIMEOUT_MS);
    expect(config.maxBodyBytes).toBe(DEFAULT_MAX_BODY_BYTES);
  });

  it('rejects invalid CORS origin entries', () => {
    expect(() => loadConfig({ PDFPOST_MCP_CORS_ORIGINS: 'not-an-origin' })).toThrow(/PDFPOST_MCP_CORS_ORIGINS/);
  });
});

describe('getConfig cache', () => {
  it('keeps the cached config stable across requests', () => {
    resetConfigCache();
    const first = getConfig({});
    const second = getConfig({});
    expect(second).toBe(first);
  });

  it('refreshes when the relevant env changes', () => {
    resetConfigCache();
    const first = getConfig({ PDFPOST_API_BASE_URL: 'http://a.example/api/v1' });
    const second = getConfig({ PDFPOST_API_BASE_URL: 'http://b.example/api/v1' });
    expect(first).not.toBe(second);
    expect(second.apiBaseUrl).toBe('http://b.example/api/v1');
  });
});
