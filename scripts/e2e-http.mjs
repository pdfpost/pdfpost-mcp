#!/usr/bin/env node
// E2E smoke test: mock PDFPost upstream + built Next standalone HTTP MCP server. Run from pdfpost-mcp after `npm run build`: `node scripts/e2e-http.mjs`.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, readdir, rm } from 'node:fs/promises';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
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
let httpClient = null;
const pass = (msg) => console.log(`PASS ${msg}`);
const dead = (c) => !c || c.exitCode !== null || c.signalCode !== null;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const env = (extra) => ({ ...Object.fromEntries(Object.entries(process.env).filter(([k, v]) => v !== undefined && !k.startsWith('PDFPOST_') && k !== 'PORT' && k !== 'HOSTNAME')), ...extra });
const freePort = () => new Promise((res, rej) => { const s = net.createServer(); s.once('error', rej); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => res(port)); }); });
async function listTree(dir, base = dir) {
  const out = [];
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); } catch { return out; }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    out.push(path.relative(base, full));
    if (entry.isDirectory()) out.push(...await listTree(full, base));
  }
  return out;
}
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
    'GET /api/v1/templates': () => [200, { items: [{ templateId: TPL, name: 'E2E Invoice', status: 'enabled', activeVersionId: VER }], nextCursor: null }],
    'POST /api/v1/validate': (r) => [200, { valid: true, errors: [], warnings: [], templateId: r.body?.templateId ?? null, templateVersionId: VER }],
    'POST /api/v1/templates/assets/upload-token': (r) => [200, {
      uploadUrl: `https://mock-r2.test/tmp/assets/${WS}/abc123.webp?sig=mock`,
      method: 'PUT',
      requiredHeaders: { 'content-type': r.body?.contentType ?? 'image/webp', 'content-length': String(r.body?.contentLength ?? 0) },
      uploadToken: 'tok_e2e_asset_1',
      stagingKey: `tmp/assets/${WS}/abc123.webp`,
      maxBytes: 5242880,
      expiresInSecs: 120,
      expiresAt: '2027-02-25T02:30:00Z',
    }],
    'POST /api/v1/templates/assets/confirm': () => [200, {
      assetRef: `asset:${'a'.repeat(64)}`,
      sha256: 'a'.repeat(64),
      mimeType: 'image/webp',
      byteSize: 44,
      width: 1,
      height: 1,
      deduplicated: false,
    }],
    'POST /api/v1/render/batch': () => [202, { jobId: 'job_batch_e2e', status: 'queued', statusUrl: '/api/v1/jobs/job_batch_e2e' }],
    'POST /api/v1/deliver': () => [202, { jobId: 'job_deliver_e2e', status: 'queued', pollUrl: '/api/v1/jobs/job_deliver_e2e', estimatedAttachments: 1 }],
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
    const etplAttVer = /^\/api\/v1\/email-templates\/([^/]+)\/attachments\/([^/]+)\/versions\/([^/]+)$/.exec(r.path);
    if (r.method === 'GET' && etplAttVer) {
      return json(200, {
        emailTemplateId: decodeURIComponent(etplAttVer[1]),
        pdfTemplateId: decodeURIComponent(etplAttVer[2]),
        id: decodeURIComponent(etplAttVer[3]),
        status: 'published',
        layout: { pages: [] },
        variables: {},
        inputSchema: { type: 'object', additionalProperties: false, properties: {}, required: [] },
      });
    }
    const etplAtt = /^\/api\/v1\/email-templates\/([^/]+)\/attachments\/([^/]+)$/.exec(r.path);
    if (r.method === 'GET' && etplAtt) {
      return json(200, {
        emailTemplateId: decodeURIComponent(etplAtt[1]),
        pdfTemplateId: decodeURIComponent(etplAtt[2]),
        status: 'enabled',
        activeVersionId: VER,
        slots: [{ slotIndex: 0, bindingMode: 'latest', resolvedPdfVersionId: VER, deliverable: true }],
        versions: [{ id: VER, status: 'active', isCurrentActive: true, isBoundByEmailTemplate: true, boundSlotIndices: [0] }],
      });
    }
    const etplAttList = /^\/api\/v1\/email-templates\/([^/]+)\/attachments$/.exec(r.path);
    if (r.method === 'GET' && etplAttList) {
      return json(200, {
        emailTemplateId: decodeURIComponent(etplAttList[1]),
        attachmentCount: 1,
        items: [{ slotIndex: 0, pdfTemplateId: TPL, bindingMode: 'latest', resolvedPdfVersionId: VER, deliverable: true }],
      });
    }
    const etpl = /^\/api\/v1\/email-templates\/([^/]+)$/.exec(r.path);
    if (r.method === 'GET' && etpl) {
      const id = decodeURIComponent(etpl[1]);
      return json(200, { emailTemplateId: id, name: 'E2E Email Template', status: 'enabled', activeVersionId: 'EV1' });
    }
    const tpl = /^\/api\/v1\/templates\/([^/]+)$/.exec(r.path);
    if (r.method === 'GET' && tpl) {
      const id = decodeURIComponent(tpl[1]);
      if (id === 'FORBIDDEN') return json(403, { error: 'insufficient_scope', message: 'Missing templates:read scope.', requiredScope: 'templates:read' });
      return json(200, { template: { id, name: 'E2E Invoice', activeVersionId: VER }, inputSchema: { invoiceNo: { type: 'string' } } });
    }
    if (r.method === 'POST' && r.path === '/api/v1/render') {
      renders += 1;
      const requestId = `req-render-${renders}`;
      const output = r.body?.output ?? 'stream';
      const commonHeaders = {
        'x-request-id': requestId, 'x-ratelimit-limit': '100', 'x-ratelimit-remaining': String(100 - renders), 'x-ratelimit-reset': '60',
      };
      if (output === 'artifact') {
        const payload = {
          requestId,
          templateId: r.body?.templateId ?? null,
          templateVersionId: VER,
          downloadFilename: 'invoice-001.pdf',
          artifactBytes: PDF.length,
          pageCount: 2,
          renderMs: 123,
          billedPdf: 1,
          idempotentReplay: false,
          downloadUrl: `https://mock-r2.test/artifacts/temp/${WS}/render-${requestId}.pdf?X-Amz-Signature=mock-sig`,
          downloadUrlExpiresInSecs: 900,
          artifactExpiresAt: '2027-02-25T02:30:00Z',
          artifactExpired: false,
        };
        res.writeHead(200, {
          'content-type': 'application/json; charset=utf-8',
          'cache-control': 'no-store, private',
          'x-template-version-id': VER, 'x-render-ms': '123', 'x-page-count': '2', 'x-pdf-bytes': String(PDF.length), 'x-billed-pdf': '1',
          ...commonHeaders,
        });
        res.end(JSON.stringify(payload));
        return;
      }
      if (output !== 'stream') {
        return json(400, { error: 'invalid_render_params', message: `Unsupported output: ${String(output)}` });
      }
      res.writeHead(200, {
        'content-type': 'application/pdf', 'content-disposition': 'attachment; filename="invoice-001.pdf"',
        'x-page-count': '2', 'x-render-ms': '123', 'x-billed-pdf': '1',
        'x-template-version-id': VER, ...commonHeaders,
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
function assertTools(tools, label) {
  assert.equal(tools.length, 31, `${label}: expected 31 tools, got ${tools.length}`); assert.equal(new Set(tools.map((t) => t.name)).size, 31, `${label}: tool names must be unique`);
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
  if (httpClient) { try { await httpClient.close(); } catch {} }
  httpClient = null;
  await stopChild(nextChild); nextChild = null;
  if (mock) { mock.closeAllConnections?.(); await new Promise((r) => mock.close(r)); mock = null; }
  if (tmp) { await rm(tmp, { recursive: true, force: true }); tmp = ''; }
}
async function main() {
  tmp = await mkdtemp(path.join(os.tmpdir(), 'pdfpost-mcp-e2e-'));
  const mockPort = await startMock(), upstream = `http://127.0.0.1:${mockPort}/api/v1`;
  pass(`mock upstream listening on 127.0.0.1:${mockPort}`);
  const port = await freePort(); baseUrl = `http://127.0.0.1:${port}`;
  nextChild = spawn(process.execPath, [path.join(ROOT, '.next/standalone/server.js')], {
    cwd: ROOT,
    env: env({ PDFPOST_API_BASE_URL: upstream, PDFPOST_MCP_CORS_ORIGINS: ORIGIN, HOSTNAME: '127.0.0.1', PORT: String(port), NODE_ENV: 'production', NEXT_TELEMETRY_DISABLED: '1', TMPDIR: tmp }),
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  nextChild.stdout.on('data', (d) => { nextLogs += d; });
  nextChild.stderr.on('data', (d) => { nextLogs += d; });
  await waitForHealth(`${baseUrl}/healthz`, 60000);
  pass(`Next standalone server ready on ${baseUrl} (/healthz 200)`);
  const raw = async (method, pathname, headers = {}) => { const res = await fetch(`${baseUrl}${pathname}`, { method, headers: { ...RAW_HEADERS, ...headers }, ...(method === 'POST' ? { body: INIT } : {}) }); return { status: res.status, headers: res.headers, text: await res.text() }; };
  const rawCases = [
    ['POST', '/api/mcp', {}, 401], ['POST', '/api/mcp', { authorization: 'Bearer not-a-ppk-key' }, 401], ['POST', '/api/mcp', { origin: 'https://evil.example', authorization: `Bearer ${KEY}` }, 403],
    ['OPTIONS', '/api/mcp', { origin: ORIGIN, 'access-control-request-method': 'POST' }, 204], ['GET', '/api/mcp', {}, 405], ['POST', '/mcp', {}, 401],
    ['GET', '/api/artifacts/0123456789abcdef0123456789abcdef?token=legacy', {}, 404]];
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
  pass('raw HTTP: 401+WWW-Authenticate, bad key 401, disallowed Origin 403, OPTIONS 204+CORS, allowed POST 200+CORS, fallback key 200, GET 405, /mcp alias, /api/artifacts 404');
  httpClient = new Client({ name: 'pdfpost-e2e-http', version: '1.0.0' });
  await httpClient.connect(new StreamableHTTPClientTransport(new URL(`${baseUrl}/api/mcp`), { requestInit: { headers: { Authorization: `Bearer ${KEY}` } } }));
  const call = async (name, args = {}) => { const res = await httpClient.callTool({ name, arguments: args }); assert.notEqual(res.isError, true, `${name} returned isError`); return res; };
  assertTools((await httpClient.listTools()).tools, 'http');
  pass('MCP HTTP: connect + listTools = 31 unique tools incl. required names');
  const data = { invoiceNo: 'INV-001', amount: 42 };
  const ws = (await call('get_workspace')).structuredContent;
  assert.equal(ws.workspace.id, WS, 'workspace.id must match mock');
  pass('MCP HTTP: get_workspace -> structuredContent.workspace.id matches mock');
  const ov = (await call('get_overview', { range: '7d' })).structuredContent;
  assert.equal(ov.workspaceId, WS, 'overview workspaceId');
  const lt = (await call('list_pdf_templates', { status: 'enabled', limit: 10 })).structuredContent;
  assert.equal(lt.items[0].templateId, TPL, 'listed templateId');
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
  const streamed = await call('render_pdf', { templateId: TPL, data });
  const sout = streamed.structuredContent;
  assert.equal(sout.delivery, 'embedded_resource', 'stream default delivery mode');
  assert.equal(sout.downloadUrl, undefined, 'stream mode must not return a downloadUrl');
  assert.equal(sout.embeddedPdf, true, 'stream mode embedded flag');
  assert.equal(sout.requestId, 'req-render-1', 'stream requestId'); assert.equal(sout.templateId, TPL, 'stream templateId');
  assert.equal(sout.templateVersionId, VER, 'stream templateVersionId'); assert.equal(sout.pageCount, 2, 'stream pageCount');
  assert.equal(sout.renderMs, 123, 'stream renderMs'); assert.equal(sout.pdfBytes, PDF.length, 'stream pdfBytes');
  assert.equal(sout.billedPdf, 1, 'stream billedPdf'); assert.equal(sout.rateLimit.remaining, 99, 'stream rateLimit');
  assert.ok(!streamed.content.some((b) => b.type === 'resource_link'), 'stream mode must not emit resource_link');
  const sblock = streamed.content.find((b) => b.type === 'resource');
  assert.ok(sblock, 'stream mode must include an embedded resource block');
  assert.equal(sblock.resource.mimeType, 'application/pdf', 'stream embedded mimeType');
  assert.equal(sblock.resource.blob, PDF.toString('base64'), 'stream embedded base64 must match PDF bytes');
  assert.equal(sblock.resource.uri, 'urn:pdfpost:pdf:req-render-1', 'stream embedded resource uri');
  const streamReq = calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/render').at(-1);
  assert.deepEqual(streamReq.body, { templateId: TPL, data, output: 'stream' }, 'stream upstream body includes output');
  assert.equal(streamReq.headers['idempotency-key'], undefined, 'stream request has no Idempotency-Key');
  pass('MCP HTTP: render_pdf default stream -> output="stream", embedded application/pdf resource; no URL');
  const rendered = await call('render_pdf', { templateId: TPL, data, output: 'artifact', idempotencyKey: 'idem-e2e-render-1' });
  const out = rendered.structuredContent;
  const artifactKeys = ['requestId', 'templateId', 'templateVersionId', 'downloadFilename', 'artifactBytes', 'pageCount', 'renderMs', 'billedPdf', 'idempotentReplay', 'downloadUrl', 'downloadUrlExpiresInSecs', 'artifactExpiresAt', 'artifactExpired'];
  assert.deepEqual(Object.keys(out).sort(), [...artifactKeys].sort(), 'structuredContent must preserve upstream JSON keys exactly');
  assert.equal(out.requestId, 'req-render-2', 'artifact requestId from upstream');
  assert.equal(out.templateId, TPL, 'artifact templateId from upstream');
  assert.equal(out.templateVersionId, VER, 'artifact templateVersionId from upstream');
  assert.equal(out.downloadFilename, 'invoice-001.pdf', 'downloadFilename from upstream');
  assert.equal(out.artifactBytes, PDF.length, 'artifactBytes from upstream');
  assert.equal(out.pageCount, 2, 'pageCount from upstream'); assert.equal(out.renderMs, 123, 'renderMs from upstream');
  assert.equal(out.billedPdf, 1, 'billedPdf from upstream'); assert.equal(out.idempotentReplay, false, 'idempotentReplay from upstream');
  assert.equal(out.downloadUrlExpiresInSecs, 900, 'downloadUrlExpiresInSecs from upstream');
  assert.equal(out.artifactExpiresAt, '2027-02-25T02:30:00Z', 'artifactExpiresAt from upstream');
  assert.equal(out.artifactExpired, false, 'artifactExpired from upstream');
  assert.equal(out.downloadUrl, `https://mock-r2.test/artifacts/temp/${WS}/render-req-render-2.pdf?X-Amz-Signature=mock-sig`, 'upstream R2 downloadUrl passed through unchanged');
  assert.ok(!String(out.downloadUrl).includes(baseUrl), 'artifact downloadUrl must be upstream R2, not MCP-hosted');
  assert.equal(out.delivery, undefined, 'artifact mode must not invent a local delivery field');
  assert.equal(out.embeddedPdf, undefined, 'artifact mode must not invent an embeddedPdf field');
  assert.equal(out.pdfBytes, undefined, 'artifact mode must not invent a pdfBytes field');
  assert.ok(!rendered.content.some((b) => b.type === 'resource'), 'artifact mode must not embed the PDF');
  const link = rendered.content.find((b) => b.type === 'resource_link');
  assert.ok(link, 'artifact result must include a resource_link block');
  assert.equal(link.uri, out.downloadUrl, 'resource_link uri must be the upstream downloadUrl');
  assert.equal(link.name, out.downloadFilename, 'resource_link name must be upstream downloadFilename');
  assert.equal(link.mimeType, 'application/pdf', 'resource_link mimeType');
  assert.equal(link.size, out.artifactBytes, 'resource_link size must be artifactBytes');
  const renderReq = calls.filter((c) => c.method === 'POST' && c.path === '/api/v1/render').at(-1);
  assert.deepEqual(renderReq.body, { templateId: TPL, data, output: 'artifact' }, 'artifact upstream body includes output');
  assert.equal(renderReq.headers['idempotency-key'], 'idem-e2e-render-1', 'Idempotency-Key forwarding');
  assert.equal(renderReq.headers.accept, 'application/json', 'artifact Accept header');
  pass('MCP HTTP: render_pdf artifact -> upstream R2 downloadUrl + resource_link pass-through; no MCP-hosted URL');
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
  const healthAfterAbort = await fetch(`${baseUrl}/healthz`);
  assert.equal(healthAfterAbort.status, 200, 'server must stay healthy after client abort');
  pass('MCP HTTP: client abort cancels the upstream render request; server stays healthy');
  const batch = (await call('render_pdf_batch', { templateId: TPL, data: [{ invoiceNo: 'INV-001' }, { invoiceNo: 'INV-002' }], filenameRule: 'INV-{{invoiceNo}}.pdf' })).structuredContent;
  assert.equal(batch.jobId, 'job_batch_e2e', 'batch jobId');
  const assetTok = (await call('create_pdf_template_asset_upload_token', { contentType: 'image/webp', contentLength: 44 })).structuredContent;
  assert.equal(assetTok.uploadToken, 'tok_e2e_asset_1', 'asset upload token');
  const assetConfirmed = (await call('confirm_pdf_template_asset_upload', { uploadToken: assetTok.uploadToken })).structuredContent;
  assert.equal(assetConfirmed.assetRef, `asset:${'a'.repeat(64)}`, 'confirmed assetRef');
  assert.deepEqual(calls.find((c) => c.path === '/api/v1/templates/assets/upload-token').body, { contentType: 'image/webp', contentLength: 44 }, 'upload-token upstream body');
  assert.deepEqual(calls.find((c) => c.path === '/api/v1/templates/assets/confirm').body, { uploadToken: 'tok_e2e_asset_1' }, 'confirm upstream body');
  pass('MCP HTTP: create_pdf_template_asset_upload_token + confirm_pdf_template_asset_upload -> assetRef');
  const emailDetail = (await call('get_email_template', { emailTemplateId: 'etpl_email_1' })).structuredContent;
  assert.equal(emailDetail.emailTemplateId, 'etpl_email_1', 'email template emailTemplateId');
  assert.equal(emailDetail.id, undefined, 'email template must not return id');
  assert.equal(emailDetail.templateId, undefined, 'email template must not return templateId');
  const attList = (await call('list_email_template_attachments', { emailTemplateId: 'etpl_email_1', versionId: 'EV1' })).structuredContent;
  assert.equal(attList.attachmentCount, 1, 'attachment list count');
  assert.deepEqual(calls.find((c) => c.path === '/api/v1/email-templates/etpl_email_1/attachments').query, { versionId: 'EV1' }, 'attachments query forwarding');
  const attDetail = (await call('get_email_template_attachment', { emailTemplateId: 'etpl_email_1', pdfTemplateId: TPL, versionId: 'EV1' })).structuredContent;
  assert.equal(attDetail.pdfTemplateId, TPL, 'attachment detail pdfTemplateId');
  assert.deepEqual(calls.find((c) => c.path === `/api/v1/email-templates/etpl_email_1/attachments/${TPL}`).query, { versionId: 'EV1' }, 'attachment detail query forwarding');
  const attVer = (await call('get_email_template_attachment_version', { emailTemplateId: 'etpl_email_1', pdfTemplateId: TPL, pdfVersionId: VER, versionId: 'EV1' })).structuredContent;
  assert.equal(attVer.id, VER, 'attachment version id');
  assert.deepEqual(calls.find((c) => c.path === `/api/v1/email-templates/etpl_email_1/attachments/${TPL}/versions/${VER}`).query, { versionId: 'EV1' }, 'attachment version query forwarding');
  const deliverArgs = {
    emailTemplateId: 'etpl_email_1',
    to: 'ops@pdfpost.app',
    data: { invoiceNo: 'INV-001' },
    attachments: [{ pdfTemplateId: TPL, data }],
  };
  const delivered = (await call('deliver_email', deliverArgs)).structuredContent;
  assert.equal(delivered.jobId, 'job_deliver_e2e', 'deliver jobId');
  assert.equal(delivered.estimatedAttachments, 1, 'deliver estimatedAttachments');
  const deliverReq = calls.find((c) => c.method === 'POST' && c.path === '/api/v1/deliver');
  assert.ok(calls.some((c) => c.path === '/api/v1/render/batch') && deliverReq, 'mock saw batch + deliver');
  assert.deepEqual(deliverReq.body.data, deliverArgs.data, 'deliver forwarded email data');
  assert.deepEqual(deliverReq.body.attachments, deliverArgs.attachments, 'deliver forwarded per-slot attachments');
  pass('MCP HTTP: get_email_template + render_pdf_batch + deliver_email -> emailTemplateId + separated attachments + 202 job responses');
  const localState = await listTree(tmp);
  assert.ok(!localState.some((p) => /\.pdf$/i.test(p)), `no local PDF may be written (found: ${localState.join(', ')})`);
  assert.ok(!localState.some((p) => p.includes('pdfpost-mcp-artifacts')), 'no local artifact directory may be created');
  pass('MCP HTTP: no local PDF/artifact state written under TMPDIR');
  assertUpstream();
}
let exitCode = 0; try { await main(); pass('ALL E2E ASSERTIONS PASSED'); } catch (e) {
  exitCode = 1; process.exitCode = 1;
  console.error(`FAIL ${e instanceof Error ? e.message : String(e)}`);
  if (e instanceof Error && e.stack) console.error(e.stack);
  if (nextLogs.trim()) console.error(`--- Next server logs ---\n${nextLogs.trim()}`);
} finally {
  try { await cleanup(); } catch (e) { exitCode = 1; process.exitCode = 1; console.error(`FAIL cleanup: ${e?.message ?? e}`); }
}
setTimeout(() => process.exit(exitCode), 1500).unref();
