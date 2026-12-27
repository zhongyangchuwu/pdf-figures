import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest, lab, local, pinned, repo, sealSha } from '../score/freeze.mjs';
import { layoutWitnesses, scope, timingSummary } from '../score/native.mjs';
import { authorizedRun } from '../score/plugin.mjs';
import { scorePaper, summarize } from '../score/score.mjs';

export const root = fileURLToPath(new URL('build/zotero-figure/recovery/', repo));
const frozen = {
  score: '036652bd7818c2a4f59971ea690a55030971b857cdbc5f11b394bf96c5336a35',
  pluginAuthorization: 'ce1f5cb1120e795e87cb3225a0ffdb19b91b2551e5cbe3abd86c840d3ed65eb3',
  pluginSummary: '406e1d202e56fdea0773379d28a9d4253196a47fa38a0a4e1f2ee558791c22be',
  paper: '1c73da2ad6386f7e598340128f23b88b98f9df516e854143c73d09ce5cd66f8e',
  paperSignoff: '23fa42f739c0e3982adb120e95c35a90b2b258464cab010226517dd100b12452',
};
const read = (path, hash) => JSON.parse(pinned(path, hash));
const score = (name, sha) => read(new URL(name, local), sha);
export const modes = ['cold', 'warm'];
export const identity = ({ id, sha256, page_count }) => [id, sha256, page_count];
export const pageKey = (sha256, page) => JSON.stringify([sha256, page]);
export const write = (folder, name, value) => {
  const bytes = `${JSON.stringify(value, null, 2)}\n`;
  writeFileSync(join(folder, name), bytes, { mode: 0o600, flag: 'wx' });
  return digest(bytes);
};
export const timed = (rows, fields) => {
  const result = timingSummary(rows, fields);
  for (const field of fields) {
    const usable = rows.filter(p => p.status === 'ok' && Number.isFinite(p[field]) && p[field] > 0);
    result[field].minSeconds = usable.length ? Math.min(...usable.map(p => p[field])) : null;
    if (field !== 'conversion_wall_s') {
      result[field].slowestPaperPagesPerSecond = usable.length ? Math.min(...usable.map(p => p.page_count / p[field])) : null;
    }
  }
  return result;
};

export function inputs() {
  const lock = score('score-seal.json', frozen.score);
  const { docs, subset, refs } = scope(lock.subsetSha256, lock.labelsSha256);
  const layout = layoutWitnesses(docs);
  assert.deepEqual({ count: layout.count, cohortSha256: layout.cohortSha256, ledgerSha256: layout.ledgerSha256 }, lock.layouts);
  assert.deepEqual([refs.counts.papers, refs.counts.physicalPages, refs.counts.annotatedPages, refs.counts.targets,
    refs.counts.complex, refs.counts.sideways], [17, 355, 33, 47, 22, 3]);
  return { lock, docs, subset, layouts: layout.selected };
}

export function geometryModule() {
  // Frozen by the Adoption engine seal; no source tree or current extractor is read here.
  const seal = read(new URL('Adoption/Bench/sealed.json', lab), sealSha);
  const assets = seal.prepared.engines.find(e => e.id === 'native').asset_digests;
  const geometry = new URL('Adoption/Native/geometry.mjs', lab);
  const entry = Object.entries(assets).find(([name]) => name.endsWith('/Native/geometry.mjs'));
  pinned(geometry, entry?.[1]);
  return geometry;
}

export function baseline() {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const { docs, lock, layouts } = inputs();
  const run = authorizedRun('authorization-v109-first.json', frozen.pluginAuthorization);
  const native = score('native.binding.local.json', run.native.nativeBindingSha256);
  assert.deepEqual([native.subsetSha256, native.labelsSha256, native.source.difference], [lock.subsetSha256, lock.labelsSha256, []]);
  const plugin = score('plugin.summary.json', frozen.pluginSummary);
  assert.equal(plugin.authSha256, frozen.pluginAuthorization);
  const phases = Object.fromEntries(Object.entries(plugin.phases).map(([name, phase]) => {
    const geometry = score(`plugin.${name}.geometry.local.json`, phase.geometrySha256);
    const normalized = score(`plugin.${name}.normalized.local.json`, geometry.normSha256);
    assert.equal(normalized.authSha256, frozen.pluginAuthorization);
    const bySha = new Map(normalized.documents.map(d => [d.sha256, d]));
    const results = docs.map(d => scorePaper(d, bySha.get(d.sha256), layouts));
    assert.deepEqual(results, geometry.papers);
    assert.deepEqual(summarize(results), phase.metrics);
    const rows = run.imports.map((d, i) => {
      const p = phase.papers[i];
      assert.deepEqual([p.paper, p.page_count, p.attachment_wall_s], [i, d.page_count, bySha.get(d.sha256).attachment_wall_s]);
      return p;
    });
    return [name, { geometry: results, timing: timed(rows, ['attachment_wall_s']), batch: phase.phaseReceipt }];
  }));
  const paper = new URL(`build/zotero-figure/review/${frozen.paper}/`, repo);
  const signoff = read(new URL('signoff.json', paper), frozen.paperSignoff);
  const evidence = read(new URL('evidence.json', paper), signoff.evidenceSha256);
  assert.deepEqual([evidence.formalDescriptorSha256, evidence.formalReceiptSha256], [frozen.paper, run.recordsSha256]);
  for (const [file, hash] of Object.entries({ 'targets.tsv': signoff.targetsSha256, 'pages.tsv': signoff.pagesSha256,
    'languages.tsv': signoff.languagesSha256, 'anonymous-counts.json': signoff.anonymousCountsSha256 })) pinned(new URL(file, paper), hash);
  const packets = read(new URL('packets.json', paper), evidence.packetsSha256);
  const expected = new Map(docs.flatMap(d => d.completePages.map(p => [pageKey(d.sha256, p),
    new Set(d.checks.filter(c => c.pageIndex === p).map(c => c.key))])));
  for (const [alias, p] of Object.entries(packets)) {
    const key = pageKey(p.sha256, p.pageIndex);
    assert.equal(p.alias, alias);
    assert.deepEqual(new Set(p.targets.map(t => t.targetKey)), expected.get(key));
    expected.delete(key);
  }
  assert.equal(expected.size, 0);
  const nativeModes = Object.fromEntries(modes.map(mode => {
    const records = native.modes[mode];
    const geometry = run.native.modes[mode];
    assert.deepEqual(records.map(identity), docs.map(identity));
    const raw = records.map(r => {
      const receipt = pathToFileURL(r.recordPath);
      const record = read(receipt, r.recordSha256);
      assert.deepEqual([identity(record), record.outputs, record.status, record.mode], [identity(r), r.outputs, 'ok', mode]);
      const figures = read(new URL('native/figures.json', receipt), r.outputs['native/figures.json']);
      return figures;
    });
    return [mode, { raw, geometry, timing: timed(records, ['native_wall_s', 'conversion_wall_s']),
      perPaperTiming: records.map(({ page_count, status, native_wall_s, conversion_wall_s, startup_wall_s }) =>
        ({ page_count, status, native_wall_s, conversion_wall_s, startup_wall_s })) }];
  }));
  assert.deepEqual(nativeModes.cold.raw, nativeModes.warm.raw);
  assert.deepEqual(nativeModes.cold.geometry, nativeModes.warm.geometry);
  const baselineSha256 = write(root, 'baseline.local.json', { schema: 1, frozen, native: nativeModes, plugin: phases,
    paperEvidenceSha256: signoff.evidenceSha256, packetsSha256: evidence.packetsSha256 });
  console.log(JSON.stringify({ baselineSha256, papers: docs.length, pages: Object.keys(packets).length }));
}

export function loadBaseline(hash) {
  const baseline = read(join(root, 'baseline.local.json'), hash);
  assert.deepEqual([baseline.schema, baseline.frozen], [1, frozen]);
  return baseline;
}

export function loadPackets(baseline) {
  return read(new URL(`build/zotero-figure/review/${frozen.paper}/packets.json`, repo), baseline.packetsSha256);
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  assert.deepEqual(process.argv.slice(2), ['freeze']);
  baseline();
}
