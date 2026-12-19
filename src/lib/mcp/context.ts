import type { AppConfig } from '../config';
import { PdfpostApiClient } from './api-client';

export interface ToolContext {
  /** `http`: remote MCP server (Streamable HTTP). `stdio`: local `pdfpost-mcp` process. */
  mode: 'http' | 'stdio';
  /** PDFPost API key for this session/request. Never logged or returned to clients. */
  apiKey: string;
  config: AppConfig;
  /** Public origin used to build artifact download URLs in HTTP mode. */
  publicUrl?: string;
  /** Upstream API client bound to this API key and config. */
  api: PdfpostApiClient;
  /** Fetch implementation injected in tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export interface CreateToolContextOptions {
  mode: 'http' | 'stdio';
  apiKey: string;
  config: AppConfig;
  publicUrl?: string;
  fetchImpl?: typeof fetch;
  /** Request-scoped abort signal (HTTP request disconnect / shutdown). */
  signal?: AbortSignal;
}

/** Builds a per-session tool context with a bound upstream API client. */
export function createToolContext(options: CreateToolContextOptions): ToolContext {
  const { mode, apiKey, config, publicUrl, fetchImpl, signal } = options;
  const api = new PdfpostApiClient({
    baseUrl: config.apiBaseUrl,
    apiKey,
    timeoutMs: config.upstreamTimeoutMs,
    fetchImpl,
    signal,
  });
  return {
    mode,
    apiKey,
    config,
    publicUrl,
    api,
    fetchImpl,
  };
}
