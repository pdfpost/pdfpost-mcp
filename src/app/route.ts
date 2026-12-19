import { VERSION } from '@/lib/version';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Minimal service descriptor; the MCP endpoint is POST /api/mcp. */
export async function GET(): Promise<Response> {
  return new Response(
    JSON.stringify({
      service: 'pdfpost-mcp',
      version: VERSION,
      description: 'PDFPost MCP server for AI harness clients (Streamable HTTP + stdio).',
      mcp: {
        endpoint: '/api/mcp',
        alias: '/mcp',
        transport: 'streamable-http',
        auth: 'Authorization: Bearer ppk_... (or X-PDFPost-API-Key)',
      },
      health: '/api/healthz',
      website: 'https://pdfpost.app',
    }),
    {
      status: 200,
      headers: {
        'Content-Type': 'application/json; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
      },
    },
  );
}
