import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import {
  computedSchema,
  jsonObjectSchema,
  limitSchema,
  logSourceSchema,
  logStatusSchema,
  pdfCategorySchema,
  pdfVariablesSchema,
  pdfVersionIdSchema,
  readAnnotations,
  templateIdSchema,
  templateStatusSchema,
  writeAnnotations,
} from './shared';

const enc = encodeURIComponent;

export function registerPdfTemplateTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'list_pdf_templates',
    {
      title: 'List PDF templates',
      description:
        'Discover PDF templates in this workspace with variable hints and 30-day usage (`templates:read`). Defaults to status=enabled; pass status=all to include drafts, disabled, and unlaunched templates. Use get_pdf_template for the full inputSchema.',
      inputSchema: z
        .object({
          q: z.string().max(512).optional().describe('Keyword matched against name and description (case-insensitive).'),
          category: pdfCategorySchema.optional(),
          status: templateStatusSchema.optional(),
          cursor: z.string().max(2048).optional().describe('Opaque keyset cursor from a previous response nextCursor.'),
          limit: limitSchema.optional(),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('list_pdf_templates', async () => {
        const res = await ctx.api.requestJson('GET', '/templates', {
          query: {
            q: args.q,
            category: args.category,
            status: args.status,
            cursor: args.cursor,
            limit: args.limit,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_pdf_template',
    {
      title: 'Get PDF template schema',
      description:
        'Get a PDF template’s metadata, complete closed inputSchema, computed summary, 30-day metrics, and email references (`templates:read`). Works for enabled, disabled, unlaunched, and draft templates; unlaunched templates fall back to their draft schema.',
      inputSchema: z.object({ templateId: templateIdSchema }).strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_pdf_template', async () => {
        const res = await ctx.api.requestJson('GET', `/templates/${enc(args.templateId)}`, {
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'create_pdf_template',
    {
      title: 'Create PDF template draft',
      description:
        'Create an unlaunched PDF template with its initial draft version (`templates:write`). Provide either layout + variables (direct authoring) or sourceLibraryId to clone a public library template—never both. This never publishes or enables the template; a human must publish it in the PDFPost console.',
      inputSchema: z
        .object({
          name: z.string().min(1).max(80).describe('Template name, 1..80 characters after trimming.'),
          description: z.string().max(500).optional().describe('Optional description, up to 500 characters.'),
          category: pdfCategorySchema.optional(),
          sourceLibraryId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Public library template id to clone. Mutually exclusive with layout.'),
          locale: z
            .string()
            .min(1)
            .max(32)
            .optional()
            .describe('Library locale for clone mode (for example zh-CN or en-US); optional.'),
          changelog: z.string().max(500).optional().describe('Draft changelog, up to 500 characters.'),
          schemaVersion: z
            .number()
            .int()
            .min(1)
            .max(10)
            .optional()
            .describe('Scene JSON schema version; defaults to 2.'),
          layout: jsonObjectSchema
            .optional()
            .describe(
              'Scene JSON v2 layout object {unit, page, fonts, pages} using controlled Shopify Liquid bindings ({{ var | upcase }}, {% if ... %}...{% endif %}, {% for %}, {% assign %}; max 1 KiB non-image / 512 KiB image bound strings). Inline data: URLs are forbidden; use asset:<sha256> or builtin:<slug>/<rel>. Omit for a blank A4 draft or when cloning.',
            ),
          variables: pdfVariablesSchema.optional(),
          computed: computedSchema.optional(),
          sampleData: jsonObjectSchema
            .optional()
            .describe('Sample data object, up to 512 KiB. Inline data: URLs are forbidden; use asset:<sha256> or builtin:<slug>/<rel>.'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('create_pdf_template', async () => {
        const res = await ctx.api.requestJson('POST', '/templates', {
          body: {
            name: args.name,
            description: args.description,
            category: args.category,
            sourceLibraryId: args.sourceLibraryId,
            locale: args.locale,
            changelog: args.changelog,
            schemaVersion: args.schemaVersion,
            layout: args.layout,
            variables: args.variables,
            computed: args.computed,
            sampleData: args.sampleData,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'list_pdf_template_versions',
    {
      title: 'List PDF template versions',
      description:
        'List up to the latest 25 versions of a PDF template (`templates:read`). Drafts sort first, then version number and creation time descending. There is no pagination cursor.',
      inputSchema: z.object({ templateId: templateIdSchema }).strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('list_pdf_template_versions', async () => {
        const res = await ctx.api.requestJson('GET', `/templates/${enc(args.templateId)}/versions`, {
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_pdf_template_version',
    {
      title: 'Get PDF template version',
      description:
        'Get one PDF template version’s full content (`templates:read`): layout, variables, computed, inputSchema, sampleData, referencedAssets, schemaHash, and changelog. Read this before updating a draft so you do not drop fields.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          versionId: pdfVersionIdSchema,
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_pdf_template_version', async () => {
        const res = await ctx.api.requestJson(
          'GET',
          `/templates/${enc(args.templateId)}/versions/${enc(args.versionId)}`,
          { signal: extra.signal },
        );
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'create_pdf_template_version',
    {
      title: 'Create PDF draft version',
      description:
        'Create a new draft version for an existing PDF template (`templates:write`). Provide layout to author directly, or omit layout and pass sourceVersionId (defaults to the active version) to clone. When layout is present, direct authoring is used; a supplied sourceVersionId is still validated (must exist and not be a draft) and recorded as lineage. A template may have only one draft; an existing draft returns 409 draft_already_exists.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          sourceVersionId: pdfVersionIdSchema
            .optional()
            .describe('Version to clone, or lineage to record in direct mode. Must exist and not be a draft. Defaults to the active version (and in direct mode is still resolved/validated if omitted).'),
          changelog: z.string().max(500).optional().describe('Draft changelog, up to 500 characters.'),
          schemaVersion: z.number().int().min(1).max(10).optional().describe('Scene JSON schema version; defaults to 2.'),
          layout: jsonObjectSchema
            .optional()
            .describe(
              'Direct-authoring Scene JSON v2 layout object {unit, page, fonts, pages} using controlled Shopify Liquid bindings. Inline data: URLs are forbidden; use asset:<sha256> or builtin:<slug>/<rel>. When present, direct mode is used; a supplied sourceVersionId is still validated and recorded as lineage.',
            ),
          variables: pdfVariablesSchema.optional().describe('Variable schema map used with layout; defaults to {}.'),
          computed: computedSchema.optional(),
          sampleData: jsonObjectSchema
            .optional()
            .describe('Sample data object, up to 512 KiB. Inline data: URLs are forbidden; use asset:<sha256> or builtin:<slug>/<rel>.'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('create_pdf_template_version', async () => {
        const res = await ctx.api.requestJson('POST', `/templates/${enc(args.templateId)}/versions`, {
          body: {
            sourceVersionId: args.sourceVersionId,
            changelog: args.changelog,
            schemaVersion: args.schemaVersion,
            layout: args.layout,
            variables: args.variables,
            computed: args.computed,
            sampleData: args.sampleData,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'update_pdf_template_draft',
    {
      title: 'Update PDF draft version',
      description:
        'Save full replacement content to an existing PDF draft version (`templates:write`). Only draft versions are writable; published versions return 409 template_version_not_draft. layout and variables are required. computed is replaced: omitting it or passing null clears computed formulas. schemaVersion defaults to 2. sampleData and changelog are preserved when omitted. Fetch the version first and re-send computed/schemaVersion to avoid dropping them.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          versionId: pdfVersionIdSchema,
          schemaVersion: z
            .number()
            .int()
            .min(1)
            .max(10)
            .optional()
            .describe('Scene JSON schema version. Defaults to 2 when omitted; re-send the existing version if it is not 2.'),
          layout: jsonObjectSchema.describe(
            'Complete replacement Scene JSON v2 layout object {unit, page, fonts, pages} using controlled Shopify Liquid bindings. Inline data: URLs are forbidden; use asset:<sha256> or builtin:<slug>/<rel>.',
          ),
          variables: pdfVariablesSchema.describe('Complete replacement variable schema map; pass {} to clear.'),
          computed: computedSchema
            .optional()
            .describe('Replacement computed formulas. Omitting it or passing null clears computed formulas; re-send the existing value to preserve them.'),
          sampleData: jsonObjectSchema
            .optional()
            .describe('Replacement sample data object (up to 512 KiB; inline data: URLs are forbidden); omit to preserve the existing sampleData.'),
          changelog: z.string().max(500).optional().describe('Changelog; omit to preserve the existing changelog.'),
        })
        .strict(),
      annotations: writeAnnotations(true),
    },
    async (args, extra) =>
      runTool('update_pdf_template_draft', async () => {
        const res = await ctx.api.requestJson(
          'PUT',
          `/templates/${enc(args.templateId)}/versions/${enc(args.versionId)}`,
          {
            body: {
              schemaVersion: args.schemaVersion,
              layout: args.layout,
              variables: args.variables,
              computed: args.computed,
              sampleData: args.sampleData,
              changelog: args.changelog,
            },
            signal: extra.signal,
          },
        );
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'preview_pdf_template_version',
    {
      title: 'Preview PDF template version as SVG',
      description:
        'Render a pure-SVG preview of a PDF template version (`templates:read`). Consumes zero PDF quota, but counts toward 30 previews/hour/workspace and writes an audit log. Only format=svg is accepted; inline schema overrides are forbidden. data defaults to the version sampleData or generated sample. This is not a substitute for render_pdf.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          versionId: pdfVersionIdSchema,
          format: z.literal('svg').optional().describe('Preview format; only "svg" is allowed (default).'),
          data: jsonObjectSchema
            .optional()
            .describe('Single JSON object of preview data; omit to use sampleData or generated sample data.'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('preview_pdf_template_version', async () => {
        const res = await ctx.api.requestJson(
          'POST',
          `/templates/${enc(args.templateId)}/versions/${enc(args.versionId)}/preview`,
          {
            body: { format: args.format, data: args.data },
            signal: extra.signal,
          },
        );
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'create_pdf_template_asset_upload_token',
    {
      title: 'Create persistent template asset upload slot',
      description:
        'Step 1 of 2 to upload a persistent R2 template image asset (`templates:write`, 30 token requests/min/workspace). Allowed MIME types: image/webp (static) and image/svg+xml (both <= 5 MiB / 5242880 bytes). PUT the raw image bytes to the returned uploadUrl (120s TTL) with the exact requiredHeaders, then call confirm_pdf_template_asset_upload with uploadToken to receive assetRef (`asset:<sha256>`). Asset deletion remains console-only.',
      inputSchema: z
        .object({
          contentType: z
            .enum(['image/webp', 'image/svg+xml'])
            .describe('Image MIME type: image/webp (static) or image/svg+xml.'),
          contentLength: z
            .number()
            .int()
            .min(1)
            .max(5242880)
            .describe('Exact byte length of the image file (1..5242880).'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('create_pdf_template_asset_upload_token', async () => {
        const res = await ctx.api.requestJson('POST', '/templates/assets/upload-token', {
          body: {
            contentType: args.contentType,
            contentLength: args.contentLength,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'confirm_pdf_template_asset_upload',
    {
      title: 'Confirm persistent template asset upload',
      description:
        'Step 2 of 2 to persist an uploaded template image asset in R2 (`templates:write`). Verifies the staged object length, magic bytes, dimensions/SVG safety, promotes it with per-workspace SHA-256 deduplication, and returns assetRef (`asset:<sha256>`) usable directly in PDF template draft image elements and variable defaults. Note: Open API responses omit console-only previewUrl.',
      inputSchema: z
        .object({
          uploadToken: z
            .string()
            .min(1)
            .max(8192)
            .describe('Opaque uploadToken returned by create_pdf_template_asset_upload_token.'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('confirm_pdf_template_asset_upload', async () => {
        const res = await ctx.api.requestJson('POST', '/templates/assets/confirm', {
          body: { uploadToken: args.uploadToken },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_pdf_template_logs',
    {
      title: 'Get PDF template logs',
      description:
        'Read recent audit logs for a PDF template (`logs:read`), up to 100 entries and clipped to the plan retention window. Filter by status, channel, and source. Logs include apiKeyPrefix and render timings but no payload data.',
      inputSchema: z
        .object({
          templateId: templateIdSchema,
          status: logStatusSchema.optional(),
          channel: z.enum(['pdf', 'email']).optional().describe('Channel filter: pdf or email.'),
          source: logSourceSchema.optional(),
          limit: limitSchema.optional(),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_pdf_template_logs', async () => {
        const res = await ctx.api.requestJson('GET', `/templates/${enc(args.templateId)}/logs`, {
          query: {
            status: args.status,
            channel: args.channel,
            source: args.source,
            limit: args.limit,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );
}

