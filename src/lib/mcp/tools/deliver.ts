import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import {
  deliverAttachmentDataSchema,
  emailTemplateIdSchema,
  emailVersionIdSchema,
  idempotencyKeySchema,
  jsonObjectSchema,
  recipientSchema,
  writeAnnotations,
} from './shared';

export function registerDeliverTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'deliver_email',
    {
      title: 'Deliver one email (asynchronous)',
      description:
        'Queue one high-priority email delivery (`email` scope, Pro+). Returns 202 with jobId; poll get_job for the delivery receipt. to is one email address; cc allows at most 50 addresses. data contains ONLY email-owned variables (subject, body, and attachment filenameRule). attachments is a slot-ordered array [{pdfTemplateId, data?}] matching the email template version slots exactly (no runtime slot override; rendered attachments total <= 18 MiB). Pass data: {} on a slot to skip validating, rendering, attaching, and billing that PDF slot. Omit attachments or pass [] only when the template defines 0 attachment slots. channelId and routingRuleId are mutually exclusive; omit both to use the template binding. Optional idempotencyKey replays the original 202 for 24h. Quota is reserved at submission (1 + unique cc email credits + active non-skipped PDFs) and charged only on successful delivery.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional published version id; defaults to the template active version. Drafts are rejected.'),
          to: z.string().email().describe('Recipient email address (single address).'),
          cc: z
            .array(z.string().email())
            .max(50)
            .optional()
            .describe(
              'Optional CC addresses, at most 50. Each unique CC counts as 1 email quota credit (1 + cc.length total per message).',
            ),
          replyTo: z.string().email().optional().describe('Optional Reply-To address.'),
          data: jsonObjectSchema
            .optional()
            .describe('Email-only render data for subject, body, and attachment filenameRule; defaults to {}.'),
          attachments: z
            .array(deliverAttachmentDataSchema)
            .max(10)
            .optional()
            .describe('Slot-ordered PDF attachment payloads [{pdfTemplateId, data?}] matching the template version slots (0..10). Omit or pass [] only when the template has 0 attachment slots. Pass data: {} for any slot to skip rendering and billing it.'),
          channelId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Optional explicit mail channel id; cannot be combined with routingRuleId.'),
          routingRuleId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Optional explicit routing rule id; cannot be combined with channelId.'),
          idempotencyKey: idempotencyKeySchema.optional(),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('deliver_email', async () => {
        const res = await ctx.api.requestJson('POST', '/deliver', {
          body: {
            emailTemplateId: args.emailTemplateId,
            versionId: args.versionId,
            to: args.to,
            cc: args.cc,
            replyTo: args.replyTo,
            data: args.data,
            attachments: args.attachments,
            channelId: args.channelId,
            routingRuleId: args.routingRuleId,
          },
          idempotencyKey: args.idempotencyKey,
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'deliver_email_batch',
    {
      title: 'Deliver email batch (asynchronous)',
      description:
        'Queue a batch of email deliveries for one email template (`email` scope, Pro+). Returns 202 with jobId; poll get_job. recipients is 1..plan max_batch_size (Free disabled / Pro 100 / Business 200); each recipient has to, optional cc (max 50), replyTo, email-only data (subject, body, filenameRule), and slot-ordered attachments [{pdfTemplateId, data?}] matching the template slots (pass data: {} on a slot to skip rendering and billing that PDF for that recipient). Email quota is 1 + unique cc per successfully delivered recipient (PDFs billed once per non-skipped slot). There is no top-level attachments field on batch deliveries. channelId/routingRuleId behave as in deliver_email. Any validation failure rejects the whole batch with 0 quota. Optional idempotencyKey replays the original 202 for 24h.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional published version id; defaults to the template active version. Drafts are rejected.'),
          recipients: z
            .array(recipientSchema)
            .min(1)
            .describe('Non-empty recipient list; max size follows the workspace plan (check get_workspace entitlements.maxBatchSize).'),
          channelId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Optional explicit mail channel id; cannot be combined with routingRuleId.'),
          routingRuleId: z
            .string()
            .min(1)
            .max(128)
            .optional()
            .describe('Optional explicit routing rule id; cannot be combined with channelId.'),
          idempotencyKey: idempotencyKeySchema.optional(),
        })
        .strict(),
      annotations: writeAnnotations(false),
    },
    async (args, extra) =>
      runTool('deliver_email_batch', async () => {
        const res = await ctx.api.requestJson('POST', '/deliver/batch', {
          body: {
            emailTemplateId: args.emailTemplateId,
            versionId: args.versionId,
            recipients: args.recipients,
            channelId: args.channelId,
            routingRuleId: args.routingRuleId,
          },
          idempotencyKey: args.idempotencyKey,
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );
}
