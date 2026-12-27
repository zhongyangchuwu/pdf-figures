import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createReadStream, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { extname } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { wasmMember } from './package-browser.mjs';

const html = `<!doctype html><meta charset="utf-8"><title>v4.2 · public Dev browser evidence</title>
<h1>PDF.js Canvas · ONNX Runtime Web</h1><pre>Opening public Dev PDF…</pre>
<script type="module" src="/wasm-client.mjs"></script>`;
const client = readFileSync(new URL('wasm-client.mjs', import.meta.url));
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };
const bodyLimit = 32 * 1024 * 1024;

async function requestJson(request) {
  assert.equal(request.headers['content-type'], 'application/json');
  assert(!(Number(request.headers['content-length']) > bodyLimit), 'Evidence payload too large');
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    assert(bytes <= bodyLimit, 'Evidence payload too large');
    chunks.push(chunk);
  }
  return JSON.parse(Buffer.concat(chunks, bytes));
}

export async function startWasmServer({ papers, members, modelPath, record, readerWorker, readerSession, clientScript = client }) {
  const { promise: finished, resolve, reject } = Promise.withResolvers();
  let position = 0;
  const emptyTransfers = () => ({ pdf: 0, model: 0, wasm: 0, ...(readerWorker && { worker: 0, jpeg: 0 }), ...(readerSession && { session: 0 }) });
  let transfers = emptyTransfers();
  let host, origin;
  const server = createServer(async (request, response) => {
    const send = (code, type, body) => response.writeHead(code, { 'Content-Type': type }).end(body);
    response.setHeader('Cache-Control', 'no-store');
    response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Security-Policy', "default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; " +
      `connect-src 'self'${readerWorker ? ' blob:' : ''}; worker-src 'self'; img-src 'self' data: blob:; font-src 'self' data: blob:; ` +
      "base-uri 'none'; frame-ancestors 'none'; form-action 'none'");
    if (request.headers.host !== host) return response.writeHead(403).end();
    const paper = papers[position];
    const path = paper ? `/paper/${paper.info.key}` : undefined;
    const route = request.url;
    try {
      if (request.method === 'POST') {
        if (request.headers.origin !== origin) return response.writeHead(403).end();
        if (!path || (route !== `${path}/result` && route !== `${path}/failure`)) return response.writeHead(404).end();
        const payload = await requestJson(request);
        if (paper !== papers[position]) return response.writeHead(409).end();
        if (route === `${path}/failure`) {
          assert.equal(typeof payload.failure, 'string');
          throw new Error(payload.failure);
        }
        record(paper.info, payload, transfers);
        const next = papers[++position];
        transfers = emptyTransfers();
        send(201, 'application/json', JSON.stringify({ next: next ? `/paper/${next.info.key}` : null }));
        if (!next) resolve();
        return;
      }
      if (request.method !== 'GET') return response.writeHead(405).end();
      if (route === '/wasm-client.mjs') return send(200, 'text/javascript', clientScript);
      if (readerWorker && route === '/engine/worker.mjs') {
        transfers.worker++;
        return send(200, 'text/javascript', readerWorker);
      }
      if (readerSession && route === '/engine/inference-session.mjs') {
        transfers.session++;
        return send(200, 'text/javascript', readerSession);
      }
      let file, transfer;
      if (paper && route === path) return send(200, 'text/html; charset=utf-8', html);
      if (paper && route === `${path}/input.json`) return send(200, 'application/json', JSON.stringify(paper.info));
      if (paper && route === `${path}/input.pdf`) { file = paper.path; transfer = 'pdf'; }
      else if (paper && route === `${path}/model.onnx`) { file = modelPath; transfer = 'model'; }
      else if (paper && route === `${path}/ort.wasm`) { file = members.get(wasmMember); transfer = 'wasm'; }
      else if (route?.startsWith('/engine/')) {
        const name = route.slice('/engine/'.length);
        file = members.get(name);
        if (readerWorker && name === wasmMember) transfer = 'wasm';
        if (readerWorker && name === 'images/jpeg-skryba.mjs') transfer = 'jpeg';
      }
      if (!file) return response.writeHead(404).end();
      const activeTransfers = transfers;
      response.writeHead(200, { 'Content-Type': mime[extname(file)] ?? 'application/octet-stream' });
      await pipeline(createReadStream(file), response);
      if (transfer) activeTransfers[transfer]++;
    } catch (error) {
      if (request.method === 'POST') reject(new Error(`Dev paper ${paper?.info.key}: ${error.message}`, { cause: error }));
      if (!response.headersSent && !response.destroyed) {
        send(request.method === 'POST' ? 400 : 500, 'text/plain', error.message);
      } else {
        response.destroy(error);
      }
    }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  server.on('error', reject);
  host = `127.0.0.1:${server.address().port}`;
  origin = `http://${host}`;
  return { url: `${origin}/paper/${papers[0].info.key}`, finished, close() {
    const closed = new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    server.closeAllConnections();
    return closed;
  } };
}
