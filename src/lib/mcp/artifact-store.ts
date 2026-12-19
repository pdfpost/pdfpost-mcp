import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config';

/**
 * Short-lived rendered PDF artifacts for the HTTP transport.
 *
 * The upstream `POST /api/v1/render` currently returns a PDF body directly and
 * does not provide a download URL. MCP tool results are JSON/text oriented, and
 * many harnesses cannot use embedded binary resources, so the MCP server stores
 * the PDF under a random id and returns a short-lived HMAC-signed download URL.
 *
 * TODO(open-api): this is an interim compatibility layer. When the Open API
 * adds the planned `stream | artifact` output mode (see
 * architecture/apis/open_api.md §9) and `POST /api/v1/render` can return an
 * upstream R2 `downloadUrl`, switch `render_pdf` to that URL and remove this
 * store, `/api/artifacts`, and the `PDFPOST_MCP_ARTIFACT_*` configuration.
 *
 * Files live on local disk (default `os.tmpdir()/pdfpost-mcp-artifacts`); use a
 * shared directory when running more than one replica.
 */

const ARTIFACT_ID_PATTERN = /^[a-f0-9]{32}$/;
const LAST_CLEANUP_GLOBAL_KEY = '__pdfpostMcpLastArtifactCleanup__';

type CleanupGlobal = typeof globalThis & { [LAST_CLEANUP_GLOBAL_KEY]?: number };

export interface ArtifactCreated {
  id: string;
  filename: string;
  expiresAtEpoch: number;
  expiresAt: string;
  token: string;
  url: string;
}

export interface ArtifactData {
  id: string;
  filename: string;
  bytes: Uint8Array;
  expiresAtEpoch: number;
}

interface ArtifactSidecar {
  id: string;
  filename: string;
  createdAt: string;
  expiresAtEpoch: number;
}

/** Limits a filename to a safe single path segment for Content-Disposition and disk storage. */
export function sanitizePdfFilename(raw: string | undefined, fallback = 'document.pdf'): string {
  const base = (raw ?? '').trim().replace(/^.*[\\/]/, '');
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?\\/]/g, '_')
    .replace(/\s+/g, ' ')
    .replace(/^\.+/, '')
    .trim();
  if (!cleaned) return fallback;
  const withExt = /\.pdf$/i.test(cleaned) ? cleaned : `${cleaned}.pdf`;
  if (withExt.length <= 140) return withExt;
  return `${withExt.slice(0, 135)}.pdf`;
}

function encodeBase64Url(input: Buffer): string {
  return input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function signArtifactToken(id: string, expiresAtEpoch: number, secret: string): string {
  const mac = createHmac('sha256', secret).update(`${id}:${expiresAtEpoch}`).digest();
  return encodeBase64Url(mac);
}

function verifyArtifactToken(id: string, token: string, secret: string, nowEpoch: number): number | null {
  const match = /^(\d{1,12})\.([A-Za-z0-9_-]{43})$/.exec(token);
  if (!match?.[1] || !match[2]) return null;
  const expiresAtEpoch = Number(match[1]);
  if (!Number.isSafeInteger(expiresAtEpoch) || expiresAtEpoch <= nowEpoch) return null;
  const expected = signArtifactToken(id, expiresAtEpoch, secret);
  const actual = match[2];
  const expectedBuf = Buffer.from(expected);
  const actualBuf = Buffer.from(actual);
  if (expectedBuf.length !== actualBuf.length) return null;
  if (!timingSafeEqual(expectedBuf, actualBuf)) return null;
  return expiresAtEpoch;
}

function artifactPaths(dir: string, id: string): { pdf: string; meta: string } {
  return {
    pdf: path.join(dir, `${id}.pdf`),
    meta: path.join(dir, `${id}.json`),
  };
}

async function cleanupExpiredArtifacts(dir: string, nowEpoch: number): Promise<void> {
  const g = globalThis as CleanupGlobal;
  const last = g[LAST_CLEANUP_GLOBAL_KEY] ?? 0;
  if (nowEpoch - last < 30) return;
  g[LAST_CLEANUP_GLOBAL_KEY] = nowEpoch;
  try {
    const entries = await readdir(/* turbopackIgnore: true */ dir);
    for (const entry of entries) {
      if (!entry.endsWith('.json')) continue;
      const id = entry.slice(0, -5);
      if (!ARTIFACT_ID_PATTERN.test(id)) continue;
      try {
        const metaPath = path.join(dir, entry);
        const parsed = JSON.parse(await readFile(/* turbopackIgnore: true */ metaPath, 'utf8')) as Partial<ArtifactSidecar>;
        if (typeof parsed.expiresAtEpoch !== 'number' || parsed.expiresAtEpoch > nowEpoch) continue;
        const paths = artifactPaths(dir, id);
        await unlink(/* turbopackIgnore: true */ paths.pdf).catch(() => undefined);
        await unlink(/* turbopackIgnore: true */ paths.meta).catch(() => undefined);
      } catch {
        // Best-effort cleanup; a later pass retries unreadable sidecars.
      }
    }
  } catch {
    // Directory may not exist yet or be temporarily unavailable; cleanup is best-effort.
  }
}

/** Stores a rendered PDF and returns its signed, expiring download URL. */
export async function createArtifact(
  config: AppConfig,
  publicUrl: string,
  bytes: Uint8Array,
  rawFilename: string,
): Promise<ArtifactCreated> {
  const id = randomBytes(16).toString('hex');
  const filename = sanitizePdfFilename(rawFilename);
  const nowEpoch = Math.floor(Date.now() / 1000);
  const expiresAtEpoch = nowEpoch + config.artifactTtlSeconds;
  const token = `${expiresAtEpoch}.${signArtifactToken(id, expiresAtEpoch, config.artifactSecret)}`;
  const dir = path.resolve(config.artifactDir);
  const paths = artifactPaths(dir, id);

  await mkdir(dir, { recursive: true, mode: 0o700 });
  const sidecar: ArtifactSidecar = {
    id,
    filename,
    createdAt: new Date(nowEpoch * 1000).toISOString(),
    expiresAtEpoch,
  };
  // Write the PDF first so a reader never sees metadata without content.
  await writeFile(/* turbopackIgnore: true */ paths.pdf, bytes, { mode: 0o600 });
  await writeFile(/* turbopackIgnore: true */ paths.meta, JSON.stringify(sidecar), { mode: 0o600, encoding: 'utf8' });
  await cleanupExpiredArtifacts(dir, nowEpoch);

  const base = publicUrl.replace(/\/+$/, '');
  const url = `${base}/api/artifacts/${id}?token=${encodeURIComponent(token)}`;
  return {
    id,
    filename,
    expiresAtEpoch,
    expiresAt: new Date(expiresAtEpoch * 1000).toISOString(),
    token,
    url,
  };
}

/** Reads an artifact after verifying its id shape, HMAC token, and expiry. */
export async function readArtifact(
  config: AppConfig,
  id: string,
  token: string | null,
): Promise<ArtifactData | null> {
  if (!ARTIFACT_ID_PATTERN.test(id) || !token) return null;
  const nowEpoch = Math.floor(Date.now() / 1000);
  const expiresAtEpoch = verifyArtifactToken(id, token, config.artifactSecret, nowEpoch);
  if (expiresAtEpoch === null) return null;

  const dir = path.resolve(config.artifactDir);
  const paths = artifactPaths(dir, id);
  try {
    const [sidecarRaw, bytes] = await Promise.all([
      readFile(/* turbopackIgnore: true */ paths.meta, 'utf8'),
      readFile(/* turbopackIgnore: true */ paths.pdf),
    ]);
    const sidecar = JSON.parse(sidecarRaw) as Partial<ArtifactSidecar>;
    const filename = sanitizePdfFilename(sidecar.filename);
    return {
      id,
      filename,
      bytes: new Uint8Array(bytes),
      expiresAtEpoch,
    };
  } catch {
    return null;
  }
}
