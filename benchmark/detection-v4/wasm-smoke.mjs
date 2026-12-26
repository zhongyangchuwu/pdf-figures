import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { extname, join } from 'node:path';
import { getDocument, VerbosityLevel } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { InferenceSession, Tensor } from 'onnxruntime-node';
import { pdfAssets } from '../../dist/pdf-assets.js';
import { renderInput } from '../../dist/v4/raster.js';
import { decodeOutput } from '../../dist/v4/decode.js';
import { modelSha256 } from '../../dist/v4/index.js';
import { checkPdfs, digest, repo, scoreInputs } from '../detection-v3/custody.mjs';

const { docs, documents } = await scoreInputs();
const doc = documents[0], pageNumber = docs[0].completePages[0] + 1;
await checkPdfs([doc]);
const model = readFileSync(join(repo, 'build/v4/vision/model.onnx'));
assert.equal(digest(model), modelSha256);
const pdf = readFileSync(doc.path);
const task = getDocument({ data: Uint8Array.from(pdf), ...pdfAssets, verbosity: VerbosityLevel.ERRORS });
const pixels = new Float32Array(3 * 640 * 640);
const reference = { docHash: doc.sha256, page: pageNumber };
try {
  const opened = await task.promise;
  const page = await opened.getPage(pageNumber);
  await renderInput(page, opened.canvasFactory, pixels);
  const session = await InferenceSession.create(model, { executionProviders: ['cpu'], intraOpNumThreads: 2, logSeverityLevel: 3 });
  try {
    const { output0 } = await session.run({ images: new Tensor('float32', pixels, [1, 3, 640, 640]) });
    reference.cpu = decodeOutput(output0.data, page);
    output0.dispose();
    assert(reference.cpu.length > 0);
  } finally { await session.release(); }
} finally { await task.destroy(); }
const input = Buffer.from(pixels.buffer);
reference.inputSha256 = digest(input);
const root = join(repo, 'build/v4/wasm');
mkdirSync(root, { recursive: true });
const html = `<!doctype html><meta charset="utf-8"><title>v4 · local WASM probe</title>
<script type="importmap">{"imports":{"onnxruntime-web/wasm":"/ort/ort.wasm.min.mjs"}}</script>
<h1>PDF.js Canvas · ONNX Runtime Web</h1><pre>Opening public Dev PDF…</pre>
<script type="module" src="/client.mjs"></script>`;
const map = new Map([['/', ['text/html', html]], ['/reference.json', ['application/json', JSON.stringify(reference)]],
  ['/client.mjs', ['text/javascript', readFileSync(new URL('wasm-client.mjs', import.meta.url))]],
  ['/model.onnx', ['application/octet-stream', model]], ['/sample.pdf', ['application/pdf', pdf]],
  ['/tensor', ['application/octet-stream', input]]]);
const base = { dist: 'dist', pdfjs: 'node_modules/pdfjs-dist', ort: 'node_modules/onnxruntime-web/dist' };
const mime = { '.mjs': 'text/javascript', '.js': 'text/javascript', '.wasm': 'application/wasm' };
const host = '127.0.0.1:41967';
const server = createServer(async (request, response) => {
  const path = request.url;
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  if (request.headers.host !== host) return response.writeHead(403).end();
  if (request.method === 'POST' && path === '/result' && request.headers.origin === `http://${host}`) {
    let body = '';
    for await (const part of request) {
      body += part;
      if (body.length > 100000) return response.writeHead(413).end();
    }
    try {
      const result = JSON.parse(body);
      assert.deepEqual([result.docHash, result.modelSha256, result.inputSha256, result.pages, result.counts.length],
        [doc.sha256, modelSha256, reference.inputSha256, doc.page_count, doc.page_count]);
      assert.equal(result.sameTensor.cpu, reference.cpu.length);
      assert(result.records && result.items && result.threads === 1);
      const json = JSON.stringify(result, null, 2) + '\n';
      writeFileSync(join(root, 'summary.json'), json);
      console.log(JSON.stringify({ browserEvidence: digest(json), pages: result.pages, items: result.items }));
      return response.writeHead(200).end();
    } catch (error) { return response.writeHead(400).end(error.message); }
  }
  if (request.method !== 'GET') return response.writeHead(405).end();
  let value = map.get(path);
  if (!value && /^\/(?:dist\/(?:[\w-]+\/)*[\w-]+\.js|pdfjs\/(?:legacy\/build|cmaps|standard_fonts|wasm)\/[\w.-]+|ort\/ort[\w.-]+\.(?:mjs|wasm))$/u.test(path)) {
    const [, group, ...file] = path.split('/');
    if (file.includes('..')) return response.writeHead(403).end();
    try { value = [mime[extname(path)] ?? 'application/octet-stream', readFileSync(join(repo, base[group], ...file))]; }
    catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
  if (!value) return response.writeHead(404).end();
  response.writeHead(200, { 'Content-Type': value[0], 'Cache-Control': 'no-store' }).end(value[1]);
});
server.listen(41967, '127.0.0.1', () => console.log(`Local probe http://${host}/`));
