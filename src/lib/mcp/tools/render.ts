import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import {
  batchTokenSchema,
  idempotencyKeySchema,
  jsonObjectSchema,
  pdfVersionIdSchema,
  readAnnotations,
  templateIdSchema,
  writeAnnotations,
} from './shared';
import { artifactRenderResult, streamRenderResult } from './render-result';

export function registerRenderTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'validate_render',
    {
      title: 'Validate PDF render data',
      description:
        'Dry-run validate render data against an enabled PDF template with a published active version (`render` or `templates:read`). Consumes zero quota and writes no audit log; checks the closed inputSchema, computed formulas, bindings, and remote image counts. Use this before render_pdf or render_pdf_batch. templateId must refer to an enabled template.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          versionId: pdfVersionIdSchema
            .optional()
            .describe('Optional published version id; defaults to the template active version.'),
          batchToken: batchTokenSchema.optional(),
          data: z
            .union([jsonObjectSchema, z.array(jsonObjectSchema).min(1)])
            .describe('One render-data object, or a non-empty array of objects for batch validation.'),
          strict: z
            .boolean()
            .optional()
            .describe('When true, reject unknown fields (strict mode); defaults to false.'),
        })
        .strict(),
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      },
    },
    async (args, extra) =>
      runTool('validate_render', async () => {
        const res = await ctx.api.requestJson('POST', '/validate', {
          body: {
            templateId: args.templateId,
            versionId: args.versionId,
            batchToken: args.batchToken,
            data: args.data,
            strict: args.strict,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'create_render_batch_token',
    {
      title: 'Create temporary WebP/SVG upload slots',
      description:
        'Create short-lived signed PUT upload slots for temporary render images (`render`). Only image/webp (static) and image/svg+xml are accepted, 1..5242880 bytes (5 MiB) per file, up to 200 images per batch (60 token requests/min/workspace). Upload bytes to each slot uploadUrl with the exact requiredHeaders, then pass batchToken plus asset keys (tmp:{batchId}/{fileId}.{webp|svg}) in render data. Requires the API deployment to have R2 temporary asset storage configured.',
      inputSchema: z
        .object({
          existingBatchToken: z
            .string()
            .min(1)
            .max(8192)
            .optional()
            .describe('Optional existing batchToken to append more upload slots to the same batch.'),
          files: z
            .array(
              z
                .object({
                  clientRef: z
                    .string()
                    .min(1)
                    .max(120)
                    .describe('Caller-defined reference used to map the returned slot back to your image.'),
                  contentType: z
                    .enum(['image/webp', 'image/svg+xml'])
                    .describe('Only image/webp (static) and image/svg+xml are accepted on the Open API.'),
                  contentLength: z
                    .number()
                    .int()
                    .min(1)
                    .max(5242880)
                    .describe('Exact byte length of the WebP or SVG file, 1..5242880.'),
                })
                .strict(),
            )
            .min(1)
            .max(200)
            .describe('Files to upload, 1..200 entries.'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('create_render_batch_token', async () => {
        const res = await ctx.api.requestJson('POST', '/render/batch-token', {
          body: {
            existingBatchToken: args.existingBatchToken,
            files: args.files,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'render_pdf',
    {
      title: 'Render PDF (synchronous)',
      description:
        'Synchronously render one PDF from an enabled PDF template with a published active version (`render`; consumes 1 PDF quota). data must be a single object matching the template inputSchema; run validate_render first. output defaults to "stream": the PDF is returned directly as an MCP embedded resource (application/pdf, base64) plus metadata, with no server-side storage or URL. output="artifact" asks PDFPost for an upstream R2 artifact and returns the upstream 200 JSON (downloadUrl, downloadFilename, artifactBytes, artifactExpiresAt, ...) as structuredContent plus an MCP resource_link; the MCP server stores nothing and hosts no download URL. Optional idempotencyKey (24h) makes retries safe. Returns metadata incl. pageCount, renderMs, billedPdf, requestId.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          versionId: pdfVersionIdSchema
            .optional()
            .describe('Optional published version id; defaults to the template active version. Drafts are rejected.'),
          batchToken: batchTokenSchema.optional(),
          data: jsonObjectSchema.describe('Single render-data object; must match the template closed inputSchema.'),
          filename: z
            .string()
            .max(160)
            .optional()
            .describe('Optional output filename (without path); defaults to the template-derived name.'),
          output: z
            .enum(['stream', 'artifact'])
            .optional()
            .describe(
              'Response delivery: "stream" (default) returns the PDF directly as an MCP embedded resource; "artifact" returns PDFPost\'s upstream R2 artifact downloadUrl + downloadFilename (short-lived presigned URL) as structuredContent plus an MCP resource_link. No local storage or MCP-hosted URL.',
            ),
          idempotencyKey: idempotencyKeySchema.optional(),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('render_pdf', async () => {
        const output = args.output ?? 'stream';
        const body = {
          templateId: args.templateId,
          versionId: args.versionId,
          batchToken: args.batchToken,
          data: args.data,
          filename: args.filename,
          output,
        };
        // PDFPost decides delivery: `stream` returns application/pdf bytes;
        // `artifact` stores the PDF in upstream R2 and returns 200 JSON with a
        // presigned downloadUrl. MCP passes both through as-is.
        if (output === 'artifact') {
          const res = await ctx.api.requestJson('POST', '/render', {
            body,
            idempotencyKey: args.idempotencyKey,
            signal: extra.signal,
          });
          return artifactRenderResult(res.data, res.meta);
        }
        const res = await ctx.api.requestPdf('/render', {
          body,
          idempotencyKey: args.idempotencyKey,
          signal: extra.signal,
        });
        return streamRenderResult(res, {
          templateId: args.templateId,
          requestedVersionId: args.versionId,
        });
      }),
  );

  server.registerTool(
    'render_pdf_batch',
    {
      title: 'Render PDF batch (asynchronous)',
      description:
        'Submit an asynchronous batch of PDF renders for one enabled PDF template with a published active version (`render`). data must be a non-empty array of objects; returns 202 with jobId and statusUrl. Poll get_job until status is succeeded/partial_failed and a ZIP downloadUrl is ready. Max batch size is plan-dependent (Free 10 / Pro 100 / Business 200), body <= 32 MiB documented (effective API JSON limit ~2 MiB). Optional idempotencyKey (24h) replays the original 202.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          versionId: pdfVersionIdSchema
            .optional()
            .describe('Optional published version id; defaults to the template active version. Drafts are rejected.'),
          batchToken: batchTokenSchema.optional(),
          data: z
            .array(jsonObjectSchema)
            .min(1)
            .describe('Non-empty array of render-data objects; each object becomes one PDF in the ZIP.'),
          filename: z
            .string()
            .max(200)
            .optional()
            .describe('Optional output ZIP filename; defaults to a job-derived name.'),
          filenameRule: z
            .string()
            .max(240)
            .optional()
            .describe(
              'Optional per-PDF filename rule using controlled Shopify Liquid syntax, 1..240 characters, for example "CI-{{ invoiceNo | strip | upcase }}.pdf".',
            ),
          idempotencyKey: idempotencyKeySchema.optional(),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('render_pdf_batch', async () => {
        const res = await ctx.api.requestJson('POST', '/render/batch', {
          body: {
            templateId: args.templateId,
            versionId: args.versionId,
            batchToken: args.batchToken,
            data: args.data,
            filename: args.filename,
            filenameRule: args.filenameRule,
          },
          idempotencyKey: args.idempotencyKey,
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );
}
