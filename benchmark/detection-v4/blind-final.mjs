import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { coldVisionTiming, digest, fileHash, isEntry, pin, pinnedJson, repo, sha, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { normalizeV3, validateV3 } from '../detection-v3/score.mjs';
import { verifyDevGate } from './dev-gate.mjs';
import { verifyAlignment } from './alignment.mjs';
import { model } from './dev-inputs.mjs';
import { modelSha256 } from '../../dist/v4/index.js';

export const evaluation = join(repo, 'build/v4/blind1');
const frozen = join(evaluation, 'freeze.json');
export const blind1Review = '5571468b214bfbcfb41141f2d9c74e566d4b19708e3004ed7b3758f49d38e0e5';
const releaseSha256 = '1140608359cd892fe6474635719458bc3f4f75b8bbfc6c199b4c19e1416e6c57';
export const limits = { pair50: 135, pair75: 104, complex50: 26, complex75: 21, wrongLinks: 0, negativeRecords: 0 };
const policy = {
  release: 'r00000001', releaseSha256, blind1Review, limits,
  admission: 'Dev47, Dev30, real crops, native/TS parity, CPU and WASM evidence must pass before freezing.',
  observation: 'Only the first frozen release. One uncached CPU v4 invocation per paper, covering every physical page. No restart, retry, substitutions or tuning. Keep the original reference and both historical predictions.',
};

export async function fingerprints() {
  const files = ['package.json', 'package-lock.json', 'tsconfig.json',
    'benchmark/detection-audit/blind-run.mjs', 'benchmark/detection-audit/blind-evidence.mjs',
    'benchmark/detection-v3/custody.mjs', 'benchmark/detection-v3/score.mjs', 'benchmark/zotero-figure/score/score.mjs',
    'node_modules/pdfjs-dist/legacy/build/pdf.mjs', 'node_modules/pdfjs-dist/legacy/build/pdf.worker.mjs'];
  const native = join(repo, 'node_modules/onnxruntime-node/bin/napi-v6', process.platform, process.arch);
  const hashes = await Promise.all(files.map(async name => [name, await fileHash(join(repo, name))]));
  assert.equal(await fileHash(model), modelSha256);
  return { source: treeHash(join(repo, 'src')), dist: treeHash(join(repo, 'dist')), modelSha256,
    harness: treeHash(join(repo, 'benchmark/detection-v4')), files: Object.fromEntries(hashes),
    node: process.version, native: treeHash(native), nodeSha256: await fileHash(process.execPath) };
}

async function admission(pins) {
  assert(Object.values(pins).every(sha), 'missing public Dev evidence hashes');
  const dev = await verifyDevGate(pins);
  assert.equal(dev.passed, true, 'public gates failed');
  const alignment = verifyAlignment(pins.receiptSha256);
  return { dev, proof: digest(JSON.stringify({ dev, alignment })) };
}

async function freeze(pins) {
  const { proof } = await admission(pins);
  const fp = await fingerprints();
  mkdirSync(evaluation, { mode: 0o700 });
  console.log(writeJson(frozen, { policy, fp, pins, proof, frozenAt: new Date().toISOString() }));
}

export async function blindGate(freezeSha) {
  const state = pinnedJson(frozen, freezeSha);
  assert.deepEqual(state.policy, policy);
  const { dev, proof } = await admission(state.pins);
  assert.equal(proof, state.proof);
  assert.deepEqual(await fingerprints(), state.fp, 'frozen code, scorer, model or runtime changed');
  return dev;
}

const filesAt = directory => (doc, extension) => join(directory, `${doc.id}.${extension}`);
function validateIndex(doc, index) {
  assert.deepEqual([index.schemaVersion, index.docHash], ['1.0', doc.sha256]);
  assert.deepEqual(index.pages.map(p => p.page), Array.from({ length: doc.page_count }, (_, i) => i + 1));
  assert(index.items.every(item => Number.isInteger(item.page) && item.page > 0 && item.page <= doc.page_count));
}

async function observe(doc, output) {
  assert.match(doc.id, /^b\d{3}$/u);
  const env = { ...process.env, PDF_FIGURES_V4_VISION_TIMING: '1', PDF_FIGURES_V4_INDEX: output(doc, 'index.json') };
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'PDF_FIGURES_V4_EVIDENCE']) delete env[key];
  const out = openSync(output(doc, 'json'), 'wx', 0o600);
  const err = openSync(output(doc, 'stderr'), 'wx', 0o600);
  const start = performance.now();
  let status;
  try {
    status = await new Promise((resolve, reject) => {
      const child = spawn(process.execPath, [join(repo, 'dist/cli.js'), '--pipeline', 'v4', '--model', model, '--', doc.path],
        { cwd: repo, env, timeout: Math.max(180000, 15000 * doc.page_count), killSignal: 'SIGKILL', stdio: ['ignore', out, err] });
      child.once('error', reject);
      child.once('close', (code, signal) => resolve({ code, signal }));
    });
  } finally { closeSync(out); closeSync(err); }
  const seconds = (performance.now() - start) / 1000;
  const stdout = readFileSync(output(doc, 'json')), stderr = readFileSync(output(doc, 'stderr'));
  const row = { id: doc.id, sha256: doc.sha256, pages: doc.page_count, seconds, ...status,
    stdout: digest(stdout), stderr: digest(stderr), timing: null, index: null, error: null };
  try {
    assert.equal(status.code, 0, `v4 process failed (${status.signal ?? status.code})`);
    validateV3(doc, JSON.parse(stdout));
    const index = readFileSync(output(doc, 'index.json'));
    validateIndex(doc, JSON.parse(index));
    row.index = digest(index);
    row.timing = coldVisionTiming(stderr, doc.page_count);
    assert.equal(row.timing.backend, 'cpu');
  } catch (error) { row.error = error.message; }
  writeJson(output(doc, 'receipt.json'), row);
  console.log(JSON.stringify({ paper: doc.id, ok: !row.error, seconds }));
  return row;
}

export async function runBlind(freezeSha, release = { evaluation, blindGate, fingerprints }) {
  await release.blindGate(freezeSha);
  const observation = join(release.evaluation, 'cold-cli');
  const output = filesAt(observation);
  // Neither import the custody adapter nor touch any PDF before admission and exclusive acquisition.
  mkdirSync(observation, { mode: 0o700 });
  const { blindDocuments } = await import('../detection-audit/blind-run.mjs');
  const docs = await blindDocuments();
  assert.deepEqual([docs.length, docs.reduce((n, d) => n + d.page_count, 0)], [62, 2672]);
  for (const doc of docs) assert.equal(await fileHash(doc.path), doc.sha256);
  const results = new Array(docs.length);
  let next = 0;
  async function worker() {
    while (next < docs.length) {
      const i = next++;
      results[i] = await observe(docs[i], output);
    }
  }
  await Promise.all(Array.from({ length: 4 }, worker));
  assert.deepEqual(await release.fingerprints(), pinnedJson(join(release.evaluation, 'freeze.json'), freezeSha).fp,
    'code changed during observation');
  console.log(writeJson(join(observation, 'receipt.json'), { freezeSha, results }));
  if (results.some(r => r.error)) process.exitCode = 1;
}

export function loadBlindCandidate(docs, receiptSha, freezeSha, root = evaluation) {
  const directory = join(root, 'cold-cli');
  const output = filesAt(directory);
  const { results, freezeSha: receiptFreeze } = pinnedJson(join(directory, 'receipt.json'), receiptSha);
  assert.equal(receiptFreeze, freezeSha);
  assert.deepEqual(results.map(r => [r.id, r.sha256, r.pages]), docs.map(d => [d.id, d.sha256, d.page_count]));
  return docs.map((doc, i) => {
    const row = results[i];
    assert.equal(row.error, null, `incomplete observation ${doc.id}`);
    const records = pinnedJson(output(doc, 'json'), row.stdout);
    const index = pinnedJson(output(doc, 'index.json'), row.index);
    validateIndex(doc, index);
    const stderr = pin(output(doc, 'stderr'), row.stderr);
    assert.deepEqual(coldVisionTiming(stderr, doc.page_count), row.timing);
    return { records, index, normalized: normalizeV3(doc, 'ok', records) };
  });
}

if (isEntry(import.meta.url)) {
  const [mode, receiptSha256, manifestSha256, ledgerSha256] = process.argv.slice(2);
  if (mode === 'freeze') await freeze({ receiptSha256, manifestSha256, ledgerSha256 });
  else if (mode === 'run') await runBlind(receiptSha256);
  else throw new Error('Usage: blind-final.mjs freeze <Dev run SHA> <Dev manifest SHA> <Dev review SHA> | run <freeze SHA>');
}
