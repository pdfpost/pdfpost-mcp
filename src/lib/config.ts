import { randomBytes } from 'node:crypto';
import os from 'node:os';
import path from 'node:path';

export const DEFAULT_API_BASE_URL = 'https://api.pdfpost.app/api/v1';
export const DEFAULT_UPSTREAM_TIMEOUT_MS = 60_000;
export const DEFAULT_ARTIFACT_TTL_SECONDS = 600;
export const DEFAULT_MAX_BODY_BYTES = 36 * 1024 * 1024;

export type EnvLike = Record<string, string | undefined>;

export interface AppConfig {
  /** Upstream PDFPost API base URL including `/api/v1` (never has a trailing slash). */
  apiBaseUrl: string;
  /** Timeout for one upstream HTTP request, in milliseconds. */
  upstreamTimeoutMs: number;
  /** Explicit public origin for generated artifact URLs; derived from the request when unset. */
  publicUrl?: string;
  /** Directory holding short-lived rendered PDF artifacts for HTTP-mode downloads. */
  artifactDir: string;
  /** Lifetime of a rendered PDF artifact URL, in seconds. */
  artifactTtlSeconds: number;
  /** HMAC secret used to sign artifact download URLs. */
  artifactSecret: string;
  /** True when `artifactSecret` was generated for this process (not configured). */
  artifactSecretIsEphemeral: boolean;
  /** Directory used by stdio mode when saving rendered PDFs without an explicit `savePath`. */
  outputDir: string;
  /** Whether HTTP-mode callers may pass `savePath` and write files on this server. */
  allowServerSave: boolean;
  /** Browser origins allowed to call the HTTP MCP endpoint. Empty means browser calls are rejected. */
  corsOrigins: string[];
  /** Maximum MCP request body size accepted by the HTTP transport. */
  maxBodyBytes: number;
}

function parseIntegerEnv(
  env: EnvLike,
  name: string,
  fallback: number,
  min: number,
  max: number,
): number {
  const raw = env[name]?.trim();
  if (!raw) return fallback;
  if (!/^\d+$/.test(raw)) return fallback;
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < min || value > max) return fallback;
  return value;
}

/**
 * Normalizes a PDFPost API base URL. A bare origin (`https://api.pdfpost.app`)
 * is upgraded to the documented `/api/v1` base; custom paths are preserved.
 */
export function normalizeApiBaseUrl(raw: string | undefined): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return DEFAULT_API_BASE_URL;

  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('PDFPOST_API_BASE_URL must be a valid absolute http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('PDFPOST_API_BASE_URL must use http or https.');
  }
  if (url.username || url.password) {
    throw new Error('PDFPOST_API_BASE_URL must not contain credentials.');
  }
  if (url.search || url.hash) {
    throw new Error('PDFPOST_API_BASE_URL must not contain a query string or fragment.');
  }

  let pathname = url.pathname.replace(/\/+$/, '');
  if (!pathname) {
    pathname = '/api/v1';
  }
  return `${url.origin}${pathname}`;
}

function normalizePublicUrl(raw: string | undefined): string | undefined {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return undefined;
  let url: URL;
  try {
    url = new URL(trimmed);
  } catch {
    throw new Error('PDFPOST_MCP_PUBLIC_URL must be a valid absolute http(s) URL.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    throw new Error('PDFPOST_MCP_PUBLIC_URL must use http or https.');
  }
  if (url.username || url.password) {
    throw new Error('PDFPOST_MCP_PUBLIC_URL must not contain credentials.');
  }
  if (url.search || url.hash) {
    throw new Error('PDFPOST_MCP_PUBLIC_URL must not contain a query string or fragment.');
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`;
}

function parseCorsOrigins(raw: string | undefined): string[] {
  return (raw ?? '')
    .split(',')
    .map((v) => v.trim())
    .filter(Boolean)
    .map((v) => {
      if (v === '*') return v;
      try {
        return new URL(v).origin;
      } catch {
        throw new Error('PDFPOST_MCP_CORS_ORIGINS entries must be origins (e.g. https://app.pdfpost.app) or *.');
      }
    });
}

/** Builds runtime configuration from environment variables. */
export function loadConfig(env: EnvLike = process.env): AppConfig {
  const explicitSecret = env.PDFPOST_MCP_ARTIFACT_SECRET?.trim();
  const artifactDirRaw = env.PDFPOST_MCP_ARTIFACT_DIR?.trim();
  const outputDirRaw = env.PDFPOST_MCP_OUTPUT_DIR?.trim();

  return {
    apiBaseUrl: normalizeApiBaseUrl(env.PDFPOST_API_BASE_URL),
    upstreamTimeoutMs: parseIntegerEnv(
      env,
      'PDFPOST_MCP_UPSTREAM_TIMEOUT_MS',
      DEFAULT_UPSTREAM_TIMEOUT_MS,
      5_000,
      600_000,
    ),
    publicUrl: normalizePublicUrl(env.PDFPOST_MCP_PUBLIC_URL),
    artifactDir: artifactDirRaw || path.join(os.tmpdir(), 'pdfpost-mcp-artifacts'),
    artifactTtlSeconds: parseIntegerEnv(
      env,
      'PDFPOST_MCP_ARTIFACT_TTL_SECONDS',
      DEFAULT_ARTIFACT_TTL_SECONDS,
      60,
      86_400,
    ),
    artifactSecret: explicitSecret || randomBytes(32).toString('hex'),
    artifactSecretIsEphemeral: !explicitSecret,
    outputDir: outputDirRaw ? path.resolve(outputDirRaw) : path.resolve(process.cwd(), 'pdfpost-mcp-output'),
    allowServerSave: env.PDFPOST_MCP_ALLOW_LOCAL_SAVE === '1',
    corsOrigins: parseCorsOrigins(env.PDFPOST_MCP_CORS_ORIGINS),
    maxBodyBytes: parseIntegerEnv(env, 'PDFPOST_MCP_MAX_BODY_BYTES', DEFAULT_MAX_BODY_BYTES, 1024, 64 * 1024 * 1024),
  };
}

const CONFIG_GLOBAL_KEY = '__pdfpostMcpConfig__';

type ConfigGlobal = typeof globalThis & {
  [CONFIG_GLOBAL_KEY]?: { config: AppConfig; envFingerprint: string };
};

function envFingerprint(env: EnvLike): string {
  return [
    env.PDFPOST_API_BASE_URL,
    env.PDFPOST_MCP_UPSTREAM_TIMEOUT_MS,
    env.PDFPOST_MCP_PUBLIC_URL,
    env.PDFPOST_MCP_ARTIFACT_DIR,
    env.PDFPOST_MCP_ARTIFACT_TTL_SECONDS,
    env.PDFPOST_MCP_ARTIFACT_SECRET,
    env.PDFPOST_MCP_OUTPUT_DIR,
    env.PDFPOST_MCP_ALLOW_LOCAL_SAVE,
    env.PDFPOST_MCP_CORS_ORIGINS,
    env.PDFPOST_MCP_MAX_BODY_BYTES,
  ].join('\u0000');
}

/**
 * Process-wide config cache. The artifact signing secret must stay stable for
 * the lifetime of the process so download URLs created by one request remain
 * verifiable by the artifact route on a later request. In dev HMR the cache is
 * kept on `globalThis`; the fingerprint lets tests or env changes refresh it.
 */
export function getConfig(env: EnvLike = process.env): AppConfig {
  const g = globalThis as ConfigGlobal;
  const fingerprint = envFingerprint(env);
  if (g[CONFIG_GLOBAL_KEY]?.envFingerprint === fingerprint) {
    return g[CONFIG_GLOBAL_KEY]!.config;
  }
  const config = loadConfig(env);
  g[CONFIG_GLOBAL_KEY] = { config, envFingerprint: fingerprint };
  return config;
}

/** Clears the process-wide config cache (tests only). */
export function resetConfigCache(): void {
  delete (globalThis as ConfigGlobal)[CONFIG_GLOBAL_KEY];
}
