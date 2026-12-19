import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  createArtifact,
  readArtifact,
  sanitizePdfFilename,
} from '../src/lib/mcp/artifact-store';
import { PDF_BYTES, makeTempDir, removeTempDir, testConfig } from './helpers';

let dir: string;

beforeEach(async () => {
  dir = await makeTempDir('pdfpost-mcp-artifacts-');
});

afterEach(async () => {
  vi.restoreAllMocks();
  await removeTempDir(dir);
});

describe('sanitizePdfFilename', () => {
  it('strips traversal and unsafe characters and enforces a .pdf suffix', () => {
    expect(sanitizePdfFilename('../../etc/passwd')).toBe('passwd.pdf');
    expect(sanitizePdfFilename('invoice "final" <1>.pdf')).toBe('invoice _final_ _1_.pdf');
    expect(sanitizePdfFilename('report')).toBe('report.pdf');
    expect(sanitizePdfFilename('')).toBe('document.pdf');
    expect(sanitizePdfFilename(undefined, 'fallback.pdf')).toBe('fallback.pdf');
    expect(sanitizePdfFilename('.hidden')).toBe('hidden.pdf');
  });

  it('caps very long names while keeping the extension', () => {
    const result = sanitizePdfFilename(`${'a'.repeat(300)}.pdf`);
    expect(result.length).toBeLessThanOrEqual(140);
    expect(result.endsWith('.pdf')).toBe(true);
  });
});

describe('artifact store', () => {
  it('stores a PDF and returns a signed URL that the download path can verify', async () => {
    const config = testConfig({ artifactDir: dir, artifactTtlSeconds: 300 });
    const created = await createArtifact(config, 'http://127.0.0.1:3001/', PDF_BYTES, 'invoice.pdf');

    expect(created.id).toMatch(/^[a-f0-9]{32}$/);
    expect(created.filename).toBe('invoice.pdf');
    expect(created.url).toMatch(
      new RegExp(`^http://127\\.0\\.0\\.1:3001/api/artifacts/${created.id}\\?token=`),
    );
    expect(created.expiresAtEpoch).toBeGreaterThan(Math.floor(Date.now() / 1000));

    expect(created.token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const sidecarRaw = await readFile(path.join(dir, `${created.id}.json`), 'utf8');
    expect(sidecarRaw).not.toContain(created.token);
    expect((JSON.parse(sidecarRaw) as { tokenHash?: string }).tokenHash).toMatch(/^[a-f0-9]{64}$/);

    const read = await readArtifact(config, created.id, created.token);
    expect(read).not.toBeNull();
    expect(read?.bytes).toEqual(PDF_BYTES);
    expect(read?.filename).toBe('invoice.pdf');

    const mode = (await stat(path.join(dir, `${created.id}.pdf`))).mode & 0o777;
    expect(mode).toBe(0o600);
  });

  it('rejects tampered tokens, wrong ids, malformed tokens, and missing tokens', async () => {
    const config = testConfig({ artifactDir: dir });
    const created = await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'a.pdf');
    const other = await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'b.pdf');

    const last = created.token.at(-1) === 'A' ? 'B' : 'A';
    const tampered = `${created.token.slice(0, -1)}${last}`;
    expect(await readArtifact(config, created.id, tampered)).toBeNull();
    expect(await readArtifact(config, created.id, null)).toBeNull();
    expect(await readArtifact(config, created.id, 'not-a-token')).toBeNull();
    expect(await readArtifact(config, other.id, created.token)).toBeNull();
    expect(await readArtifact(config, '../etc/passwd', created.token)).toBeNull();
    expect(await readArtifact(config, created.id, `${created.token}x`)).toBeNull();
  });

  it('expires links after the configured TTL', async () => {
    const config = testConfig({ artifactDir: dir, artifactTtlSeconds: 60 });
    const now = 1_800_000_000_000;
    const dateSpy = vi.spyOn(Date, 'now').mockReturnValue(now);
    const created = await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'a.pdf');
    dateSpy.mockReturnValue(now + 60_000);
    expect(await readArtifact(config, created.id, created.token)).toBeNull();

    dateSpy.mockReturnValue(now + 59_999);
    expect(await readArtifact(config, created.id, created.token)).not.toBeNull();
  });

  it('cleans up expired artifacts on later writes', async () => {
    let now = 1_800_000_000_000;
    vi.spyOn(Date, 'now').mockImplementation(() => now);
    const config = testConfig({ artifactDir: dir, artifactTtlSeconds: 60 });
    const old = await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'old.pdf');
    expect(await readArtifact(config, old.id, old.token)).not.toBeNull();

    now += 120_000;
    await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'new.pdf');

    // The old sidecar is gone; even a still-unexpired token cannot resolve it.
    await expect(stat(path.join(dir, `${old.id}.json`))).rejects.toThrow();
    expect(await readArtifact(config, old.id, old.token)).toBeNull();
  });

  it('verifies links from a new config instance using only the shared artifact directory (no process secret)', async () => {
    const writer = testConfig({ artifactDir: dir, artifactTtlSeconds: 300 });
    const created = await createArtifact(writer, 'http://localhost:3001', PDF_BYTES, 'shared.pdf');
    const reader = testConfig({ artifactDir: dir, artifactTtlSeconds: 300 });
    const read = await readArtifact(reader, created.id, created.token);
    expect(read?.bytes).toEqual(PDF_BYTES);
    expect(read?.filename).toBe('shared.pdf');
  });

  it('uses unique random ids for identical PDFs', async () => {
    const config = testConfig({ artifactDir: dir });
    const a = await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'same.pdf');
    const b = await createArtifact(config, 'http://localhost:3001', PDF_BYTES, 'same.pdf');
    expect(a.id).not.toBe(b.id);
    expect(a.token).not.toBe(b.token);
  });
});
