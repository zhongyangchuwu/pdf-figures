import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { captionLead } from '../../dist/v3/caption-label.js';
import { geometry, paint } from '../detection-audit/blind-evidence.mjs';
import { coldVisionTiming, digest, fileHash, isEntry, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { model, validateVision } from '../detection-v4/dev-inputs.mjs';
import { replayFragments } from './fragments.mjs';
import { audit, baseline, fingerprints, root } from './regression.mjs';

const modern = join(root, 'modern');
const source = join(modern, 'source');
const lanes = { v41: baseline, v42: repo };
// Source-only labels (no engine output available when the rectangles were drawn).
const pins = {
  manifest: 'e7bde7d135d0dc7d53226217218850f7f3fce3773133a280ab12ff8482f7934c',
  cases: '7f0ef6476e44b314f4ed2bbf4d7f3566c910c7de7749ab6b21722c56d2022342',
  licenses: '087fd120fb5a30ea76da90040413e4feefd7f7233b85532dd00a48eb1f829fe6',
};
const policy = { coverage: 0.90, precision: 0.75, negativeOverlap: 0.50, partIoU: 0.50, topTolerancePt: 5 };
const pathOf = doc => join(source, doc.path);
const area = r => (r[2] - r[0]) * (r[3] - r[1]);
const shared = (a, b) => Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
  Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
const iou = (a, b) => shared(a, b) / (area(a) + area(b) - shared(a, b));
const negative = t => t.kind === 'portrait' || t.kind === 'formula';

export function inputs() {
  const docs = pinnedJson(join(source, 'manifest.json'), pins.manifest);
  const cases = pinnedJson(join(source, 'cases.json'), pins.cases);
  const licenses = pinnedJson(join(source, 'license-evidence.json'), pins.licenses);
  assert.equal(new Set(docs.map(d => d.sha256)).size, docs.length);
  assert.deepEqual(docs.map(d => d.id), licenses.map(l => l.id));
  assert.deepEqual(new Set(cases.map(t => t.doc)), new Set(docs.map(d => d.id)));
  for (const doc of docs) {
    assert.equal(doc.license, 'CC BY 4.0');
    pin(pathOf(doc), doc.sha256);
  }
  return { docs, cases, licenses };
}

async function scope(lane, current = fingerprints) {
  const base = lanes[lane] ?? repo;
  const fp = await current();
  return { lane, pins, policy, model: fp.modelSha256, node: fp.nodeSha256, native: fp.native,
    source: treeHash(join(base, 'src')), dist: treeHash(join(base, 'dist')) };
}

export async function record(lane, folder = modern, current = fingerprints) {
  const { docs } = inputs();
  const dir = join(folder, lane);
  const fp = await scope(lane, current);
  mkdirSync(dir, { mode: 0o700 });
  const freeze = writeJson(join(dir, 'freeze.json'), { fp, at: new Date().toISOString() });
  const papers = [];
  for (const doc of docs) {
    const prefix = join(dir, doc.id);
    const env = { ...process.env, PDF_FIGURES_V4_VISION_TIMING: '1', PDF_FIGURES_V4_INDEX: `${prefix}.index.json`,
      PDF_FIGURES_V4_EVIDENCE: `${prefix}.vision.json` };
    for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE']) delete env[key];
    const run = spawnSync(process.execPath, [join(lanes[lane] ?? repo, 'dist/cli.js'), '--pipeline', 'v4', '--model', model, '--', pathOf(doc)],
      { env, cwd: repo, timeout: 240000, maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] });
    if (run.error) throw run.error;
    writeFileSync(`${prefix}.stderr`, run.stderr, { flag: 'wx' });
    writeFileSync(`${prefix}.json`, run.stdout, { flag: 'wx' });
    assert.equal(run.status, 0, `CLI failure: ${prefix}.stderr`);
    const timing = coldVisionTiming(run.stderr, doc.pages);
    const row = { id: doc.id, stderr: digest(run.stderr), stdout: digest(run.stdout),
      index: await fileHash(`${prefix}.index.json`), vision: await fileHash(`${prefix}.vision.json`) };
    papers.push(row);
    console.log(lane, doc.id, timing.inferredPages, timing.peakRssKiB);
  }
  assert.deepEqual(fp, await scope(lane, current));
  console.log(lane, writeJson(join(dir, 'receipt.json'), { freeze, papers }));
}

export async function load(lane, docs, folder = modern, current = fingerprints, version = lane === 'v41' ? '4.1.0' : '4.2.0') {
  const dir = join(folder, lane);
  const { freeze, papers } = readJson(join(dir, 'receipt.json'));
  assert.deepEqual(pinnedJson(join(dir, 'freeze.json'), freeze).fp, await scope(lane, current));
  assert.deepEqual(papers.map(p => p.id), docs.map(d => d.id));
  const indexes = new Map();
  const candidates = new Map(), cold = [];
  let peakRssKiB = 0;
  for (const [i, doc] of docs.entries()) {
    const file = join(dir, doc.id);
    const sums = papers[i];
    pin(`${file}.json`, sums.stdout);
    const timing = coldVisionTiming(pin(`${file}.stderr`, sums.stderr), doc.pages);
    assert.equal(timing.backend, 'cpu');
    peakRssKiB = Math.max(peakRssKiB, timing.peakRssKiB);
    cold.push({ doc: doc.id, peakRssKiB: timing.peakRssKiB });
    const vision = pinnedJson(`${file}.vision.json`, sums.vision);
    validateVision(vision, doc.pages);
    candidates.set(doc.id, vision);
    const index = pinnedJson(`${file}.index.json`, sums.index);
    assert.deepEqual([index.schemaVersion, index.docHash, index.pages.length, index.engineVersion],
      ['1.0', doc.sha256, doc.pages, version]);
    indexes.set(doc.id, index);
  }
  return { indexes, peakRssKiB, freeze, receipt: await fileHash(join(dir, 'receipt.json')), candidates, cold };
}

// Convert the actual final reader output back to unrotated PDF coordinates.
export function predictions(index, page, { crop }) {
  const { width, height } = index.pages.find(p => p.page === page);
  const dx = (crop[2] - crop[0]) / width, dy = (crop[3] - crop[1]) / height;
  const pdf = ([l, t, r, b]) => [crop[0] + l * dx, crop[3] - b * dy, crop[0] + r * dx, crop[3] - t * dy];
  return index.items.filter(i => i.page === page).map(i => ({ id: i.id, kind: i.kind, label: i.label,
    paired: !!i.captionBox, box: pdf(i.subjectBox), panels: i.subpanels.map(p => pdf(p.box)), flags: i.flags }));
}

export function assess(t, items, used) {
  if (negative(t)) {
    const hits = items.filter(p => shared(t.rect, p.box) >= policy.negativeOverlap * Math.min(area(t.rect), area(p.box)));
    return { pass: hits.length === 0, hits: hits.map(p => p.id), item: hits[0] ?? null };
  }
  const lead = captionLead(t.label);
  assert(lead && lead.kind === (t.kind === 'top' ? 'figure' : t.kind));
  const [item] = items.filter(p => p.paired && p.kind === lead.kind && captionLead(p.label)?.label === lead.label &&
    !used.has(p.id) && shared(t.rect, p.box) > 0).sort((a, b) => iou(t.rect, b.box) - iou(t.rect, a.box));
  if (!item) return { pass: false, item: null, covered: 0, structured: 0, unit: 0 };
  used.add(item.id);
  const coverage = rect => shared(rect, item.box) / area(rect);
  const body = coverage(t.rect), precision = shared(t.rect, item.box) / area(item.box);
  const parts = (t.parts ?? []).map(coverage);
  const unit = t.unit ? coverage(t.unit) : null;
  const top = item.box[3] - t.rect[3];
  const covered = parts.filter(value => value >= policy.coverage).length;
  const pass = body >= policy.coverage && precision >= policy.precision && covered === parts.length &&
    (unit === null || unit >= policy.coverage) && (t.kind !== 'top' || Math.abs(top) <= policy.topTolerancePt);
  const available = new Set(item.panels);
  let structured = 0;
  for (const rect of t.parts ?? []) {
    const [best] = [...available].sort((a, b) => iou(b, rect) - iou(a, rect));
    if (best && iou(best, rect) >= policy.partIoU) { available.delete(best); structured++; }
  }
  return { pass, item, body, precision, parts, unit, top, covered, structured };
}

export function stats(rows, lane) {
  const by = predicate => rows.filter(r => predicate(r.target));
  const count = (slice, predicate = result => result.pass) => ({ hits: slice.filter(r => predicate(r[lane])).length, total: slice.length });
  const panels = by(t => t.parts?.length >= 2);
  const total = panels.reduce((n, r) => n + r.target.parts.length, 0);
  const parts = key => ({ hits: panels.reduce((n, r) => n + r[lane][key], 0), total });
  return { parents: count(panels), parts: parts('covered'), structured: parts('structured'),
    portraits: count(by(t => t.kind === 'portrait'), p => !p.pass), formulas: count(by(t => t.kind === 'formula'), p => !p.pass),
    units: count(by(t => t.unit), p => p.unit >= policy.coverage), tables: count(by(t => t.kind === 'table')),
    top: count(by(t => t.kind === 'top')) };
}

async function fragmented(docs, rows, candidates, pages, crops, render) {
  const replay = [];
  for (const doc of docs) {
    const targets = rows.filter(r => r.target.doc === doc.id && r.target.parts).map(r => r.target);
    const pdf = pathOf(doc);
    for await (const page of replayFragments(doc, pdf, targets, candidates.get(doc.id))) {
      const { geom } = pages.get(`${doc.id}-p${page.number}`);
      const arm = index => ({ items: predictions(index, page.number, geom), used: new Set() });
      const arms = { v41: arm(page.v41), v42: arm(page.v42) };
      for (const target of page.group) {
        const row = rows.find(r => r.target === target);
        const split = { crops: {} };
        for (const [lane, { items, used }] of Object.entries(arms)) {
          const result = assess(target, items, used);
          split[lane] = result;
          if (!result.item) continue;
          const file = `${row.id}-fragments-${lane}.png`;
          if (render) assert(paint(pdf, target.page - 1, join(crops, file), geom, result.item.box, 144));
          split.crops[lane] = file;
        }
        row.fragments = split;
        replay.push({ target, ...split });
      }
    }
  }
  const summarize = lane => {
    const { parents, parts, structured } = stats(replay, lane);
    return { parents, parts, structured };
  };
  return { v41: summarize('v41'), v42: summarize('v42') };
}

export async function compareModern(render = false) {
  const { docs, cases, licenses } = inputs();
  const a = await load('v41', docs), b = await load('v42', docs);
  // Both versions use the identical model and originals. Image preparation
  // can change detector pixels; account for differences rather than reusing predictions.
  const visualChanges = docs.flatMap(d => a.candidates.get(d.id).flatMap((items, i) =>
    JSON.stringify(items) === JSON.stringify(b.candidates.get(d.id)[i]) ? [] : [{ doc: d.id, page: i + 1 }]));
  const crops = join(audit, 'crops');
  if (render) mkdirSync(crops, { recursive: true });
  const pages = new Map();
  const rows = cases.map((target, i) => {
    const { doc, page, rect } = target;
    const pdf = pathOf(docs.find(d => d.id === doc));
    const key = `${doc}-p${page}`;
    if (!pages.has(key)) {
      const geom = geometry(pdf, page - 1);
      const arm = run => ({ items: predictions(run.indexes.get(doc), page, geom), used: new Set() });
      pages.set(key, { geom, v41: arm(a), v42: arm(b) });
    }
    const { geom, v41, v42 } = pages.get(key);
    const row = { id: `case-${i + 1}`, target, v41: assess(target, v41.items, v41.used), v42: assess(target, v42.items, v42.used), crops: {} };
    for (const [name, box] of [['source', rect], ['v41', row.v41.item?.box], ['v42', row.v42.item?.box]]) {
      if (!box) continue;
      const file = `${row.id}-${name}.png`;
      if (render) assert(paint(pdf, page - 1, join(crops, file), geom, box, 144));
      row.crops[name] = file;
    }
    return row;
  });
  const arm = ({ freeze, receipt, peakRssKiB, cold, candidates }, lane) => {
    const portraitCandidates = cases.filter(t => t.kind === 'portrait' && candidates.get(t.doc)[t.page - 1].some(p =>
      p.kind === 'figure' && p.score >= 0.90 && shared(t.rect, p.rect) >= policy.negativeOverlap * Math.min(area(t.rect), area(p.rect)))).length;
    return { freeze, receipt, peakRssKiB, cold, portraitCandidates, ...stats(rows, lane) };
  };
  const fragments = await fragmented(docs, rows, a.candidates, pages, crops, render);
  return { pins, policy, docs, licenses, pages: docs.reduce((n, d) => n + d.pages, 0), rows, visualChanges, fragments,
    v41: arm(a, 'v41'), v42: arm(b, 'v42'), crops: treeHash(crops) };
}

if (isEntry(import.meta.url)) {
  const action = process.argv[2];
  if (Object.hasOwn(lanes, action)) await record(action);
  else if (action === 'render') {
    const result = await compareModern(true);
    console.log(result.v41, result.v42, writeJson(join(modern, 'comparison.json'), result));
  } else throw new Error('Use v41 | v42 | render');
}
