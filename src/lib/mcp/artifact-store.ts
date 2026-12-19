import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { mkdir, readFile, readdir, unlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import type { AppConfig } from '../config';

/**
 * Short-lived rendered PDF artifacts for the hosted HTTP transport.
 *
 * The upstream `POST /api/v1/render` currently returns a PDF body directly and
 * does not provide a download URL. MCP tool results are JSON/text oriented, so
 * `render_pdf` with `output: "artifact"` stores the PDF under a random id and
 * returns a short-lived download URL.
 *
 * Security model (no global signing secret):
 * - artifact id: 128-bit random hex;
 * - download token: 256-bit random base64url, stored only as a SHA-256 hash in
 *   the sidecar file next to the PDF;
 * - download links are verified against the stored hash and the sidecar expiry.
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
const ARTIFACT_TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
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
  /** SHA-256 hex of the download token; the token itself is never written to disk. */
  tokenHash: string;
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

function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

function verifyTokenHash(token: string, expectedHex: string): boolean {
  if (!/^[a-f0-9]{64}$/.test(expectedHex)) return false;
  const actual = Buffer.from(hashToken(token), 'hex');
  const expected = Buffer.from(expectedHex, 'hex');
  return actual.length === expected.length && timingSafeEqual(actual, expected);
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

/** Stores a rendered PDF and returns its random, expiring download URL. */
export async function createArtifact(
  config: AppConfig,
  publicUrl: string,
  bytes: Uint8Array,
  rawFilename: string,
): Promise<ArtifactCreated> {
  const id = randomBytes(16).toString('hex');
  const token = randomBytes(32).toString('base64url');
  const filename = sanitizePdfFilename(rawFilename);
  const nowEpoch = Math.floor(Date.now() / 1000);
  const expiresAtEpoch = nowEpoch + config.artifactTtlSeconds;
  const dir = path.resolve(config.artifactDir);
  const paths = artifactPaths(dir, id);

  await mkdir(dir, { recursive: true, mode: 0o700 });
  const sidecar: ArtifactSidecar = {
    id,
    filename,
    createdAt: new Date(nowEpoch * 1000).toISOString(),
    expiresAtEpoch,
    tokenHash: hashToken(token),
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

/** Reads an artifact after verifying its id shape, random token hash, and expiry. */
export async function readArtifact(
  config: AppConfig,
  id: string,
  token: string | null,
): Promise<ArtifactData | null> {
  if (!ARTIFACT_ID_PATTERN.test(id) || !token || !ARTIFACT_TOKEN_PATTERN.test(token)) return null;
  const nowEpoch = Math.floor(Date.now() / 1000);
  const dir = path.resolve(config.artifactDir);
  const paths = artifactPaths(dir, id);

  try {
    const sidecarRaw = await readFile(/* turbopackIgnore: true */ paths.meta, 'utf8');
    const sidecar = JSON.parse(sidecarRaw) as Partial<ArtifactSidecar>;
    if (
      sidecar.id !== id ||
      typeof sidecar.expiresAtEpoch !== 'number' ||
      sidecar.expiresAtEpoch <= nowEpoch ||
      typeof sidecar.tokenHash !== 'string' ||
      !verifyTokenHash(token, sidecar.tokenHash)
    ) {
      return null;
    }

    const bytes = await readFile(/* turbopackIgnore: true */ paths.pdf);
    return {
      id,
      filename: sanitizePdfFilename(sidecar.filename),
      bytes: new Uint8Array(bytes),
      expiresAtEpoch: sidecar.expiresAtEpoch,
    };
  } catch {
    return null;
  }
}
