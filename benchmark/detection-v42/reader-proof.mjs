import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import { modelSha256 } from '../../dist/v4/index.js';
import { coldVisionTiming, digest, isEntry, pin, readJson, writeJson } from '../detection-v3/custody.mjs';
import { model } from '../detection-v4/dev-inputs.mjs';
import { buildRoot, readBrowserPackage } from './package-browser.mjs';
import { driveChromium } from './wasm-proof.mjs';
import { startWasmServer } from './wasm-server.mjs';

// Separate from the three frozen raw-index parity checks. Exercise the XPI's
// real Worker and message protocol on the highest-RSS modern baseline input.
const source = join(buildRoot, 'modern/source');
const directory = join(buildRoot, 'wasm/reader');
const evidence = join(directory, 'worker.json');
function inputs() {
  const { members, metadata } = readBrowserPackage();
  const bytes = readFileSync(join(buildRoot, 'zotero-neo-v42.xpi'));
  const xpi = new AdmZip(bytes);
  const read = name => xpi.readFile(`content/engine/${name}`);
  assert.equal(digest(read('manifest.json')), metadata.manifestSha256);
  for (const [name, entry] of Object.entries(metadata.manifest.files)) assert.equal(digest(read(name)), entry.sha256, name);
  const docs = readJson(join(source, 'manifest.json'));
  const { papers } = readJson(join(buildRoot, 'modern/v41/receipt.json'));
  let high = 0, doc;
  for (const d of docs) {
    const log = pin(join(buildRoot, `modern/v41/${d.id}.stderr`), papers.find(p => p.id === d.id).stderr);
    const { peakRssKiB } = coldVisionTiming(log, d.pages);
    if (peakRssKiB > high) { high = peakRssKiB; doc = d; }
  }
  const path = join(source, doc.path);
  pin(path, doc.sha256);
  return { doc, path, members, readerWorker: read('worker.mjs'), readerSession: read('inference-session.mjs'), xpi: digest(bytes) };
}

export function verifyReader(context = inputs()) {
  const { doc, xpi } = context;
  const row = readJson(evidence);
  assert.equal(row.xpi, xpi);
  const { index, progress, userAgent, inputSha256, indexSha256 } = row.result;
  assert.match(userAgent, /Chrome\/\d+/u);
  assert.equal(inputSha256, doc.sha256);
  assert.equal(row.result.modelSha256, modelSha256);
  assert.equal(digest(JSON.stringify(index)), indexSha256);
  assert.deepEqual([index.engineVersion, index.schemaVersion, index.docHash, index.pages.length],
    ['v4.2', '1.0', doc.sha256, doc.pages]);
  assert(index.items.length > 0);
  assert.deepEqual(progress, Array.from({ length: doc.pages }, (_, i) => ({ page: i + 1, totalPages: doc.pages,
    ids: index.items.filter(item => item.page === i + 1).map(item => item.id) })));
  for (const name of ['model', 'pdf', 'worker', 'jpeg', 'wasm']) assert(row.transfers[name] > 0, `Missing ${name} transfer`);
  if (context.readerSession) {
    assert(row.transfers.session > 0, 'Missing inference worker');
    assert.equal(row.result.stats.prefetchedPages, doc.pages - 1);
  }
  const panels = index.items.filter(i => i.subpanels.length).map(i => [i.id, i.subpanels.length]);
  const native = readJson(join(buildRoot, `modern/v42/${doc.id}.index.json`));
  assert.deepEqual(panels, native.items.filter(i => i.subpanels.length).map(i => [i.id, i.subpanels.length]));
  return { xpi, doc: doc.id, pages: doc.pages, items: index.items.length, indexSha256,
    sha256: digest(readFileSync(evidence)), transfers: row.transfers, panels };
}

if (isEntry(import.meta.url)) {
  const context = inputs();
  const { readerWorker, readerSession, path, members, xpi } = context;
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const server = await startWasmServer({ papers: [{ info: { key: 'reader' }, path }], members, modelPath: model, readerWorker, readerSession,
    record: (_, result, transfers) => writeJson(evidence, { xpi, result, transfers }) });
  try { await driveChromium(server, directory, process.env.V42_CHROMIUM ?? '/usr/sbin/chromium', 300_000); }
  finally { await server.close(); }
  console.log(verifyReader(context));
}
