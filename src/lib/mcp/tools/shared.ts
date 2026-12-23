import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';

/** Annotations for tools that only read PDFPost data. */
export const readAnnotations: ToolAnnotations = {
  readOnlyHint: true,
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: true,
};

/** Annotations for tools that create/modify resources or consume quota. */
export function writeAnnotations(idempotent = false): ToolAnnotations {
  return {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: idempotent,
    openWorldHint: true,
  };
}

export const idSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('Opaque PDFPost id (for example K7mN2pQ9xR4 or V2xY5zA8bC3).');

export const templateIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('PDF template id (for example K7mN2pQ9xR4).');

export const pdfVersionIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('PDF template version id (for example V2xY5zA8bC3).');

export const emailTemplateIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('Email template id (for example E6fG1hI4jK9).');

export const emailVersionIdSchema = z
  .string()
  .min(1)
  .max(128)
  .describe('Email template version id (for example EV9mN2pQ4rS).');

export const templateStatusSchema = z
  .enum(['all', 'enabled', 'disabled', 'unlaunched', 'has_draft'])
  .describe(
    'Lifecycle filter: all, enabled (default; published+enabled), disabled, unlaunched, or has_draft.',
  );

export const pdfCategorySchema = z
  .enum(['trade', 'logistics', 'finance', 'general', 'other'])
  .describe('Template category: trade, logistics, finance, general, or other.');

export const logStatusSchema = z
  .enum(['succeeded', 'failed', 'processing'])
  .describe('Audit log status filter.');

export const logSourceSchema = z
  .enum(['api', 'agent', 'console'])
  .describe('Caller source filter: api, agent (includes MCP), or console.');

export const limitSchema = z
  .number()
  .int()
  .min(1)
  .max(100)
  .describe('Page size, 1..100 (PDF templates default 50; email templates and logs default 20).');

export const jsonObjectSchema = z
  .record(z.string(), z.unknown())
  .describe('A JSON object with arbitrary keys.');

export const pdfVariablesSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Closed static PDF variable schema map keyed by dotted variable path, e.g. {"invoiceNo":{"type":"string","required":true,"maxLength":40}}. PDF templates allow only string, number, boolean, image, color, and array (no dynamic object); maxLength/itemMaxLength are 1..=1024 (1,024 UTF-8 byte cap), image refs up to 512 KiB, and inline data: URLs are forbidden (use asset:<sha256> or builtin:<slug>/<rel>). Use get_pdf_template inputSchema as a guide.',
  );

export const emailVariablesSchema = z
  .record(z.string(), z.unknown())
  .describe(
    'Closed static email-owned variable schema map keyed by dotted variable path (1..=4 segments), e.g. {"customer":{"type":"string","required":true,"maxLength":120}}. Email templates allow only string, number, boolean, date, and enum (no image, array, or object). Use get_email_template inputSchema as a guide.',
  );

export const computedSchema = z
  .union([z.record(z.string(), z.unknown()), z.null()])
  .describe(
    'Optional computed-formula object {"row"?: {"<arrayKey>": {"<field>": "<formula>"}}, "root"?: {"<field>": "<formula>"}}, or null (max 100 formulas, <= 512 chars each, AST depth <= 16, AST nodes <= 256).',
  );

export const idempotencyKeySchema = z
  .string()
  .min(1)
  .max(128)
  .describe(
    'Optional Idempotency-Key (max 128 chars, 24h replay window). Reuse the same key when retrying the exact same request.',
  );

export const batchTokenSchema = z
  .string()
  .min(1)
  .max(8192)
  .describe(
    'Optional batchToken from create_render_batch_token, required when data references temporary tmp:{batchId}/{fileId}.{webp|svg} images.',
  );

export const attachmentSlotSchema = z
  .object({
    pdfTemplateId: z
      .string()
      .min(1)
      .max(128)
      .describe('Enabled PDF template to render as an email attachment (must have a published active version).'),
    pdfVersionId: z
      .string()
      .min(1)
      .max(128)
      .optional()
      .describe('Optional published PDF version id to pin; omit to use the template active version.'),
    filenameRule: z
      .string()
      .min(1)
      .max(240)
      .describe(
        'Attachment filename rule using simple {{var}}/{{nested.path}} placeholder interpolation, 1..240 characters, for example "CI-{{invoiceNo}}.pdf" (no Liquid tags or filters in email attachment slots).',
      ),
    dataPath: z
      .string()
      .min(1)
      .max(255)
      .optional()
      .describe('Optional dotted data path selecting the object used for this attachment (for multi-attachment data).'),
  })
  .strict();

export const recipientSchema = z
  .object({
    to: z.string().email().describe('Recipient email address (single address).'),
    cc: z
      .array(z.string().email())
      .max(10)
      .optional()
      .describe('Optional CC addresses, at most 10.'),
    replyTo: z.string().email().optional().describe('Optional Reply-To address.'),
    data: jsonObjectSchema.optional().describe('Render data for this recipient.'),
  })
  .strict();
