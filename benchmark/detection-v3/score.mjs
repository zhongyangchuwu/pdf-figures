import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coldVisionTiming, digest, identity, isEntry, pageKey, paperFile, pin, pinnedJson, repo, runPaths,
  scoreInputs, sha, writeJson } from './custody.mjs';

const streams = ['body', 'caption', 'pair'];
const thresholds = [.5, .75];
const slices = ['complex', 'sideways', 'bilingualReference', 'multiPanelWitness', 'multiColumnWitness'];
const priorPaperCountsSha256 = 'e2bfaa0a2e3bc06b9cddbabf4ec6c1c1efa4ea89e0d42edd79d07db423165ee9';
const count = (hits, total) => ({ hits, total, rate: total > 0 ? hits / total : null });
const isRect = r => Array.isArray(r) && r.length === 4 && r.every(Number.isFinite) && r[0] < r[2] && r[1] < r[3];
const bounds = rects => rects.reduce(([l, b, r, t], [x, y, z, w]) => [Math.min(l, x), Math.min(b, y), Math.max(r, z), Math.max(t, w)]);
const rowsBy = (list, key) => {
  const map = new Map(list.map(item => [key(item), item]));
  assert.equal(map.size, list.length, 'duplicate evidence key');
  return map;
};

export function validateV3(doc, records) {
  assert(Array.isArray(records), 'expected an array of actual CLI records');
  for (const [id, { kind, label, pageIndex: page, caption, body, subpanels }] of records.entries()) {
    assert((kind === 'figure' || kind === 'table') && typeof label === 'string' && label.length,
      `invalid CLI label or figure kind at ${id}`);
    assert(Number.isInteger(page) && page >= 0 && page < doc.page_count, `invalid CLI physical page at ${id}`);
    assert(caption && isRect(caption.rect) && typeof caption.text === 'string' && Array.isArray(caption.parts)
      && caption.parts.length && caption.parts.every(p => isRect(p.rect) && typeof p.text === 'string'), `invalid CLI caption at ${id}`);
    assert(Array.isArray(subpanels) && subpanels.every(p => isRect(p.rect) && (p.label === undefined || typeof p.label === 'string')),
      `invalid CLI subpanels at ${id}`);
    if (body === null) assert(!subpanels.length, `CLI subpanels without a body at ${id}`);
    else {
      assert(body && isRect(body.rect) && Array.isArray(body.rects) && body.rects.length && body.rects.every(isRect),
        `invalid CLI body at ${id}`);
      assert.deepEqual(bounds(body.rects), body.rect, `CLI body endpoint differs from its emitted parts at ${id}`);
    }
  }
}

export function normalizeV3(doc, status, records, error = null) {
  assert(['ok', 'error', 'unobserved'].includes(status));
  validateV3(doc, records);
  assert(status === 'ok' || records.length === 0, 'failed CLI output is not a scoring input');
  const pages = Array.from({ length: doc.page_count }, (_, page) => ({ page, status: status === 'ok' ? 'empty' : status }));
  const objects = [], unpaired_captions = [];
  for (const [id, { kind, pageIndex: page, caption, body }] of records.entries()) {
    // `rect` is the actual aggregate caption endpoint; the parts and text remain available for paper audit.
    const cap = { id, text: caption.text, parts: [{ page, rect: caption.rect }] };
    if (body === null) unpaired_captions.push(cap);
    else objects.push({ id, kind, page, body_parts: body.rects.map(rect => ({ page, rect })), captions: [cap] });
    pages[page].status = 'ok';
  }
  return { id: doc.id, sha256: doc.sha256, pages, objects, unpaired_captions, flags: [], error };
}

function existing(inputs) {
  const { docs, frozen, score } = inputs;
  const baselineRoot = join(repo, 'build/zotero-figure');
  const native = pinnedJson(join(baselineRoot, 'score/native.geometry.local.json'), frozen.nativeGeometrySha256).modes.cold;
  const plugin = pinnedJson(join(baselineRoot, 'score/plugin.first.geometry.local.json'), frozen.pluginFirstGeometrySha256).papers;
  const v2 = pinnedJson(join(baselineRoot, 'recovery/candidate-v2/comparison.local.json'), frozen.nativeV2ComparisonSha256);
  for (const arm of [native, plugin]) assert.deepEqual(arm.map(p => p.sha256), docs.map(d => d.sha256));
  assert.equal(v2.runId, 'candidate-v2');
  const packets = pinnedJson(join(baselineRoot, 'review', frozen.paperPacketsRun, 'packets.json'), frozen.paperPacketsSha256);
  const pages = rowsBy(Object.values(packets), p => pageKey(p.sha256, p.pageIndex));
  assert.deepEqual(new Set(pages.keys()), new Set(docs.flatMap(d => d.completePages.map(p => pageKey(d.sha256, p)))));
  const witnesses = rowsBy([...pages.values()].flatMap(p => p.targets.map(t => ({ ...t, alias: p.alias }))), t => t.targetKey);
  const keys = new Set(docs.flatMap(d => d.checks.map(t => t.key)));
  assert.deepEqual(new Set(witnesses.keys()), keys);
  const grouped = Map.groupBy(v2.cases, c => c.threshold);
  const v2Cases = new Map(thresholds.map(t => [t, rowsBy(grouped.get(t), c => JSON.stringify([c.page, c.target]))]));
  const aliases = new Set([...witnesses.values()].map(w => JSON.stringify([w.alias, w.printed])));
  for (const t of thresholds) {
    for (const arm of [native, plugin]) assert.deepEqual(new Set(byTarget(arm, t).keys()), keys);
    assert.deepEqual(new Set(v2Cases.get(t).keys()), aliases);
  }
  const previous = { oldNative: score.summarize(native), v2: v2.geometry.candidate.cold, zoteroFigureFirst: score.summarize(plugin) };
  const expected = { oldNative: [27, 14, 9, 26, 0, 0], v2: [30, 14, 11, 29, 0, 0], zoteroFigureFirst: [44, 30, 28, 44, 20, 18] };
  for (const [name, summary] of Object.entries(previous)) {
    assert.deepEqual(thresholds.flatMap(t => streams.map(s => summary.thresholds[t].recall[s].hits)), expected[name]);
    assert.equal(summary.negative.pages, frozen.counts.negativePages);
  }
  return { native, plugin, v2Cases, pages, witnesses, previous };
}

const byTarget = (papers, t) => rowsBy(papers.flatMap(p => p.perThreshold[t].cases), c => c.label.key);

function compareTargets(papers, baseline) {
  return Object.fromEntries(thresholds.map(threshold => {
    const old = byTarget(baseline.native, threshold), plugin = byTarget(baseline.plugin, threshold);
    const candidate = byTarget(papers, threshold), v2 = baseline.v2Cases.get(threshold);
    assert.deepEqual(new Set(candidate.keys()), new Set(baseline.witnesses.keys()));
    return [threshold, [...candidate].map(([key, c]) => {
      const witness = baseline.witnesses.get(key);
      const priorV2 = v2.get(JSON.stringify([witness.alias, witness.printed]));
      assert(priorV2, 'v2 key does not match the frozen paper alias');
      return { key, alias: witness.alias, pageIndex: c.label.pageIndex, label: witness.printed, kind: c.label.kind, tags: c.tags,
        state: c.pageStatus, failure: c.failure, v3: Object.fromEntries(streams.map(s => [s, c[s]])),
        content: c.content ?? null,
        previous: Object.fromEntries(Object.entries({ oldNative: old.get(key), v2: priorV2.candidate, zoteroFigureFirst: plugin.get(key) })
          .map(([name, match]) => [name, Object.fromEntries(streams.map(s => [s, Boolean(match[s])]))])) };
    })];
  }));
}

function differences(cases, vs) {
  return Object.fromEntries(thresholds.map(t => {
    const rows = cases[t];
    const item = ({ key, alias, label, pageIndex, state, failure, v3 }) => ({ key, alias, label, pageIndex, state, failure,
      endpoints: { independentlyMatchedBody: v3.body?.output.object ?? null, independentlyMatchedCaption: v3.caption?.output.caption ?? null } });
    return [t, Object.fromEntries(streams.map(s => [s, {
      gained: rows.filter(c => c.v3[s] && !c.previous[vs][s]).map(item),
      lost: rows.filter(c => !c.v3[s] && c.previous[vs][s]).map(item),
      retained: rows.filter(c => c.v3[s] && c.previous[vs][s]).length,
      neither: rows.filter(c => !c.v3[s] && !c.previous[vs][s]).length,
    }]))];
  }));
}

export function metrics27(geometry, negativeRecords, retained, paperAudit) {
  const out = {};
  for (const t of thresholds) {
    const arm = geometry.thresholds[t];
    for (const metric of ['recall', 'precision']) for (const stream of streams) out[`${stream}.${metric}@${t}`] = arm[metric][stream];
    for (const slice of slices) out[`${slice}.pair@${t}`] = arm.slices[slice].pair;
  }
  const neg = geometry.negative;
  Object.assign(out, { 'negative.empty': count(neg.trueEmpty, neg.pages), 'negative.falseRecords': negativeRecords,
    'oldNativePairs.retained@0.5': count(retained, 9), 'bilingual.completePaperAudit': paperAudit?.bilingual ?? null,
    'substantive.passPaperAudit': paperAudit?.substantive ?? null });
  assert.equal(Object.keys(out).length, 27);
  return out;
}

function localRun(inputs, runId, receiptSha256) {
  const { folder, seal } = runPaths(runId);
  const receipt = pinnedJson(join(folder, 'receipt.local.json'), receiptSha256);
  const released = pinnedJson(seal, receipt.sealSha256);
  for (const obj of [receipt, released]) assert.deepEqual([obj.schema, obj.runId, obj.frozenSha256, obj.phase],
    [1, runId, inputs.frozenSha256, 'fresh-cli-no-cache']);
  assert.deepEqual(released.documents, inputs.docs.map(identity));
  assert.deepEqual(receipt.papers.map(identity), released.documents);
  assert.equal(released.runtime.model.sha256, inputs.frozen.modelSha256);
  for (const name of ['inputs.json', 'custody.mjs', 'run.mjs', 'score.mjs', 'recompute.mjs']) {
    pin(new URL(name, import.meta.url), released.runtime.files[name]);
  }
  const paperData = receipt.papers.map((p, i) => {
    assert.deepEqual(JSON.parse(readFileSync(join(folder, paperFile(i, 'receipt.json')))), p);
    assert(['ok', 'error', 'unobserved'].includes(p.status));
    if (p.status === 'unobserved') {
      assert(receipt.interrupted && !p.stdout && !p.stderr && p.cli_wall_s === null);
      return { raw: null, records: [] };
    }
    assert(Number.isFinite(p.cli_wall_s) && p.cli_wall_s > 0);
    assert.deepEqual([p.stdout.file, p.stderr.file], [paperFile(i, 'figures.json'), paperFile(i, 'stderr.log')]);
    const bytes = pin(join(folder, p.stdout.file), p.stdout.sha256);
    const log = pin(join(folder, p.stderr.file), p.stderr.sha256);
    if (p.status === 'error') {
      assert(p.error);
      return { raw: null, records: [] };
    }
    assert.deepEqual([p.error, p.code, p.signal], [null, 0, null]);
    assert.deepEqual(p.vision, coldVisionTiming(log, p.page_count));
    const records = JSON.parse(bytes);
    assert(Array.isArray(records) && records.length === p.nativeRecords);
    return { raw: p.stdout, records };
  });
  return { receipt, released, paperData };
}

export async function calculateScore(runId, receiptSha256) {
  const inputs = await scoreInputs();
  const { docs, layouts, score, timingSummary, frozen } = inputs;
  const { receipt, released, paperData } = localRun(inputs, runId, receiptSha256);
  const baseline = existing(inputs);
  const papers = docs.map((doc, i) => score.scorePaper(doc, normalizeV3(doc, receipt.papers[i].status, paperData[i].records, receipt.papers[i].error), layouts));
  const v3 = score.summarize(papers);
  const cases = compareTargets(papers, baseline);
  const deltas = Object.fromEntries(Object.keys(baseline.previous).map(name => [name, differences(cases, name)]));
  const oldPairs = deltas.oldNative[.5].pair;
  assert.equal(oldPairs.retained + oldPairs.lost.length, frozen.counts.oldNativePairs50);
  const groupedCases = Map.groupBy(cases[.5], c => c.alias);
  const highCases = rowsBy(cases[.75], c => c.key);
  const pages = papers.flatMap((p, i) => {
    const emitted = Map.groupBy(paperData[i].records.keys(), id => paperData[i].records[id].pageIndex);
    return p.pages.map(page => {
      const packet = baseline.pages.get(pageKey(p.sha256, page.page));
      const targets = (groupedCases.get(packet.alias) ?? []).map(c => ({ key: c.key, label: c.label, kind: c.kind, tags: c.tags,
        assignments: { [0.5]: c.v3, [0.75]: highCases.get(c.key).v3 } }));
      assert.equal(targets.length, page.targets);
      return { alias: packet.alias, sha256: p.sha256, pageIndex: page.page, status: page.status,
        emitted: emitted.get(page.page) ?? [], targets };
    });
  });
  const negativeFalseRecords = pages.filter(p => !p.targets.length).reduce((n, p) => n + p.emitted.length, 0);
  const reviewIndex = { schema: 1, runId, receiptSha256, assignmentId: 'original zero-based index in the pinned CLI JSON array',
    papers: receipt.papers.map(({ id, sha256, page_count, status }, i) => ({ id, sha256, page_count, status, raw: paperData[i].raw })),
    pages: pages.sort((a, b) => a.alias.localeCompare(b.alias)) };
  const ranEveryPage = receipt.papers.every(p => p.status === 'ok');
  const low = v3.thresholds[.5], high = v3.thresholds[.75];
  const paperAudit = pinnedJson(join(repo, 'benchmark/zotero-figure/review/paper-counts.json'), priorPaperCountsSha256);
  const model = { sha256: released.runtime.model.sha256, bytes: released.runtime.model.bytes };
  assert.deepEqual([paperAudit.targets.all.targets, paperAudit.targets.bilingual.targets], [frozen.counts.targets, frozen.counts.bilingualReference]);
  const oldAudit = Object.fromEntries(['native', 'plugin'].map(name => [name, {
    bilingual: count(paperAudit.targets.bilingual[name].caption_text.no_substantive_loss, frozen.counts.bilingualReference),
    substantive: count(paperAudit.targets.all[name].complete_same_output, frozen.counts.targets),
  }]));
  const summary = { schema: 1, runId, receiptSha256, frozenSha256: inputs.frozenSha256, model, cohort: frozen.counts,
    gates: {
      allPapersAndPages: ranEveryPage,
      pair50: low.recall.pair.hits > 28, pair75: high.recall.pair.hits > 18,
      pair50Stretch: low.recall.pair.hits >= 34, pair75Stretch: high.recall.pair.hits >= 24,
      subject50: low.recall.body.hits >= 42, caption75: high.recall.caption.hits > 20,
      complexPair50: low.slices.complex.pair.hits >= 13, complexPair75: high.slices.complex.pair.hits >= 5,
      noNegativeEmissions: v3.negative.observed === frozen.counts.negativePages && negativeFalseRecords === 0,
      oldNineRetained: oldPairs.lost.length === 0,
      multiPanelHierarchy: 'requires independent paper audit', paperAudit: 'requires independent paper audit',
    }, geometry: { ...baseline.previous, v3 },
    metrics27: {
      ...Object.fromEntries(Object.entries(baseline.previous).map(([name, geometry]) => {
        const negative = geometry.negative.emitted;
        assert.deepEqual([negative.body, negative.pair], [0, 0], 'historical negative records must be caption-only');
        const retained = cases[.5].filter(c => c.previous.oldNative.pair && c.previous[name].pair).length;
        const audit = name === 'oldNative' ? oldAudit.native : name === 'zoteroFigureFirst' ? oldAudit.plugin : null;
        return [name, metrics27(geometry, negative.caption, retained, audit)];
      })),
      v3: metrics27(v3, negativeFalseRecords, oldPairs.retained, null),
    },
    deltas: Object.fromEntries(Object.entries(deltas).map(([name, thresholds]) => [name,
      Object.fromEntries(Object.entries(thresholds).map(([threshold, streams]) => [threshold,
        Object.fromEntries(Object.entries(streams).map(([stream, { gained, lost, retained, neither }]) =>
          [stream, { gained: gained.length, lost: lost.length, retained, neither }]))]))])),
    oldPairRegressions: oldPairs.lost,
    cost: { clock: receipt.clockProtocol, timing: timingSummary(receipt.papers, ['cli_wall_s']),
      dependencies: released.runtime.dependencies,
      freshInferredPages: receipt.papers.reduce((n, p) => n + (p.vision?.inferredPages ?? 0), 0),
      resources: { ...receipt.resourceProtocol, measuredPapers: receipt.papers.filter(p => p.rssSamples > 0).length,
        peakRssKiB: receipt.papers.reduce((peak, p) => p.peakRssKiB > (peak ?? 0) ? p.peakRssKiB : peak, null) },
      papers: receipt.papers },
  };
  return { 'summary.json': summary, 'geometry.local.json': { schema: 1, runId, receiptSha256, papers, cases, deltas },
    'review-index.local.json': reviewIndex };
}

export async function writeScore(runId, receiptSha256) {
  const { folder } = runPaths(runId);
  const results = await calculateScore(runId, receiptSha256);
  const files = Object.fromEntries(Object.entries(results).map(([file, value]) => [file, writeJson(join(folder, file), value)]));
  return { runId, receiptSha256, files, gates: results['summary.json'].gates };
}

if (isEntry(import.meta.url)) {
  if (process.argv.length === 3 && process.argv[2] === '--check-inputs') {
    const inputs = await scoreInputs();
    const baseline = existing(inputs);
    console.log(JSON.stringify({ frozenSha256: inputs.frozenSha256, counts: inputs.frozen.counts,
      baselinePairHits: Object.fromEntries(Object.entries(baseline.previous).map(([name, geometry]) =>
        [name, thresholds.map(t => geometry.thresholds[t].recall.pair.hits)])) }));
  } else {
    const [runId, receiptSha256, ...extra] = process.argv.slice(2);
    assert(sha(receiptSha256) && !extra.length,
      'usage: node benchmark/detection-v3/score.mjs --check-inputs | <run-id> <receipt SHA-256>');
    console.log(JSON.stringify(await writeScore(runId, receiptSha256)));
  }
}
