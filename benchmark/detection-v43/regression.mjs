import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { calculate } from '../detection-audit/blind-evidence.mjs';
import { fileHash, isEntry, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { runPublicDevGate, verifyPublicDevGate } from '../detection-v4/dev-gate.mjs';
import { blind1Review, fingerprints as cpuFingerprint, loadBlindCandidate, runBlind } from '../detection-v4/blind-final.mjs';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';
import { checkBaseline } from '../detection-v42/regression.mjs';
import { browserPackage, release, root } from './release.mjs';

export const oldRoot = join(repo, 'build/v42');
export const previous = pinnedJson(join(repo, 'build/v4.2-audit/summary.json'), '7d30f35100f95d4b0542d801e4cec66a3a8bcfaf9bfbfd67dba8ba26fae92945');
const fp42 = pinnedJson(join(oldRoot, 'blind1/freeze.json'), previous.blind.freezeSha).fp;
const evaluation = join(root, 'blind1');
const freeze = join(evaluation, 'freeze.json');
const receipt = join(evaluation, 'cold-cli/receipt.json');
const { engineVersion } = release;

export function checkArchives() {
  const base = join(root, 'baseline');
  const list = pin(join(base, 'pins.sha256'), 'bffa421527c2f79243654112a3fd9c1b83c9cf5c26cdbdd4d01fa41a200f05a5');
  for (const line of list.toString().trimEnd().split('\n')) pin(join(repo, line.slice(66)), line.slice(0, 64));
  for (const [key, path] of Object.entries({ source: 'src', dist: 'dist', harness: 'detection-v4' }))
    assert.equal(treeHash(join(base, path)), fp42[key]);
  assert.equal(treeHash(join(base, 'detection-v42')), previous.harness);
  for (const name of ['package.json', 'package-lock.json', 'tsconfig.json']) pin(join(base, name), fp42.files[name]);
  // This is strictly the old SHA-256 inventory, not a scan or a new observation.
  const files = checkBaseline();
  assert.equal(files, 6138);
  return files;
}

function loadComparison({ proof }) {
  const root = join(oldRoot, 'dev-audit');
  const pins = previous.dev.artifacts;
  const receipt = pinnedJson(join(root, 'receipt.local.json'), pins.receiptSha256);
  assert.deepEqual(receipt.inputs, proof);
  const records = receipt.papers.map(({ stdout }) => pinnedJson(join(oldRoot, `dev-run-${receipt.runId}`, stdout.file), stdout.sha256));
  return { lane: 'v42', root, pins, records, manifest: pinnedJson(join(root, 'manifest.json'), pins.manifestSha256),
    ledger: pinnedJson(join(root, 'ledger.json'), pins.ledgerSha256) };
}

// The frozen Dev30 note targets already have signed, independent crops.
// A note needs the same text and pixels, not merely a nonempty footnote field.
function measureDev30(summary, manifest, ledger) {
  let independent = 0;
  for (const page of manifest.dev30) {
    const signed = ledger.dev30[page.key].v43;
    summary.captionTail += signed.standalone.filter(o => o.issues.includes('caption-tail')).length;
    for (const { expectedNote, recordId, issues } of signed.objects) {
      if (!expectedNote || recordId === null || issues.includes('table-note')) continue;
      const record = page.lanes.v43.find(r => r.id === recordId);
      const prior = page.lanes.v42.find(r => r.kind === record.kind && r.label === record.label);
      const proof = r => r.footnotes.map(({ text, image }) => [text, image.sha256]);
      assert.deepEqual(proof(record), proof(prior), `Changed independent notes on ${page.key}`);
      const { body, caption, footnotes } = record;
      if (body?.image.file && caption.image.file && footnotes.length && footnotes.every(({ text, image }) =>
        image.file && !image.outside && text.trim() && [body, caption].every(({ image: { rect: [l, b, r, t] } }) =>
          r <= image.rect[0] || l >= image.rect[2] || t <= image.rect[1] || b >= image.rect[3]))) independent++;
    }
  }
  summary.tableNotes.independent = independent;
}

const profile = { root: join(root, 'dev-audit'), engineVersion, lane: 'v43', title: 'v4.3', loadComparison, measureDev30,
  script: 'benchmark/detection-v43/regression.mjs dev', pair75: 39, dev30Pairs: 16, tail: 0, tableNotes: 3 };
export const devPins = () => readJson(join(profile.root, 'summary.json')).artifacts;
export async function verifyDev(pins = devPins()) {
  const dev = await verifyPublicDevGate(pins, profile);
  assert.deepEqual(dev.dev47.geometry.v42, previous.dev.dev47.geometry.v42);
  const { v42, v43 } = dev.dev47.geometry;
  for (const t of ['0.5', '0.75']) {
    const now = v43.thresholds[t], old = v42.thresholds[t];
    for (const field of ['body', 'caption', 'pair']) assert(now.recall[field].hits >= old.recall[field].hits);
    assert.equal(now.wrongLinks, 0);
  }
  assert.deepEqual([dev.dev47.oldNineRealCropRetained, dev.dev30.v43.substantivePairs, dev.dev30.v43.falseRecords,
    dev.dev30.v43.tableNotes.detectedComplete, dev.cost.inferredPages, dev.passed], [9, 16, 0, 3, 355, true]);
  assert(dev.cost.peakRssKiB <= 700 * 1024);
  return dev;
}

export async function fingerprints() {
  const fp = await cpuFingerprint();
  for (const key of ['modelSha256', 'nodeSha256', 'native']) assert.equal(fp[key], fp42[key], key);
  for (const [path, hash] of Object.entries(fp42.files)) if (path !== 'package.json') assert.equal(fp.files[path], hash, path);
  const scorer = treeHash(join(repo, 'benchmark/zotero-figure/score'));
  assert.equal(scorer, fp42.scorer);
  return { ...fp, scorer, browser: treeHash(join(root, 'engine-browser')), zip: await fileHash(join(root, 'engine-browser.zip')),
    regression: await fileHash(import.meta.filename) };
}

async function blindGate(sha) {
  const frozen = pinnedJson(freeze, sha);
  assert.deepEqual(await fingerprints(), frozen.fp);
  assert.equal(frozen.review, blind1Review);
  await verifyDev(frozen.dev);
  assert.equal(browserPackage().metadata.zipSha256, frozen.fp.zip);
  const { verifyWasm } = await import('../detection-v42/wasm-proof.mjs');
  assert.equal((await verifyWasm('local', release)).papers.length, 3);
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
  const frozen = pinnedJson(freeze, freezeSha);
  assert.deepEqual(frozen.fp, await fingerprints());
  assert.equal(frozen.review, blind1Review);
  assert.deepEqual(frozen.dev, devPins());
  const { specs, result } = await calculate(blind1Review);
  const before = loadBlindCandidate(specs, previous.blind.receiptSha, previous.blind.freezeSha, join(oldRoot, 'blind1'));
  const after = loadBlindCandidate(specs, receiptSha, freezeSha, evaluation);
  assert(after.every(r => r.index.engineVersion === engineVersion));
  const apply = rows => specs.map((doc, i) => scorePaper(doc, rows[i].normalized));
  const a = apply(before), b = apply(after);
  assert.deepEqual(summarize(a), previous.blind.geo);
  const geo = summarize(b);
  const negative = result.negative.map(({ doc, page }) => {
    const { records, index } = after[specs.findIndex(d => d.id === doc)];
    const items = index.items.filter(r => r.page === page + 1);
    return { doc, page: page + 1, records: records.filter(r => r.pageIndex === page).length,
      items: items.filter(r => r.kind !== 'equation').length,
      equations: items.filter(r => r.kind === 'equation').map(({ label, subjectBox }) => ({ label, subjectBox })) };
  });
  const changes = {};
  for (const t of ['0.5', '0.75']) {
    const score = geo.thresholds[t], old = previous.blind.geo.thresholds[t];
    assert.deepEqual([score.recall.pair.total, score.slices.complex.pair.total, score.wrongLinks], [148, 31, 0]);
    const pairs = papers => new Set(papers.flatMap(p => p.perThreshold[t].cases.filter(c => c.pair).map(c => c.label.key)));
    const x = pairs(a), y = pairs(b);
    changes[t] = { gained: [...y].filter(k => !x.has(k)), lost: [...x].filter(k => !y.has(k)) };
    assert.equal(changes[t].lost.length, 0, `Lost a frozen Blind-1 pair at ${t}`);
    for (const field of ['pair', 'body', 'caption']) assert(score.recall[field].hits >= old.recall[field].hits);
    assert(score.slices.complex.pair.hits >= old.slices.complex.pair.hits);
  }
  const { results } = pinnedJson(receipt, receiptSha);
  const pages = results.reduce((n, row) => n + row.timing.inferredPages, 0);
  assert.deepEqual([specs.length, pages, negative.length, geo.negative.observed], [62, 2672, 21, 21]);
  assert(negative.every(p => p.records === 0 && p.items === 0), 'Blind-1 figure/table negative-page emission');
  const peakRssKiB = Math.max(...results.map(p => p.timing.peakRssKiB));
  assert(peakRssKiB <= 700 * 1024);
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
