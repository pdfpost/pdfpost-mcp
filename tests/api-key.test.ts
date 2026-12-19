import { describe, expect, it } from 'vitest';
import {
  API_KEY_LENGTH,
  extractApiKeyFromHeaders,
  validateApiKey,
} from '../src/lib/api-key';
import { TEST_API_KEY, TEST_API_KEY_2 } from './helpers';

describe('validateApiKey', () => {
  it('accepts a 47-character ppk_ key', () => {
    expect(TEST_API_KEY).toHaveLength(API_KEY_LENGTH);
    expect(validateApiKey(TEST_API_KEY)).toEqual({ ok: true, key: TEST_API_KEY });
    expect(validateApiKey(`  ${TEST_API_KEY}  `)).toEqual({ ok: true, key: TEST_API_KEY });
  });

  it.each([
    ['empty', ''],
    ['undefined', undefined],
    ['wrong prefix', `pk_${'A'.repeat(44)}`],
    ['too short', `ppk_${'A'.repeat(42)}`],
    ['too long', `ppk_${'A'.repeat(44)}`],
    ['invalid base64url chars', `ppk_${'A'.repeat(42)}+`],
    ['whitespace inside', `ppk_${'A'.repeat(20)} ${'A'.repeat(22)}`],
    ['extra bearer text', `Bearer ${TEST_API_KEY}`],
  ])('rejects %s', (_label, value) => {
    const result = validateApiKey(value);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/Missing|Invalid/);
  });
});

describe('extractApiKeyFromHeaders', () => {
  it('reads Authorization: Bearer, case-insensitively', () => {
    expect(extractApiKeyFromHeaders(new Headers({ Authorization: `Bearer ${TEST_API_KEY}` }))).toEqual({
      ok: true,
      key: TEST_API_KEY,
    });
    expect(extractApiKeyFromHeaders(new Headers({ authorization: `bearer ${TEST_API_KEY}` }))).toEqual({
      ok: true,
      key: TEST_API_KEY,
    });
  });

  it('accepts X-PDFPost-API-Key when Authorization is absent', () => {
    expect(extractApiKeyFromHeaders(new Headers({ 'X-PDFPost-API-Key': TEST_API_KEY }))).toEqual({
      ok: true,
      key: TEST_API_KEY,
    });
  });

  it('prefers Authorization when both headers are present', () => {
    const result = extractApiKeyFromHeaders(
      new Headers({ Authorization: `Bearer ${TEST_API_KEY}`, 'X-PDFPost-API-Key': TEST_API_KEY_2 }),
    );
    expect(result).toEqual({ ok: true, key: TEST_API_KEY });
  });

  it('rejects non-Bearer and missing credentials with 401', () => {
    const basic = extractApiKeyFromHeaders(new Headers({ Authorization: 'Basic abc' }));
    expect(basic).toMatchObject({ ok: false, status: 401 });

    const missing = extractApiKeyFromHeaders(new Headers());
    expect(missing).toMatchObject({ ok: false, status: 401 });
    if (!missing.ok) expect(missing.message).toContain('Missing PDFPost API key');
  });

  it('rejects malformed keys', () => {
    const bad = extractApiKeyFromHeaders(new Headers({ Authorization: 'Bearer not-a-key' }));
    expect(bad).toMatchObject({ ok: false, status: 401 });
    if (!bad.ok) expect(bad.message).toContain('Invalid PDFPost API key format');
  });
});
