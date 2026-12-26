import assert from 'node:assert/strict';
import { createReadStream, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname, join } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { devInputs, model, modelHash, validateVision } from '../detection-v4/dev-inputs.mjs';
import { digest, fileHash, repo } from '../detection-v3/custody.mjs';

const [, , runId, ...selection] = process.argv;
assert(/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/u.test(runId ?? ''),
  'Usage: node benchmark/detection-v41/wasm-server.mjs RUN_ID [PUBLIC_INDEX ...]');
const port = Number(process.env.V41_WASM_PORT ?? 41971);
assert(Number.isInteger(port) && port >= 0 && port <= 65535, 'V41_WASM_PORT must be a TCP port (0 chooses a free port)');
const indices = selection.length ? selection : ['04', '06', '16'];
assert(indices.every(index => /^\d{1,2}$/u.test(index)), 'Expected zero-based public Dev manifest indices');
const papers = new Map();
const inputs = await devInputs();
const modelSha256 = await modelHash(inputs);
for (const index of indices) {
  const paper = Number(index);
  const key = String(paper).padStart(2, '0');
  const doc = inputs.documents[paper];
  assert(doc && doc.page_count > 1 && !papers.has(key), `Invalid or duplicate multipage public Dev index: ${index}`);
  papers.set(key, { paper, key, path: doc.path, pdfSha256: doc.sha256, pages: doc.page_count });
}

const packageRoot = join(repo, 'build/v41/engine-browser');
const packagePath = join(packageRoot, 'manifest.json');
assert.equal(realpathSync(packagePath), packagePath, 'Expected a local packaged engine');
const manifestBytes = readFileSync(packagePath);
const manifest = JSON.parse(manifestBytes);
assert.equal(manifest.schema, 1);
assert.equal(manifest.entry, 'v4/browser.js');
assert(Object.hasOwn(manifest.files, manifest.entry));
const packageSha256 = digest(manifestBytes);
const assets = new Map();
for (const [name, { sha256 }] of Object.entries(manifest.files)) {
  assert(name.split('/').every(part => /^[\w.-]+$/u.test(part) && part !== '.' && part !== '..'), 'Invalid package file');
  const path = join(packageRoot, name);
  assert.equal(realpathSync(path), path, `Nonlocal package file: ${name}`);
  assert.equal(await fileHash(path), sha256, `Packaged file changed: ${name}`);
  assets.set(`/engine/${name}`, path);
}

const root = join(repo, 'build/v41/wasm');
mkdirSync(root, { recursive: true, mode: 0o700 });
assert.equal(realpathSync(root), root, 'Expected a local WASM evidence root');
const runRoot = join(root, runId);
mkdirSync(runRoot, { mode: 0o700 });
function publicInfo({ paper, pdfSha256, pages }) {
  return { paper, pdfSha256, pages, modelSha256, packageSha256 };
}
function writeJson(path, value) {
  const bytes = JSON.stringify(value, null, 2) + '\n';
  writeFileSync(path, bytes, { flag: 'wx', mode: 0o600 });
  return digest(bytes);
}
writeJson(join(runRoot, 'run.json'), { schema: 1, runId, package: manifest, packageSha256,
  inputs: inputs.proof, papers: Array.from(papers.values(), publicInfo) });

function checkProgress(events, length, pages) {
  assert(Array.isArray(events) && events.length === length, 'Missing page progress');
  let before = 0;
  for (const [i, event] of events.entries()) {
    assert.equal(event.page, i + 1);
    assert.equal(event.totalPages, pages);
    assert(Number.isFinite(event.elapsedMs) && event.elapsedMs >= before, 'Invalid page time');
    before = event.elapsedMs;
    assert(Array.isArray(event.partialItems) && event.partialItems.every(item => item.page === event.page), 'Expected per-page items');
    assert.equal(event.partialCount, event.partialItems.length);
    assert.equal(event.partialItemsSha256, digest(JSON.stringify(event.partialItems)), 'Progress payload hash mismatch');
  }
}

function record(doc, result) {
  const expected = publicInfo(doc);
  const { schema, inputSha256, inputBytes, afterAbortSha256, afterRerunSha256, environment, abort,
    progress, elapsedMs, index, visual } = result;
  assert.equal(schema, 1);
  for (const [key, value] of Object.entries(expected)) assert.equal(result[key], value, key);
  assert(Number.isSafeInteger(inputBytes) && inputBytes > 0);
  assert.deepEqual([inputSha256, afterAbortSha256, afterRerunSha256, index.docHash], Array(4).fill(doc.pdfSha256));
  assert(typeof environment?.userAgent === 'string' && environment.userAgent.length && typeof environment.crossOriginIsolated === 'boolean');
  assert.deepEqual([index.schemaVersion, index.engineVersion], ['1.0', '4.1.0']);
  assert.deepEqual(index.pages.map(p => p.page), Array.from({ length: doc.pages }, (_, i) => i + 1));
  assert(Array.isArray(index.items) && index.items.every(item => Number.isInteger(item.page) && item.page > 0 && item.page <= doc.pages));
  validateVision(visual, doc.pages);
  checkProgress(progress, doc.pages, doc.pages);
  assert(progress.every((event, i) => event.detectionCount === visual[i].length));
  assert(Number.isFinite(elapsedMs) && elapsedMs >= progress.at(-1).elapsedMs);

  const afterPage = Math.floor(doc.pages / 2);
  assert.deepEqual([abort.outcome, abort.reason, abort.sameReason, abort.abortAfterPage, abort.completedAtRequest,
    abort.completedAtSettlement], ['rejected', 'AbortError', true, afterPage, afterPage, afterPage]);
  checkProgress(abort.progress, afterPage, doc.pages);
  const times = [abort.progress.at(-1).elapsedMs, abort.scheduledMs, abort.requestedMs, abort.settledMs];
  assert(times.every((value, i) => Number.isFinite(value) && (i === 0 || value >= times[i - 1])), 'Invalid abort timings');
  assert.equal(abort.abortLatencyMs, abort.settledMs - abort.requestedMs);
  assert.equal(abort.rerunNextPageMs, progress[afterPage].elapsedMs - progress[afterPage - 1].elapsedMs);

  const folder = join(runRoot, `paper-${doc.key}`);
  const temp = mkdtempSync(join(runRoot, '.paper-'));
  try {
    const payloads = { index, vision: visual, progress: { environment, inputBytes, inputSha256, afterAbortSha256,
      afterRerunSha256, elapsedMs, pages: progress }, abort };
    const files = Object.fromEntries(Object.entries(payloads).map(([key, value]) => {
      const file = `${key}.json`;
      return [key, { file, sha256: writeJson(join(temp, file), value) }];
    }));
    const receipt = { schema, runId, ...expected, environment, elapsedMs, items: index.items.length,
      progressPages: progress.length, abortLatencyMs: abort.abortLatencyMs, abortAfterPage: afterPage, files };
    writeJson(join(temp, 'receipt.json'), receipt);
    renameSync(temp, folder);
    return receipt;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

const html = `<!doctype html><meta charset="utf-8"><title>v4.1 · public Dev browser evidence</title>
<h1>PDF.js Canvas · ONNX Runtime Web</h1><pre>Opening public Dev PDF…</pre>
<script type="module" src="/wasm-client.mjs"></script>`;
const client = readFileSync(new URL('wasm-client.mjs', import.meta.url));
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };
let origin, host;
const server = createServer(async (request, response) => {
  const send = (code, type, body) => response.writeHead(code, { 'Content-Type': type }).end(body);
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  response.setHeader('X-Content-Type-Options', 'nosniff');
  response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; " +
    "connect-src 'self'; worker-src 'self'; img-src 'self' data: blob:; font-src 'self' data: blob:; " +
    "base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
  if (request.headers.host !== host) return response.writeHead(403).end();
  const match = /^\/paper\/(\d{2})(?:\/(input\.json|input\.pdf|result))?$/u.exec(request.url);
  const doc = papers.get(match?.[1]);
  const route = match?.[2];
  try {
    if (request.method === 'POST') {
      if (request.headers.origin !== origin) return response.writeHead(403).end();
      if (!doc || route !== 'result') return response.writeHead(404).end();
      if (request.headers['content-type'] !== 'application/json') return response.writeHead(415).end();
      const limit = 32 * 1024 * 1024;
      if (Number(request.headers['content-length']) > limit) return response.writeHead(413).end();
      request.setEncoding('utf8');
      let body = '';
      let size = 0;
      for await (const part of request) {
        size += Buffer.byteLength(part);
        if (size > limit) return response.writeHead(413).end();
        body += part;
      }
      if (existsSync(join(runRoot, `paper-${doc.key}`))) return response.writeHead(409).end('Paper already recorded');
      const receipt = record(doc, JSON.parse(body));
      console.log(JSON.stringify(receipt));
      return send(201, 'application/json', JSON.stringify(receipt));
    }
    if (request.method !== 'GET') return response.writeHead(405).end();
    if (request.url === '/') {
      return send(200, 'text/html; charset=utf-8', '<!doctype html><meta charset="utf-8"><title>v4.1</title>' +
        Array.from(papers.keys(), key => `<p><a href="/paper/${key}">Run public Dev paper ${key}</a></p>`).join(''));
    }
    if (doc && route === undefined) return send(200, 'text/html; charset=utf-8', html);
    if (doc && route === 'input.json') return send(200, 'application/json', JSON.stringify(publicInfo(doc)));
    if (request.url === '/wasm-client.mjs') return send(200, 'text/javascript', client);
    const path = doc && route === 'input.pdf' ? doc.path : request.url === '/model.onnx' ? model : assets.get(request.url);
    if (!path) return response.writeHead(404).end();
    response.writeHead(200, { 'Content-Type': mime[extname(path)] ?? 'application/octet-stream' });
    await pipeline(createReadStream(path), response);
  } catch (error) {
    if (!response.headersSent && !response.destroyed) {
      send(request.method === 'POST' ? 400 : 500, 'text/plain', error.message);
    } else {
      response.destroy(error);
    }
  }
});
server.listen(port, '127.0.0.1', () => {
  host = `127.0.0.1:${server.address().port}`;
  origin = `http://${host}`;
  console.log(JSON.stringify({ origin, papers: Array.from(papers.keys(), key => `${origin}/paper/${key}`), evidence: runRoot }));
});
