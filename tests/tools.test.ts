import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/lib/config';
import { createToolContext, type ToolContext } from '../src/lib/mcp/context';
import { createPdfpostMcpServer } from '../src/lib/mcp/server';
import {
  PDF_BYTES,
  TEST_API_KEY,
  jsonResponse,
  mockFetch,
  pdfResponse,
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
  'confirm_pdf_template_asset_upload',
  'create_email_template',
  'create_email_template_version',
  'create_pdf_template',
  'create_pdf_template_asset_upload_token',
  'create_pdf_template_version',
  'create_render_batch_token',
  'deliver_email',
  'deliver_email_batch',
  'get_email_template',
  'get_email_template_attachment',
  'get_email_template_attachment_version',
  'get_email_template_logs',
  'get_email_template_version',
  'get_job',
  'get_overview',
  'get_pdf_template',
  'get_pdf_template_logs',
  'get_pdf_template_version',
  'get_workspace',
  'list_email_template_attachments',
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

function makeCtx(
  fetchImpl: typeof fetch,
  options: {
    config?: Partial<AppConfig>;
    signal?: AbortSignal;
  } = {},
): ToolContext {
  return createToolContext({
    apiKey: TEST_API_KEY,
    config: testConfig(options.config),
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
  it('exposes exactly 31 unique tools with schemas, descriptions and server instructions', async () => {
    const { fetchImpl } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const { tools } = await client.listTools();
      const names = tools.map((t) => t.name).sort();
      expect(names).toEqual(EXPECTED_TOOLS);
      expect(new Set(names).size).toBe(31);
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
      expect(byName.render_pdf?.description).toContain('output defaults to "stream"');
      expect(byName.render_pdf?.description).toContain('upstream R2 artifact');
      expect(byName.render_pdf?.description).toContain('resource_link');
      expect(byName.render_pdf?.description).toContain('stores nothing');
      const renderProps = byName.render_pdf?.inputSchema.properties as Record<string, unknown> | undefined;
      expect(renderProps).toHaveProperty('output');
      expect(renderProps).not.toHaveProperty('savePath');
      expect(renderProps).not.toHaveProperty('includePdfBase64');

      expect(client.getServerVersion()).toMatchObject({ name: 'pdfpost-mcp', title: 'PDFPost', version: '0.1.0' });
      const instructions = client.getInstructions() ?? '';
      expect(instructions).toContain('DRAFT-ONLY');
      expect(instructions).toContain('idempotencyKey');
      expect(instructions).toContain('plan_email_not_supported');
      expect(instructions).toContain('controlled Shopify Liquid');
      expect(instructions).toContain('1,024');
      expect(instructions).toContain('512 KiB');
      expect(instructions).toContain('ID naming convention: all PDF template and render tools take and return templateId; all email template and delivery tools take and return emailTemplateId; PDF attachment slots inside email templates and deliveries use pdfTemplateId.');
      expect(instructions.length).toBeLessThan(32_768);
      const emailVerProps = byName.create_email_template_version?.inputSchema.properties as Record<string, { description?: string }> | undefined;
      expect(emailVerProps?.variables?.description).toContain('enum');
      expect(emailVerProps?.variables?.description).toContain('date');
      expect(emailVerProps?.variables?.description).not.toContain('PDF templates');
      const pdfCreateProps = byName.create_pdf_template?.inputSchema.properties as Record<string, { description?: string }> | undefined;
      expect(pdfCreateProps?.variables?.description).toContain('image');
      expect(pdfCreateProps?.variables?.description).toContain('color');
      expect(pdfCreateProps?.variables?.description).toContain('array');
      expect(pdfCreateProps?.variables?.description).not.toContain('Email templates');
      const batchProps = byName.render_pdf_batch?.inputSchema.properties as Record<string, { description?: string }> | undefined;
      expect(batchProps?.filenameRule?.description).toContain('Liquid');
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
  it('maps all 30 JSON tools to the documented method, path, query and body', async () => {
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
          computed: { root: { subtotal: 'round(sum(items, amount), 2)' } },
          changelog: 'with computed',
        },
        method: 'PUT',
        pathname: '/api/v1/templates/K7mN2pQ9xR4/versions/V3dRaFt7qW2',
        body: {
          schemaVersion: 3,
          layout: { pages: [] },
          variables: {},
          computed: { root: { subtotal: 'round(sum(items, amount), 2)' } },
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
        name: 'create_pdf_template_asset_upload_token',
        args: { contentType: 'image/webp', contentLength: 2048 },
        method: 'POST',
        pathname: '/api/v1/templates/assets/upload-token',
        body: { contentType: 'image/webp', contentLength: 2048 },
      },
      {
        name: 'confirm_pdf_template_asset_upload',
        args: { uploadToken: 'tok_asset_123' },
        method: 'POST',
        pathname: '/api/v1/templates/assets/confirm',
        body: { uploadToken: 'tok_asset_123' },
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
        args: { emailTemplateId: 'E6fG1hI4jK9', versionId: 'EV9mN2pQ4rS' },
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
        args: { emailTemplateId: 'E6fG1hI4jK9' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/versions',
      },
      {
        name: 'get_email_template_version',
        args: { emailTemplateId: 'E6fG1hI4jK9', versionId: 'EV9mN2pQ4rS' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/versions/EV9mN2pQ4rS',
      },
      {
        name: 'create_email_template_version',
        args: {
          emailTemplateId: 'E6fG1hI4jK9',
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
          emailTemplateId: 'E6fG1hI4jK9',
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
        args: { emailTemplateId: 'E6fG1hI4jK9', status: 'succeeded', source: 'agent', limit: 10 },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/logs',
        query: { status: 'succeeded', source: 'agent', limit: '10' },
      },
      {
        name: 'list_email_template_attachments',
        args: { emailTemplateId: 'E6fG1hI4jK9', versionId: 'EV9mN2pQ4rS' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/attachments',
        query: { versionId: 'EV9mN2pQ4rS' },
      },
      {
        name: 'get_email_template_attachment',
        args: { emailTemplateId: 'E6fG1hI4jK9', pdfTemplateId: 'K7mN2pQ9xR4', versionId: 'EV9mN2pQ4rS' },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/attachments/K7mN2pQ9xR4',
        query: { versionId: 'EV9mN2pQ4rS' },
      },
      {
        name: 'get_email_template_attachment_version',
        args: {
          emailTemplateId: 'E6fG1hI4jK9',
          pdfTemplateId: 'K7mN2pQ9xR4',
          pdfVersionId: 'V2xY5zA8bC3',
          versionId: 'EV9mN2pQ4rS',
        },
        method: 'GET',
        pathname: '/api/v1/email-templates/E6fG1hI4jK9/attachments/K7mN2pQ9xR4/versions/V2xY5zA8bC3',
        query: { versionId: 'EV9mN2pQ4rS' },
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
          filenameRule: 'CI-{{ invoiceNo | strip | upcase }}.pdf',
          idempotencyKey: 'idem-batch-1',
        },
        method: 'POST',
        pathname: '/api/v1/render/batch',
        body: {
          templateId: 'K7mN2pQ9xR4',
          data: [{ invoiceNo: 'CI-1' }],
          filenameRule: 'CI-{{ invoiceNo | strip | upcase }}.pdf',
        },
        idempotencyKey: 'idem-batch-1',
      },
      {
        name: 'deliver_email',
        args: {
          emailTemplateId: 'E6fG1hI4jK9',
          to: 'customs@pdfpost.app',
          cc: ['ops@pdfpost.app'],
          replyTo: 'customs-desk@pdfpost.app',
          data: { invoiceNo: 'CI-2026-0812' },
          attachments: [
            {
              pdfTemplateId: 'K7mN2pQ9xR4',
              data: { invoiceNo: 'CI-2026-0812' },
            },
          ],
          channelId: 'MC1a2B3c4D5',
          idempotencyKey: 'idem-deliver-1',
        },
        method: 'POST',
        pathname: '/api/v1/deliver',
        body: {
          emailTemplateId: 'E6fG1hI4jK9',
          to: 'customs@pdfpost.app',
          cc: ['ops@pdfpost.app'],
          replyTo: 'customs-desk@pdfpost.app',
          data: { invoiceNo: 'CI-2026-0812' },
          attachments: [
            {
              pdfTemplateId: 'K7mN2pQ9xR4',
              data: { invoiceNo: 'CI-2026-0812' },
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
              to: 'customs-de@pdfpost.app',
              cc: ['ops@pdfpost.app'],
              data: { invoiceNo: 'CI-2026-0812' },
              attachments: [
                {
                  pdfTemplateId: 'K7mN2pQ9xR4',
                  data: {},
                },
              ],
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
              to: 'customs-de@pdfpost.app',
              cc: ['ops@pdfpost.app'],
              data: { invoiceNo: 'CI-2026-0812' },
              attachments: [
                {
                  pdfTemplateId: 'K7mN2pQ9xR4',
                  data: {},
                },
              ],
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

  it('rejects templateId on all 6 email template management tools in favor of emailTemplateId', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const emailManagementCases: Array<{ name: string; extra?: Record<string, unknown> }> = [
        { name: 'get_email_template' },
        { name: 'list_email_template_versions' },
        { name: 'get_email_template_version', extra: { versionId: 'EV1' } },
        { name: 'create_email_template_version' },
        {
          name: 'update_email_template_draft',
          extra: {
            versionId: 'EV1',
            subject: 'Subj',
            bodyFormat: 'html',
            bodyContent: '<p>Hi</p>',
            variables: {},
          },
        },
        { name: 'get_email_template_logs' },
      ];
      for (const item of emailManagementCases) {
        const bad = await callTool(client, {
          name: item.name,
          arguments: { templateId: 'E6fG1hI4jK9', ...item.extra },
        });
        expect(bad.isError, `${item.name} must reject templateId`).toBe(true);
      }
      expect(calls).toHaveLength(0);
      for (const item of emailManagementCases) {
        const good = await callTool(client, {
          name: item.name,
          arguments: { emailTemplateId: 'E6fG1hI4jK9', ...item.extra },
        });
        expect(good.isError, `${item.name} must accept emailTemplateId`).not.toBe(true);
      }
      expect(calls).toHaveLength(emailManagementCases.length);
    } finally {
      await close();
    }
  });

  it('rejects removed attachment fields and top-level batch attachments via strict schemas', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const rejectedCases: Array<{ name: string; arguments: Record<string, unknown> }> = [
        {
          name: 'create_email_template',
          arguments: {
            name: 'Invoice',
            attachments: [{ pdfTemplateId: 'K1', filenameRule: 'CI.pdf', dataPath: 'invoice' }],
          },
        },
        {
          name: 'update_email_template_draft',
          arguments: {
            emailTemplateId: 'E1',
            versionId: 'EV1',
            subject: 'Subj',
            bodyFormat: 'html',
            bodyContent: '<p>Hi</p>',
            variables: {},
            attachments: [{ pdfTemplateId: 'K1', filenameRule: 'CI.pdf', dataPath: 'invoice' }],
          },
        },
        {
          name: 'deliver_email',
          arguments: {
            emailTemplateId: 'E1',
            to: 'ops@pdfpost.app',
            attachments: [{ pdfTemplateId: 'K1', filenameRule: 'CI.pdf' }],
          },
        },
        {
          name: 'deliver_email',
          arguments: {
            emailTemplateId: 'E1',
            to: 'ops@pdfpost.app',
            attachments: [{ pdfTemplateId: 'K1', dataPath: 'invoice' }],
          },
        },
        {
          name: 'deliver_email',
          arguments: {
            emailTemplateId: 'E1',
            to: 'ops@pdfpost.app',
            attachments: [{ pdfTemplateId: 'K1', pdfVersionId: 'V1' }],
          },
        },
        {
          name: 'deliver_email_batch',
          arguments: {
            emailTemplateId: 'E1',
            recipients: [{ to: 'ops@pdfpost.app' }],
            attachments: [{ pdfTemplateId: 'K1', data: {} }],
          },
        },
      ];
      for (const testCase of rejectedCases) {
        const res = await callTool(client, testCase);
        expect(res.isError, `${testCase.name} ${JSON.stringify(testCase.arguments)}`).toBe(true);
      }
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('rejects invalid args on email template attachment inspection tools before calling upstream', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const badCalls: Array<{ name: string; arguments: Record<string, unknown> }> = [
        { name: 'list_email_template_attachments', arguments: { emailTemplateId: 'E1', extra: true } },
        { name: 'get_email_template_attachment', arguments: { emailTemplateId: 'E1' } },
        {
          name: 'get_email_template_attachment_version',
          arguments: { emailTemplateId: 'E1', pdfTemplateId: 'P1' },
        },
      ];
      for (const bad of badCalls) {
        const res = await callTool(client, bad);
        expect(res.isError, bad.name).toBe(true);
      }
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it('allows up to 50 CC addresses and rejects 51 on deliver_email and deliver_email_batch', async () => {
    const { fetchImpl, calls } = mockFetch(
      jsonResponse({ jobId: 'J1', requestId: 'req-1', status: 'queued', pollUrl: '/api/v1/jobs/J1' }, { status: 202 }),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    const cc50 = Array.from({ length: 50 }, (_, i) => `cc${i}@example.com`);
    const cc51 = [...cc50, 'cc50@example.com'];
    try {
      const okSingle = await callTool(client, {
        name: 'deliver_email',
        arguments: { emailTemplateId: 'E1', to: 'ops@pdfpost.app', cc: cc50 },
      });
      expect(okSingle.isError).not.toBe(true);

      const okBatch = await callTool(client, {
        name: 'deliver_email_batch',
        arguments: {
          emailTemplateId: 'E1',
          recipients: [{ to: 'ops@pdfpost.app', cc: cc50 }],
        },
      });
      expect(okBatch.isError).not.toBe(true);
      expect(calls).toHaveLength(2);

      const badSingle = await callTool(client, {
        name: 'deliver_email',
        arguments: { emailTemplateId: 'E1', to: 'ops@pdfpost.app', cc: cc51 },
      });
      expect(badSingle.isError).toBe(true);

      const badBatch = await callTool(client, {
        name: 'deliver_email_batch',
        arguments: {
          emailTemplateId: 'E1',
          recipients: [{ to: 'ops@pdfpost.app', cc: cc51 }],
        },
      });
      expect(badBatch.isError).toBe(true);
      expect(calls).toHaveLength(2);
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

describe('persistent template asset upload tools', () => {
  it('validates upload-token and confirm schemas strictly before calling upstream', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      for (const bad of [
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'application/pdf', contentLength: 100 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/png', contentLength: 100 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/webp', contentLength: 0 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/webp', contentLength: 5242881 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/svg+xml', contentLength: 5242881 } },
        { name: 'create_render_batch_token', arguments: { files: [{ clientRef: 'legacy.png', contentType: 'image/png', contentLength: 100 }] } },
        { name: 'create_render_batch_token', arguments: { files: [{ clientRef: 'big.svg', contentType: 'image/svg+xml', contentLength: 5242881 }] } },
        { name: 'confirm_pdf_template_asset_upload', arguments: { uploadToken: '' } },
      ]) {
        const result = await callTool(client, bad);
        expect(result.isError, JSON.stringify(bad)).toBe(true);
      }
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it.each([
    ['asset_upload_token_invalid', 400, 'expired'],
    ['asset_upload_not_found', 400, 'staging uploadUrl'],
    ['asset_too_large', 413, '5 MiB'],
  ])('provides actionable error hints for %s', async (code, status, expectedHint) => {
    const { fetchImpl } = mockFetch(
      jsonResponse({ error: code, message: `Upstream ${code}` }, { status }),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'confirm_pdf_template_asset_upload',
        arguments: { uploadToken: 'tok_probe' },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toBe(code);
      expect(String(result.structuredContent?.hint ?? '')).toContain(expectedHint);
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

  it('adds Liquid and schema hints for template_schema_invalid responses', async () => {
    const { fetchImpl } = mockFetch(
      jsonResponse(
        {
          error: 'template_schema_invalid',
          message: 'Template failed static validation.',
          errors: [{ path: 'pages[0].elements[0].content', code: 'invalid_bind_syntax', message: 'unsupported filter' }],
        },
        { status: 422 },
      ),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'update_pdf_template_draft',
        arguments: {
          templateId: 'K7mN2pQ9xR4',
          versionId: 'V3dRaFt7qW2',
          layout: { pages: [] },
          variables: {},
        },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({
        error: 'template_schema_invalid',
        httpStatus: 422,
      });
      const hint = String(result.structuredContent?.hint);
      expect(hint).toContain('controlled Shopify Liquid');
      expect(hint).toContain('maxLength <= 1024');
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

const ARTIFACT_RESPONSE = {
  requestId: 'req-artifact-1',
  templateId: 'K7mN2pQ9xR4',
  templateVersionId: 'VtestVersion',
  downloadFilename: 'CI-2026-0812.pdf',
  artifactBytes: 44210,
  pageCount: 2,
  renderMs: 38,
  billedPdf: 1,
  idempotentReplay: false,
  downloadUrl: 'https://mock-r2.test/artifacts/temp/ws_test/render-req-artifact-1.pdf?X-Amz-Signature=mock',
  downloadUrlExpiresInSecs: 900,
  artifactExpiresAt: '2027-02-25T02:30:00Z',
  artifactExpired: false,
};

describe('render_pdf output handling', () => {
  it('stream (default): forwards output="stream" and returns the PDF as an embedded resource without any URL', async () => {
    const { fetchImpl, calls } = mockFetch(pdfResponse());
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: {
          templateId: 'K7mN2pQ9xR4',
          data: { invoiceNo: 'CI-1' },
          idempotencyKey: 'idem-stream-1',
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
        delivery: 'embedded_resource',
        embeddedPdf: true,
        requestId: 'req-pdf-1',
        rateLimit: { limit: 45, remaining: 43, reset: 12 },
      });
      expect(structured.downloadUrl).toBeUndefined();
      expect(result.content.some((block) => block.type === 'resource_link')).toBe(false);

      const resource = result.content.find((block) => block.type === 'resource');
      expect(resource).toBeDefined();
      expect(resource?.type === 'resource' && resource.resource.mimeType).toBe('application/pdf');
      if (resource?.type === 'resource' && 'blob' in resource.resource) {
        expect(resource.resource.blob).toBe(Buffer.from(PDF_BYTES).toString('base64'));
        expect(resource.resource.uri).toBe('urn:pdfpost:pdf:req-pdf-1');
      } else {
        throw new Error('expected an embedded blob resource');
      }

      expect(calls).toHaveLength(1);
      expect(calls[0]!.method).toBe('POST');
      expect(calls[0]!.url.pathname).toBe('/api/v1/render');
      expect(calls[0]!.headers.get('accept')).toBe('application/pdf');
      expect(calls[0]!.headers.get('idempotency-key')).toBe('idem-stream-1');
      expect(calls[0]!.body).toEqual({
        templateId: 'K7mN2pQ9xR4',
        data: { invoiceNo: 'CI-1' },
        output: 'stream',
      });
    } finally {
      await close();
    }
  });

  it('stream: sanitizes a path-like Content-Disposition filename', async () => {
    const { fetchImpl } = mockFetch(
      pdfResponse(PDF_BYTES, {
        headers: { 'content-disposition': 'attachment; filename="../../etc/invoice.pdf"' },
      }),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: {} },
      });
      expect(result.isError).not.toBe(true);
      expect(result.structuredContent?.filename).toBe('invoice.pdf');
    } finally {
      await close();
    }
  });

  it('artifact: forwards output="artifact", preserves upstream R2 JSON, and adds a resource_link without embedding or local storage', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse(ARTIFACT_RESPONSE));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: {
          templateId: 'K7mN2pQ9xR4',
          data: { invoiceNo: 'CI-1' },
          output: 'artifact',
          idempotencyKey: 'idem-artifact-1',
        },
      });
      expect(result.isError).not.toBe(true);
      const structured = result.structuredContent as Record<string, unknown>;
      // Upstream JSON is preserved exactly: no locally invented fields or URLs.
      expect(structured).toEqual(ARTIFACT_RESPONSE);
      expect(structured.downloadUrl).toBe(ARTIFACT_RESPONSE.downloadUrl);
      expect(structured.delivery).toBeUndefined();
      expect(structured.embeddedPdf).toBeUndefined();
      expect(String(structured.downloadUrl)).not.toContain('/api/artifacts');

      // Artifact mode never embeds the PDF or hosts a download URL.
      expect(result.content.some((block) => block.type === 'resource')).toBe(false);
      const link = result.content.find((block) => block.type === 'resource_link');
      expect(link).toMatchObject({
        type: 'resource_link',
        uri: ARTIFACT_RESPONSE.downloadUrl,
        name: ARTIFACT_RESPONSE.downloadFilename,
        mimeType: 'application/pdf',
        size: ARTIFACT_RESPONSE.artifactBytes,
      });

      expect(calls).toHaveLength(1);
      expect(calls[0]!.method).toBe('POST');
      expect(calls[0]!.url.pathname).toBe('/api/v1/render');
      expect(calls[0]!.headers.get('accept')).toBe('application/json');
      expect(calls[0]!.headers.get('content-type')).toBe('application/json');
      expect(calls[0]!.headers.get('idempotency-key')).toBe('idem-artifact-1');
      expect(calls[0]!.body).toEqual({
        templateId: 'K7mN2pQ9xR4',
        data: { invoiceNo: 'CI-1' },
        output: 'artifact',
      });
    } finally {
      await close();
    }
  });

  it.each([
    ['missing downloadUrl', { ...ARTIFACT_RESPONSE, downloadUrl: undefined }],
    ['empty downloadUrl', { ...ARTIFACT_RESPONSE, downloadUrl: '   ' }],
    ['non-string downloadUrl', { ...ARTIFACT_RESPONSE, downloadUrl: 123 }],
    ['malformed downloadUrl', { ...ARTIFACT_RESPONSE, downloadUrl: 'not a url' }],
    ['non-http downloadUrl', { ...ARTIFACT_RESPONSE, downloadUrl: 'ftp://mock-r2.test/file.pdf' }],
  ])('artifact: returns isError for %s', async (_label, payload) => {
    const { fetchImpl, calls } = mockFetch(jsonResponse(payload));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: {}, output: 'artifact' },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: 'invalid_artifact_response' });
      expect(result.content.some((block) => block.type === 'resource_link')).toBe(false);
      expect(result.content.some((block) => block.type === 'resource')).toBe(false);
      expect(calls).toHaveLength(1);
      expect(calls[0]!.body).toEqual({
        templateId: 'K7mN2pQ9xR4',
        data: {},
        output: 'artifact',
      });
    } finally {
      await close();
    }
  });

  it('artifact: returns isError when the upstream JSON body is not an object', async () => {
    const { fetchImpl } = mockFetch(jsonResponse(['not', 'an', 'object']));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'render_pdf',
        arguments: { templateId: 'K7mN2pQ9xR4', data: {}, output: 'artifact' },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent).toMatchObject({ error: 'invalid_artifact_response' });
    } finally {
      await close();
    }
  });

  it('rejects removed local-only arguments via the strict schema (no includePdfBase64, no savePath)', async () => {
    const { fetchImpl, calls } = mockFetch(pdfResponse());
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      for (const args of [
        { templateId: 'K7mN2pQ9xR4', data: {}, output: 'artifact', includePdfBase64: true },
        { templateId: 'K7mN2pQ9xR4', data: {}, output: 'artifact', savePath: 'out.pdf' },
      ]) {
        const result = await callTool(client, { name: 'render_pdf', arguments: args });
        expect(result.isError).toBe(true);
      }
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });
});

describe('persistent template asset upload tools', () => {
  it('validates upload-token and confirm schemas strictly before calling upstream', async () => {
    const { fetchImpl, calls } = mockFetch(jsonResponse({ ok: true }));
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      for (const bad of [
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'application/pdf', contentLength: 100 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/png', contentLength: 100 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/webp', contentLength: 0 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/webp', contentLength: 5242881 } },
        { name: 'create_pdf_template_asset_upload_token', arguments: { contentType: 'image/svg+xml', contentLength: 5242881 } },
        { name: 'create_render_batch_token', arguments: { files: [{ clientRef: 'legacy.png', contentType: 'image/png', contentLength: 100 }] } },
        { name: 'create_render_batch_token', arguments: { files: [{ clientRef: 'big.svg', contentType: 'image/svg+xml', contentLength: 5242881 }] } },
        { name: 'confirm_pdf_template_asset_upload', arguments: { uploadToken: '' } },
      ]) {
        const result = await callTool(client, bad);
        expect(result.isError, JSON.stringify(bad)).toBe(true);
      }
      expect(calls).toHaveLength(0);
    } finally {
      await close();
    }
  });

  it.each([
    ['asset_upload_token_invalid', 400, 'expired'],
    ['asset_upload_not_found', 400, 'staging uploadUrl'],
    ['asset_too_large', 413, '5 MiB'],
  ])('provides actionable error hints for %s', async (code, status, expectedHint) => {
    const { fetchImpl } = mockFetch(
      jsonResponse({ error: code, message: `Upstream ${code}` }, { status }),
    );
    const { client, close } = await connect(makeCtx(fetchImpl));
    try {
      const result = await callTool(client, {
        name: 'confirm_pdf_template_asset_upload',
        arguments: { uploadToken: 'tok_probe' },
      });
      expect(result.isError).toBe(true);
      expect(result.structuredContent?.error).toBe(code);
      expect(String(result.structuredContent?.hint ?? '')).toContain(expectedHint);
    } finally {
      await close();
    }
  });
});
