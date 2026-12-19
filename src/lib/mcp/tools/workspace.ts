import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import type { ToolContext } from '../context';
import { jsonResult, runTool } from '../result';
import { readAnnotations } from './shared';

export function registerWorkspaceTools(server: McpServer, ctx: ToolContext): void {
  server.registerTool(
    'get_workspace',
    {
      title: 'Get workspace handshake',
      description:
        'Inspect the current workspace, plan entitlements, quota, and the calling API key identity/scopes (`workspace:read`). Call this first to confirm capabilities before email or render tools.',
      inputSchema: z.object({}).strict(),
      annotations: readAnnotations,
    },
    async (_args, extra) =>
      runTool('get_workspace', async () => {
        const res = await ctx.api.requestJson('GET', '/workspace', { signal: extra.signal });
        return jsonResult(res.data, res.meta);
      }),
  );

  server.registerTool(
    'get_overview',
    {
      title: 'Get usage overview',
      description:
        'Read workspace usage KPIs, trend buckets, API/agent/console source breakdown, recent alerts, mail channel health, and template counts (`workspace:overview`). Free workspaces return null email fields.',
      inputSchema: z
        .object({
          range: z
            .enum(['24h', '3d', '7d', '30d'])
            .optional()
            .describe('Lookback range: 24h, 3d, 7d (default), or 30d.'),
          tz: z.string().min(1).max(64).optional().describe('IANA timezone (default UTC), for example Asia/Shanghai.'),
        })
        .strict(),
      annotations: readAnnotations,
    },
    async (args, extra) =>
      runTool('get_overview', async () => {
        const res = await ctx.api.requestJson('GET', '/overview', {
          query: { range: args.range, tz: args.tz },
          signal: extra.signal,
        });
        return jsonResult(res.data, res.meta);
      }),
  );
}
