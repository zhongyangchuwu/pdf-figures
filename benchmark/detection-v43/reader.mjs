import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, isEntry, pin, pinnedJson, readJson, writeJson } from '../detection-v3/custody.mjs';
import { devInputs, model } from '../detection-v4/dev-inputs.mjs';
import { driveChromium } from '../detection-v42/wasm-proof.mjs';
import { startWasmServer } from '../detection-v42/wasm-server.mjs';
import { browserPackage, release, root } from './release.mjs';
import { oldRoot, previous } from './regression.mjs';

const stage = join(root, 'reader');
const engine = join(stage, 'assets/package/content/engine');
const folder = join(root, 'wasm/reader');
const pinned = {
  'worker.mjs': '3444410007c5acc7dc8a5d2d6d41f88d7079adf63ce6906f1863b6028cff08af',
  'inference-session.mjs': '226f4ec53897ffa1740a8dd51067f1bdb0c7e351b86719da4ea7c1ff6a22adf8',
};
async function context() {
  const { metadata } = browserPackage();
  assert.deepEqual(readJson(join(stage, 'src/core/paper-engine-release.json')),
    { engineVersion: release.engineVersion, sha256: metadata.zipSha256 });
  pin(join(stage, 'vendor/pdf-figures/engine-browser.zip'), metadata.zipSha256);
  pin(join(engine, 'manifest.json'), metadata.manifestSha256);
  const members = new Map();
  for (const [name, info] of Object.entries(metadata.manifest.files)) {
    const path = join(engine, name);
    pin(path, info.sha256);
    members.set(name, path);
  }
  const { documents } = await devInputs();
  const papers = [6, 4].map(n => ({ info: { key: `paper-0${n}`, sha256: documents[n].sha256, pages: documents[n].page_count },
    path: documents[n].path }));
  const doc = readJson(join(oldRoot, 'modern/source/manifest.json')).find(d => d.id === previous.reader.doc);
  assert(doc);
  papers.push({ info: { key: doc.id, sha256: doc.sha256, pages: doc.pages }, path: join(oldRoot, 'modern/source', doc.path) });
  for (const paper of papers) pin(paper.path, paper.info.sha256);
  return { members, papers, readerWorker: pin(join(engine, 'worker.mjs'), pinned['worker.mjs']),
    readerSession: pin(join(engine, 'inference-session.mjs'), pinned['inference-session.mjs']) };
}

export async function verifyReader() {
  const { papers } = await context();
  return papers.map(({ info: { key, pages, sha256 } }) => {
    const { result, transfers } = readJson(join(folder, `${key}.json`));
    const { index, stats, opened, released, progress } = result;
    assert.match(result.userAgent, /Chrome\/\d+/u);
    assert.deepEqual([result.docHash, result.modelHash, opened.engineVersion, opened.pageCount, index.docHash, index.engineVersion],
      [sha256, previous.wasm.modelSha256, release.engineVersion, pages, sha256, release.engineVersion]);
    assert.deepEqual([released, stats.prefetchedPages, stats.inputBuffers, stats.canvasAllocations], [true, pages - 1, 2, 1]);
    assert(stats.overlapMs > 0 && stats.sessionId);
    for (const key of ['worker', 'session', 'model', 'wasm', 'pdf']) assert.equal(transfers[key], 1);
    assert.deepEqual(progress, Array.from({ length: pages }, (_, i) => ({ page: i + 1, totalPages: pages,
      ids: index.items.filter(item => item.page === i + 1).map(item => item.id) })));
    const cli = readJson(join(root, key.startsWith('m') ? 'modern/v43' : 'dev-run-candidate', `${key}.index.json`));
    const indexSha256 = digest(JSON.stringify(index));
    const exact = indexSha256 === digest(JSON.stringify(cli));
    if (key.startsWith('paper')) assert(exact, `${key} reader/CPU parity`);
    else {
      assert(transfers.jpeg > 0);
      const panels = data => data.items.filter(i => i.subpanels.length).map(i => [i.id, i.subpanels.length]);
      assert.deepEqual(panels(index), panels(cli));
      // A longstanding raster-dependent Fig. 6 boundary differs between
      // these two hosts. Require each host's entire old index independently.
      const oldWorker = pinnedJson(join(oldRoot, 'wasm/reader/worker.json'), previous.reader.sha256);
      const oldCli = pinnedJson(join(oldRoot, 'modern/v42/receipt.json'), previous.modern.v42.receipt);
      const cpu = pinnedJson(join(oldRoot, `modern/v42/${key}.index.json`), oldCli.papers.find(p => p.id === key).index);
      assert.deepEqual(index, { ...oldWorker.result.index, engineVersion: release.engineVersion });
      assert.deepEqual(cli, { ...cpu, engineVersion: release.engineVersion });
    }
    return { key, pages, exact, indexSha256, transfers, stats, released };
  });
}
if (isEntry(import.meta.url)) {
  if (process.argv[2] === 'run') {
    const data = await context();
    mkdirSync(folder, { recursive: true });
    const server = await startWasmServer({ ...data, modelPath: model, clientScript: readFileSync(new URL('reader-client.mjs', import.meta.url)),
      record: (info, result, transfers) => writeJson(join(folder, `${info.key}.json`), { result, transfers }) });
    try { await driveChromium(server, folder, process.env.V43_CHROMIUM ?? '/usr/sbin/chromium', 360000); }
    finally { await server.close(); }
  }
  console.log(await verifyReader());
}
