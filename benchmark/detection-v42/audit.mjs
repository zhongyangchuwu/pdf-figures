import assert from 'node:assert/strict';
import { cpSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, fileHash, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { sealFiles, verifyFiles } from '../detection-v4/audit.mjs';
import { verifyEdges } from './edges.mjs';
import { verifyMemory } from './memory.mjs';
import { compareModern } from './modern.mjs';
import { verifyReader } from './reader-proof.mjs';
import { audit, blindScores, checkBaseline, devPins, previous, root, verifyDev } from './regression.mjs';
import { report } from './report.mjs';
import { verifyTests } from './tests.mjs';
import { verifyWasm } from './wasm-proof.mjs';

function history() {
  const { dev, blind, memory } = previous;
  const { results } = pinnedJson(join(repo, 'build/v41/blind1/cold-cli/receipt.json'), blind.receiptSha);
  return { native: dev.dev47.oldNineRealCropRetained, devNegative: dev.dev47.negativeIndexEmissions,
    blind: blind.geos.v41, blindNegative: blind.measured.negativeItems,
    devPeak: dev.cost.peakRssKiB, blindPeak: Math.max(...results.map(r => r.timing.peakRssKiB)),
    warm: memory.after.highWaterKiB, close: memory.after.closedRssKiB };
}

function existingTests() {
  const tap = readFileSync(join(root, 'tests/existing.tap'), 'utf8');
  const passed = [...tap.matchAll(/^ok \d+ - /gmu)].length;
  assert(passed && tap.includes(`# tests ${passed}\n`) && tap.includes(`# pass ${passed}\n`) && tap.includes('# fail 0\n'));
  return { passed, total: passed, sha256: digest(tap) };
}

async function evidence() {
  const archives = checkBaseline();
  const dev = await verifyDev(devPins());
  const memory = verifyMemory();
  const blind = await blindScores();
  assert.deepEqual(blind, readJson(join(root, 'blind1/summary.json')));
  const { directory, ...wasm } = await verifyWasm();
  assert.equal(wasm.papers.length, 3);
  const tests = verifyTests();
  const existing = existingTests();
  const edges = verifyEdges();
  assert(edges.rows.every(r => r.v42.pass), 'boundary controls failed');
  const modern = await compareModern();
  assert.deepEqual(modern, readJson(join(root, 'modern/comparison.json')));
  assert.equal(modern.v42.portraits.hits, 0, 'a biography portrait reached the final index');
  assert.equal(modern.v42.formulas.hits, 0);
  for (const key of ['parents', 'parts', 'tables', 'units', 'top'])
    assert(modern.v42[key].hits >= modern.v41[key].hits, `modern ${key} regressed`);
  assert(modern.v42.structured.hits > modern.v41.structured.hits, 'no improvement on structured panels');
  assert.equal(modern.fragments.v42.parents.total, modern.v42.parents.total);
  assert(modern.fragments.v42.parents.hits > modern.fragments.v41.parents.hits, 'no improvement on split candidates');
  assert.equal(modern.fragments.v42.structured.hits, modern.fragments.v42.structured.total,
    'a supplied sibling was lost between grouping and the final index');
  assert(modern.v42.peakRssKiB <= 700 * 1024, 'modern cold RSS gate');
  const reader = verifyReader();
  const harness = treeHash(join(repo, 'benchmark/detection-v42'));
  const state = { archives, harness, dev, memory, blind, wasm, tests, existing, edges, old: history(), reader,
    modern: { pages: modern.pages, documents: modern.docs.length, targets: modern.rows.length,
      v41: modern.v41, v42: modern.v42, fragments: modern.fragments, crops: modern.crops, pins: modern.pins } };
  return { state, modern };
}

const mode = process.argv[2];
assert(['publish', 'verify'].includes(mode), 'Use publish | verify');
const { state, modern } = await evidence();
const dashboard = report(state, modern);
const copies = { 'dev-audit': 'dev', 'memory.json': 'memory.json', 'blind1/summary.json': 'blind1.json',
  'modern/comparison.json': 'modern.json', 'modern/source/license-evidence.json': 'licenses.json',
  'modern/source/manifest.json': 'papers.json', 'modern/source/cases.json': 'cases.json',
  'tests/existing.tap': 'tests/existing.tap', 'tests/v41.tap': 'tests/v41.tap', 'tests/v42.tap': 'tests/v42.tap',
  'wasm/local/proof.json': 'wasm.json', 'wasm/reader/worker.json': 'reader.json' };
if (mode === 'publish') {
  for (const [from, to] of Object.entries(copies)) cpSync(join(root, from), join(audit, to),
    { recursive: true, force: false, errorOnExist: true });
  writeJson(join(audit, 'summary.json'), state);
  writeFileSync(join(audit, 'index.html'), dashboard, { flag: 'wx' });
  sealFiles(audit);
}
const bundle = verifyFiles(audit);
assert.deepEqual(readJson(join(audit, 'summary.json')), JSON.parse(JSON.stringify(state)));
pin(join(audit, 'index.html'), digest(dashboard));
for (const [from, to] of Object.entries(copies)) {
  if (to === 'dev') assert.equal(treeHash(join(root, from)), treeHash(join(audit, to)));
  else pin(join(audit, to), await fileHash(join(root, from)));
}
const { dev, blind, memory, wasm, tests, existing, archives } = state;
console.log(JSON.stringify({ verified: true, archives, bundle, dev: dev.passed,
  blind1: { papers: blind.papers, pages: blind.pages, changes: blind.changes },
  coldMiB: Math.max(dev.cost.peakRssKiB, blind.peakRssKiB, modern.v42.peakRssKiB) / 1024, warmMiB: memory.peakKiB / 1024,
  existing: existing.passed, tests: tests.after.passed, browserPapers: wasm.papers.length,
  modern: { pages: modern.pages, parents: modern.v42.parents, portraits: modern.v42.portraits },
  zipSha256: wasm.zipSha256, seal: await fileHash(join(audit, 'bundle-sha256.json')) }));
