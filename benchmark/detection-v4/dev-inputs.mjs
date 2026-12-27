import assert from 'node:assert/strict';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pins } from '../detection-audit/dev30-evidence.mjs';
import { judgments, reviewedEvidenceSha256 } from '../detection-audit/dev30-judgments.mjs';
import { json, out as priorAudit, scope, selection } from '../detection-audit/dev30-sample.mjs';
import { truth } from '../detection-audit/dev30-truth.mjs';
import { checkPdfs, contained, digest, fileHash, identity, pageKey, paperFile,
  pin, pinnedJson, repo, runPaths, scoreInputs } from '../detection-v3/custody.mjs';
import { validateV3 } from '../detection-v3/score.mjs';

const dev47Sha = '155d693a297215bca4515cb6cfce641267cc640a98c29d57ae8e747f50a1affd';
const sampleSha = '86aa650a12d979cd3d70368f4ecf3d00242fd88b1f89d33b427d0c15dd7e3d42';
const v31Root = join(repo, 'build/v31/dev-audit');
const v31Pins = {
  receiptSha256: '04e5fcbb8137100e9bdbe01d63318a21f54945edf00363cad8e098177b308b48',
  manifestSha256: 'e28099480edefde54e355519a00fc97c646c2df78e52091d0385fec421d35c31',
  ledgerSha256: 'c78e4e92cba04fe93b949b634f461765df9f7f3f480d92c9887c995bae2112e3',
};
const baseline = join(repo, 'build/zotero-figure');
export const auditRoot = join(repo, 'build/v4/dev-audit');
export const model = join(repo, 'build/v4/vision/model.onnx');

// Restarting an audit may replace its local files, never an alias to another run.
export function assertWritableArtifact(path) {
  const file = lstatSync(path, { throwIfNoEntry: false });
  assert(!file || (file.isFile() && file.nlink === 1), `refusing redirected audit output: ${path}`);
}

// Both benchmark branches admit only these two frozen inputs and the same 17 PDFs.
export async function devInputs() {
  pin(new URL('../detection-v3/inputs.json', import.meta.url), dev47Sha);
  const inputs = await scoreInputs();
  const { frozen, frozenSha256, docs, documents } = inputs;
  assert.equal(frozenSha256, dev47Sha);
  const sourceFrame = scope();
  assert.deepEqual(sourceFrame.docs.map(identity), docs.map(identity));
  const sample = pinnedJson(join(priorAudit, 'sample.json'), sampleSha);
  assert.equal(digest(json(selection(sourceFrame))), sampleSha, 'the public selection does not reproduce');
  const sourceTruth = pinnedJson(join(priorAudit, 'truth-frozen.json'), pins.truthSha256);
  assert.deepEqual(sourceTruth, { sampleSha256: sampleSha, pages: truth });
  assert.deepEqual(Object.keys(sourceTruth.pages), sample.pages.map(p => p.key));
  await checkPdfs(documents);
  const proof = { dev47Sha256: dev47Sha, subsetSha256: frozen.subsetSha256, dev47TruthSha256: frozen.labelsSha256,
    dev30SampleSha256: sampleSha, dev30TruthSha256: pins.truthSha256, pdfsVerified: docs.length,
    physicalPages: frozen.counts.physicalPages, modelSha256: frozen.modelSha256 };
  return { ...inputs, sample, truth: sourceTruth.pages, proof };
}

export async function modelHash({ frozen }) {
  assert.equal(realpathSync(model), model, 'vision model must be at the canonical v4 path');
  const hash = await fileHash(model);
  assert.equal(hash, frozen.modelSha256, 'wrong local vision model');
  return hash;
}

export function previousAudit({ docs, proof }) {
  const receipt = pinnedJson(join(v31Root, 'receipt.local.json'), v31Pins.receiptSha256);
  const manifest = pinnedJson(join(v31Root, 'manifest.json'), v31Pins.manifestSha256);
  const ledger = pinnedJson(join(v31Root, 'ledger.json'), v31Pins.ledgerSha256);
  assert.deepEqual([receipt.schema, receipt.pipeline, receipt.runId, receipt.inputs], [1, 'v3.1', 'dev-final31', proof]);
  assert.deepEqual([manifest.schema, manifest.receiptSha256, manifest.inputs], [1, v31Pins.receiptSha256, proof]);
  assert.deepEqual([ledger.schema, ledger.manifestSha256], [1, v31Pins.manifestSha256]);
  assert.equal(receipt.papers.length, docs.length);
  const folder = join(repo, 'build/v31/dev-run-dev-final31');
  const records = receipt.papers.map((p, i) => {
    const doc = docs[i];
    assert.deepEqual([p.paper, p.pdfSha256, p.pages, p.stdout.file], [i, doc.sha256, doc.page_count, paperFile(i, 'figures.json')]);
    const output = pinnedJson(join(folder, p.stdout.file), p.stdout.sha256);
    validateV3(doc, output);
    assert.equal(output.length, p.records);
    return output;
  });
  return { pins: v31Pins, records, manifest, ledger };
}

const detectionKinds = new Set(['figure', 'table', 'figure-caption', 'table-caption', 'figure-footnote', 'table-footnote',
  'isolate_formula', 'formula_caption']);
export function validateVision(pages, pageCount) {
  assert(Array.isArray(pages) && pages.length === pageCount, 'vision evidence must cover every physical page');
  assert(pages.every(page => Array.isArray(page) && page.every(d =>
    d && detectionKinds.has(d.kind) && typeof d.score === 'number' && d.score > 0 && d.score <= 1
    && Array.isArray(d.rect) && d.rect.length === 4 && d.rect.every(Number.isFinite)
    && d.rect[0] < d.rect[2] && d.rect[1] < d.rect[3])), 'invalid v4 vision evidence');
}

export function precedent({ docs, frozen, frozenSha256, sample, truth }) {
  const { folder, seal } = runPaths(pins.runId);
  const receipt = pinnedJson(join(folder, 'receipt.local.json'), pins.receiptSha256);
  const released = pinnedJson(seal, receipt.sealSha256);
  for (const state of [receipt, released]) assert.deepEqual([state.runId, state.frozenSha256, state.phase],
    [pins.runId, frozenSha256, 'fresh-cli-no-cache']);
  assert.equal(receipt.interrupted, false);
  assert.deepEqual(released.documents, docs.map(identity));
  assert.deepEqual(receipt.papers.map(identity), released.documents);
  const v3 = receipt.papers.map((p, i) => {
    assert.deepEqual([p.status, p.code, p.signal, p.vision.cache, p.vision.inferredPages], ['ok', 0, null, 'off', docs[i].page_count]);
    assert.equal(p.stdout.file, paperFile(i, 'figures.json'));
    const records = pinnedJson(join(folder, p.stdout.file), p.stdout.sha256);
    validateV3(docs[i], records);
    assert.equal(records.length, p.nativeRecords);
    return records;
  });
  const v3Evidence = pinnedJson(join(priorAudit, 'evidence.json'), reviewedEvidenceSha256);
  assert.deepEqual(v3Evidence.pages.map(({ key, paper, sha256, pageIndex, rank }) => ({ key, paper, sha256, pageIndex, rank })), sample.pages);
  assert.deepEqual([v3Evidence.runId, v3Evidence.receiptSha256, v3Evidence.truthSha256, v3Evidence.sampleSha256],
    [pins.runId, pins.receiptSha256, pins.truthSha256, sampleSha]);
  assert.deepEqual(Object.keys(truth), Object.keys(judgments));

  const { nativeBindingSha256, modes } = pinnedJson(join(baseline, 'score/native.geometry.local.json'), frozen.nativeGeometrySha256);
  const binding = pinnedJson(join(baseline, 'score/native.binding.local.json'), nativeBindingSha256);
  assert.deepEqual([binding.subsetSha256, binding.labelsSha256], [frozen.subsetSha256, frozen.labelsSha256]);
  assert.deepEqual(binding.modes.cold.map(identity), docs.map(identity));
  const nativeRun = resolve(repo, '../figure-lab/Adoption/Bench/runs/formal', binding.sealSha256, 'native/cold');
  const native = binding.modes.cold.map((p, i) => {
    assert(contained(join(nativeRun, docs[i].sha256), realpathSync(p.recordPath)), 'not the frozen Dev Native run');
    const record = pinnedJson(p.recordPath, p.recordSha256);
    assert.deepEqual(record.outputs, p.outputs);
    return pinnedJson(join(dirname(p.recordPath), 'native/figures.json'), p.outputs['native/figures.json']);
  });
  const packetRoot = join(baseline, 'review', frozen.paperPacketsRun);
  const packets = Object.values(pinnedJson(join(packetRoot, 'packets.json'), frozen.paperPacketsSha256));
  const packetPages = new Map(packets.map(p => [pageKey(p.sha256, p.pageIndex), p]));
  assert.deepEqual(new Set(packetPages.keys()), new Set(docs.flatMap(d => d.completePages.map(p => pageKey(d.sha256, p)))));
  const pluginGeometry = pinnedJson(join(baseline, 'score/plugin.first.geometry.local.json'), frozen.pluginFirstGeometrySha256);
  const plugin = pinnedJson(join(baseline, 'score/plugin.first.normalized.local.json'), pluginGeometry.normSha256);
  assert.deepEqual(plugin.documents.map(d => d.sha256), docs.map(d => d.sha256));
  const pluginRoot = realpathSync(join(plugin.run, 'outputs/first'));
  assert.equal(pluginRoot, join(baseline, 'run/dev123-zotero-figure-v109/outputs/first'));
  return { v3, v3Evidence, v3Audit: judgments, priorAudit, native, nativeGeometry: modes.cold, packetPages,
    plugin: plugin.documents, pluginGeometry: pluginGeometry.papers, pluginRoot };
}
