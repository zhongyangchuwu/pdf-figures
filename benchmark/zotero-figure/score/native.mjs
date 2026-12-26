import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { digest, frozenJudge, judgeSha, lab, local, pinned, repo, sealSha, workspace, writeLocal } from './freeze.mjs';
import { scorePaper, summarize } from './score.mjs';

const bench = new URL('Adoption/Bench/', lab);
const archive = new URL(`runs/formal/${sealSha}/`, bench);
const seal = JSON.parse(pinned(new URL('sealed.json', bench), sealSha));
const terminalSha = '7f6a412922083972ad37d26735aaa6220ed98c12139b49e640ff1c6ea904b58a';
const modes = ['cold', 'warm'];

export function scope(subsetSha256, labelsSha256) {
  const subset = JSON.parse(pinned(new URL('subset.local.json', local), subsetSha256));
  const refs = JSON.parse(pinned(new URL('reference.local.json', local), labelsSha256));
  assert.deepEqual([subset.schema, refs.schema, refs.subsetSha256, subset.adoptionSealSha256, refs.adoptionJudgeSha256],
    [1, 1, subsetSha256, sealSha, judgeSha]);
  const bySha = new Map(refs.documents.map(d => [d.sha256, d]));
  assert.equal(bySha.size, 17);
  assert.equal(subset.documents.length, bySha.size);
  const docs = subset.documents.map(d => {
    const ref = bySha.get(d.sha256);
    assert.deepEqual([ref.id, ref.page_count], [d.id, d.page_count]);
    return ref;
  });
  return { subset, refs, docs };
}

export function layoutWitnesses(docs) {
  // Adoption's main-set audit pages do not overlap these 33 pages. Use the
  // prior paper-first complete-page ledger, not any predictions from this run.
  const review = new URL('Adoption/Review/', lab);
  const cohortSha256 = 'b6f96e51918da1a5101d1725dcc2ef1c7a5f4c87e84788d62998542213ea7078';
  const ledgerSha256 = '82f59048b9de9d8e78531f19f5e1ed05896b77cb97fbc8e5028702d61599f9d9';
  const cohort = JSON.parse(pinned(new URL('cohort.json', review), cohortSha256));
  const ledger = pinned(new URL('paper-first.jsonl', review), ledgerSha256).toString().trimEnd().split('\n').map(JSON.parse);
  const byPage = new Map(ledger.map(row => [row.pageKey, row]));
  const docsBySha = new Map(docs.map(d => [d.sha256, d]));
  const complete = cohort.pages.filter(p => p.complete);
  const count = { multiPanelWitness: 0, multiColumnWitness: 0 };
  const selected = new Map();
  assert.equal(complete.length, 33);
  for (const p of complete) {
    const d = docsBySha.get(p.sha256);
    assert(d?.completePages.includes(p.pageIndex));
    const refs = d.checks.filter(t => t.pageIndex === p.pageIndex);
    const objects = byPage.get(p.key).objects;
    assert.deepEqual(new Set(p.items.filter(i => i.groups.includes('complete')).map(i => i.key)), new Set(refs.map(t => t.key)));
    for (const { printed, notes } of objects) {
      const tags = [];
      if (/子图|分图|四板|两幅|跨栏 a–i/u.test(notes)) tags.push('multiPanelWitness');
      if (/跨栏|两栏/u.test(notes)) tags.push('multiColumnWitness');
      if (!tags.length) continue;
      const match = /^([FT])(\d+)$/u.exec(printed);
      assert(match);
      const labelled = refs.find(t => t.id === `${match[1] === 'F' ? 'figure' : 'table'}-${match[2]}`);
      assert(labelled && !selected.has(labelled.key));
      selected.set(labelled.key, tags);
      for (const tag of tags) ++count[tag];
    }
  }
  assert.deepEqual(count, { multiPanelWitness: 7, multiColumnWitness: 3 });
  return { selected, count, cohortSha256, ledgerSha256 };
}

function engineAsset(engine, name) {
  const results = Object.entries(engine.asset_digests).filter(([path]) => path.endsWith(`/figure-lab/Adoption/Native/${name}`));
  assert.equal(results.length, 1, name);
  return results[0][1];
}

function sourceAudit(engine) {
  const folder = new URL('Adoption/Native/', lab);
  const buildSha256 = engineAsset(engine, 'build-SHA256SUMS');
  const runtimeSha256 = engineAsset(engine, 'runtime-SHA256SUMS');
  const rows = pinned(new URL('build-SHA256SUMS', folder), buildSha256).toString().trimEnd().split('\n').map(line => {
    const [sha256, path] = line.split('  ');
    return { sha256, path };
  });
  const src = rows.filter(r => r.path.startsWith('pdf-figures/'));
  const sourceFiles = readdirSync(new URL('src/', repo), { withFileTypes: true, recursive: true }).filter(e => !e.isDirectory())
    .map(e => resolve(e.parentPath, e.name)).map(p => p.slice(p.lastIndexOf('/pdf-figures/src/') + 1));
  const archived = new Set(src.filter(r => r.path.startsWith('pdf-figures/src/')).map(r => r.path));
  const localFiles = new Set(sourceFiles);
  const difference = [...archived.difference(localFiles), ...localFiles.difference(archived),
    ...src.filter(r => !archived.has(r.path) || localFiles.has(r.path)).filter(r => digest(readFileSync(new URL(r.path, workspace))) !== r.sha256).map(r => r.path)];
  const captions = src.filter(r => /\/captions?[-.]/u.test(r.path));
  pinned(new URL('runtime-SHA256SUMS', folder), runtimeSha256);
  return { identity: '084327a8f02e36eff40ce0cf67707754cb10ef4c+patch:588d797a785e5d94e54327bfb11ec65202d71126b9fd26ae245cf8e20f169c43',
    description: engine.version, buildSha256, runtimeSha256, sourceAndConfigFiles: src.length, difference,
    captionRules: captions, captionParsingDifference: captions.some(r => difference.includes(r.path)) };
}

export function timingSummary(papers, fields) {
  const included = papers.filter(p => p.status === 'ok');
  const summary = {};
  for (const field of fields) {
    const measured = included.filter(p => Number.isFinite(p[field]) && p[field] > 0);
    const sorted = measured.map(p => p[field]).sort((a, b) => a - b);
    const totalSeconds = sorted.reduce((a, b) => a + b, 0);
    const pages = measured.reduce((n, p) => n + p.page_count, 0);
    summary[field] = { measured: measured.length, pages, totalSeconds, p50: sorted[Math.ceil(sorted.length * .5) - 1] ?? null,
      p95: sorted[Math.ceil(sorted.length * .95) - 1] ?? null,
      ...(field === 'conversion_wall_s' ? {} : { pagesPerSecond: totalSeconds ? pages / totalSeconds : null }) };
  }
  return { papers: papers.length, ok: included.length, ...summary };
}

export async function replayNative(subsetSha256, labelsSha256) {
  const { docs } = scope(subsetSha256, labelsSha256);
  const layouts = layoutWitnesses(docs);
  const terminal = JSON.parse(pinned(new URL('final-receipt.json', archive), terminalSha));
  assert.equal(terminal.seal_sha256, sealSha);
  const summary = JSON.parse(pinned(new URL('summary.json', archive), terminal.digests['summary.json']));
  assert.equal(summary.smoke, false);
  const historical = JSON.parse(pinned(new URL('native/comparison.json', archive), terminal.digests['native/comparison.json']));
  const historicalRaw = JSON.parse(pinned(new URL('Adoption/Native/formal-comparison.json', lab),
    'fc5214d10d3f7f4a21fde6bf82dcffe090fdd720f057412fcc225a7ba589dbe4'));
  assert(historical.code === 0 && historical.result.passed && historicalRaw.passed && historicalRaw.coldWarmRawMismatch.length === 0);
  const engine = seal.prepared.engines.find(e => e.id === 'native');
  const source = sourceAudit(engine);
  const geo = new URL('Adoption/Native/geometry.mjs', lab);
  pinned(geo, engineAsset(engine, 'geometry.mjs'));
  const { liveRows, normalize } = await import(geo);
  const judge = frozenJudge();
  const receiptModule = new URL('Adoption/Judge/receipts.mjs', lab);
  pinned(receiptModule, judge.files['figure-lab/Adoption/Judge/receipts.mjs']);
  const { readPaper } = await import(receiptModule);
  const byMode = {};
  for (const mode of modes) {
    const lane = summary.engines.native[mode];
    const parity = new Map(historicalRaw.modes[mode].papers.map(p => [p.sha256, p]));
    const rows = docs.map(d => {
      const evidence = lane.evidence[d.sha256];
      assert(evidence?.status === 'ok' && evidence.path.startsWith(`native/${mode}/${d.sha256}/`) && /^\d+\/record\.json$/u.test(evidence.path.split('/').slice(3).join('/')));
      const recordPath = new URL(evidence.path, archive);
      const record = JSON.parse(pinned(recordPath, evidence.sha256));
      const paper = readPaper(new URL('./../', recordPath).pathname, d, 'native', mode);
      assert.equal(paper.status, 'ok');
      assert.equal(pathToFileURL(paper.recordPath).href, recordPath.href);
      const outputs = record.outputs;
      const raw = JSON.parse(pinned(new URL('native/figures.json', recordPath), outputs['native/figures.json']));
      const proof = parity.get(d.sha256);
      assert.deepEqual([proof.id, proof.pages, proof.status, proof.rawSha256, proof.actualObjects],
        [d.id, d.page_count, 'equal', outputs['native/figures.json'], raw.length]);
      assert.deepEqual(paper.row, normalize(d, liveRows(raw), paper.row.flags));
      const timing = Object.fromEntries(['native_wall_s', 'conversion_wall_s', 'startup_wall_s', 'cpu_sampled_s', 'rss_peak_kib', 'pss_peak_kib', 'samples', 'pss_samples']
        .map(k => [k, record[k] ?? null]));
      return { records: { id: d.id, sha256: d.sha256, page_count: d.page_count, status: record.status,
        recordPath: recordPath.pathname, recordSha256: evidence.sha256, outputs, ...timing }, geometry: scorePaper(d, paper.row, layouts.selected) };
    });
    const metrics = summarize(rows.map(o => o.geometry));
    assert.equal(metrics.observed, 33);
    assert.deepEqual(metrics.negative.emitted, { body: 0, caption: 1, pair: 0 });
    assert.equal(metrics.negative.observed, 3);
    for (const [threshold, expected] of [[.5, [27, 14, 9]], [.75, [26, 0, 0]]]) {
      const result = metrics.thresholds[threshold];
      assert.deepEqual(Object.values(result.precision).map(({hits, total}) => [hits, total]), expected.map((n, i) => [n, [32, 53, 32][i]]));
      assert.deepEqual(Object.values(result.recall).map(({hits, total}) => [hits, total]), expected.map(n => [n, 47]));
    }
    byMode[mode] = { rows, metrics, timing: timingSummary(rows.map(o => o.records), ['native_wall_s', 'conversion_wall_s']) };
  }
  for (const [i, row] of byMode.cold.rows.entries()) {
    const warm = byMode.warm.rows[i];
    assert.deepEqual(row.records.outputs, warm.records.outputs);
    assert.deepEqual(row.geometry, warm.geometry);
  }
  const binding = { schema: 1, subsetSha256, labelsSha256, sealSha256: sealSha, terminalSha256: terminalSha, source,
    clock: { cold: 'before child launch to full-native JSON file completion', warm: 'resident prewarmed request to full-native JSON file completion',
      conversion: 'after native receipt to normalized output receipt', osCacheCleared: false, nativePngs: false },
    modes: Object.fromEntries(modes.map(m => [m, byMode[m].rows.map(r => r.records)])) };
  return { binding, byMode, layouts };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.equal(process.argv.length, 4, 'usage: node native.mjs <subset SHA> <labels SHA>');
  const [subsetSha256, labelsSha256] = process.argv.slice(2);
  const { binding, byMode, layouts } = await replayNative(subsetSha256, labelsSha256);
  const nativeBindingSha256 = writeLocal('native.binding.local.json', binding);
  const nativeGeometrySha256 = writeLocal('native.geometry.local.json', { nativeBindingSha256,
    modes: Object.fromEntries(modes.map(m => [m, byMode[m].rows.map(r => r.geometry)])) });
  const nativeSummarySha256 = writeLocal('native.summary.json', { nativeGeometrySha256,
    layoutWitnesses: layouts.count, modes: Object.fromEntries(modes.map(m => [m, { metrics: byMode[m].metrics, timing: byMode[m].timing,
      papers: byMode[m].rows.map((r, i) => Object.fromEntries([['paper', i], ...Object.entries(r.records)
        .filter(([k]) => k === 'page_count' || k === 'status' || typeof r.records[k] === 'number' || r.records[k] === null)])) }])) });
  console.log(JSON.stringify({ nativeBindingSha256, nativeGeometrySha256, nativeSummarySha256, layouts: layouts.count,
    sourceDifferences: binding.source.difference.length, captionParsingDifference: binding.source.captionParsingDifference }));
}
