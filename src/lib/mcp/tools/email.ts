import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import {
  attachmentSlotSchema,
  emailTemplateIdSchema,
  emailVariablesSchema,
  emailVersionIdSchema,
  jsonObjectSchema,
  limitSchema,
  logSourceSchema,
  logStatusSchema,
  pdfTemplateIdSchema,
  pdfVersionIdSchema,
  readAnnotations,
  templateStatusSchema,
  writeAnnotations,
} from './shared';

const enc = encodeURIComponent;
const bodyFormatSchema = z.enum(['html', 'text', 'markdown']).describe('Email body format: html, text, or markdown.');

export function registerEmailTemplateTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'list_email_templates',
    {
      title: 'List email templates',
      description:
        'Discover email templates in this workspace with email variable hints, attachment summaries, and 30-day usage (`templates:read`, Pro+). Defaults to status=enabled; pass status=all to include drafts, disabled, and unlaunched templates. Free workspaces receive 403 plan_email_not_supported.',
      inputSchema: z
        .object({
          q: z.string().max(512).optional().describe('Keyword matched against name and description (case-insensitive).'),
          status: templateStatusSchema.optional(),
          cursor: z.string().max(2048).optional().describe('Opaque keyset cursor from a previous response nextCursor.'),
          limit: limitSchema.optional(),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('list_email_templates', async () => {
        const res = await ctx.api.requestJson('GET', '/email-templates', {
          query: { q: args.q, status: args.status, cursor: args.cursor, limit: args.limit },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_email_template',
    {
      title: 'Get email template schema',
      description:
        'Get an email template’s metadata, masked routing summary, email inputSchema, per-slot PDF attachment schemas (attachments[].{inputSchema, variables, sampleData}), and 30-day delivery metrics (`templates:read`, Pro+). Optional versionId selects a version; otherwise the active version is used, then the draft. Free workspaces are rejected with plan_email_not_supported.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional version id to inspect (must belong to this template); defaults to active, then draft.'),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_email_template', async () => {
        const res = await ctx.api.requestJson('GET', `/email-templates/${enc(args.emailTemplateId)}`, {
          query: { versionId: args.versionId },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'create_email_template',
    {
      title: 'Create email template draft',
      description:
        'Create an unlaunched email template with its initial draft version (`templates:write`, Pro+). Can set subject/body/variables/attachments and mail routing binding in one call. This never publishes or enables the template; a human must publish it in the console.',
      inputSchema: z
        .object({
          name: z.string().min(1).max(80).describe('Template name, 1..80 characters after trimming.'),
          description: z.string().max(500).optional().describe('Optional description, up to 500 characters.'),
          mailBindingType: z
            .enum(['rule', 'channel'])
            .optional()
            .describe('Routing binding type: "rule" or "channel". Required when passing a routing rule or channel id.'),
          mailRoutingRuleId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Routing rule id in this workspace; required when mailBindingType is "rule".'),
          mailChannelId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Mail channel id in this workspace; required when mailBindingType is "channel".'),
          subject: z.string().max(500).optional().describe('Subject line, up to 500 chars; must not contain CR/LF/NUL.'),
          bodyFormat: bodyFormatSchema.optional(),
          bodyContent: z.string().max(524288).optional().describe('Body content, up to 512 KiB.'),
          variables: emailVariablesSchema.optional().describe('Email-owned variable schema map (types: string, number, boolean, date, enum; dotted keys 1..=4 segments); defaults to {}.'),
          attachments: z
            .array(attachmentSlotSchema)
            .max(10)
            .optional()
            .describe('PDF attachment slots (max 10; duplicate pdfTemplateId entries allowed and disambiguated by slot order); defaults to [].'),
          sampleData: jsonObjectSchema.optional().describe('Sample data object, up to 512 KiB.'),
          changelog: z.string().max(500).optional().describe('Initial draft changelog, up to 500 characters.'),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('create_email_template', async () => {
        const res = await ctx.api.requestJson('POST', '/email-templates', {
          body: {
            name: args.name,
            description: args.description,
            mailBindingType: args.mailBindingType,
            mailRoutingRuleId: args.mailRoutingRuleId,
            mailChannelId: args.mailChannelId,
            subject: args.subject,
            bodyFormat: args.bodyFormat,
            bodyContent: args.bodyContent,
            variables: args.variables,
            attachments: args.attachments,
            sampleData: args.sampleData,
            changelog: args.changelog,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'list_email_template_versions',
    {
      title: 'List email template versions',
      description:
        'List up to the latest 25 versions of an email template (`templates:read`, Pro+). Drafts sort first, then version number and creation time descending. There is no pagination cursor.',
      inputSchema: z.object({ emailTemplateId: emailTemplateIdSchema }).strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('list_email_template_versions', async () => {
        const res = await ctx.api.requestJson('GET', `/email-templates/${enc(args.emailTemplateId)}/versions`, {
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_email_template_version',
    {
      title: 'Get email template version',
      description:
        'Get one email template version’s full content (`templates:read`, Pro+): subject, bodyFormat, bodyContent, email-only variables/inputSchema/variableTypes/sampleData, per-slot attachments (each with inputSchema, variableTypes, sampleData, variables, bindingMode), schemaHash, and changelog. Read this before replacing a draft.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema,
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_email_template_version', async () => {
        const res = await ctx.api.requestJson(
          'GET',
          `/email-templates/${enc(args.emailTemplateId)}/versions/${enc(args.versionId)}`,
          { signal: extra.signal },
        );
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'create_email_template_version',
    {
      title: 'Create email draft version',
      description:
        'Create a new draft version for an existing email template (`templates:write`, Pro+). Provide any direct content field (subject, bodyFormat, bodyContent, variables, attachments) to author directly; otherwise pass sourceVersionId (defaults to active) to clone. Only one draft may exist; an existing draft returns 409 draft_already_exists. Cloning from a draft is rejected.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          sourceVersionId: emailVersionIdSchema
            .optional()
            .describe('Version to clone (must not be a draft); defaults to the active version when no direct content is given.'),
          subject: z.string().max(500).optional(),
          bodyFormat: bodyFormatSchema.optional(),
          bodyContent: z.string().max(524288).optional(),
          variables: emailVariablesSchema.optional(),
          attachments: z
            .array(attachmentSlotSchema)
            .max(10)
            .optional()
            .describe('PDF attachment slots (max 10; duplicate pdfTemplateId entries allowed and disambiguated by slot order).'),
          sampleData: jsonObjectSchema.optional(),
          changelog: z.string().max(500).optional(),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('create_email_template_version', async () => {
        const res = await ctx.api.requestJson('POST', `/email-templates/${enc(args.emailTemplateId)}/versions`, {
          body: {
            sourceVersionId: args.sourceVersionId,
            subject: args.subject,
            bodyFormat: args.bodyFormat,
            bodyContent: args.bodyContent,
            variables: args.variables,
            attachments: args.attachments,
            sampleData: args.sampleData,
            changelog: args.changelog,
          },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'update_email_template_draft',
    {
      title: 'Update email draft version',
      description:
        'Save full replacement content to an existing email draft version (`templates:write`, Pro+). Only draft versions are writable; published versions return 409 template_version_not_draft. subject, bodyFormat, bodyContent, and variables are required. attachments defaults to [], sampleData to {}, and changelog to an empty string when omitted, so fetch the version first and pass existing values to preserve them.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema,
          subject: z.string().max(500).describe('Complete subject line.'),
          bodyFormat: bodyFormatSchema,
          bodyContent: z.string().max(524288).describe('Complete body content.'),
          variables: emailVariablesSchema.describe('Complete email-owned variable schema map (types: string, number, boolean, date, enum; dotted keys 1..=4 segments); pass {} to clear.'),
          attachments: z
            .array(attachmentSlotSchema)
            .max(10)
            .optional()
            .describe('Complete attachment slot list (duplicate pdfTemplateId entries allowed and disambiguated by slot order). Omit to clear all attachments; pass existing slots to preserve them.'),
          sampleData: jsonObjectSchema
            .optional()
            .describe('Complete sample data object. Omit to reset to {}; pass existing sampleData to preserve it.'),
          changelog: z
            .string()
            .max(500)
            .optional()
            .describe('Changelog. Omit to clear it to an empty string; pass the existing changelog to preserve it.'),
        })
        .strict(),
      annotations: writeAnnotations(true),
    },
    async (args, extra) =>
      runTool('update_email_template_draft', async () => {
        const res = await ctx.api.requestJson(
          'PUT',
          `/email-templates/${enc(args.emailTemplateId)}/versions/${enc(args.versionId)}`,
          {
            body: {
              subject: args.subject,
              bodyFormat: args.bodyFormat,
              bodyContent: args.bodyContent,
              variables: args.variables,
              attachments: args.attachments,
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
    'get_email_template_logs',
    {
      title: 'Get email template logs',
      description:
        'Read recent audit logs for an email template (`logs:read`, Pro+), up to 100 entries and clipped to the plan retention window. Recipient emails are masked; filter by status and source. Delivery timings, provider message id, and billing fields are included.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          status: logStatusSchema.optional(),
          source: logSourceSchema.optional(),
          limit: limitSchema.optional(),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_email_template_logs', async () => {
        const res = await ctx.api.requestJson('GET', `/email-templates/${enc(args.emailTemplateId)}/logs`, {
          query: { status: args.status, source: args.source, limit: args.limit },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'list_email_template_attachments',
    {
      title: 'List email template PDF attachments',
      description:
        'List all PDF attachment slots referenced by an email template version with binding mode (latest/pinned), resolved vs active PDF version metadata, deliverability, and per-slot closed inputSchema (`email`, `templates:read`, or `templates:write`; Pro+). Keys with only `email` scope may inspect active/published email versions only; draft email versions require `templates:read` or `templates:write`. Unpublished PDF draft versions are never exposed.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional email template version id (must belong to this template); defaults to active, then draft.'),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('list_email_template_attachments', async () => {
        const res = await ctx.api.requestJson(
          'GET',
          `/email-templates/${enc(args.emailTemplateId)}/attachments`,
          { query: { versionId: args.versionId }, signal: extra.signal },
        );
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_email_template_attachment',
    {
      title: 'Get attached PDF template details',
      description:
        'Get metadata, binding slots, resolved schema, and up to 25 published/active versions for a PDF template attached to an email template version (`email`, `templates:read`, or `templates:write`; Pro+). Returns 404 if pdfTemplateId is not attached to the resolved email version. Keys with only `email` scope cannot inspect draft email versions. PDF draft versions are never exposed.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          pdfTemplateId: pdfTemplateIdSchema,
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional email template version id (must belong to this template); defaults to active, then draft.'),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_email_template_attachment', async () => {
        const res = await ctx.api.requestJson(
          'GET',
          `/email-templates/${enc(args.emailTemplateId)}/attachments/${enc(args.pdfTemplateId)}`,
          { query: { versionId: args.versionId }, signal: extra.signal },
        );
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_email_template_attachment_version',
    {
      title: 'Get attached PDF template version JSON',
      description:
        'Get full metadata, layout JSON, variables, flatVariables, computed rules, closed inputSchema, variableTypes, sampleData, and referencedAssets for a published/active version of a PDF template attached to an email template version (`email`, `templates:read`, or `templates:write`; Pro+). Returns 404 for PDF draft versions or unattached PDF templates. Keys with only `email` scope cannot inspect draft email versions.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          pdfTemplateId: pdfTemplateIdSchema,
          pdfVersionId: pdfVersionIdSchema.describe('Published or active PDF template version id to inspect.'),
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional email template version id (must belong to this template); defaults to active, then draft.'),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_email_template_attachment_version', async () => {
        const res = await ctx.api.requestJson(
          'GET',
          `/email-templates/${enc(args.emailTemplateId)}/attachments/${enc(args.pdfTemplateId)}/versions/${enc(args.pdfVersionId)}`,
          { query: { versionId: args.versionId }, signal: extra.signal },
        );
        return jsonResult(res.data, res.meta);
      }),
  );
}
