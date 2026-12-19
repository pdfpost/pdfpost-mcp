import { mkdir, readFile, stat, symlink } from 'node:fs/promises';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { afterEach, describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/lib/config';
import { readArtifact } from '../src/lib/mcp/artifact-store';
import { createToolContext, type ToolContext } from '../src/lib/mcp/context';
import { createPdfpostMcpServer } from '../src/lib/mcp/server';
import {
  PDF_BYTES,
  TEST_API_KEY,
  jsonResponse,
  makeTempDir,
  mockFetch,
  pdfResponse,
  removeTempDir,
  testConfig,
  type FetchResponder,
} from './helpers';

type ToolResult = CallToolResult & { structuredContent?: Record<string, unknown> };

async function callTool(
  client: Client,
  params: { name: string; arguments?: Record<string, unknown> },
): Promise<ToolResult> {
  return (await client.callTool(params)) as ToolResult;
}

const EXPECTED_TOOLS = [
  'create_email_template',
  'create_email_template_version',
  'create_pdf_template',
  'create_pdf_template_version',
  'create_render_batch_token',
  'deliver_email',
  'deliver_email_batch',
  'get_email_template',
  'get_email_template_logs',
  'get_email_template_version',
  'get_job',
  'get_overview',
  'get_pdf_template',
  'get_pdf_template_logs',
  'get_pdf_template_version',
  'get_workspace',
  'list_email_template_versions',
  'list_email_templates',
  'list_pdf_template_versions',
  'list_pdf_templates',
  'preview_pdf_template_version',
  'render_pdf',
  'render_pdf_batch',
  'update_email_template_draft',
  'update_pdf_template_draft',
  'validate_render',
];

const tempDirs: string[] = [];

afterEach(async () => {
  while (tempDirs.length > 0) {
    await removeTempDir(tempDirs.pop()!);
  }
});

async function tempDir(): Promise<string> {
  const dir = await makeTempDir();
  tempDirs.push(dir);
  return dir;
}

function makeCtx(
  fetchImpl: typeof fetch,
  options: {
    mode?: 'http' | 'stdio';
    config?: Partial<AppConfig>;
    publicUrl?: string;
    signal?: AbortSignal;
  } = {},
): ToolContext {
  return createToolContext({
    mode: options.mode ?? 'stdio',
    apiKey: TEST_API_KEY,
    config: testConfig(options.config),
    publicUrl: options.publicUrl,
    fetchImpl,
    signal: options.signal,
  });
}

async function connect(ctx: ToolContext) {
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  const server = createPdfpostMcpServer(ctx);
  const client = new Client({ name: 'pdfpost-mcp-test-client', version: '1.0.0' });
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  return {
    client,
    close: async () => {
      await client.close();
      await server.close();
    },
  };
}

describe('McpServer registration', () => {
  it('exposes exactly 26 unique tools with schemas, descriptions and server instructions', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual(EXPECTED_TOOLS);
      expect(new Set(names).size).toBe(26);
      for (const tool of tools) {
        expect(tool.description, tool.name).toBeTruthy();
        expect(tool.description!.length, tool.name).toBeGreaterThan(20);
        expect(tool.inputSchema, tool.name).toMatchObject({ type: 'object' });
        expect(tool.annotations?.openWorldHint, tool.name).toBe(true);
      }
      const byName = Object.fromEntries(tools.map((t) => [t.name, t]));
      expect(byName.get_workspace?.annotations?.readOnlyHint).toBe(true);
      expect(byName.render_pdf?.annotations?.readOnlyHint).toBe(false);
      expect(byName.validate_render?.annotations?.readOnlyHint).toBe(true);
      expect(byName.preview_pdf_template_version?.annotations?.readOnlyHint).toBe(false);
      expect(byName.update_pdf_template_draft?.description).toContain('omitting it or passing null clears computed');
      expect(byName.create_pdf_template_version?.description).toContain('recorded as lineage');
      const savePathSchema = (
        byName.render_pdf?.inputSchema.properties as Record<string, { description?: string }> | undefined
      )?.savePath;
      expect(savePathSchema?.description).toContain('inside the configured output directory');

      expect(client.getServerVersion()).toMatchObject({ name: 'pdfpost-mcp', title: 'PDFPost', version: '0.1.0' });
      const instructions = client.getInstructions() ?? '';
      expect(instructions).toContain('DRAFT-ONLY');
      expect(instructions).toContain('idempotencyKey');
      expect(instructions).toContain('plan_email_not_supported');
      expect(instructions.length).toBeLessThan(32_768);
    } finally {
      await close();
    }
  });
});

interface RouteCase {
  name: string;
  args: Record<string, unknown>;
  method: 'GET' | 'POST' | 'PUT';
  pathname: string;
  query?: Record<string, string>;
  body?: unknown;
  idempotencyKey?: string;
}

describe('tool → Open API routing', () => {
  it('maps all 25 JSON tools to the documented method, path, query and body', async () => {
    const cases: RouteCase[] = [
      {
        name: 'get_workspace',
        args: {},
        method: 'GET',
        pathname: '/api/v1/workspace',
      },
      {
        name: 'get_overview',
        args: { range: '24h', tz: 'Asia/Shanghai' },
        method: 'GET',
        pathname: '/api/v1/overview',
        query: { range: '24h', tz: 'Asia/Shanghai' },
      },
      {
        name: 'list_pdf_templates',
        args: { q: 'invoice', category: 'trade', status: 'all', limit: 10 },
        method: 'GET',
        pathname: '/api/v1/templates',
        query: { q: 'invoice', category: 'trade', status: 'all', limit: '10' },
      },
      {
        name: 'get_pdf_template',
        args: { templateId: 'K7mN2pQ9xR4' },
        method: 'GET',
        pathname: '/api/v1/templates/K7mN2pQ9xR4',
      },
      {
        name: 'create_pdf_template',
        args: {
          name: 'Agent Packing Slip',
          description: 'Draft authored by Open API',
          category: 'logistics',
          layout: { pages: [{ id: 'p1' }] },
          variables: { customer: { type: 'string', required: true } },
          computed: null,
          sampleData: { customer: 'Acme Corp' },
          changelog: 'initial draft',
        },
        method: 'POST',
        pathname: '/api/v1/templates',
        body: {
          name: 'Agent Packing Slip',
          description: 'Draft authored by Open API',
          category: 'logistics',
          layout: { pages: [{ id: 'p1' }] },
          variables: { customer: { type: 'string', required: true } },
          computed: null,
          sampleData: { customer: 'Acme Corp' },
          changelog: 'initial draft',
        },
      },
      {
        name: 'list_pdf_template_versions',
        args: { templateId: 'K7mN2pQ9xR4' },
        method: 'GET',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions',
      },
      {
        name: 'get_pdf_template_version',
        args: { templateId: 'K7mN2pQ9xR4', versionId: 'V2xY5zA8bC3' },
        method: 'GET',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions/V2xY5zA8bC3',
      },
      {
        name: 'create_pdf_template_version',
        args: {
          templateId: 'K7mN2pQ9xR4',
          sourceVersionId: 'V2xY5zA8bC3',
          changelog: 'clone for v3',
        },
        method: 'POST',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions',
        body: {
          sourceVersionId: 'V2xY5zA8bC3',
          changelog: 'clone for v3',
        },
      },
      {
        name: 'create_pdf_template_version',
        args: {
          templateId: 'K7mN2pQ9xR4',
          sourceVersionId: 'V2xY5zA8bC3',
          layout: { pages: [] },
          variables: {},
          changelog: 'direct with lineage',
        },
        method: 'POST',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions',
        body: {
          sourceVersionId: 'V2xY5zA8bC3',
          layout: { pages: [] },
          variables: {},
          changelog: 'direct with lineage',
        },
      },
      {
        name: 'update_pdf_template_draft',
        args: {
          templateId: 'K7mN2pQ9xR4',
          versionId: 'V3dRaFt7qW2',
          layout: { pages: [] },
          variables: {},
          sampleData: { customer: 'Beta Inc' },
          changelog: 'refined header',
        },
        method: 'PUT',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions/V3dRaFt7qW2',
        body: {
          layout: { pages: [] },
          variables: {},
          sampleData: { customer: 'Beta Inc' },
          changelog: 'refined header',
        },
      },
      {
        name: 'update_pdf_template_draft',
        args: {
          templateId: 'K7mN2pQ9xR4',
          versionId: 'V3dRaFt7qW2',
          schemaVersion: 3,
          layout: { pages: [] },
          variables: {},
          computed: { root: ['subtotal'] },
          changelog: 'with computed',
        },
        method: 'PUT',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions/V3dRaFt7qW2',
        body: {
          schemaVersion: 3,
          layout: { pages: [] },
          variables: {},
          computed: { root: ['subtotal'] },
          changelog: 'with computed',
        },
      },
      {
        name: 'preview_pdf_template_version',
        args: {
          templateId: 'K7mN2pQ9xR4',
          versionId: 'V2xY5zA8bC3',
          data: { customer: 'Preview Co' },
        },
        method: 'POST',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions/V2xY5zA8bC3/preview',
        body: { data: { customer: 'Preview Co' } },
      },
      {
        name: 'get_pdf_template_logs',
        args: { templateId: 'K7mN2pQ9xR4', status: 'failed', channel: 'pdf', source: 'agent', limit: 5 },
        method: 'GET',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/logs',
        query: { status: 'failed', channel: 'pdf', source: 'agent', limit: '5' },
      },
      {
        name: 'list_email_templates',
        args: { q: 'invoice', status: 'all', limit: 5 },
        method: 'GET',
        pathname: '/api/v1/email-templates',
        query: { q: 'invoice', status: 'all', limit: '5' },
      },
      {
        name: 'get_email_template',
        args: { templateId: 'E6fG1hI4jK9', versionId: 'EV9mN2pQ4rS' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9',
        query: { versionId: 'EV9mN2pQ4rS' },
      },
      {
        name: 'create_email_template',
        args: {
          name: 'Invoice Notification',
          description: 'Created via Open API',
          mailBindingType: 'channel',
          mailChannelId: 'MC1a2B3c4D5',
          subject: 'Invoice for {{customer}}',
          bodyFormat: 'html',
          bodyContent: '<p>Hello {{customer}}</p>',
          variables: { customer: { type: 'string', required: true } },
          attachments: [{ pdfTemplateId: 'K7mN2pQ9xR4', filenameRule: 'CI-{{invoiceNo}}.pdf' }],
          sampleData: { customer: 'Alice' },
          changelog: 'initial email draft',
        },
        method: 'POST',
        pathname: '/api/v1/email-templates',
        body: {
          name: 'Invoice Notification',
          description: 'Created via Open API',
          mailBindingType: 'channel',
          mailChannelId: 'MC1a2B3c4D5',
          subject: 'Invoice for {{customer}}',
          bodyFormat: 'html',
          bodyContent: '<p>Hello {{customer}}</p>',
          variables: { customer: { type: 'string', required: true } },
          attachments: [{ pdfTemplateId: 'K7mN2pQ9xR4', filenameRule: 'CI-{{invoiceNo}}.pdf' }],
          sampleData: { customer: 'Alice' },
          changelog: 'initial email draft',
        },
      },
      {
        name: 'list_email_template_versions',
        args: { templateId: 'E6fG1hI4jK9' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/versions',
      },
      {
        name: 'get_email_template_version',
        args: { templateId: 'E6fG1hI4jK9', versionId: 'EV9mN2pQ4rS' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/versions/EV9mN2pQ4rS',
      },
      {
        name: 'create_email_template_version',
        args: {
          templateId: 'E6fG1hI4jK9',
          subject: 'Updated invoice',
          bodyFormat: 'text',
          bodyContent: 'Hello {{customer}}',
          variables: { customer: { type: 'string', required: true } },
          changelog: 'direct draft',
        },
        method: 'POST',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/versions',
        body: {
          subject: 'Updated invoice',
          bodyFormat: 'text',
          bodyContent: 'Hello {{customer}}',
          variables: { customer: { type: 'string', required: true } },
          changelog: 'direct draft',
        },
      },
      {
        name: 'update_email_template_draft',
        args: {
          templateId: 'E6fG1hI4jK9',
          versionId: 'EV2dRaFt9xK1',
          subject: 'Updated Invoice for {{customer}}',
          bodyFormat: 'html',
          bodyContent: '<p>Hi {{customer}}</p>',
          variables: { customer: { type: 'string', required: true } },
        },
        method: 'PUT',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/versions/EV2dRaFt9xK1',
        body: {
          subject: 'Updated Invoice for {{customer}}',
          bodyFormat: 'html',
          bodyContent: '<p>Hi {{customer}}</p>',
          variables: { customer: { type: 'string', required: true } },
        },
      },
      {
        name: 'get_email_template_logs',
        args: { templateId: 'E6fG1hI4jK9', status: 'succeeded', source: 'agent', limit: 10 },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/logs',
        query: { status: 'succeeded', source: 'agent', limit: '10' },
      },
      {
        name: 'validate_render',
        args: { templateId: 'K7mN2pQ9xR4', data: [{ a: 1 }, { a: 2 }], strict: true },
        method: 'POST',
        pathname: '/api/v1/validate',
        body: { templateId: 'K7mN2pQ9xR4', data: [{ a: 1 }, { a: 2 }], strict: true },
      },
      {
        name: 'create_render_batch_token',
        args: {
          files: [{ clientRef: 'img-1', contentType: 'image/webp', contentLength: 1024 }],
        },
        method: 'POST',
        pathname: '/api/v1/render/batch-token',
        body: { files: [{ clientRef: 'img-1', contentType: 'image/webp', contentLength: 1024 }] },
      },
      {
        name: 'render_pdf_batch',
        args: {
          templateId: 'K7mN2pQ9xR4',
          data: [{ invoiceNo: 'CI-1' }],
          filenameRule: 'CI-{{invoiceNo}}.pdf',
          idempotencyKey: 'idem-batch-1',
        },
        method: 'POST',
        pathname: '/api/v1/render/batch',
        body: {
          templateId: 'K7mN2pQ9xR4',
          data: [{ invoiceNo: 'CI-1' }],
          filenameRule: 'CI-{{invoiceNo}}.pdf',
        },
        idempotencyKey: 'idem-batch-1',
      },
      {
        name: 'deliver_email',
        args: {
          emailTemplateId: 'E6fG1hI4jK9',
          to: 'customs@harbor-freight.de',
          cc: ['ops@northwood-logistics.com'],
          replyTo: 'customs-desk@northwood-logistics.com',
          data: { invoiceNo: 'CI-2026-0812' },
          attachments: [
            {
              pdfTemplateId: 'K7mN2pQ9xR4',
              filenameRule: 'CI-{{invoiceNo}}.pdf',
            },
          ],
          channelId: 'MC1a2B3c4D5',
          idempotencyKey: 'idem-deliver-1',
        },
        method: 'POST',
        pathname: '/api/v1/deliver',
        body: {
          emailTemplateId: 'E6fG1hI4jK9',
          to: 'customs@harbor-freight.de',
          cc: ['ops@northwood-logistics.com'],
          replyTo: 'customs-desk@northwood-logistics.com',
          data: { invoiceNo: 'CI-2026-0812' },
          attachments: [
            {
              pdfTemplateId: 'K7mN2pQ9xR4',
              filenameRule: 'CI-{{invoiceNo}}.pdf',
            },
          ],
          channelId: 'MC1a2B3c4D5',
        },
        idempotencyKey: 'idem-deliver-1',
      },
      {
        name: 'deliver_email_batch',
        args: {
          emailTemplateId: 'E6fG1hI4jK9',
          recipients: [
            {
              to: 'customs-de@harbor-freight.de',
              cc: ['ops@northwood-logistics.com'],
              data: { invoiceNo: 'CI-2026-0812' },
            },
          ],
          routingRuleId: 'MR1a2B3c4D5',
          idempotencyKey: 'idem-deliver-batch-1',
        },
        method: 'POST',
        pathname: '/api/v1/deliver/batch',
        body: {
          emailTemplateId: 'E6fG1hI4jK9',
          recipients: [
            {
              to: 'customs-de@harbor-freight.de',
              cc: ['ops@northwood-logistics.com'],
              data: { invoiceNo: 'CI-2026-0812' },
            },
          ],
          routingRuleId: 'MR1a2B3c4D5',
        },
        idempotencyKey: 'idem-deliver-batch-1',
      },
      {
        name: 'get_job',
        args: { jobId: 'J9kL4mN7pQ2' },
        method: 'GET',
        pathname: '/api/v1/jobs/J9kL4mN7pQ2',
      },
    ];

    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      for (const testCase of cases) {
        const before = calls.length;
        const result = await callTool(client, { name: testCase.name, arguments: testCase.args });
        expect(result.isError, testCase.name).not.toBe(true);
        expect(calls.length, testCase.name).toBe(before + 1);

        const call = calls.at(-1)!;
        expect(call.method, testCase.name).toBe(testCase.method);
        expect(call.url.pathname, testCase.name).toBe(testCase.pathname);
        expect(Object.fromEntries(call.url.searchParams.entries()), testCase.name).toEqual(
          testCase.query ?? {},
        );
        expect(call.headers.get('authorization'), testCase.name).toBe(`Bearer ${TEST_API_KEY}`);
        expect(call.headers.get('x-pdfpost-source'), testCase.name).toBe('mcp');
        expect(call.headers.get('user-agent'), testCase.name).toMatch(/^PDFPost-MCP\/\d+\.\d+\.\d+/);
        expect(call.headers.get('idempotency-key'), testCase.name).toBe(testCase.idempotencyKey ?? null);
        expect(call.headers.get('accept'), testCase.name).toBe('application/json');
        if (testCase.body !== undefined) {
          expect(call.body, testCase.name).toEqual(testCase.body);
          expect(call.headers.get('content-type'), testCase.name).toBe('application/json');
        } else {
          expect(call.body, testCase.name).toBeUndefined();
          expect(call.headers.get('content-type'), testCase.name).toBeNull();
        }
        expect(result.structuredContent, testCase.name).toEqual({ ok: true });
        const text = result.content
          .filter((block) => block.type === 'text')
          .map((block) => block.text)
          .join('\n');
        expect(text, testCase.name).toContain('"ok": true');
      }
    } finally {
      await close();
    }
  });

  it('rejects unknown arguments via strict input schemas', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const unknown = await callTool(client, {
        name: 'get_pdf_template',
        arguments: { templateId: 'K1', unexpected: true },
      });
      expect(unknown.isError).toBe(true);
      const missing = await callTool(client, { name: 'get_pdf_template', arguments: {} });
      expect(missing.isError).toBe(true);
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('enforces the upstream 240-character filenameRule limit before calling the API', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ jobId: 'J1' }, { status: 202 }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'render_pdf_batch',
        arguments: {
          templateId: 'K7mN2pQ9xR4',
          data: [{ a: 1 }],
          filenameRule: `${'x'.repeat(241)}.pdf`,
        },
      });
      expect(result.isError).toBe(true);
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });
});

describe('tool error mapping', () => {
  it('returns structured isError results with hint and requiredScope for API errors', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse(
        {
          error: 'insufficient_scope',
          message: 'This API key is missing the required `render` scope.',
          requiredScope: 'render',
          requestId: 'req-forbidden-1',
        },
        { status: 403, headers: { 'x-request-id': 'req-forbidden-1' } },
      ),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, { name: 'get_pdf_template', arguments: { templateId: 'FORBIDDEN' } });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: 'insufficient_scope',
        requiredScope: 'render',
        httpStatus: 403,
        requestId: 'req-forbidden-1',
      });
      expect(String(result.structuredContent?.hint)).toContain('Add scope `render`');
      const text = JSON.stringify(result.content);
      expect(text).toMatch(/PDFPost API error \(HTTP 403, insufficient_scope/);
      expect(text).toContain('hint:');
      expect(text).not.toContain(TEST_API_KEY);
    } finally {
      await close();
    }
  });

  it('adds rate-limit hints and retryAfterSecs for 429 responses', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse(
        { error: 'rate_limit_exceeded', message: 'Too many requests.', retryAfterSecs: 19, limitRpm: 45, billed: false },
        { status: 429, headers: { 'retry-after': '19' } },
      ),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, { name: 'get_workspace', arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: 'rate_limit_exceeded',
        httpStatus: 429,
        retryAfterSecs: 19,
      });
      expect(String(result.structuredContent?.hint)).toContain('Wait 19 second(s)');
    } finally {
      await close();
    }
  });

  it('maps transport failures to upstream_* tool errors', async () => {
    const fetchImpl = (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch;
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, { name: 'get_workspace', arguments: {} });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: 'upstream_network', retryable: true });
      expect(JSON.stringify(result.content)).toContain('PDFPost MCP transport error (network)');
    } finally {
      await close();
    }
  });

  it('aborts the upstream call when the shared request signal aborts (HTTP disconnect)', async () => {
    const controller = new AbortController();
    let markStarted: (() => void) | undefined;
    const started = new Promise<void>((resolve) => {
      markStarted = resolve;
    });
    const fetchImpl = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      markStarted?.();
      return new Promise<Response>((_resolve, reject) => {
        const abort = () => reject(new DOMException('aborted', 'AbortError'));
        if (init?.signal?.aborted) abort();
        else init?.signal?.addEventListener('abort', abort, { once: true });
      });
    }) as unknown as typeof fetch;
    const { client, close } = await connect(makeCtx(fetchImpl, { signal: controller.signal }));
    try {
      const pending = callTool(client, { name: 'get_workspace', arguments: {} });
      await started;
      controller.abort();
      const result = await pending;
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: 'upstream_aborted', retryable: false });
    } finally {
      await close();
    }
  });

  it('keeps the MCP session usable after a tool error', async () => {
    let calls = 0;
    const responder: FetchResponder = () => {
      calls += 1;
      if (calls === 1) {
        return jsonResponse({ error: 'not_found', message: 'Gone' }, { status: 404 });
      }
      return jsonResponse({ workspace: { id: 'ws1' } });
    };
    const { fetchImpl } = mockFetch(responder);
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const bad = await callTool(client, { name: 'get_pdf_template', arguments: { templateId: 'missing' } });
      expect(bad.isError).toBe(true);
      const good = await callTool(client, { name: 'get_workspace', arguments: {} });
      expect(good.isError).not.toBe(true);
      expect(good.structuredContent).toEqual({ workspace: { id: 'ws1' } });
    } finally {
      await close();
    }
  });
});

describe('render_pdf output handling', () => {
  it('stdio: saves a unique file under the output directory and returns savedTo', async () => {
    const outputDir = await tempDir();
    const { fetchImpl, calls } = mockFetch(pdfResponse());
    const ctx = makeCtx(fetchImpl, { mode: 'stdio', config: { outputDir } });
    const { client, close } = await connect(ctx);
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: {
          templateId: 'K7mN2pQ9xR4',
          data: { invoiceNo: 'CI-1' },
          idempotencyKey: 'idem-render-1',
        },
      });
      expect(result.isError).not.toBe(true);
      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured).toMatchObject({
        filename: 'invoice-001.pdf',
        templateId: 'K7mN2pQ9xR4',
        templateVersionId: 'VtestVersion',
        pageCount: 2,
        renderMs: 37,
        pdfBytes: PDF_BYTES.byteLength,
        billedPdf: 1,
        idempotentReplay: false,
        delivery: 'saved_file',
      });
      const savedTo = String(structured.savedTo);
      expect(path.dirname(savedTo)).toBe(outputDir);
      expect(savedTo.endsWith('invoice-001.pdf')).toBe(true);
      expect(new Uint8Array(await readFile(savedTo))).toEqual(PDF_BYTES);
      expect(result.content.some((block) => block.type === 'resource_link')).toBe(false);
      expect(result.content.some((block) => block.type === 'resource')).toBe(false);

      expect(calls[0]!.method).toBe('POST');
      expect(calls[0]!.url.pathname).toBe('/api/v1/render');
      expect(calls[0]!.headers.get('accept')).toBe('application/pdf');
      expect(calls[0]!.headers.get('idempotency-key')).toBe('idem-render-1');
      expect(calls[0]!.body).toEqual({
        templateId: 'K7mN2pQ9xR4',
        data: { invoiceNo: 'CI-1' },
      });
    } finally {
      await close();
    }
  });

  it('stdio: honors savePath relative to the output directory and includePdfBase64', async () => {
    const outputDir = await tempDir();
    const { fetchImpl } = mockFetch(pdfResponse());
    const ctx = makeCtx(fetchImpl, { mode: 'stdio', config: { outputDir } });
    const { client, close } = await connect(ctx);
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: {
          templateId: 'K7mN2pQ9xR4',
          data: {},
          savePath: 'nested/out.pdf',
          includePdfBase64: true,
        },
      });
      expect(result.isError).not.toBe(true);
      const structured = result.structuredContent as Record<string, unknown>;
      const expectedPath = path.join(outputDir, 'nested', 'out.pdf');
      expect(structured.savedTo).toBe(expectedPath);
      expect(structured.delivery).toBe('saved_file+embedded_resource');
      expect(structured.embeddedPdf).toBe(true);
      expect(new Uint8Array(await readFile(expectedPath))).toEqual(PDF_BYTES);

      const resource = result.content.find((block) => block.type === 'resource');
      expect(resource).toBeDefined();
      expect(resource?.type === 'resource' && resource.resource.mimeType).toBe('application/pdf');
      if (resource?.type === 'resource' && 'blob' in resource.resource) {
        expect(resource.resource.blob).toBe(Buffer.from(PDF_BYTES).toString('base64'));
      } else {
        throw new Error('expected an embedded blob resource');
      }
    } finally {
      await close();
    }
  });

  it('stdio: does not overwrite an existing default output file', async () => {
    const outputDir = await tempDir();
    const { fetchImpl } = mockFetch(pdfResponse());
    const ctx = makeCtx(fetchImpl, { mode: 'stdio', config: { outputDir } });
    const { client, close } = await connect(ctx);
    try {
      const first = await callTool(client, { name: 'render_pdf', arguments: { templateId: 'K1', data: {} } });
      const second = await callTool(client, { name: 'render_pdf', arguments: { templateId: 'K1', data: {} } });
      expect(first.isError).not.toBe(true);
      expect(second.isError).not.toBe(true);
      const p1 = String((first.structuredContent as Record<string, unknown>).savedTo);
      const p2 = String((second.structuredContent as Record<string, unknown>).savedTo);
      expect(p1).not.toBe(p2);
      expect(path.basename(p2)).toBe('invoice-001-1.pdf');
      await stat(p1);
      await stat(p2);
    } finally {
      await close();
    }
  });

  it('http: stores a signed artifact, returns resource_link, and rejects local savePath unless enabled', async () => {
    const artifactDir = await tempDir();
    const outputDir = await tempDir();
    const { fetchImpl, calls } = mockFetch(pdfResponse());
    const config = testConfig({
      artifactDir,
      outputDir,
      artifactTtlSeconds: 300,
      artifactSecret: 'http-test-secret',
    });
    const ctx = createToolContext({
      mode: 'http',
      apiKey: TEST_API_KEY,
      config,
      publicUrl: 'http://127.0.0.1:3001',
      fetchImpl,
    });
    const { client, close } = await connect(ctx);
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: { a: 1 } },
      });
      expect(result.isError).not.toBe(true);
      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured.delivery).toBe('download_url');
      const downloadUrl = String(structured.downloadUrl);
      expect(downloadUrl).toMatch(/^http:\/\/127\.0\.0\.1:3001\/api\/artifacts\/[a-f0-9]{32}\?token=/);
      expect(structured.savedTo).toBeUndefined();

      const link = result.content.find((block) => block.type === 'resource_link');
      expect(link).toMatchObject({ type: 'resource_link', uri: downloadUrl, mimeType: 'application/pdf' });

      const parsed = new URL(downloadUrl);
      const id = parsed.pathname.split('/').pop()!;
      const token = parsed.searchParams.get('token');
      const artifact = await readArtifact(config, id, token);
      expect(artifact?.bytes).toEqual(PDF_BYTES);
      expect(artifact?.filename).toBe('invoice-001.pdf');

      const before = calls.length;
      const rejected = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: {}, savePath: 'out.pdf' },
      });
      expect(rejected.isError).toBe(true);
      expect(rejected.structuredContent).toMatchObject({ error: 'file_save_not_allowed' });
      expect(calls.length).toBe(before);
    } finally {
      await close();
    }
  });

  it('http: can save on the server when allowServerSave is explicitly enabled', async () => {
    const artifactDir = await tempDir();
    const outputDir = await tempDir();
    const { fetchImpl } = mockFetch(pdfResponse());
    const config = testConfig({
      artifactDir,
      outputDir,
      allowServerSave: true,
      artifactTtlSeconds: 300,
      artifactSecret: 'http-test-secret',
    });
    const ctx = createToolContext({
      mode: 'http',
      apiKey: TEST_API_KEY,
      config,
      publicUrl: 'http://127.0.0.1:3001',
      fetchImpl,
    });
    const { client, close } = await connect(ctx);
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: {}, savePath: 'saved/invoice.pdf' },
      });
      expect(result.isError).not.toBe(true);
      const structured = result.structuredContent as Record<string, unknown>;
      expect(structured.delivery).toBe('download_url+saved_file');
      expect(structured.savedTo).toBe(path.join(outputDir, 'saved', 'invoice.pdf'));
      expect(structured.downloadUrl).toMatch(/^http:\/\/127\.0\.0\.1:3001\/api\/artifacts\//);
      expect(new Uint8Array(await readFile(String(structured.savedTo)))).toEqual(PDF_BYTES);
    } finally {
      await close();
    }
  });

  it('http: confines savePath to the output directory, including symlinked ancestors', async () => {
    const artifactDir = await tempDir();
    const outputDir = await tempDir();
    const outside = await tempDir();
    const { fetchImpl, calls } = mockFetch(pdfResponse());
    const config = testConfig({
      artifactDir,
      outputDir,
      allowServerSave: true,
      artifactTtlSeconds: 300,
      artifactSecret: 'http-test-secret',
    });
    const ctx = createToolContext({
      mode: 'http',
      apiKey: TEST_API_KEY,
      config,
      publicUrl: 'http://127.0.0.1:3001',
      fetchImpl,
    });
    const { client, close } = await connect(ctx);
    try {
      for (const savePath of ['../escape.pdf', path.join(outside, 'escape.pdf')]) {
        const result = await callTool(client, {
          name: 'render_pdf',
          arguments: { templateId: 'K7mN2pQ9xR4', data: {}, savePath },
        });
        expect(result.isError, savePath).toBe(true);
        expect(result.structuredContent?.error, savePath).toBe('invalid_save_path');
      }

      await mkdir(outputDir, { recursive: true });
      await symlink(outside, path.join(outputDir, 'link'));
      const symlinked = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: {}, savePath: 'link/escape.pdf' },
      });
      expect(symlinked.isError).toBe(true);
      expect(symlinked.structuredContent?.error).toBe('invalid_save_path');
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });
});
