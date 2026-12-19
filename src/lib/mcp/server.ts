import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { SERVER_NAME, SERVER_TITLE, VERSION } from '../version';
import type { ToolContext } from './context';
import { SERVER_INSTRUCTIONS } from './instructions';
import { registerTools } from './tools';

/** Creates a fully configured PDFPost MCP server bound to one API key/session. */
export function createPdfpostMcpServer(ctx: ToolContext): McpServer {
  const server = new McpServer(
    {
      name: SERVER_NAME,
      title: SERVER_TITLE,
      version: VERSION,
      description: 'PDFPost MCP server for rendering PDFs, delivering emails, and managing draft templates.',
      websiteUrl: 'https://pdfpost.app',
    },
    {
      instructions: SERVER_INSTRUCTIONS,
    },
  );
  registerTools(server, ctx);
  return server;
}
