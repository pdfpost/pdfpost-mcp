import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import {
  attachmentSlotSchema,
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
        'Queue one high-priority email delivery (`email` scope, Pro+). Returns 202 with jobId; poll get_job for the delivery receipt. to is one email address; cc allows at most 10 addresses. data feeds the merged email template schema; attachments override the template default attachment list (pass [] to send none; each PDF template must be enabled with a published version; rendered attachments total <= 18 MiB). Omit attachments to use template defaults. channelId and routingRuleId are mutually exclusive; omit both to use the template binding. Optional idempotencyKey replays the original 202 for 24h. Quota is reserved at submission and charged only on successful delivery.',
      inputSchema: z
        .object({
          emailTemplateId: emailTemplateIdSchema,
          versionId: emailVersionIdSchema
            .optional()
            .describe('Optional published version id; defaults to the template active version. Drafts are rejected.'),
          to: z.string().email().describe('Recipient email address (single address).'),
          cc: z.array(z.string().email()).max(10).optional().describe('Optional CC addresses, at most 10.'),
          replyTo: z.string().email().optional().describe('Optional Reply-To address.'),
          data: jsonObjectSchema.optional().describe('Merged render data for the email template; defaults to {}.'),
          attachments: z
            .array(attachmentSlotSchema)
            .max(10)
            .optional()
            .describe('Explicit attachment slots (0..10) overriding template defaults; pass [] to send no attachments.'),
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
        'Queue a batch of email deliveries for one email template (`email` scope, Pro+). Returns 202 with jobId; poll get_job. recipients is 1..plan max_batch_size (Free disabled / Pro 100 / Business 200 / Scale 1000+); each recipient has to, optional cc (max 10), replyTo, and data. attachments/channelId/routingRuleId behave as in deliver_email. Any schema validation failure rejects the whole batch with 0 quota. Optional idempotencyKey replays the original 202 for 24h.',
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
          attachments: z
            .array(attachmentSlotSchema)
            .max(10)
            .optional()
            .describe('Explicit attachment slots overriding template defaults; omit to use template defaults.'),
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
}
