#!/usr/bin/env node
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { validateApiKey } from './lib/api-key';
import { loadConfig } from './lib/config';
import { createToolContext } from './lib/mcp/context';
import { createPdfpostMcpServer } from './lib/mcp/server';
import { SERVER_NAME, VERSION } from './lib/version';

interface CliOptions {
  apiKey?: string;
  apiBaseUrl?: string;
  outputDir?: string;
  help: boolean;
  version: boolean;
}

const HELP = `${SERVER_NAME} ${VERSION} — PDFPost MCP server (stdio transport)

Usage:
  pdfpost-mcp [options]

Options:
  --api-key <ppk_...>       PDFPost API key (or set PDFPOST_API_KEY).
  --api-base-url <url>      PDFPost API base URL (or set PDFPOST_API_BASE_URL).
  --output-dir <dir>        Directory for rendered PDFs (or set PDFPOST_MCP_OUTPUT_DIR).
  -h, --help                Show this help and exit.
  -v, --version             Print the version and exit.

Environment:
  PDFPOST_API_KEY                 Required. 47-character key: ppk_<43 base64url chars>.
  PDFPOST_API_BASE_URL            Default https://api.pdfpost.app/api/v1.
  PDFPOST_MCP_UPSTREAM_TIMEOUT_MS Default 60000.
  PDFPOST_MCP_OUTPUT_DIR          Default ./pdfpost-mcp-output.

The stdio process speaks MCP JSON-RPC over stdin/stdout. Diagnostics go to stderr.
For the shared remote server use the Next.js HTTP endpoint: POST /api/mcp with
Authorization: Bearer ppk_... (see README.md and docs/clients.md).
`;

function parseCliOptions(argv: string[]): CliOptions {
  const options: CliOptions = { help: false, version: false };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i] ?? '';
    const readValue = (flag: string): string => {
      const eq = arg.indexOf('=');
      if (eq !== -1) return arg.slice(eq + 1);
      const value = argv[i + 1];
      if (value === undefined || value.startsWith('-')) {
        throw new Error(`Missing value for ${flag}.`);
      }
      i += 1;
      return value;
    };
    if (arg === '-h' || arg === '--help') {
      options.help = true;
    } else if (arg === '-v' || arg === '--version') {
      options.version = true;
    } else if (arg === '--api-key' || arg.startsWith('--api-key=')) {
      options.apiKey = readValue('--api-key');
    } else if (arg === '--api-base-url' || arg.startsWith('--api-base-url=')) {
      options.apiBaseUrl = readValue('--api-base-url');
    } else if (arg === '--output-dir' || arg.startsWith('--output-dir=')) {
      options.outputDir = readValue('--output-dir');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return options;
}

async function main(): Promise<void> {
  let options: CliOptions;
  try {
    options = parseCliOptions(process.argv.slice(2));
  } catch (error) {
    console.error(`[${SERVER_NAME}] ${error instanceof Error ? error.message : String(error)}`);
    console.error(`Run \`${SERVER_NAME} --help\` for usage.`);
    process.exitCode = 2;
    return;
  }

  if (options.help) {
    process.stdout.write(HELP);
    return;
  }
  if (options.version) {
    process.stdout.write(`${VERSION}\n`);
    return;
  }

  const env: NodeJS.ProcessEnv = { ...process.env };
  if (options.apiKey !== undefined) env.PDFPOST_API_KEY = options.apiKey;
  if (options.apiBaseUrl !== undefined) env.PDFPOST_API_BASE_URL = options.apiBaseUrl;
  if (options.outputDir !== undefined) env.PDFPOST_MCP_OUTPUT_DIR = options.outputDir;
  env.PDFPOST_MCP_ALLOW_LOCAL_SAVE = '1';

  let config;
  try {
    config = loadConfig(env);
  } catch (error) {
    console.error(`[${SERVER_NAME}] configuration error: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
    return;
  }

  const validated = validateApiKey(env.PDFPOST_API_KEY);
  if (!validated.ok) {
    console.error(`[${SERVER_NAME}] ${validated.message}`);
    console.error('Create an API key in the PDFPost console (Settings → API Keys) with the scopes you need.');
    process.exitCode = 1;
    return;
  }

  const ctx = createToolContext({ mode: 'stdio', apiKey: validated.key, config });
  const server = createPdfpostMcpServer(ctx);
  const transport = new StdioServerTransport();

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    console.error(`[${SERVER_NAME}] received ${signal}; closing stdio transport.`);
    await server.close().catch(() => undefined);
    process.exit(0);
  };
  process.once('SIGINT', () => {
    void shutdown('SIGINT');
  });
  process.once('SIGTERM', () => {
    void shutdown('SIGTERM');
  });

  await server.connect(transport);
  // Diagnostics only; stdout is reserved for MCP JSON-RPC frames.
  console.error(
    `[${SERVER_NAME}] stdio server ready (v${VERSION}, upstream ${config.apiBaseUrl}, output ${config.outputDir}).`,
  );
}

main().catch((error: unknown) => {
  console.error(`[${SERVER_NAME}] fatal error: ${error instanceof Error ? error.message : String(error)}`);
  process.exitCode = 1;
});
