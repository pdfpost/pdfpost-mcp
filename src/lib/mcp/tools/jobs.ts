import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import { idSchema, readAnnotations } from './shared';

export function registerJobTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_job',
    {
      title: 'Get async job status',
      description:
        'Poll an asynchronous render or email delivery job by jobId. Scope is enforced by job type: batch_render jobs require `render`; single_deliver/batch_deliver jobs require `email` (plus Pro+). Returns status (queued, processing, assembling, succeeded, partial_failed, failed), progress, errors, billing, delivery summary, and—when ready—a 15-minute signed downloadUrl for the ZIP artifact (artifact itself expires after 24h). Poll with backoff instead of tight loops.',
      inputSchema: z
        .object({
          jobId: idSchema.describe('Job id returned by render_pdf_batch, deliver_email, or deliver_email_batch.'),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_job', async () => {
        const res = await ctx.api.requestJson('GET', `/jobs/${encodeURIComponent(args.jobId)}`, {
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );
}
