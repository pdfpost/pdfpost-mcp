import type { AppConfig } from '../config';
import { PdfpostApiClient } from './api-client';

export interface ToolContext {
  /** PDFPost API key for this request. Never logged or returned to clients. */
  apiKey: string;
  config: AppConfig;
  /** Upstream API client bound to this API key and config. */
  api: PdfpostApiClient;
  /** Fetch implementation injected in tests; defaults to the global fetch. */
  fetchImpl?: typeof fetch;
}

export interface CreateToolContextOptions {
  apiKey: string;
  config: AppConfig;
  fetchImpl?: typeof fetch;
  /** Request-scoped abort signal (HTTP request disconnect / shutdown). */
  signal?: AbortSignal;
}

/** Builds a per-session tool context with a bound upstream API client. */
export function createToolContext(options: CreateToolContextOptions): ToolContext {
  const { apiKey, config, fetchImpl, signal } = options;
  const api = new PdfpostApiClient({
    baseUrl: config.apiBaseUrl,
    apiKey,
    timeoutMs: config.upstreamTimeoutMs,
    fetchImpl,
    signal,
  });
  return {
    apiKey,
    config,
    api,
    fetchImpl,
  };
}
