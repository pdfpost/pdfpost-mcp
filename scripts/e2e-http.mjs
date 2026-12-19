#!/usr/bin/env node
// E2E smoke test: mock PDFPost upstream + built Next standalone HTTP MCP + built stdio entrypoint. Run from pdfpost-mcp after `npm run build`: `node scripts/e2e-http.mjs`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const KEY = `ppk_${'A'.repeat(43)}`, ORIGIN = 'https://allowed.example', WS = 'ws_e2e_123', TPL = 'tpl_pdf_1', VER = 'V1';
const PDF = Buffer.from('%PDF-1.7\n1 0 obj\n<< /Type /Catalog >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n');
const REQUIRED = ['get_workspace', 'render_pdf', 'deliver_email', 'list_pdf_templates', 'list_email_templates'];
const INIT = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e-raw', version: '0.0.0' } } });
const RAW_HEADERS = { 'content-type': 'application/json', accept: 'application/json, text/event-stream' };
const calls = []; // every request the mock upstream receives
let baseUrl = '', mock = null, nextChild = null, nextLogs = '', tmp = '';
let slowAborted = false, slowStarted = false, markSlowStarted;
const slowStartedPromise = new Promise((r) => { markSlowStarted = r; });
let httpClient = null, stdioClient = null, stdioTransport = null, stdioStderr = '';
const pass = (msg) => console.log(`PASS ${msg}`);
const esc = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const dead = (c) => !c || c.exitCode !== null || c.signalCode !== null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === 'EPERM'; } };
const env = (extra) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !k.startsWith('PDFPOST_') && k !== 'PORT' && k !== 'HOSTNAME')), ...extra });
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function stopChild(c) { if (dead(c)) return;
  const closed = new Promise((r) => c.once('close', r));
  c.kill('SIGTERM'); await Promise.race([closed, sleep(3000)]);
  if (!dead(c)) { c.kill('SIGKILL'); await Promise.race([closed, sleep(2000)]); }
}
async function startMock() {
  let renders = 0;
  const routes = {
    'GET /api/v1/workspace': () => [200, { workspace: { id: WS, name: 'E2E Workspace', plan: 'pro' }, apiKey: { id: 'key_e2e', scopes: ['workspace:read', 'templates:read', 'render'] } }],
    'GET /api/v1/overview': (r) => [200, { workspaceId: WS, range: r.query.range ?? '7d', kpis: { renders: 0 } }],
    'GET /api/v1/templates': () => [200, { items: [{ id: TPL, name: 'E2E Invoice', status: 'enabled', activeVersionId: VER }], nextCursor: null }],
    'POST /api/v1/validate': (r) => [200, { valid: true, errors: [], warnings: [], templateId: r.body?.templateId ?? null, templateVersionId: VER }],
    'POST /api/v1/render/batch': () => [202, { jobId: 'job_batch_e2e', status: 'queued', statusUrl: '/api/v1/jobs/job_batch_e2e' }],
    'POST /api/v1/deliver': () => [202, { jobId: 'job_deliver_e2e', status: 'queued', statusUrl: '/api/v1/jobs/job_deliver_e2e' }],
  };
  const server = http.createServer(async (req, res) => {
    const chunks = []; for await (const c of req) chunks.push(c);
    const rawBody = Buffer.concat(chunks);
    const url = new URL(req.url ?? '/', 'http://mock.invalid');
    let body;
    try { body = rawBody.length ? JSON.parse(rawBody.toString('utf8')) : undefined; } catch { body = rawBody.toString('utf8'); }
    const r = { method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), headers: req.headers, body };
    calls.push(r);
    const json = (status, payload) => {
      res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'x-request-id': 'req-mock-1', 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': '99', 'x-ratelimit-reset': '60' });
      res.end(JSON.stringify(payload));
    };
    if (r.method === 'POST' && r.path === '/api/v1/render' && r.body?.templateId === 'SLOW') {
      slowStarted = true; markSlowStarted?.();
      await new Promise((resolve) => {
        let done = false;
        const finish = () => { if (done) return; done = true; resolve(); };
        const timer = setTimeout(finish, 5000);
        res.on('close', () => {
          clearTimeout(timer);
          if (!res.writableEnded) slowAborted = true;
          finish();
        });
      });
      if (!res.writableEnded) { try { res.end(); } catch {} }
      return;
    }
    const route = routes[`${r.method} ${r.path}`];
    if (route) { const [status, payload] = route(r); return json(status, payload); }
    const tpl = /^\/api\/v1\/templates\/([^/]+)$/.exec(r.path);
    if (r.method === 'GET' && tpl) {
      const id = decodeURIComponent(tpl[1]);
      if (id === 'FORBIDDEN') return json(403, { error: 'insufficient_scope', message: 'Missing templates:read scope.', requiredScope: 'templates:read' });
      return json(200, { template: { id, name: 'E2E Invoice', activeVersionId: VER }, inputSchema: { invoiceNo: { type: 'string' } } });
    }
    if (r.method === 'POST' && r.path === '/api/v1/render') {
      renders += 1;
      res.writeHead(200, {
        'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="invoice-001.pdf"',
        'x-request-id': `req-render-${renders}`, 'x-page-count': '2', 'x-render-ms': '123', 'x-billed-pdf': '1',
        'x-template-version-id': VER, 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': String(100 - renders), 'x-ratelimit-reset': '60',
      });
      res.end(PDF); return;
    }
    return json(404, { error: 'not_found', message: `Unhandled mock route ${r.method} ${r.path}` });
  });
  await new Promise((res, rej) => { server.once('error', rej); server.listen(0, '127.0.0.1', res); });
  mock = server;
  return server.address().port;
}
async function waitForHealth(url, timeoutMs) {
  const end = Date.now() + timeoutMs; let last;
  while (Date.now() < end) {
    if (dead(nextChild)) throw new Error(`Next server exited early (code=${nextChild?.exitCode})\n${nextLogs}`);
    try { const res = await fetch(url, { signal: AbortSignal.timeout(1500) }); if (res.status === 200) return; last = new Error(`healthz HTTP ${res.status}`); } catch (e) { last = e; }
    await sleep(150);
  }
  throw new Error(`Next server not ready in ${timeoutMs}ms: ${last?.message}\n${nextLogs}`);
}
function runNode(args, envVars) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, { cwd: ROOT, env: envVars, stdio: ['ignore', 'ignore', 'pipe'] });
    let stderr = ''; child.stderr.on('data', (d) => { stderr += d; });
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error(`child timed out: node ${args.join(' ')}`)); }, 15000);
    child.once('error', (e) => { clearTimeout(timer); reject(e); });
    child.once('close', (code) => { clearTimeout(timer); resolve({ code, stderr }); });
  });
}
function assertTools(tools, label) {
  assert.equal(tools.length, 26, `${label}: expected 26 tools, got ${tools.length}`); assert.equal(new Set(tools.map((t) => t.name)).size, 26, `${label}: tool names must be unique`);
  for (const name of REQUIRED) assert.ok(tools.some((t) => t.name === name), `${label}: missing tool ${name}`);
}
function assertUpstream() {
  assert.ok(calls.length > 0, 'mock upstream received no requests');
  for (const r of calls) {
    assert.equal(r.headers.authorization, `Bearer ${KEY}`, `${r.method} ${r.path}: upstream Authorization`);
    assert.equal(r.headers['x-pdfpost-source'], 'mcp', `${r.method} ${r.path}: X-PDFPost-Source`);
    assert.match(String(r.headers['user-agent'] ?? ''), /^PDFPost-MCP\//, `${r.method} ${r.path}: User-Agent`);
  }
  pass(`upstream headers: ${calls.length} requests carry Bearer key, X-PDFPost-Source: mcp, User-Agent PDFPost-MCP/*`);
}
async function cleanup() {
  for (const c of [stdioClient, httpClient, stdioTransport].filter(Boolean)) { try { await c.close(); } catch {} }
  stdioClient = httpClient = stdioTransport = null;
  await stopChild(nextChild); nextChild = null;
  if (mock) { mock.closeAllConnections?.(); await new Promise((r) => mock.close(r)); mock = null; }
  if (tmp) { await rm(tmp, { recursive: true, force: true }); tmp = ''; }
}
async function main() {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pdfpost-mcp-e2e-'));
  const mockPort = await startMock(), upstream = `http://127.0.0.1:${mockPort}/api/v1`;
  pass(`mock upstream listening on 127.0.0.1:${mockPort}`);
  const port = await freePort(); baseUrl = `http://127.0.0.1:${port}`;
  const artifactDir = path.join(tmp, 'artifacts'), outputDir = path.join(tmp, 'stdio-output');
  nextChild = spawn(process.execPath, [path.join(ROOT, '.next/standalone/server.js')], {
    cwd: ROOT,
    env: env({ PDFPOST_API_BASE_URL: upstream, PDFPOST_MCP_ARTIFACT_DIR: artifactDir, PDFPOST_MCP_PUBLIC_URL: baseUrl, PDFPOST_MCP_ARTIFACT_SECRET: randomBytes(32).toString('hex'), PDFPOST_MCP_CORS_ORIGINS: ORIGIN, HOSTNAME: '127.0.0.1', PORT: String(port), NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1' }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  nextChild.stdout.on('data', (d) => { nextLogs += d; });
  nextChild.stderr.on('data', (d) => { nextLogs += d; });
  await waitForHealth(`${baseUrl}/api/healthz`, 60000);
  pass(`Next standalone server ready on ${baseUrl} (/api/healthz 200)`);
  const raw = async (method, pathname, headers = {}) => { const res = await fetch(`${baseUrl}${pathname}`, { method, headers: { ...RAW_HEADERS, ...headers }, ...(method === 'POST' ? { body: INIT } : {}) }); return { status: res.status, headers: res.headers, text: await res.text() }; };
  const rawCases = [
    ['POST', '/api/mcp', {}, 401], ['POST', '/api/mcp', { authorization: 'Bearer not-a-ppk-key' }, 401], ['POST', '/api/mcp', { origin: 'https://evil.example', authorization: `Bearer ${KEY}` }, 403],
    ['OPTIONS', '/api/mcp', { origin: ORIGIN, 'access-control-request-method': 'POST' }, 204], ['GET', '/api/mcp', {}, 405], ['POST', '/mcp', {}, 401]];
  for (const [method, pathname, headers, status] of rawCases) {
    const r = await raw(method, pathname, headers);
    assert.equal(r.status, status, `${method} ${pathname} -> ${status}`);
    if (status === 401) assert.match(r.headers.get('www-authenticate') ?? '', /^Bearer\b/, `${method} ${pathname}: WWW-Authenticate: Bearer ...`);
    if (status === 204) assert.equal(r.headers.get('access-control-allow-origin'), ORIGIN, 'CORS allow-origin');
    if (method === 'POST' && pathname === '/api/mcp' && status === 401 && !headers.authorization) assert.equal(JSON.parse(r.text).error, 'unauthorized', '401 body.error');
  }
  const allowedPost = await raw('POST', '/api/mcp', { origin: ORIGIN, authorization: `Bearer ${KEY}` });
  assert.equal(allowedPost.status, 200, 'allowed-origin POST must be 200');
  assert.equal(allowedPost.headers.get('access-control-allow-origin'), ORIGIN, 'allowed-origin POST must echo CORS origin');
  const fallbackKey = await raw('POST', '/api/mcp', { 'x-pdfpost-api-key': KEY });
  assert.equal(fallbackKey.status, 200, 'X-PDFPost-API-Key fallback must authenticate');
  pass('raw HTTP: 401+WWW-Authenticate, bad key 401, disallowed Origin 403, OPTIONS 204+CORS, allowed POST 200+CORS, fallback key 200, GET 405, /mcp alias');
  httpClient = new Client({ name: 'pdfpost-e2e-http', version: '1.0.0' });
  await httpClient.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${KEY}` } } }));
  const call = async (name, args = {}) => { const res = await httpClient.callTool({ name, arguments: args }); assert.notEqual(res.isError, true, `${name} returned isError`); return res; };
  assertTools((await httpClient.listTools()).tools, 'http');
  pass('MCP HTTP: connect + listTools = 26 unique tools incl. required names');
  const data = { invoiceNo: 'INV-001', amount: 42 };
  const ws = (await call('get_workspace')).structuredContent;
  assert.equal(ws.workspace.id, WS, 'workspace.id must match mock');
  pass('MCP HTTP: get_workspace -> structuredContent.workspace.id matches mock');
  const ov = (await call('get_overview', { range: '7d' })).structuredContent;
  assert.equal(ov.workspaceId, WS, 'overview workspaceId');
  const lt = (await call('list_pdf_templates', { status: 'enabled', limit: 10 })).structuredContent;
  assert.equal(lt.items[0].id, TPL, 'listed template id');
  assert.deepEqual(calls.find((c) => c.method === 'GET' && c.path === '/api/v1/templates').query, { status: 'enabled', limit: '10' }, 'template query forwarding');
  pass('MCP HTTP: get_overview + list_pdf_templates (query forwarded)');
  const validateArgs = { templateId: TPL, data, strict: true };
  const validated = (await call('validate_render', validateArgs)).structuredContent;
  assert.equal(validated.valid, true, 'validate result.valid');
  assert.deepEqual(calls.find((c) => c.method === 'POST' && c.path === '/api/v1/validate').body, validateArgs, 'validate upstream body');
  pass('MCP HTTP: validate_render -> upstream body matches arguments');
  const forbidden = await httpClient.callTool({ name: 'get_pdf_template', arguments: { templateId: 'FORBIDDEN' } });
  assert.equal(forbidden.isError, true, 'FORBIDDEN must be isError=true');
  assert.equal(forbidden.structuredContent.error, 'insufficient_scope', 'error code'); assert.equal(forbidden.structuredContent.httpStatus, 403, 'httpStatus');
  assert.equal(forbidden.structuredContent.requiredScope, 'templates:read', 'requiredScope');
  assert.ok(calls.some((c) => c.method === 'GET' && c.path === '/api/v1/templates/FORBIDDEN'), 'mock saw GET /templates/FORBIDDEN');
  pass('MCP HTTP: get_pdf_template FORBIDDEN -> isError, insufficient_scope, requiredScope, HTTP 403');
  const rendered = await call('render_pdf', { templateId: TPL, data, idempotencyKey: 'idem-e2e-render-1' });
  const out = rendered.structuredContent;
  assert.equal(out.delivery, 'download_url', 'delivery mode');
  assert.match(out.downloadUrl, new RegExp(`^${esc(baseUrl)}/api/artifacts/[a-f0-9]{32}\\?token=`), 'downloadUrl shape');
  assert.equal(out.filename, 'invoice-001.pdf', 'filename from Content-Disposition');
  assert.equal(out.templateVersionId, VER, 'templateVersionId'); assert.equal(out.pageCount, 2, 'pageCount');
  assert.equal(out.renderMs, 123, 'renderMs'); assert.equal(out.billedPdf, 1, 'billedPdf'); assert.equal(out.pdfBytes, PDF.length, 'pdfBytes');
  assert.ok(rendered.content.some((b) => b.type === 'resource_link' && b.uri === out.downloadUrl && b.mimeType === 'application/pdf'), 'resource_link block');
  const renderReq = calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/render').at(-1);
  assert.deepEqual(renderReq.body, { templateId: TPL, data }, 'render upstream body');
  assert.equal(renderReq.headers['idempotency-key'], 'idem-e2e-render-1', 'Idempotency-Key forwarding');
  assert.equal(renderReq.headers.accept, 'application/pdf', 'render Accept header');
  const dl = await fetch(out.downloadUrl); // deliberately no Authorization header
  assert.equal(dl.status, 200, 'signed artifact download must be 200'); assert.match(dl.headers.get('content-type') ?? '', /^application\/pdf\b/i, 'artifact content-type');
  assert.deepEqual(Buffer.from(await dl.arrayBuffer()), PDF, 'artifact bytes must equal upstream PDF');
  const hd = await fetch(out.downloadUrl, { method: 'HEAD' });
  assert.equal(hd.status, 200, 'artifact HEAD must be 200'); await hd.text();
  const badUrl = new URL(out.downloadUrl); const tok = badUrl.searchParams.get('token');
  assert.ok(tok && tok.length > 1, 'artifact token present'); badUrl.searchParams.set('token', `${tok.slice(0, -1)}${tok.endsWith('A') ? 'B' : 'A'}`);
  const badRes = await fetch(badUrl); assert.equal(badRes.status, 404, 'tampered artifact token must be 404'); await badRes.text();
  pass('MCP HTTP: render_pdf -> download 200 exact PDF bytes, HEAD 200, tampered token 404');
  const emb = await call('render_pdf', { templateId: TPL, data, includePdfBase64: true });
  const block = emb.content.find((b) => b.type === 'resource');
  assert.ok(block, 'includePdfBase64 must add an embedded resource block'); assert.equal(block.resource.mimeType, 'application/pdf', 'embedded mimeType');
  assert.equal(block.resource.blob, PDF.toString('base64'), 'embedded base64 must match PDF bytes'); assert.equal(emb.structuredContent.embeddedPdf, true, 'embeddedPdf flag');
  pass('MCP HTTP: render_pdf includePdfBase64 -> embedded application/pdf resource matches bytes');
  const slowAbort = new AbortController();
  const slowCall = fetch(`${baseUrl}/api/mcp`, {
    method: 'POST',
    headers: { ...RAW_HEADERS, authorization: `Bearer ${KEY}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 99, method: 'tools/call', params: { name: 'render_pdf', arguments: { templateId: 'SLOW', data: { invoiceNo: 'SLOW-1' } } } }),
    signal: slowAbort.signal,
  }).catch((e) => e);
  await Promise.race([slowStartedPromise, sleep(3000)]);
  assert.equal(slowStarted, true, 'SLOW render should reach mock upstream');
  slowAbort.abort();
  await slowCall;
  for (let i = 0; i < 40 && !slowAborted; i += 1) await sleep(50);
  assert.equal(slowAborted, true, 'MCP HTTP client abort must cancel the upstream render request');
  const healthAfterAbort = await fetch(`${baseUrl}/api/healthz`);
  assert.equal(healthAfterAbort.status, 200, 'server must stay healthy after client abort');
  pass('MCP HTTP: client abort cancels the upstream render request; server stays healthy');
  const batch = (await call('render_pdf_batch', { templateId: TPL, data: [{ invoiceNo: 'INV-001' }, { invoiceNo: 'INV-002' }], filenameRule: 'INV-{{invoiceNo}}.pdf' })).structuredContent;
  assert.equal(batch.jobId, 'job_batch_e2e', 'batch jobId');
  const delivered = (await call('deliver_email', { emailTemplateId: 'etpl_email_1', to: 'ops@example.com', data })).structuredContent;
  assert.equal(delivered.jobId, 'job_deliver_e2e', 'deliver jobId');
  assert.ok(calls.some((c) => c.path === '/api/v1/render/batch') && calls.some((c) => c.path === '/api/v1/deliver'), 'mock saw batch + deliver');
  pass('MCP HTTP: render_pdf_batch + deliver_email -> 202 job responses');
  assertUpstream();
  const stdioPath = path.join(ROOT, 'dist/stdio.js');
  stdioTransport = new StdioClientTransport({ command: process.execPath, args: [stdioPath], cwd: ROOT, env: env({ PDFPOST_API_KEY: KEY, PDFPOST_API_BASE_URL: upstream, PDFPOST_MCP_OUTPUT_DIR: outputDir }), stderr: 'pipe' });
  stdioTransport.stderr?.on('data', (d) => { stdioStderr += d; });
  stdioClient = new Client({ name: 'pdfpost-e2e-stdio', version: '1.0.0' });
  await stdioClient.connect(stdioTransport);
  const stdioPid = stdioTransport.pid;
  const scall = async (name, args = {}) => { const res = await stdioClient.callTool({ name, arguments: args }); assert.notEqual(res.isError, true, `${name} returned isError`); return res; };
  assertTools((await stdioClient.listTools()).tools, 'stdio');
  const sw = (await scall('get_workspace')).structuredContent;
  assert.equal(sw.workspace.id, WS, 'stdio workspace.id');
  const sr = await scall('render_pdf', { templateId: TPL, data });
  const savedTo = sr.structuredContent.savedTo;
  assert.equal(typeof savedTo, 'string', 'stdio render_pdf must return savedTo'); assert.ok(savedTo.startsWith(outputDir), `savedTo ${savedTo} must be under PDFPOST_MCP_OUTPUT_DIR`);
  assert.deepEqual(await readFile(savedTo), PDF, 'stdio saved PDF bytes must match upstream PDF');
  assert.equal(sr.structuredContent.delivery, 'saved_file', 'stdio delivery mode'); assert.ok(!sr.content.some((b) => b.type === 'resource_link'), 'stdio must not emit resource_link');
  await stdioClient.close(); stdioClient = null; stdioTransport = null;
  for (let i = 0; i < 40 && stdioPid && alive(stdioPid); i += 1) await sleep(50);
  assert.equal(stdioPid ? alive(stdioPid) : false, false, `stdio child pid ${stdioPid} must exit after close`);
  pass('stdio: 26 tools, get_workspace, render_pdf savedTo + exact bytes, child exits on close');
  const missing = await runNode([stdioPath], env({ PDFPOST_API_BASE_URL: upstream, PDFPOST_MCP_OUTPUT_DIR: outputDir }));
  assert.notEqual(missing.code, 0, 'missing PDFPOST_API_KEY must exit non-zero');
  assert.match(missing.stderr, /Missing PDFPost API key/, 'missing key must explain error on stderr');
  pass(`stdio: missing PDFPOST_API_KEY exits non-zero (code=${missing.code}) with stderr message`);
  assertUpstream();
}
let exitCode = 0; try { await main(); pass('ALL E2E ASSERTIONS PASSED'); } catch (e) {
  exitCode = 1; process.exitCode = 1;
  console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`);
  if (e instanceof Error && e.stack) console.error(e.stack);
  if (nextLogs.trim()) console.error(`--- Next server logs ---\n${nextLogs.trim()}`);
  if (stdioStderr.trim()) console.error(`--- stdio stderr ---\n${stdioStderr.trim()}`);
} finally {
  try { await cleanup(); } catch (e) { exitCode = 1; process.exitCode = 1; console.error(`FAIL cleanup: ${e?.message ?? e}`); }
}
setTimeout(() => process.exit(exitCode), 1500).unref();
