/**
 * PDFPost API key format (architecture/apis/api_key.md §1):
 * `ppk_` + 43 base64url characters (256-bit CSPRNG), 47 characters total.
 */
export const API_KEY_PREFIX = 'ppk_';
export const API_KEY_PATTERN = /^ppk_[A-Za-z0-9_-]{43}$/;
export const API_KEY_LENGTH = 47;

export type ApiKeyValidation = { ok: true; key: string } | { ok: false; message: string };

export function validateApiKey(raw: string | null | undefined): ApiKeyValidation {
  const key = (raw ?? '').trim();
  if (!key) {
    return {
      ok: false,
      message:
        'Missing PDFPost API key. Send `Authorization: Bearer ppk_...` (HTTP) or set PDFPOST_API_KEY (stdio).',
    };
  }
  if (!API_KEY_PATTERN.test(key)) {
    return {
      ok: false,
      message:
        'Invalid PDFPost API key format. Keys look like `ppk_<43 base64url characters>` and are 47 characters long. Never include whitespace or extra text.',
    };
  }
  return { ok: true, key };
}

export type HeaderApiKeyResult =
  | { ok: true; key: string }
  | { ok: false; status: 401; message: string };

/**
 * Extracts the PDFPost API key from incoming MCP HTTP headers.
 * Standard `Authorization: Bearer <key>` is preferred; `X-PDFPost-API-Key`
 * is accepted as a fallback for clients that cannot customize Authorization.
 */
export function extractApiKeyFromHeaders(headers: Headers): HeaderApiKeyResult {
  const auth = headers.get('authorization');
  let candidate: string | null = null;

  if (auth) {
    const match = /^Bearer\s+(\S+)$/i.exec(auth.trim());
    if (!match) {
      return {
        ok: false,
        status: 401,
        message: 'Authorization header must use the `Bearer <pdfpost_api_key>` scheme.',
      };
    }
    candidate = match[1] ?? null;
  } else {
    candidate = headers.get('x-pdfpost-api-key');
  }

  const validated = validateApiKey(candidate);
  if (!validated.ok) {
    return { ok: false, status: 401, message: validated.message };
  }
  return { ok: true, key: validated.key };
}
