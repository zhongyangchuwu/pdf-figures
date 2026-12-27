import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { geometry } from '../detection-audit/blind-evidence.mjs';
import { digest, isEntry, pin, pinnedJson, readJson, writeJson } from '../detection-v3/custody.mjs';
import { assess, inputs, load, predictions, record, stats } from '../detection-v42/modern.mjs';
import { replayFragments } from '../detection-v42/fragments.mjs';
import { DetectionEngineV4 } from '../../dist/v4/node.js';
import { fingerprints, previous, oldRoot } from './regression.mjs';
import { release, root } from './release.mjs';

const dir = join(root, 'modern');
export const source = join(oldRoot, 'modern/source');
const controls = join(dir, 'controls.json');
const baseline = pinnedJson(join(oldRoot, 'modern/comparison.json'), 'bdb9d8e1fe611f6da4b3e5825804c1a61424f132aa13abf3c3189533762079a3');
const controlPdf = join(oldRoot, '../v4.2-audit/controls/boundaries.pdf');

async function boundaryRun() {
  pin(controlPdf, previous.edges.sha);
  const engine = new DetectionEngineV4({ cacheDir: false });
  try { writeJson(controls, (await engine.analyze(controlPdf)).index); }
  finally { await engine.close(); }
}

function checkControls() {
  const expected = pinnedJson(join(oldRoot, '../v4.2-audit/controls/v42.json'), previous.edges.receipt.v42.index);
  const actual = readJson(controls);
  assert.deepEqual(actual, { ...expected, engineVersion: release.engineVersion });
  return { pages: actual.pages.length, index: digest(JSON.stringify(actual)) };
}

export async function compareModern() {
  const { docs, cases } = inputs();
  const { indexes, peakRssKiB, receipt, freeze, candidates } = await load('v43', docs, dir, fingerprints, release.engineVersion);
  const rows = [], split = [];
  const old = new Map(baseline.rows.map(r => [JSON.stringify(r.target), r]));
  function grade(doc, page, targets, index, replay) {
    const items = predictions(index, page, geometry(join(source, doc.path), page - 1));
    const used = new Set();
    for (const target of targets) {
      const reference = old.get(JSON.stringify(target));
      const v42 = replay ? reference.fragments.v42 : reference.v42;
      // The old formula controls measure leakage into figure/table predictions.
      // Portrait controls reject *all* kinds, including the new equation class.
      const pool = target.kind === 'formula' ? items.filter(r => r.kind !== 'equation') : items;
      const v43 = assess(target, pool, used);
      assert(!v42.pass || v43.pass, `${doc.id} p.${page} ${reference.id} pass lost`);
      (replay ? split : rows).push({ id: reference.id, target, v42, v43 });
    }
  }
  for (const doc of docs) {
    const targets = cases.filter(t => t.doc === doc.id);
    for (const [page, group] of Map.groupBy(targets, t => t.page)) grade(doc, page, group, indexes.get(doc.id), false);
    const panels = targets.filter(t => t.parts);
    for await (const { number, group, index } of replayFragments(doc, join(source, doc.path), panels, candidates.get(doc.id), release.engineVersion))
      grade(doc, number, group, index, true);
  }
  const v43 = stats(rows, 'v43');
  const { parents, parts, structured } = stats(split, 'v43');
  const fragments = { parents, parts, structured };
  for (const [key, count] of Object.entries(v43)) {
    const prior = previous.modern.v42[key];
    assert.equal(count.total, prior.total);
    if (key === 'portraits' || key === 'formulas') assert.equal(count.hits, 0);
    else assert(count.hits >= prior.hits, `Lost modern ${key}`);
  }
  for (const [key, count] of Object.entries(fragments)) {
    const prior = previous.modern.fragments.v42[key];
    assert.equal(count.total, prior.total);
    assert(count.hits >= prior.hits, `Lost fragmented ${key}`);
  }
  const pages = docs.reduce((s, d) => s + d.pages, 0);
  assert.deepEqual([docs.length, pages, cases.length, rows.length, split.length], [9, 184, 63, 63, 27]);
  assert(peakRssKiB <= 700 * 1024);
  return { documents: docs.length, pages, peakRssKiB, receipt, freeze, controls: checkControls(), v43, fragments, rows, split };
}

if (isEntry(import.meta.url)) {
  mkdirSync(dir, { recursive: true });
  if (process.argv[2] === 'run') {
    await record('v43', dir, fingerprints);
    await boundaryRun();
  }
  const comparison = await compareModern();
  console.log(comparison.v43, comparison.fragments, writeJson(join(dir, 'comparison.json'), comparison));
}
