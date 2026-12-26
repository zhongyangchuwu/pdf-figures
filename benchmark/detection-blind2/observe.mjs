import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { closeSync, mkdirSync, openSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { coldVisionTiming, digest, isEntry, pin, pinnedJson, readJson, repo, sha, writeJson } from '../detection-v3/custody.mjs';
import { validateV3 } from '../detection-v3/score.mjs';
import { model } from '../detection-v4/dev-inputs.mjs';
import { classes, documents, freezeSha, guard, hash, local, original, originalPins, plugin, sample, source, universe } from './custody.mjs';

export const peer = join(local, 'plugin');
const cold = join(local, 'cold-cli');
const driver = join(local, 'runner');
const inputs = join(local, 'inputs.json');
const locked = join(local, 'reference-seal.json');
const reviewFile = join(local, 'reference.json');
const inventoryFile = join(local, 'inventory.json');
const runId = 'blind2-v41-first';
const save = (path, text) => writeFileSync(path, text, { flag: 'wx', mode: 0o600 });
const once = (text, before, after) => {
  assert.equal(text.split(before).length, 2, `runner adaptation drift: ${before}`);
  return text.replace(before, () => after);
};

function project(count, inputSha) {
  const files = {};
  for (const [name, expected] of Object.entries(originalPins().runner)) files[name] = pin(join(original, name), expected).toString();
  // The offline driver remains intact. Relocate all writable state, point to this batch only and drop the cached phase.
  let run = files['run.sh'];
  run = once(run, 'project=$(cd -- "$runner/../../.." && pwd -P)', `project=${JSON.stringify(resolve(repo))}`);
  run = once(run, 'base=$project/build/zotero-figure/run\nassets=$base/assets', `base=${JSON.stringify(local)}\nassets=$project/build/zotero-figure/run/assets`);
  run = once(run, 'allowlist=$project/build/zotero-figure/score/subset.local.json', `allowlist=${JSON.stringify(inputs)}`);
  run = once(run, 'allowlist_sha=b7f1e4a5e75446b1ce7748a7edd28db43eed5adfb1d6697920702ca35748e471', `allowlist_sha=${inputSha}`);
  run = once(run, 'out=$base/$run_id', `out=${JSON.stringify(peer)}`);
  run = once(run, 'phase_seconds=5400; expected_count=17', `phase_seconds=5400; expected_count=${count}`);
  files['run.sh'] = run;
  files['bootstrap.js'] = once(files['bootstrap.js'], '["first", "cached-png-reanalysis"]', '["first"]');
  return files;
}

function preflight() {
  const files = project(1, '0'.repeat(64));
  execFileSync('/usr/bin/bash', ['-n'], { input: files['run.sh'] });
  const script = readFileSync(join(original, 'run.sh'), 'utf8').split('\nif [[ $mode == seal ]]; then');
  assert.equal(script.length, 2);
  execFileSync('/usr/bin/bash', ['-c', script[0], join(original, 'run.sh'), 'seal', runId, plugin], { timeout: 120000 });
  console.log('Original runner asset audit and projected shell syntax passed. No document opened.');
}

export function references(docs, seal) {
  const inventory = pinnedJson(inventoryFile, seal.inventory);
  const review = pinnedJson(reviewFile, seal.review);
  const { labelled, wild } = universe(docs);
  assert.deepEqual(inventory.map(({ g, imageSha, ...entry }) => entry), [...labelled, ...wild]);
  const drawn = sample(wild, review);
  const ids = new Set([...labelled, ...drawn].map(e => e.id));
  const rect = a => Array.isArray(a) && a.length === 4 && a.every(Number.isFinite) && a[2] > a[0] && a[3] > a[1];
  for (const e of inventory) {
    pin(join(source, `${e.id}.png`), e.imageSha);
    if (!ids.has(e.id)) continue;
    const r = review[e.id];
    assert(r && r.note?.trim() && r.classes.every(c => classes.includes(c)), `missing page review ${e.id}`);
    assert(['positive', 'empty', 'uncertain'].includes(r.status));
    assert.equal(r.status === 'positive', r.targets.length > 0, e.id);
    for (const t of r.targets) {
      assert(['figure', 'table'].includes(t.kind) && t.label?.trim());
      assert((t.rect === null || rect(t.rect)) && (t.captionRect === null || rect(t.captionRect)), e.id);
      if (t.kind === 'table') assert(['yes', 'no', 'uncertain'].includes(t.complex));
    }
    const tables = docs.find(d => d.id === e.doc).checks.filter(c => c.pageIndex === e.page && c.kind === 'table');
    if (tables.length) assert(r.tables?.length === tables.length && r.tables.every(v => ['yes', 'no', 'uncertain'].includes(v)), e.id);
  }
  return { inventory, review, drawn, labelled };
}

export function referenceSeal(docs) {
  const seal = readJson(locked);
  assert.equal(seal.opened, hash(join(local, 'opened.json')));
  const refs = references(docs, seal);
  assert.deepEqual(refs.drawn.map(e => e.id), seal.sample);
  return refs;
}

function lock(docs) {
  const proof = { opened: hash(join(local, 'opened.json')), inventory: hash(inventoryFile), review: hash(reviewFile) };
  const { drawn } = references(docs, proof);
  const records = docs.map(({ id, sha256, page_count, path }) => ({ id, sha256, page_count, path }));
  const inputSha = writeJson(inputs, { documents: records });
  mkdirSync(driver, { mode: 0o700 });
  for (const [name, text] of Object.entries(project(records.length, inputSha))) save(join(driver, name), text);
  const script = join(driver, 'run.sh');
  execFileSync('/usr/bin/bash', ['-n', script]);
  const runner = execFileSync('/usr/bin/bash', [script, 'seal', runId, plugin], { encoding: 'utf8', timeout: 120000 }).split(/\s+/u)[0];
  assert(sha(runner));
  console.log(writeJson(locked, { ...proof, inputSha, runner, sample: drawn.map(e => e.id), at: new Date().toISOString() }));
}

function observe(doc) {
  const file = suffix => join(cold, `${doc.id}.${suffix}`);
  const env = { ...process.env, PDF_FIGURES_V4_VISION_TIMING: '1', PDF_FIGURES_V4_INDEX: file('index.json') };
  for (const k of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'PDF_FIGURES_V4_EVIDENCE']) delete env[k];
  const stdout = openSync(file('json'), 'wx', 0o600), stderr = openSync(file('stderr'), 'wx', 0o600);
  const start = performance.now();
  let status;
  try {
    status = spawnSync(process.execPath, [join(repo, 'dist/cli.js'), '--pipeline', 'v4', '--model', model, '--', doc.path], {
      cwd: repo, env, stdio: ['ignore', stdout, stderr], timeout: Math.max(180000, doc.page_count * 15000), killSignal: 'SIGKILL' });
  } finally { closeSync(stdout); closeSync(stderr); }
  const row = { id: doc.id, sha256: doc.sha256, pages: doc.page_count, seconds: (performance.now() - start) / 1000,
    code: status.status, signal: status.signal, stdout: hash(file('json')), stderr: hash(file('stderr')), timing: null, index: null, error: null };
  try {
    assert.ifError(status.error);
    assert.equal(row.code, 0);
    validateV3(doc, readJson(file('json')));
    const index = readJson(file('index.json'));
    assert.deepEqual([index.engineVersion, index.schemaVersion, index.docHash], ['4.1.0', '1.0', doc.sha256]);
    assert.deepEqual(index.pages.map(p => p.page), Array.from({ length: doc.page_count }, (_, i) => i + 1));
    row.index = hash(file('index.json'));
    row.timing = coldVisionTiming(readFileSync(file('stderr')), doc.page_count);
    assert.equal(row.timing.backend, 'cpu');
  } catch (error) { row.error = error.message; }
  writeJson(file('receipt.json'), row);
  return row;
}

export function verifyDriver(docs, seal) {
  const rows = pinnedJson(inputs, seal.inputSha).documents;
  assert.deepEqual(rows, docs.map(({ id, sha256, page_count, path }) => ({ id, sha256, page_count, path })));
  for (const [name, text] of Object.entries(project(docs.length, seal.inputSha))) pin(join(driver, name), digest(text));
  pin(join(local, 'seals', `${runId}.json`), seal.runner);
}

async function run(docs, expected) {
  assert(docs.length, 'empty delta');
  const seal = pinnedJson(locked, expected);
  referenceSeal(docs);
  verifyDriver(docs, seal);
  // This receipt precedes both observers and can never be overwritten or resumed.
  const started = writeJson(join(local, 'started.json'), { reference: expected, at: new Date().toISOString() });
  mkdirSync(cold, { mode: 0o700 });
  const results = docs.map(observe);
  const cli = writeJson(join(cold, 'receipt.json'), { freezeSha, results });
  const result = spawnSync('/usr/bin/bash', [join(driver, 'run.sh'), 'formal', runId, plugin, seal.runner], { stdio: 'inherit' });
  assert.ifError(result.error);
  assert.equal(result.status, 0, 'plugin terminal failure: no second attempt');
  await documents();
  const receipt = writeJson(join(local, 'observed.json'), { started, cli, plugin: hash(join(peer, 'records.sha256')), at: new Date().toISOString() });
  console.log(JSON.stringify({ receipt, papers: docs.length, fresh: results.reduce((n, r) => n + (r.timing?.inferredPages ?? 0), 0), errors: results.filter(r => r.error).length }));
}

if (isEntry(import.meta.url)) {
  process.umask(0o077);
  const [mode, expected] = process.argv.slice(2);
  if (mode === 'preflight') { await guard(); preflight(); }
  else if (mode === 'lock-reference') lock(await documents());
  else if (mode === 'observe-once' && sha(expected)) await run(await documents(), expected);
  else throw Error('Expected preflight, lock-reference or observe-once <reference seal SHA>');
}
