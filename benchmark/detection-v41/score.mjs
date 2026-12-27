import assert from 'node:assert/strict';
import { join } from 'node:path';
import { calculate, key } from '../detection-audit/blind-evidence.mjs';
import { pinnedJson, repo } from '../detection-v3/custody.mjs';
import { normalizeV3 } from '../detection-v3/score.mjs';
import { blind1Review, loadBlindCandidate } from '../detection-v4/blind-final.mjs';
import { devInputs } from '../detection-v4/dev-inputs.mjs';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';
import { iou } from '../../dist/v3/body-geometry.js';
import { evaluation, limits } from './blind-final.mjs';

const thresholds = ['0.5', '0.75'];
const hits = (score, field) => thresholds.map(t => score.thresholds[t].recall[field].hits);
const count = (rows, predicate) => rows.filter(predicate).length;
const recordsOn = (rows, page) => rows.flatMap((r, id) => r.pageIndex === page ? [{ id, kind: r.kind, label: r.label,
  body: r.body?.rect ?? null, caption: r.caption.rect, text: r.caption.text, notes: (r.footnotes ?? []).map(n => n.rect) }] : []);

// For an endpoint miss, show the best overlapping same-kind crop. This is a display hint,
// not a second assignment: every hit, miss and error comes from the frozen one-to-one judge.
function targetView(score, j, ref, records) {
  const cases = thresholds.map(t => score.perThreshold[t].cases[j]);
  for (const c of cases) assert.equal(c.label.key, ref.key);
  const chosen = cases[1].caption ?? cases[0].caption;
  let crop = null, overlap = 0;
  for (const r of records) {
    if (r.kind !== ref.kind) continue;
    const value = iou(ref.captionRect, r.caption);
    if (chosen ? r.id === chosen.output.caption : value > overlap) {
      crop = r.id;
      overlap = value;
    }
  }
  return { crop, overlap, assigned: Boolean(chosen), body: cases.map(c => Boolean(c.body)),
    caption: cases.map(c => Boolean(c.caption)), pair: cases.map(c => Boolean(c.pair)),
    failures: cases.map(c => c.failure ?? null) };
}

function compare(docs, old, current, layouts) {
  const score = input => docs.map((doc, i) => scorePaper(doc, input[i].normalized, layouts));
  const before = score(old), after = score(current);
  const pages = [];
  for (const [i, doc] of docs.entries()) for (const page of doc.completePages) {
    const v4 = recordsOn(old[i].records, page), v41 = recordsOn(current[i].records, page);
    const targets = doc.checks.flatMap((ref, j) => {
      if (ref.pageIndex !== page) return [];
      const a = targetView(before[i], j, ref, v4), b = targetView(after[i], j, ref, v41);
      return [{ id: ref.id, kind: ref.kind, body: ref.rect, caption: ref.captionRect, complex: Boolean(ref.complex),
        v4: a, v41: b, recovered: !a.caption[1] && b.caption[1], lost: a.caption[1] && !b.caption[1] }];
    });
    const wrong = scores => thresholds.map(t => scores[i].perThreshold[t].wrongLinks.filter(e => e.pageIndex === page));
    const negativeItems = targets.length ? [] : current[i].index.items.filter(r => r.page === page + 1);
    pages.push({ id: key(doc.id, page), paper: i, page, targets, v4, v41, negativeItems,
      priorWrong: wrong(before), wrong: wrong(after) });
  }
  const all = pages.flatMap(p => p.targets);
  const delta = { recovered: count(all, t => t.recovered), lost: count(all, t => t.lost),
    pairGain: [0, 1].map(k => count(all, t => !t.v4.pair[k] && t.v41.pair[k])),
    pairLoss: [0, 1].map(k => count(all, t => t.v4.pair[k] && !t.v41.pair[k])),
    bothButUnpaired: [0, 1].map(k => count(all, ({ v41: r }) => r.body[k] && r.caption[k] && !r.pair[k])) };
  const geos = { v4: summarize(before), v41: summarize(after) };
  assert.equal(delta.recovered - delta.lost, hits(geos.v41, 'caption')[1] - hits(geos.v4, 'caption')[1]);
  return { geos, pages, delta };
}

// Exercise the same overlay and caption-crop path on public data before a freeze.
export async function publicComparison(dev) {
  const { docs, documents, layouts } = await devInputs();
  const load = (folder, sha) => {
    const receipt = pinnedJson(join(folder, 'dev-audit/receipt.local.json'), sha);
    return receipt.papers.map(({ stdout, index }, i) => {
      const read = ref => pinnedJson(join(folder, `dev-run-${receipt.runId}`, ref.file), ref.sha256);
      const records = read(stdout);
      return { records, index: read(index), normalized: normalizeV3(docs[i], 'ok', records) };
    });
  };
  const data = compare(docs, load(join(repo, 'build/v4'), dev.custody.previous.receiptSha256),
    load(join(repo, 'build/v41'), dev.artifacts.receiptSha256), layouts);
  for (const arm of ['v4', 'v41']) assert.deepEqual(data.geos[arm], dev.dev47.geometry[arm]);
  return { documents, pages: data.pages };
}

export async function adjudicate(ablation, freezeSha, receiptSha) {
  const { result: first, specs } = await calculate(blind1Review);
  const old = loadBlindCandidate(specs, ablation.previousReceipt, ablation.previousFreeze);
  const current = loadBlindCandidate(specs, receiptSha, freezeSha, evaluation);
  assert(current.every(p => p.index.engineVersion === '4.1.0'));
  const comparison = compare(specs, old, current);
  const geos = { plugin: first.geos.plugin, v3: first.geos.v3, ...comparison.geos };
  const { pages, delta } = comparison;
  const { v41 } = geos;
  assert.deepEqual([first.papers, first.pages, first.scope.targets, v41.thresholds['0.5'].slices.complex.pair.total,
    first.negative.length, v41.negative.observed], [62, 2672, 148, 31, 21, 21]);
  assert.deepEqual(hits(geos.v4, 'caption'), ablation.blind1.metrics.v4.map(t => t.caption));
  assert.deepEqual(hits(geos.v3, 'pair'), ablation.blind1.metrics.v3.map(t => t.pair));
  const negative = first.negative.map(n => {
    const row = pages.find(p => p.id === n.id);
    assert.equal(row.targets.length, 0);
    return { id: n.id, plugin: n.plugin, pluginState: n.pluginState, v3: n.v3, v4: row.v4.length,
      v41: row.v41.length, items: row.negativeItems.length };
  });
  const [pair50, pair75] = hits(v41, 'pair'), [caption50, caption75] = hits(v41, 'caption');
  const [complex50, complex75] = thresholds.map(t => v41.thresholds[t].slices.complex.pair.hits);
  const [wrongLinks50, wrongLinks75] = thresholds.map(t => v41.thresholds[t].wrongLinks);
  const measured = { pair50, pair75, caption50, caption75, complex50, complex75, wrongLinks50, wrongLinks75,
    negativeRecords: negative.reduce((n, r) => n + r.v41, 0), negativeItems: negative.reduce((n, r) => n + r.items, 0) };
  const goals = Object.fromEntries(Object.entries(limits).map(([k, n]) => [k, n === 0 ? measured[k] === 0 : measured[k] >= n]));
  const receipt = pinnedJson(join(evaluation, 'cold-cli/receipt.json'), receiptSha);
  const inferred = receipt.results.reduce((n, r) => n + r.timing.inferredPages, 0);
  assert.equal(inferred, first.pages);
  return { documents: specs, pages, result: { freezeSha, receiptSha, assessment: first.assessSha, inventory: first.inventory,
    peerRecords: first.peerRecords, v3Receipt: first.v3Receipt, papers: first.papers, inferred, scope: first.scope,
    geos, measured, limits, goals, pass: Object.values(goals).every(Boolean), delta, negative, pages } };
}
