import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { ToolContext } from '../context';
import { registerDeliverTools } from './deliver';
import { registerEmailTemplateTools } from './email';
import { registerJobTools } from './jobs';
import { registerPdfTemplateTools } from './pdf';
import { registerRenderTools } from './render';
import { registerWorkspaceTools } from './workspace';

/** Registers all 31 Open API-backed tools on the MCP server. */
export function registerTools(server: McpServer, ctx: ToolContext): void {
  registerWorkspaceTools(server, ctx);
  registerPdfTemplateTools(server, ctx);
  registerEmailTemplateTools(server, ctx);
  registerRenderTools(server, ctx);
  registerDeliverTools(server, ctx);
  registerJobTools(server, ctx);
}
