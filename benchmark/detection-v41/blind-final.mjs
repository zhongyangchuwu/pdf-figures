import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { digest, fileHash, isEntry, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { blind1Review, fingerprints as cpuFingerprint, runBlind } from '../detection-v4/blind-final.mjs';
import { devInputs, precedent } from '../detection-v4/dev-inputs.mjs';
import { reviewPeer30 } from '../detection-v4/peer30.mjs';
import { verifyDevGate } from './dev-gate.mjs';
import { verifyMemory } from './memory.mjs';
import { verifyWasm } from './wasm-proof.mjs';

export const base = join(repo, 'build/v41');
export const evaluation = join(base, 'blind1');
const freezeFile = join(evaluation, 'freeze.json');
const ablationRoot = join(base, 'ablation');
const ablationSha = '10d16ac91a148e8ead0a6bc80a416fe405c253e619c1ec33a173ee5bdb1cfe9f';
export const limits = { pair50: 135, pair75: 104, caption50: 135, caption75: 105, complex50: 26, complex75: 21,
  wrongLinks50: 0, wrongLinks75: 0, negativeRecords: 0, negativeItems: 0 };
const policy = {
  release: 'r00000001', releaseSha256: '1140608359cd892fe6474635719458bc3f4f75b8bbfc6c199b4c19e1416e6c57',
  engineVersion: '4.1.0', blind1Review, ablationSha, limits,
  admission: 'Signed Dev30 and Dev47 gates; all three full Chromium indexes identical to CPU; every page reported; cancellation and same-byte rerun; two cache-off 355-page RSS runs.',
  observation: 'One cold CPU CLI per original first-release paper only, 62 documents / 2672 pages. No retries, replacements, tuning or use of later releases.',
};

export async function fingerprints() {
  return { ...await cpuFingerprint(), releaseHarness: treeHash(join(repo, 'benchmark/detection-v41')),
    browser: treeHash(join(base, 'engine-browser')), scorer: treeHash(join(repo, 'benchmark/zotero-figure/score')) };
}

// These are receipts from the pre-change v4 control. Never run a new detector in this path.
function ablationProof() {
  const { receiptSha, dev, blind1 } = pinnedJson(join(ablationRoot, 'summary.json'), ablationSha);
  const { previousFreeze, previousReceipt, results } = pinnedJson(join(ablationRoot, 'receipt.json'), receiptSha);
  for (const row of results) {
    assert.equal(row.reproduced, row.pages);
    pin(join(ablationRoot, `${row.id}.json`), row.sha256);
  }
  const compact = ({ targets, pages, reproduced, metrics, changes }) => ({ targets, pages, reproduced, metrics, changes });
  return { previousFreeze, previousReceipt, receiptSha, summarySha: ablationSha, dev: compact(dev), blind1: compact(blind1) };
}

export async function publicPins(id, beforeId) {
  for (const key of [id, beforeId]) assert.match(key, /^[a-z0-9][a-z0-9-]{0,48}$/u);
  const { receiptSha256, manifestSha256, ledgerSha256 } = readJson(join(base, 'dev-audit/summary.json')).artifacts;
  const memoryPin = async key => ({ id: key, sha256: await fileHash(join(base, 'memory', key, 'evidence.json')) });
  return { dev: { receiptSha256, manifestSha256, ledgerSha256 }, wasmId: id, before: await memoryPin(beforeId), after: await memoryPin(id) };
}

export async function admission(pins) {
  const dev = await verifyDevGate(pins.dev);
  assert(dev.passed, 'Dev admission failed');
  const peer30 = await reviewPeer30();
  const { nativeGeometry, pluginGeometry } = precedent(await devInputs());
  const oldKeys = new Set(nativeGeometry.flatMap(p => p.perThreshold['0.5'].cases.filter(c => c.pair).map(c => c.label.key)));
  assert.equal(oldKeys.size, 9);
  const peerNine = pluginGeometry.flatMap(p => p.perThreshold['0.5'].cases).filter(c => oldKeys.has(c.label.key) && c.pair).length;
  const wasm = verifyWasm(pins.dev.receiptSha256, pins.wasmId);
  const before = await verifyMemory(pins.before.id, pins.before.sha256);
  const after = await verifyMemory(pins.after.id, pins.after.sha256);
  assert.deepEqual([before.engineVersion, after.engineVersion], ['4.0.0', '4.1.0']);
  const cold = [dev.custody.previous.receiptSha256, pins.dev.receiptSha256];
  for (const [i, run] of [before, after].entries()) {
    assert.deepEqual([run.physicalPages, run.papers.length, run.coldReceipt.sha256, run.coldCpuFreshParity], [355, 17, cold[i], true]);
  }
  assert.deepEqual(before.runtime, after.runtime);
  const old = pinnedJson(join(repo, 'build/v4/dev-audit/receipt.local.json'), cold[0]);
  const coldPapers = dev.cost.papers.map(({ paper, pdfSha256, pages, peakRssKiB }) => {
    const prior = old.papers[paper];
    assert.deepEqual([prior.pdfSha256, prior.pages], [pdfSha256, pages]);
    return { paper, pages, beforeKiB: prior.peakRssKiB, afterKiB: peakRssKiB,
      sameDetections: before.papers[paper].artifacts.evidence.sha256 === after.papers[paper].artifacts.evidence.sha256 };
  });
  assert(after.highWaterKiB < before.highWaterKiB && dev.cost.peakRssKiB < before.baseline.coldPeakRssKiB);
  return { dev, peer30, peerNine, wasm, memory: { before, after, coldPapers }, ablation: ablationProof() };
}

const proof = evidence => digest(JSON.stringify(evidence));
async function freeze(id, beforeId) {
  const pins = await publicPins(id, beforeId);
  const evidence = await admission(pins);
  const fp = await fingerprints();
  assert.equal(fp.source, evidence.dev.custody.srcSha256);
  assert.equal(fp.dist, evidence.dev.custody.distSha256);
  mkdirSync(evaluation, { mode: 0o700 });
  console.log(writeJson(freezeFile, { frozenAt: new Date().toISOString(), policy, fp, pins, proof: proof(evidence) }));
}

export async function blindGate(freezeSha) {
  const sealed = pinnedJson(freezeFile, freezeSha);
  assert.deepEqual(sealed.policy, policy);
  assert.deepEqual(await fingerprints(), sealed.fp, 'engine, package, runtime or scorer changed after freeze');
  const evidence = await admission(sealed.pins);
  assert.equal(proof(evidence), sealed.proof);
  return evidence;
}

if (isEntry(import.meta.url)) {
  const [mode, arg, beforeId] = process.argv.slice(2);
  if (mode === 'freeze') await freeze(arg, beforeId);
  else if (mode === 'run') await runBlind(arg, { evaluation, blindGate, fingerprints });
  else throw new Error('Use freeze <run-id> <v4-memory-id> or run <freeze-sha256>');
}
