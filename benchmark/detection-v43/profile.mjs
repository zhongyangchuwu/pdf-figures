import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdirSync, readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { basename, extname, join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { digest, isEntry, pin, readJson, repo, writeJson } from '../detection-v3/custody.mjs';
import { devInputs, model, modelHash } from '../detection-v4/dev-inputs.mjs';
import { driveChromium } from '../detection-v42/wasm-proof.mjs';
import { ceiling } from './release.mjs';

const root = join(repo, 'build/v43/perf');
const client = readFileSync(new URL('profile-client.mjs', import.meta.url));
const shell = '<!doctype html><meta charset="utf-8"><title>PDF stage probe</title><script type="module" src="/client.mjs"></script>';
const mime = { '.js': 'text/javascript', '.mjs': 'text/javascript', '.wasm': 'application/wasm', '.pdf': 'application/pdf' };
const timer = readFileSync(new URL('worker-timer.mjs', import.meta.url));
const modes = {
  baseline: { lane: 'v42', threads: 1, isolated: false },
  single: { lane: 'v42', threads: 1, isolated: true, limit: 3 },
  double: { lane: 'v42', threads: 2, isolated: true, limit: 3 },
  packing: { lane: 'v42', threads: 2, isolated: true, limit: 3, session: { extra: { session: { disable_prepacking: '1' } } } },
  pattern: { lane: 'v42', threads: 2, isolated: true, limit: 3, session: { enableMemPattern: true } },
  compact: { lane: 'v42', threads: 2, isolated: true, limit: 3, cap: true },
  isolated: { lane: 'v42', threads: 1, isolated: true },
  fast: { lane: 'v43', threads: 2, isolated: true, warmUp: true },
  fallback: { lane: 'v43', threads: 2, isolated: false, warmUp: false },
  serial: { lane: 'v43', threads: 1, isolated: true, warmUp: true, limit: 3 },
  interrupt: { lane: 'v43', threads: 2, isolated: true, warmUp: true, interrupt: true, limit: 0 },
};

// Inject only clocks at the real entry's stage boundaries. No mocked model, PDF,
// rendered page, inference result or generated index is used in the timed path.
function instrument(name, bytes, config) {
  if (name === 'v4/inference-worker.js') return Buffer.concat([Buffer.from("import '/timer.mjs';\n"), bytes]);
  if (config.cap && name === 'ort/ort-wasm-simd-threaded.mjs') {
    const loader = bytes.toString();
    const growth = 'c=Math.min(c,a+100663296)';
    assert.equal(loader.split(growth).length, 2);
    return Buffer.from(loader.replace(growth, `c=Math.min(c,a+100663296,${ceiling})`));
  }
  if (!/^v4\/(?:index|detector|raster|wasm)\.js$/u.test(name)) return bytes;
  let source = bytes.toString();
  function change(needle, replacement) {
    assert.equal(source.split(needle).length, 2, `Missing or ambiguous timing point: ${name} ${needle}`);
    source = source.replace(needle, replacement);
  }
  const time = (needle, key) => change(needle, `markStage('${key}'); ${needle}`);
  if (name === 'v4/index.js') time('const page = await pdf.getPage(pageIndex + 1);', 'start');
  if (name === 'v4/raster.js') {
    time('const { width, height } = page.getViewport({ scale: 1 });', 'raster');
    const scale = 'preprocessRgba(data, rasterWidth, rasterHeight, target);';
    change(scale, `markStage('resize'); ${scale} markStage('resized');`);
  }
  if (name === 'v4/detector.js') {
    const run = "const { output0 } = await session.run(feeds, ['output0']);";
    change(run, `markStage('run'); ${run} markStage('ran');`);
  }
  if (config.lane === 'v42' && name === 'v4/wasm.js' && config.threads !== 1) {
    change('ort.env.wasm.numThreads = 1;', `ort.env.wasm.numThreads = ${config.threads};`);
    if (config.session) change('logSeverityLevel: 3', `logSeverityLevel: 3, ...${JSON.stringify(config.session)}`);
  }
  return Buffer.from(source);
}

// One disposable Chromium profile per document. Include all its renderer, GPU,
// utility and browser processes; RSS sums can count shared pages more than once.
function sampler() {
  let peakTreeKiB = 0, peakRendererKiB = 0, samples = 0;
  function sample() {
    const rows = execFileSync('/usr/sbin/ps', ['-e', '-o', 'pid=,ppid=,rss=,comm=,args='], { encoding: 'utf8', maxBuffer: 16 << 20 });
    const table = new Map();
    for (const row of rows.split('\n')) {
      const m = /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+(.*)$/u.exec(row);
      if (!m || !m[4].startsWith('chrom')) continue;
      const list = table.get(+m[2]) ?? [];
      list.push({ pid: +m[1], rss: +m[3], renderer: m[5].includes('--type=renderer') });
      table.set(+m[2], list);
    }
    let total = 0;
    function visit(id) {
      for (const child of table.get(id) ?? []) {
        total += child.rss;
        if (child.renderer) peakRendererKiB = Math.max(peakRendererKiB, child.rss);
        visit(child.pid);
      }
    }
    visit(process.pid);
    if (total) samples++;
    peakTreeKiB = Math.max(peakTreeKiB, total);
  }
  const timer = setInterval(sample, 100).unref();
  return () => {
    clearInterval(timer);
    return { intervalMs: 100, samples, peakTreeKiB, peakRendererKiB };
  };
}

export function summarize(run) {
  const ms = [0, 0, 0, 0];
  for (const p of run.pages) for (let i = 0; i < 4; i++) ms[i] += p.ms[i];
  const sum = ms.reduce((a, b) => a + b);
  return { stageMs: ms, share: ms.map(v => v / sum), outsideMs: run.wallMs - sum, firstPageMs: run.firstPageMs,
    firstItemMs: run.firstItemMs, firstItemPage: run.firstItemPage, elapsedMs: run.wallMs, peakMiB: run.peakBytes / 1048576,
    peakTreeMiB: run.rss.peakTreeKiB / 1024, peakRendererMiB: run.rss.peakRendererKiB / 1024, pthreads: run.pthreads };
}

async function measure(id, mode, paper, inputs) {
  const doc = inputs.documents[paper], key = `paper-${String(paper).padStart(2, '0')}`;
  const settings = modes[mode];
  const dir = join(root, id, key);
  mkdirSync(join(root, id), { recursive: true });
  mkdirSync(dir);
  const base = join(repo, 'build', settings.lane, 'engine-browser');
  const manifest = readJson(join(base, 'manifest.json'));
  const config = { mode, ...settings, paper, pages: doc.page_count, pdfSha256: doc.sha256,
    modelSha256: await modelHash(inputs), manifestSha256: digest(readFileSync(join(base, 'manifest.json'))),
    zipSha256: digest(readFileSync(base + '.zip')) };
  const files = new Map([['/', shell], ['/client.mjs', client], ['/config', JSON.stringify(config)],
    ['/timer.mjs', timer],
    ['/input.pdf', pin(doc.path, doc.sha256)], ['/model.onnx', pin(model, config.modelSha256)]]);
  for (const [name, f] of Object.entries(manifest.files)) files.set(`/engine/${name}`, instrument(name, pin(join(base, name), f.sha256), config));
  const { promise: finished, resolve, reject } = Promise.withResolvers();
  let host, result;
  const server = createServer(async (req, res) => {
    try {
      assert.equal(req.headers.host, host);
      if (config.isolated) {
        res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
        res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
      }
      res.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
      res.setHeader('Cache-Control', 'no-store');
      if (req.method === 'POST') {
        assert.equal(req.headers.origin, `http://${host}`);
        assert.equal(req.headers['content-length'] < (1 << 20), true);
        const chunks = [];
        for await (const chunk of req) chunks.push(chunk);
        result = JSON.parse(Buffer.concat(chunks));
        if (req.url === '/error') throw new Error(result);
        assert.equal(req.url, '/result');
        res.end('ok');
        resolve();
        return;
      }
      if (!files.has(req.url)) return res.writeHead(404).end();
      res.writeHead(200, { 'Content-Type': req.url === '/' ? 'text/html' : mime[extname(req.url)] ?? 'application/octet-stream' });
      res.end(files.get(req.url));
    } catch (error) { reject(error); res.destroy(); }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  host = `127.0.0.1:${server.address().port}`;
  const rss = sampler();
  try {
    await driveChromium({ url: `http://${host}/`, finished }, dir, process.env.V43_CHROMIUM ?? '/usr/sbin/chromium', 180_000);
  } finally { server.close(); server.closeAllConnections(); }
  result.rss = rss();
  writeJson(join(dir, 'run.json'), result);
  assert.deepEqual(result.config, config);
  assert.equal(result.pages.length, config.limit ?? config.pages);
  assert.equal(result.crossOriginIsolated, config.isolated);
  if (config.interrupt) {
    assert(result.cancelMs >= 0 && result.cancelMs < 100 && !result.pages.length && result.started === 1);
    console.log(id, key, 'in-flight abort ms', result.cancelMs);
    return;
  }
  assert(result.peakBytes && result.heaps === 1 && result.rss.peakRendererKiB > 0);
  if (config.lane === 'v43') {
    assert(result.peakBytes <= ceiling);
    assert.equal(result.pthreads, Number(config.threads === 2 && config.isolated));
  }
  if (!config.limit) {
    const expected = readJson(join(repo, 'build', config.lane, 'dev-run-candidate', `${key}.index.json`));
    assert.equal(result.indexSha256, digest(JSON.stringify(expected)));
  }
  console.log(id, key, JSON.stringify(summarize(result)));
}

if (isEntry(import.meta.url)) {
  const [id, mode = id, ...papers] = process.argv.slice(2);
  assert(Object.hasOwn(modes, mode) && /^[a-z\d-]+$/u.test(id) && basename(id) === id);
  const inputs = await devInputs();
  for (const paper of papers.length ? papers.map(Number) : [6, 4]) {
    assert([6, 4].includes(paper) || mode === 'fast' && paper === 16);
    await measure(id, mode, paper, inputs);
  }
}
