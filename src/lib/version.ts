import packageJson from '../../package.json';

/** MCP `serverInfo.name`. Kept stable so clients and session logs can key on it. */
export const SERVER_NAME = 'pdfpost-mcp';
/** MCP `serverInfo.title` (human-readable). */
export const SERVER_TITLE = 'PDFPost';
/** Version reported to MCP clients and in the `User-Agent` sent upstream. */
export const VERSION: string = packageJson.version;
/** `User-Agent` prefix recognized by PDFPost as an agent/MCP source. */
export const USER_AGENT = `PDFPost-MCP/${VERSION}`;
