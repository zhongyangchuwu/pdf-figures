import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { calculate } from '../detection-audit/blind-evidence.mjs';
import { fileHash, isEntry, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { blind1Review, fingerprints as cpuFingerprint, loadBlindCandidate, runBlind } from '../detection-v4/blind-final.mjs';
import { runPublicDevGate, verifyPublicDevGate } from '../detection-v4/dev-gate.mjs';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';

export const root = join(repo, 'build/v42');
export const audit = join(repo, 'build/v4.2-audit');
const release = join(repo, 'build/v41');
const evaluation = join(root, 'blind1');
export const previous = pinnedJson(join(repo, 'build/v4.1-audit/summary.json'),
  'c4c18e37f8b920c04c14d0328c88448e2fbbdee485056739addf561604ed11e3');
export const baseline = join(root, 'baseline');
const old = pinnedJson(join(baseline, 'freeze.json'), '653460561bbe98ce7c825b5c672890afaf0be2bc7ec7ba70f876357bbf054b65');
const freeze = join(evaluation, 'freeze.json');
const receipt = join(evaluation, 'cold-cli/receipt.json');

export function checkBaseline() {
  assert.equal(treeHash(join(baseline, 'src')), old.fp.source);
  assert.equal(treeHash(join(baseline, 'dist')), old.fp.dist);
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json']) pin(join(baseline, name), old.fp.files[name]);
  const hashes = pin(join(baseline, 'frozen-archives.sha256'), '007bfc8097fc7345e833b8319413c985c6b804cb21152fd48985e900139044d0');
  const files = hashes.toString().trimEnd().split('\n');
  for (const line of files) pin(join(repo, line.slice(66)), line.slice(0, 64));
  return files.length;
}

function loadComparison({ proof }) {
  const root = join(release, 'dev-audit');
  const pins = old.pins.dev;
  const receipt = pinnedJson(join(root, 'receipt.local.json'), pins.receiptSha256);
  assert.deepEqual(receipt.inputs, proof);
  const records = receipt.papers.map(({ stdout }) => pinnedJson(join(release, `dev-run-${receipt.runId}`, stdout.file), stdout.sha256));
  return { lane: 'v41', root, pins, records, manifest: pinnedJson(join(root, 'manifest.json'), pins.manifestSha256),
    ledger: pinnedJson(join(root, 'ledger.json'), pins.ledgerSha256) };
}

const profile = {
  root: join(root, 'dev-audit'), lane: 'v42', engineVersion: '4.2.0', title: 'v4.2',
  script: 'benchmark/detection-v42/regression.mjs dev', loadComparison,
  pair75: 39, dev30Pairs: 16, tail: 0,
};
export const devPins = () => readJson(join(profile.root, 'summary.json')).artifacts;
export async function verifyDev(pins) {
  const dev = await verifyPublicDevGate(pins, profile);
  assert.deepEqual(dev.dev47.geometry.v41, previous.dev.dev47.geometry.v41);
  assert.equal(dev.dev47.geometry.v42.thresholds['0.5'].recall.pair.hits, 47);
  assert.equal(dev.dev30.v42.tableNotes.detectedComplete, 3);
  assert.equal(dev.dev30.v42.falseRecords, 0);
  assert.equal(dev.cost.inferredPages, 355);
  assert(dev.cost.peakRssKiB <= 700 * 1024, 'cold RSS gate');
  assert(dev.passed, 'Dev gate failed');
  return dev;
}

export async function fingerprints() {
  const fp = await cpuFingerprint();
  assert.equal(fp.modelSha256, old.fp.modelSha256);
  assert.equal(fp.harness, old.fp.harness);
  const scorer = treeHash(join(repo, 'benchmark/zotero-figure/score'));
  assert.equal(scorer, old.fp.scorer);
  return { ...fp, scorer, browser: treeHash(join(root, 'engine-browser')), zip: await fileHash(join(root, 'engine-browser.zip')) };
}
async function blindGate(sha) {
  const sealed = pinnedJson(freeze, sha);
  assert.deepEqual(sealed.fp, await fingerprints());
  assert.equal(sealed.review, blind1Review);
  await verifyDev(sealed.dev);
}
async function observe() {
  const dev = devPins();
  await verifyDev(dev);
  const fp = await fingerprints();
  mkdirSync(evaluation, { mode: 0o700 });
  const sha = writeJson(freeze, { frozenAt: new Date().toISOString(), review: blind1Review, dev, fp });
  await runBlind(sha, { evaluation, blindGate, fingerprints });
}

export async function blindScores() {
  const freezeSha = await fileHash(freeze), receiptSha = await fileHash(receipt);
  const sealed = pinnedJson(freeze, freezeSha);
  assert.deepEqual(sealed.fp, await fingerprints());
  assert.equal(sealed.review, blind1Review);
  const { specs, result } = await calculate(blind1Review);
  const before = loadBlindCandidate(specs, previous.blind.receiptSha, previous.blind.freezeSha, join(release, 'blind1'));
  const after = loadBlindCandidate(specs, receiptSha, freezeSha, evaluation);
  assert(after.every(r => r.index.engineVersion === '4.2.0'));
  const apply = rows => specs.map((doc, i) => scorePaper(doc, rows[i].normalized));
  const a = apply(before), b = apply(after);
  assert.deepEqual(summarize(a), previous.blind.geos.v41);
  const geo = summarize(b);
  const negative = result.negative.map(({ doc, page }) => {
    const { records, index } = after[specs.findIndex(d => d.id === doc)];
    return { doc, page: page + 1, records: records.filter(r => r.pageIndex === page).length,
      items: index.items.filter(r => r.page === page + 1).length };
  });
  const changes = {};
  for (const t of ['0.5', '0.75']) {
    const score = geo.thresholds[t];
    const old = previous.blind.geos.v41.thresholds[t];
    assert.equal(score.recall.pair.total, 148);
    assert.equal(score.slices.complex.pair.total, 31);
    assert.equal(score.wrongLinks, 0);
    const pairs = papers => new Set(papers.flatMap(p => p.perThreshold[t].cases.filter(c => c.pair).map(c => c.label.key)));
    const x = pairs(a), y = pairs(b);
    changes[t] = { gained: [...y].filter(k => !x.has(k)), lost: [...x].filter(k => !y.has(k)) };
    assert(score.recall.pair.hits >= old.recall.pair.hits && score.slices.complex.pair.hits >= old.slices.complex.pair.hits,
      `Blind-1 @${t} ${JSON.stringify(changes[t])}`);
  }
  const { results } = pinnedJson(receipt, receiptSha);
  const pages = results.reduce((n, row) => n + row.timing.inferredPages, 0);
  assert.deepEqual([specs.length, pages, negative.length, geo.negative.observed], [62, 2672, 21, 21]);
  assert(negative.every(p => p.records === 0 && p.items === 0), 'negative-page emission');
  const peakRssKiB = Math.max(...results.map(p => p.timing.peakRssKiB));
  assert(peakRssKiB <= 700 * 1024, 'cold RSS gate');
  return { freezeSha, receiptSha, papers: specs.length, pages, geo, negative, changes, peakRssKiB };
}

if (isEntry(import.meta.url)) {
  const [mode, ...args] = process.argv.slice(2);
  if (mode === 'dev') await runPublicDevGate(args, profile);
  else if (mode === 'blind1') await observe();
  else if (mode === 'score') {
    const result = await blindScores();
    console.log(result.changes, result.peakRssKiB, writeJson(join(evaluation, 'summary.json'), result));
  } else throw new Error('Use dev prepare candidate | dev finalize <manifest SHA> | blind1 | score');
}
