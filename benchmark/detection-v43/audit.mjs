import assert from 'node:assert/strict';
import { cpSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, fileHash, pin, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { sealFiles, verifyFiles } from '../detection-v4/audit.mjs';
import { verifyMemory } from '../detection-v42/memory.mjs';
import { verifyWasm } from '../detection-v42/wasm-proof.mjs';
import { blindNegatives, devNegatives, testProof } from './checks.mjs';
import { compareModern } from './modern.mjs';
import { verifyReader } from './reader.mjs';
import { blindScores, checkArchives, oldRoot, previous, verifyDev } from './regression.mjs';
import { audit, browserPackage, release, root } from './release.mjs';
import { peerRegions } from './peer.mjs';
import { report } from './report.mjs';
import { subjects } from './subjects.mjs';
import { timings } from './timings.mjs';

// Verification consumes receipts, never calls the observation entrypoints.
async function evidence() {
  const archives = checkArchives();
  const dev = await verifyDev();
  const negatives = devNegatives(dev);
  const memory = verifyMemory(release);
  assert(memory.peakKiB <= 700 * 1024);
  const blind = await blindScores();
  assert.deepEqual(blind, readJson(join(root, 'blind1/summary.json')));
  negatives.blind = blindNegatives(blind);
  const modern = await compareModern();
  assert.deepEqual(modern, readJson(join(root, 'modern/comparison.json')));
  const { directory, ...wasm } = await verifyWasm('local', release);
  assert.equal(wasm.zipSha256, browserPackage().metadata.zipSha256);
  assert.deepEqual(wasm.papers.map(p => p.paper), [4, 6, 16]);
  assert(wasm.papers.every(p => p.exact && p.pages === p.progressPages && !p.additionalPages && p.abortLatencyMs < 100));
  const reader = await verifyReader();
  const performance = await timings();
  const fast = [...performance.docs.map(d => d.fast), performance.delayed];
  assert.deepEqual(fast.map(r => r.indexSha256).sort(), wasm.papers.map(p => p.cpuIndexSha256).sort());
  const tests = testProof();
  const harness = { v43: treeHash(import.meta.dirname), shared: treeHash(join(repo, 'benchmark/detection-v42')) };
  return { archives, dev, negatives, memory, blind, modern, wasm, reader, tests, performance, harness, subjects: await subjects() };
}

const mode = process.argv[2];
assert(['publish', 'verify'].includes(mode), 'Use publish | verify');
const state = await evidence();
const files = {
  'dev': join(root, 'dev-audit'),
  'memory.json': join(root, 'memory.json'),
  'modern.json': join(root, 'modern/comparison.json'),
  'papers.json': join(oldRoot, 'modern/source/manifest.json'),
  'licenses.json': join(oldRoot, 'modern/source/license-evidence.json'),
  'blind1.json': join(root, 'blind1/summary.json'),
  'freeze.json': join(root, 'blind1/freeze.json'),
  'wasm.json': join(root, 'wasm/local/proof.json'),
  'tests': join(root, 'tests'),
  'formula-truth.json': join(import.meta.dirname, 'formula-truth.json'),
  'report.css': join(import.meta.dirname, 'report.css'),
  'viewer.js': join(import.meta.dirname, 'viewer.js'),
};
state.peer = peerRegions(state.subjects.gallery, files);
const dashboard = report(state, previous);
const summaries = { 'summary.json': state, 'performance.json': state.performance };
if (mode === 'publish') {
  for (const [name, from] of Object.entries(files)) cpSync(from, join(audit, name), { recursive: true, force: false, errorOnExist: true });
  for (const [name, data] of Object.entries(summaries)) writeJson(join(audit, name), data);
  writeFileSync(join(audit, 'index.html'), dashboard, { flag: 'wx' });
  sealFiles(audit);
}
const bundle = verifyFiles(audit);
pin(join(audit, 'index.html'), digest(dashboard));
for (const [name, data] of Object.entries(summaries)) assert.deepEqual(readJson(join(audit, name)), JSON.parse(JSON.stringify(data)));
for (const [name, from] of Object.entries(files)) {
  if (name === 'dev' || name === 'tests') assert.equal(treeHash(join(audit, name)), treeHash(from));
  else pin(join(audit, name), await fileHash(from));
}
const { archives, dev, memory, blind, modern, tests, wasm, subjects: { scores, notes }, performance } = state;
const pairs = (geo, complex = false) => ['0.5', '0.75'].map(t => {
  const score = geo.thresholds[t];
  return (complex ? score.slices.complex : score.recall).pair.hits;
});
console.log(JSON.stringify({ verified: true, engine: wasm.engineVersion, archives, bundle,
  dev47: pairs(dev.dev47.geometry.v43), native: dev.dev47.oldNineRealCropRetained, dev30: dev.dev30.v43.substantivePairs,
  blind1: { papers: blind.papers, pages: blind.pages, pairs: pairs(blind.geo), complex: pairs(blind.geo, true), changes: blind.changes },
  negative: [dev.negatives.dev47.indexEmissions, dev.negatives.dev30.indexEmissions, blind.negative.filter(n => n.items).length],
  modern: { parents: modern.v43.parents.hits, portraits: modern.v43.portraits.hits, replay: modern.fragments.parents.hits },
  tests: tests.v42.passed + tests.v43.passed + tests.compat.passed, warmMiB: memory.peakKiB / 1024,
  equations: scores.map(s => [s.id, s.matched, s.falsePositives, s.correctNumbers, s.correctMentions]), notes: notes.after,
  wasm: wasm.papers.map(p => [p.paper, p.exact, p.progressPages, p.abortLatencyMs]),
  timings: performance.docs.map(d => [d.key, d.before.elapsedMs, d.fast.elapsedMs, d.fast.peakMiB]),
  zipSha256: wasm.zipSha256, seal: await fileHash(join(audit, 'bundle-sha256.json')) }));
