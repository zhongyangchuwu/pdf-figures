import assert from 'node:assert/strict';
import { cpSync, existsSync, mkdtempSync, renameSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileHash, isEntry, pin, readJson, repo, writeJson } from '../detection-v3/custody.mjs';
import { sealFiles, verifyFiles } from '../detection-v4/audit.mjs';
import { peerDir } from '../detection-v4/peer30.mjs';
import { admission, base, blindGate, evaluation, publicPins } from './blind-final.mjs';
import { adjudicate, publicComparison } from './score.mjs';
import { renderGallery } from './gallery.mjs';
import { dashboard } from './report.mjs';

const audit = join(repo, 'build/v4.1-audit');
const preview = join(base, 'public-preview');
const freeze = join(evaluation, 'freeze.json');
const receipt = join(evaluation, 'cold-cli/receipt.json');
const copy = (source, target) => cpSync(source, target, { recursive: true, force: false, errorOnExist: true });

async function frozenResults(freezeSha, receiptSha) {
  const proof = await blindGate(freezeSha);
  const data = await adjudicate(proof.ablation, freezeSha, receiptSha);
  return { state: { ...proof, blind: data.result }, data };
}

function publish(destination, state, data) {
  assert(!existsSync(destination), `existing audit: ${destination}`);
  const stage = mkdtempSync(join(base, '.audit-'));
  copy(join(base, 'dev-audit'), join(stage, 'dev'));
  copy(peerDir, join(stage, 'peer30'));
  copy(join(base, 'ablation/summary.json'), join(stage, 'ablation.json'));
  for (const [name, run] of [['v4', state.memory.before], ['v41', state.memory.after]]) {
    copy(join(base, 'memory', run.id, 'evidence.json'), join(stage, `${name}-memory.json`));
  }
  copy(join(base, 'wasm', state.wasm.id), join(stage, 'wasm'));
  for (const p of state.wasm.papers) {
    const file = `paper-${String(p.paper).padStart(2,'0')}`;
    const cpu = pin(join(base, `dev-run-${state.dev.custody.runId}`, `${file}.index.json`), p.indexSha256);
    writeFileSync(join(stage, 'wasm', file, 'cpu.json'), cpu, { flag: 'wx' });
  }
  if (state.blind) {
    copy(freeze, join(stage, 'freeze.json'));
    copy(receipt, join(stage, 'receipt.json'));
    console.log(JSON.stringify({ pass: state.blind.pass, ...state.blind.measured, delta: state.blind.delta }));
  }
  writeJson(join(stage, 'summary.json'), state);
  const gallery = renderGallery(stage, data, Boolean(state.blind));
  writeFileSync(join(stage, 'index.html'), dashboard(state, gallery), { flag: 'wx' });
  const seal = sealFiles(stage);
  renameSync(stage, destination);
  console.log(JSON.stringify({ audit: join(destination, 'index.html'), ...seal }));
}

async function verify() {
  const files = verifyFiles(audit);
  const freezeSha = await fileHash(freeze), receiptSha = await fileHash(receipt);
  pin(join(audit, 'freeze.json'), freezeSha);
  pin(join(audit, 'receipt.json'), receiptSha);
  const { state } = await frozenResults(freezeSha, receiptSha);
  const { dev, blind, wasm, memory } = state;
  assert.deepEqual(readJson(join(audit, 'summary.json')), JSON.parse(JSON.stringify(state)), 'offline replay disagrees with report');
  pin(join(audit, 'ablation.json'), state.ablation.summarySha);
  pin(join(audit, 'v4-memory.json'), memory.before.evidenceSha256);
  pin(join(audit, 'v41-memory.json'), memory.after.evidenceSha256);
  for (const p of wasm.papers) {
    const dir = join(audit, 'wasm', `paper-${String(p.paper).padStart(2,'0')}`);
    const index = JSON.parse(pin(join(dir, 'cpu.json'), p.indexSha256));
    for (const f of Object.values(p.files)) pin(join(dir, f.file), f.sha256);
    assert.deepEqual(index, readJson(join(dir, 'index.json')));
  }
  console.log(JSON.stringify({ verified: true, ...files, dev: dev.passed, blind: blind.pass, inferred: blind.inferred,
    measured: blind.measured, failed: Object.keys(blind.goals).filter(k => !blind.goals[k]),
    warmKiB: [memory.before.highWaterKiB, memory.after.highWaterKiB], exactBrowserPapers: wasm.papers.length,
    freezeSha, receiptSha }));
}

if (isEntry(import.meta.url)) {
  const [mode, a, b] = process.argv.slice(2);
  if (mode === 'verify') await verify();
  else if (mode === 'preview') {
    const proof = await admission(await publicPins(a, b));
    publish(preview, { ...proof, blind: null }, await publicComparison(proof.dev));
  } else if (mode === 'publish') {
    const { state, data } = await frozenResults(a, b);
    publish(audit, state, data);
  } else throw new Error('Use preview <run-id> <v4-memory-id> | publish <freeze-sha> <receipt-sha> | verify');
}
