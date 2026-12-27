import assert from 'node:assert/strict';
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { DetectionEngineV4 } from '../../dist/v4/node.js';
import { engineVersion, modelSha256 } from '../../dist/v4/index.js';
import { digest, isEntry, paperFile, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { auditRoot, devInputs, model } from './dev-inputs.mjs';

const base = join(repo, 'build/v4');
const root = join(base, 'performance');
const sample = join(base, 'index-sample');
const legacy = join(repo, 'build/v3/score/formal-v3-fidelity');
const historical = () => pinnedJson(join(legacy, 'receipt.local.json'), '82aa44c743b3e00e4192ae1533b6a2600c18b33743e27542b40e11355a4a8b54');
const pythonCache = () => pinnedJson(join(repo, 'build/v31/dev-audit/receipt.local.json'), '04e5fcbb8137100e9bdbe01d63318a21f54945edf00363cad8e098177b308b48');

function size(path) {
  const stat = statSync(path);
  if (stat.isFile()) return stat.size;
  let bytes = 0;
  for (const e of readdirSync(path, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.isSymbolicLink()) continue;
    bytes += size(join(path, e.name));
  }
  return bytes;
}

// Uncompressed, on this installation, including all supported prebuilt targets and optional dependencies actually present.
function inventory() {
  const lock = readJson(join(repo, 'package-lock.json')).packages;
  const modules = join(repo, 'node_modules');
  const installed = {};
  for (const [path, info] of Object.entries(lock)) {
    if (path && !info.dev && existsSync(join(repo, path))) installed[path] = size(join(repo, path));
  }
  function closure(name) {
    const seen = new Set();
    function walk(id) {
      if (seen.has(id)) return;
      const key = `node_modules/${id}`;
      const info = lock[key];
      assert(info && installed[key], `dependency not installed: ${id}`);
      seen.add(id);
      for (const dep of Object.keys(info.dependencies ?? {})) walk(dep);
      for (const dep of Object.keys(info.optionalDependencies ?? {})) if (installed[`node_modules/${dep}`]) walk(dep);
    }
    walk(name);
    return [...seen].reduce((n, id) => n + installed[`node_modules/${id}`], 0);
  }
  const bytes = names => names.reduce((n, path) => n + size(join(modules, path)), 0);
  const cpuBin = `onnxruntime-node/bin/napi-v6/${process.platform}/${process.arch}`;
  const nodeInstalled = closure('onnxruntime-node');
  const webAssets = ['ort.wasm.min.mjs', 'ort-wasm-simd-threaded.mjs', 'ort-wasm-simd-threaded.wasm'];
  const dep = pinnedJson(`${legacy}.seal.local.json`, historical().sealSha256).runtime.dependencies;
  return { basis: 'Regular-file bytes. Installed includes non-current prebuilds and install-only modules; platform-only removes foreign ORT binaries, not docs. Node runtime, system libraries, PDF files, caches and weights are not in package totals.',
    platform: `${process.platform}-${process.arch}`, node: process.version, packages: installed,
    allProduction: Object.values(installed).reduce((a, b) => a + b, 0),
    pdfjsCanvas: closure('pdfjs-dist'), nodeInstalled, webInstalled: closure('onnxruntime-web'),
    nodePlatform: nodeInstalled - bytes(['onnxruntime-node/bin']) + bytes([cpuBin]),
    wasmAssets: bytes(webAssets.map(name => `onnxruntime-web/dist/${name}`)), webAssets,
    model: statSync(model).size,
    pythonDistributions: Object.values(dep.packages).reduce((n, p) => n + p.recordedBytes, 0),
    popplerExecutables: Object.values(dep.poppler).reduce((n, p) => n + p.executableBytes, 0) };
}

function metrics(values) {
  const sorted = values.toSorted((a, b) => a - b);
  assert.equal(sorted.length, 17);
  assert(sorted.every(x => Number.isFinite(x) && x >= 0));
  const q = p => sorted[Math.ceil(p * sorted.length) - 1];
  return { p50: q(.5), p95: q(.95), min: sorted[0], max: sorted.at(-1) };
}

function coldRun(hash) {
  const cold = pinnedJson(join(auditRoot, 'receipt.local.json'), hash);
  assert.equal(cold.pipeline, 'v4');
  assert.deepEqual(cold.executable, { srcSha256: treeHash(join(repo, 'src')), distSha256: treeHash(join(repo, 'dist')), modelSha256 });
  assert.equal(cold.papers.length, 17);
  return cold;
}

function samplePath(i) { return join(sample, paperFile(i, 'json')); }
function indexBytes(cold, row) {
  assert.equal(row.index.file, paperFile(row.paper, 'index.json'));
  return pin(join(base, `dev-run-${cold.runId}`, row.index.file), row.index.sha256);
}

function exportSamples(hash) {
  const cold = coldRun(hash);
  mkdirSync(sample, { recursive: true, mode: 0o700 });
  for (const p of cold.papers) writeFileSync(samplePath(p.paper), indexBytes(cold, p), { mode: 0o600 });
  console.log(`Public indexes: ${cold.papers.length}`);
}

function summarize(hash, cold, rows) {
  const old = historical().papers, cached = pythonCache().papers;
  assert.deepEqual(old.map(p => p.sha256), cold.papers.map(p => p.pdfSha256));
  assert.deepEqual(cached.map(p => p.pdfSha256), old.map(p => p.sha256));
  return {
    protocol: '17 public Dev PDFs in manifest order, nearest-rank percentiles. Cold: fresh uncached CLI, every page, startup and evidence writes included. Warm: one initialized CPU engine, fresh full scans including hash and JSON write. Reopen: new engine, same process, includes PDF read, SHA-256 and cache verification. v3.1 timing is a visual cache hit with text/geometry recomputed, not a warm model.',
    rssProtocol: 'v4: OS process high-water KiB; v3: recorded process-group samples every 500 ms. Not identical sampling.',
    receiptSha256: hash, papers: rows, dependencies: inventory(),
    physicalPages: rows.reduce((n, p) => n + p.inferredPages, 0),
    v3: { coldSeconds: metrics(old.map(p => p.cli_wall_s)), peakRssKiB: Math.max(...old.map(p => p.peakRssKiB)),
      v31VisualCacheSeconds: metrics(cached.map(p => p.cacheHitWallSeconds)) },
    v4: { coldSeconds: metrics(cold.papers.map(p => p.elapsedSeconds)), warmSeconds: metrics(rows.map(p => p.warmSeconds)),
      coldPeakRssKiB: Math.max(...cold.papers.map(p => p.peakRssKiB)), warmPeakRssKiB: Math.max(...rows.map(p => p.highWaterKiB)),
      reopenMs: metrics(rows.map(p => p.reopenMs)), cacheBytes: metrics(rows.map(p => p.cacheBytes)),
      totalBytes: rows.reduce((n, p) => n + p.cacheBytes, 0),
      items: rows.reduce((n, p) => n + p.items, 0), mentions: rows.reduce((n, p) => n + p.mentions, 0) },
  };
}

const cacheName = (dir, hash) => join(dir, 'cache', engineVersion, modelSha256, `${hash}.json`);

async function measure(hash) {
  const cold = coldRun(hash);
  const { documents } = await devInputs();
  const dir = join(root, cold.runId);
  mkdirSync(root, { recursive: true });
  mkdirSync(dir, { mode: 0o700 });
  const options = { modelPath: model, cacheDir: join(dir, 'cache') };
  const engine = new DetectionEngineV4(options);
  const rows = [];
  try {
    // A synthetic four-orientation document primes the graph; no Dev observations are discarded.
    await engine.analyze(join(base, 'parity/rotated-crop.pdf'));
    for (const [i, doc] of documents.entries()) {
      const p = cold.papers[i];
      assert.equal(p.pdfSha256, doc.sha256);
      let inferredPages = 0;
      const start = performance.now();
      const index = await engine.index(doc.path, { onVisualPage: () => inferredPages++ });
      const warmSeconds = (performance.now() - start) / 1000;
      assert.equal(inferredPages, doc.page_count);
      const highWaterKiB = process.resourceUsage().maxRSS;
      const reopen = new DetectionEngineV4(options);
      let reopenedPages = 0;
      const opened = performance.now();
      const hit = await reopen.index(doc.path, { onVisualPage: () => reopenedPages++ });
      const reopenMs = performance.now() - opened;
      await reopen.close();
      assert.equal(reopenedPages, 0);
      assert.deepEqual(hit, index);
      const bytes = readFileSync(cacheName(dir, doc.sha256));
      const entry = JSON.parse(bytes);
      assert.equal(entry.sha256, digest(JSON.stringify(index)));
      const row = { paper: i, docHash: doc.sha256, inferredPages, warmSeconds, highWaterKiB, reopenedPages, reopenMs,
        cacheBytes: bytes.length, cacheSha256: digest(bytes), coldIndexSha256: p.index.sha256, indexSha256: entry.sha256,
        items: index.items.length, mentions: index.items.reduce((n, x) => n + x.mentions.length, 0) };
      rows.push(row);
      writeJson(join(dir, paperFile(i, 'json')), row);
      console.log(JSON.stringify({ paper: i, inferredPages, warmSeconds, reopenMs, stable: entry.sha256 === p.index.sha256 }));
    }
  } finally { await engine.close(); }
  const summary = summarize(hash, cold, rows);
  writeJson(join(dir, 'summary.json'), summary);
  console.log(JSON.stringify({ v3: summary.v3, v4: summary.v4, pages: summary.physicalPages }));
}

export function verifyPerformance(hash) {
  const cold = coldRun(hash);
  const dir = join(root, cold.runId);
  const rows = cold.papers.map((p, i) => {
    const row = readJson(join(dir, paperFile(i, 'json')));
    assert.deepEqual([row.paper, row.docHash, row.inferredPages, row.reopenedPages, row.coldIndexSha256],
      [i, p.pdfSha256, p.pages, 0, p.index.sha256]);
    pin(samplePath(i), p.index.sha256);
    const cache = pin(cacheName(dir, row.docHash), row.cacheSha256);
    assert.equal(cache.length, row.cacheBytes);
    const entry = JSON.parse(cache);
    assert.equal(digest(JSON.stringify(entry.index)), entry.sha256);
    assert.equal(entry.sha256, row.indexSha256);
    assert.equal(entry.index.docHash, row.docHash);
    return row;
  });
  const result = summarize(hash, cold, rows);
  assert.deepEqual(result, readJson(join(dir, 'summary.json')));
  assert.equal(result.physicalPages, 355);
  return result;
}

if (isEntry(import.meta.url)) {
  const [mode, hash] = process.argv.slice(2);
  if (mode === 'export') exportSamples(hash);
  else if (mode === 'measure') await measure(hash);
  else if (mode === 'verify') console.log(JSON.stringify(verifyPerformance(hash).v4));
  else throw new Error('Use: performance.mjs export|measure|verify <Dev receipt SHA-256>');
}
