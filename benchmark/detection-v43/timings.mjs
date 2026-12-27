import assert from 'node:assert/strict';
import { join } from 'node:path';
import { digest, fileHash, isEntry, pinnedJson, readJson, repo } from '../detection-v3/custody.mjs';
import { summarize } from './profile.mjs';
import { ceiling, root } from './release.mjs';

const samples = ['paper-06', 'paper-04'];
const referencePins = ['b20c21f81f242a28df03cc0fdf81224b23f5d9e7f2355cd68edd17693cda9360', '15a422dac9a3cbccc14e2162fc5b380cc8b64cb4bccc0062e9534ca9b22895f8'];

async function measure(id, key, lane, isolated, threads, length) {
  const path = join(root, 'perf', id, key, 'run.json');
  const run = readJson(path);
  const { config, pages, rss, wallMs, peakBytes } = run;
  const base = join(repo, 'build', lane);
  const index = readJson(join(base, 'dev-run-candidate', `${key}.index.json`));
  const manifest = join(base, 'engine-browser/manifest.json');
  assert.deepEqual([config.lane, config.isolated, config.threads, config.paper, config.mode],
    [lane, isolated, threads, Number(key.slice(-2)), id]);
  assert.equal(run.crossOriginIsolated, isolated);
  assert.equal(config.pdfSha256, index.docHash);
  assert.equal(run.inputSha256, index.docHash);
  assert.equal(config.modelSha256, '6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac');
  assert.equal(config.manifestSha256, await fileHash(manifest));
  assert.equal(config.zipSha256, await fileHash(join(base, 'engine-browser.zip')));
  assert.equal(config.pages, index.pages.length);
  assert.equal(config.limit, length);
  assert.equal(pages.length, length ?? config.pages);
  assert(rss.samples > 0 && rss.peakTreeKiB >= rss.peakRendererKiB && rss.peakRendererKiB > 0);
  assert.match(run.userAgent, /Chrome\/\d+/u);
  assert.equal(run.heaps, 1);
  assert.equal(run.pthreads, Number(isolated && threads === 2));
  if (lane === 'v43') {
    assert.equal(config.warmUp, id !== 'fallback');
    assert.equal(run.started, pages.length);
    assert(peakBytes <= ceiling);
  }
  assert.equal(peakBytes, Math.max(...pages.map(p => p.heap)));
  let last = 0;
  for (const [i, page] of pages.entries()) {
    assert.equal(page.page, i + 1);
    assert(page.start >= last && page.end > page.start && page.end <= wallMs);
    last = page.end;
    assert.equal(page.ms.length, 4);
    assert(page.ms.every(v => v > 0 && Number.isFinite(v)));
    assert(Math.abs(page.end - page.start - page.ms.reduce((a, b) => a + b)) < 0.001);
    if (length === undefined) assert.equal(page.items, index.items.filter(i => i.page === page.page).length);
  }
  if (length === undefined) {
    assert.equal(digest(JSON.stringify(index)), run.indexSha256, `${key} ${id} complete index`);
    const first = pages.find(p => p.items > 0);
    assert.deepEqual([run.firstPageMs, run.firstItemPage, run.firstItemMs], [pages[0].end, first.page, first.end]);
    assert.equal(first.page, Math.min(...index.items.map(item => item.page)));
    if (samples.includes(key)) assert(first.page <= (key === 'paper-06' ? 6 : 4) && first.end < wallMs / 2);
  }
  return { id, ...summarize(run), pages, sha256: await fileHash(path), indexSha256: run.indexSha256,
    partialSha256: run.partialSha256, rss, userAgent: run.userAgent };
}

export async function timings() {
  const host = pinnedJson(join(root, 'baseline/zotero-acceptance.json'), '8168ce48ff1f12061cf73d056d77673cb77ca3b33964187a47c8a6455b96bc86');
  const docs = [];
  for (const [i, key] of samples.entries()) {
    const ref = pinnedJson(join(root, `baseline/${key}-metrics.json`), referencePins[i]);
    const track = host.runs[0].scans.find(s => s.name === key);
    const baseline = await measure('baseline', key, 'v42', false, 1);
    const before = await measure('isolated', key, 'v42', true, 1);
    const fast = await measure('fast', key, 'v43', true, 2);
    const fallback = await measure('fallback', key, 'v43', false, 2);
    assert.equal(fast.partialSha256, fallback.partialSha256);
    assert(fast.elapsedMs < before.elapsedMs && fast.firstItemMs < before.firstItemMs && fast.stageMs[2] < before.stageMs[2]);
    assert(fast.peakMiB <= before.peakMiB);
    assert.equal(fast.userAgent, before.userAgent);
    docs.push({ key, pages: fast.pages.length, baseline, before, fast, fallback,
      reference: { firstItemMs: ref.first.ms, elapsedMs: ref.elapsed, peakMiB: ref.peak, counts: ref.counts },
      trackE: { elapsedMs: track.elapsedMs, peakMiB: track.peakMiB, runMs: track.pipeline.runMs },
      saved: 1 - fast.elapsedMs / before.elapsedMs, forwardSaved: 1 - fast.stageMs[2] / before.stageMs[2] });
  }
  const probes = [];
  for (const id of ['single', 'double', 'pattern', 'packing', 'compact', 'serial'])
    probes.push(await measure(id, samples[0], id === 'serial' ? 'v43' : 'v42', true, ['single', 'serial'].includes(id) ? 1 : 2, 3));
  assert.equal(new Set(probes.map(r => r.partialSha256)).size, 1);
  assert(probes[1].peakMiB > probes[0].peakMiB && probes[4].peakMiB <= probes[0].peakMiB);
  const interrupt = readJson(join(root, 'perf/interrupt/paper-06/run.json'));
  assert.equal(interrupt.config.zipSha256, await fileHash(join(root, 'engine-browser.zip')));
  assert.equal(interrupt.inputSha256, readJson(join(root, 'dev-run-candidate/paper-06.index.json')).docHash);
  assert.deepEqual([interrupt.config.interrupt, interrupt.started, interrupt.pages, interrupt.indexSha256], [true, 1, [], null]);
  assert(Number.isFinite(interrupt.cancelMs) && interrupt.cancelMs >= 0 && interrupt.cancelMs < 100);
  // The third parity PDF has eleven empty pages before its first exhibit.
  // Exercise that full stream on two threads; it is not a speed-comparison PDF.
  const delayed = await measure('fast', 'paper-16', 'v43', true, 2);
  assert.equal(delayed.firstItemPage, 12);
  return { docs, probes, interrupt, delayed };
}
if (isEntry(import.meta.url)) {
  for (const { key, before, fast, saved } of (await timings()).docs)
    console.log(key, before.elapsedMs, fast.elapsedMs, fast.firstItemMs, fast.peakMiB, saved);
}
