import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { json } from '../detection-audit/dev30-sample.mjs';
import { coldVisionTiming, digest, isEntry, paperFile, pin, pinnedJson, repo, treeHash } from '../detection-v3/custody.mjs';
import { normalizeV3, validateV3 } from '../detection-v3/score.mjs';
import { auditAssets, evidence, verifyManifest, writeHtml } from './dev-evidence.mjs';
import { assertWritableArtifact, auditRoot, devInputs, model, modelHash, precedent, previousAudit, validateVision } from './dev-inputs.mjs';
import { auditSummary, bindLedger, reviewQueue, summarizeDev30 } from './dev-review.mjs';

const src = join(repo, 'src');
const dist = join(repo, 'dist');
const cli = join(dist, 'cli.js');
const pipeline = 'v4';
const timeout = 120_000;
const schema = 2;
const names = { receipt: 'receipt.local.json', strict: 'strict.local.json', manifest: 'manifest.json',
  ledger: 'ledger.json', summary: 'summary.json', queue: 'review-queue.json' };
const v4 = { root: auditRoot, title: 'v4', lane: 'v4', pair75: 34, dev30Pairs: 14, tail: 1, requireV31Proximity: true };
const fromAudit = (profile, name) => join(profile.root, names[name]);
const write = (path, content, flag = 'w') => {
  assertWritableArtifact(path);
  const bytes = json(content);
  writeFileSync(path, bytes, { flag, mode: 0o600 });
  return digest(bytes);
};
const runRoot = (profile, id) => {
  assert(typeof id === 'string' && /^[a-z\d][a-z\d-]{0,48}$/u.test(id), 'use a unique alphanumeric Dev run ID');
  return join(dirname(profile.root), `dev-run-${id}`);
};

function validateFootnotes(records) {
  for (const r of records) {
    if (r.footnotes === undefined) continue;
    assert(r.kind === 'table' && r.body && Array.isArray(r.footnotes));
    assert(r.footnotes.every(p => Array.isArray(p.rect) && p.rect.length === 4 && p.rect.every(Number.isFinite)
      && p.rect[0] < p.rect[2] && p.rect[1] < p.rect[3] && typeof p.text === 'string' && p.text.trim()));
  }
}

async function fingerprint(inputs) {
  return { srcSha256: treeHash(src), distSha256: treeHash(dist), modelSha256: await modelHash(inputs) };
}

function v4Timing(stderr, pageCount) {
  const vision = coldVisionTiming(stderr, pageCount);
  assert.equal(vision.backend, 'cpu', 'expected CPU backend');
  assert(Number.isSafeInteger(vision.peakRssKiB) && vision.peakRssKiB > 0, 'invalid CLI peak RSS');
  return vision;
}

function paperArtifacts(paper) {
  return { stdout: paperFile(paper, 'figures.json'), stderr: paperFile(paper, 'stderr.log'),
    evidence: paperFile(paper, 'vision.json'), index: paperFile(paper, 'index.json') };
}

function negativePages(inputs) {
  const dev47 = inputs.docs.flatMap((d, paper) => d.completePages.filter(pageIndex =>
    !d.checks.some(t => t.pageIndex === pageIndex)).map(pageIndex => ({ cohort: 'dev47', paper, pageIndex })));
  const dev30 = inputs.sample.pages.filter(({ key }) => {
    const { objects, captionOnly } = inputs.truth[key];
    return !objects.length && !captionOnly.length;
  }).map(({ key, paper, pageIndex }) => ({ cohort: 'dev30', key, paper, pageIndex }));
  assert.deepEqual([dev47.length, dev30.length], [3, 17]);
  return Map.groupBy([...dev47, ...dev30], p => p.paper);
}

function negativeOutputs(doc, pages, records, index, engineVersion) {
  assert.deepEqual([index.schemaVersion, index.docHash], ['1.0', doc.sha256]);
  if (engineVersion !== undefined) assert.equal(index.engineVersion, engineVersion, 'index has the wrong engine version');
  assert.deepEqual(index.pages.map(p => p.page), Array.from({ length: doc.page_count }, (_, i) => i + 1), 'invalid index page coverage');
  assert(Array.isArray(index.items) && index.items.every(({ page, flags }) =>
    Number.isInteger(page) && page >= 1 && page <= doc.page_count && Array.isArray(flags)), 'invalid index item page or flags');
  return pages.map(p => ({ ...p,
    compatibility: records.filter(r => r.pageIndex === p.pageIndex).map(({ kind, label, body, caption }) =>
      ({ kind, label, hasBody: Boolean(body), text: caption.text })),
    items: index.items.filter(r => r.page === p.pageIndex + 1).map(({ id, kind, label, flags, subjectBox, captionText }) =>
      ({ id, kind, label, flags, subjectBox, captionText })) }));
}

async function runCli(inputs, id, profile) {
  const executable = await fingerprint(inputs);
  const folder = runRoot(profile, id);
  mkdirSync(folder, { mode: 0o700 });
  assert.equal(realpathSync(folder), folder);
  const env = { ...process.env, PDF_FIGURES_V4_VISION_TIMING: '1' };
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'PDF_FIGURES_V3_VISION_CACHE', 'PDF_FIGURES_V3_VISION_TIMING']) delete env[key];
  const negatives = negativePages(inputs);
  const papers = inputs.documents.map((doc, paper) => {
    const files = paperArtifacts(paper);
    const evidencePath = join(folder, files.evidence);
    const indexPath = join(folder, files.index);
    const start = performance.now();
    const child = spawnSync(process.execPath, [cli, '--pipeline', pipeline, '--model', model, '--', doc.path], {
      cwd: repo, env: { ...env, PDF_FIGURES_V4_EVIDENCE: evidencePath, PDF_FIGURES_V4_INDEX: indexPath },
      timeout, killSignal: 'SIGKILL', maxBuffer: 64 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'],
    });
    const elapsedSeconds = (performance.now() - start) / 1000;
    if (child.stdout) writeFileSync(join(folder, files.stdout), child.stdout, { flag: 'wx', mode: 0o600 });
    if (child.stderr) writeFileSync(join(folder, files.stderr), child.stderr, { flag: 'wx', mode: 0o600 });
    if (child.error) throw child.error;
    assert.equal(child.status, 0, `${files.stdout}: CLI failed, see ${files.stderr}`);
    const vision = v4Timing(child.stderr, doc.page_count);
    const records = JSON.parse(child.stdout);
    validateV3(doc, records);
    validateFootnotes(records);
    assert.equal(realpathSync(evidencePath), evidencePath);
    assert.equal(realpathSync(indexPath), indexPath);
    const candidates = readFileSync(evidencePath);
    validateVision(JSON.parse(candidates), doc.page_count);
    const index = readFileSync(indexPath);
    const negative = negativeOutputs(doc, negatives.get(paper) ?? [], records, JSON.parse(index), profile.engineVersion);
    const emissions = negative.filter(p => p.compatibility.length || p.items.length);
    if (emissions.length) console.error(json({ negativePageEmissions: emissions }));
    return { paper, pdfSha256: doc.sha256, pages: doc.page_count, records: records.length, elapsedSeconds, peakRssKiB: vision.peakRssKiB, vision, negative,
      stdout: { file: files.stdout, sha256: digest(child.stdout) }, stderr: { file: files.stderr, sha256: digest(child.stderr) },
      evidence: { file: files.evidence, sha256: digest(candidates) }, index: { file: files.index, sha256: digest(index) } };
  });
  assert.deepEqual(await fingerprint(inputs), executable, 'src, dist or model changed during the Dev run');
  const receipt = { schema, runId: id, pipeline, ...(profile.engineVersion && { engineVersion: profile.engineVersion }), executable, inputs: inputs.proof, papers,
    clock: 'One fresh CPU CLI process per PDF, all physical pages inferred with cache off. Wall seconds include process startup, extraction and evidence/index writes; exclude benchmark hashing, scoring and crop rendering.' };
  return write(fromAudit(profile, 'receipt'), receipt);
}

async function loadRun(inputs, receiptSha256, profile) {
  const receipt = pinnedJson(fromAudit(profile, 'receipt'), receiptSha256);
  const docs = inputs.docs;
  assert.deepEqual([receipt.schema, receipt.pipeline, receipt.inputs], [schema, pipeline, inputs.proof]);
  assert.equal(receipt.engineVersion, profile.engineVersion);
  assert.deepEqual(receipt.executable, await fingerprint(inputs), 'run belongs to a different src, dist or model');
  assert.equal(receipt.papers.length, docs.length);
  const folder = runRoot(profile, receipt.runId);
  assert.equal(realpathSync(folder), folder);
  const negatives = negativePages(inputs);
  const vision = [];
  const records = receipt.papers.map((p, i) => {
    const doc = docs[i];
    assert.deepEqual([p.paper, p.pdfSha256, p.pages], [i, doc.sha256, doc.page_count]);
    for (const [kind, file] of Object.entries(paperArtifacts(i))) assert.equal(p[kind].file, file);
    assert(Number.isFinite(p.elapsedSeconds) && p.elapsedSeconds > 0);
    const stderr = pin(join(folder, p.stderr.file), p.stderr.sha256);
    assert.deepEqual(v4Timing(stderr, doc.page_count), p.vision);
    assert.equal(p.peakRssKiB, p.vision.peakRssKiB);
    const r = pinnedJson(join(folder, p.stdout.file), p.stdout.sha256);
    validateV3(doc, r);
    validateFootnotes(r);
    assert.equal(r.length, p.records);
    const candidates = pinnedJson(join(folder, p.evidence.file), p.evidence.sha256);
    validateVision(candidates, doc.page_count);
    vision.push(candidates);
    const index = pinnedJson(join(folder, p.index.file), p.index.sha256);
    assert.deepEqual(p.negative, negativeOutputs(doc, negatives.get(i) ?? [], r, index, profile.engineVersion),
      'negative-page evidence differs from raw index or CLI');
    return r;
  });
  return { receipt, records, vision };
}

function strictScoring(inputs, preceding, previous, records, profile, comparison) {
  const { score, docs, layouts, frozen } = inputs;
  const apply = records => docs.map((doc, i) => score.scorePaper(doc, normalizeV3(doc, 'ok', records[i]), layouts));
  const papers = apply(records);
  const geometry = Object.fromEntries(Object.entries({ oldNative: preceding.nativeGeometry, oldV3: apply(preceding.v3),
    v31: apply(previous.records), [profile.lane]: papers, zoteroFigureFirst: preceding.pluginGeometry,
    ...(comparison && { [comparison.lane]: apply(comparison.records) }) }).map(([name, rows]) => [name, score.summarize(rows)]));
  const oldNine = preceding.nativeGeometry.flatMap((old, paper) => {
    const candidate = new Map(papers[paper].perThreshold[0.5].cases.map(c => [c.label.key, c]));
    assert.equal(old.sha256, papers[paper].sha256);
    return old.perThreshold[0.5].cases.filter(c => c.pair).map(c => {
      const match = candidate.get(c.label.key);
      assert(match && match.label.pageIndex === c.label.pageIndex);
      const { rect, captionRect, text, pageIndex } = c.pair.output;
      const exactOld = preceding.native[paper].map((r, id) => [r, id]).filter(([r]) =>
        r.pageIndex === pageIndex && r.caption.text === text && JSON.stringify(r.body?.rect) === JSON.stringify(rect)
        && JSON.stringify(r.caption.rect) === JSON.stringify(captionRect));
      assert.equal(exactOld.length, 1, 'a historical old-nine scorer match must name an exact old Native CLI record');
      return { paper, pageIndex, targetKey: c.label.key, oldRawId: exactOld[0][1], oldPair: c.pair,
        retained: Boolean(match.pair), candidatePair: match.pair };
    });
  });
  assert.equal(oldNine.length, frozen.counts.oldNativePairs50);
  const negative = papers.flatMap((p, paper) => p.pages.filter(row => !row.targets).map(row => ({ paper, pageIndex: row.page,
    emissions: records[paper].filter(r => r.pageIndex === row.page).length })));
  assert.deepEqual([geometry[profile.lane].observed, negative.length], [frozen.counts.scoredPages, frozen.counts.negativePages]);
  return { papers, geometry, oldNine, negative };
}

function summarize(inputs, previous, run, strict, manifest, ledger, artifacts, profile, comparison) {
  const { lane, engineVersion } = profile;
  const v31Dev30 = summarizeDev30(previous.ledger, 'v31');
  const pages = run.receipt.papers.flatMap(p => p.negative);
  const negatives = Object.fromEntries(['dev47', 'dev30'].map(cohort => {
    const rows = pages.filter(p => p.cohort === cohort);
    // The source-first inventory is for figures and tables. For example, it
    // explicitly identifies ten numbered displays on a figure/table negative.
    const items = rows.flatMap(p => p.items);
    const equations = items.filter(i => i.kind === 'equation');
    return [cohort, { pages: rows.length, compatibilityEmissions: rows.reduce((n, p) => n + p.compatibility.length, 0),
      indexEmissions: items.length - equations.length, ...(equations.length && { equationItems: equations.length }),
      unpairedIndexEmissions: items.filter(i => i.flags.includes('unpaired')).length, rows }];
  }));
  const dev30 = ledger ? auditSummary(ledger, manifest, v31Dev30, lane) : null;
  const d30 = dev30?.[lane];
  if (dev30 && comparison) dev30[comparison.lane] = summarizeDev30(comparison.ledger, comparison.lane);
  if (dev30 && profile.measureDev30) profile.measureDev30(d30, manifest, ledger);
  const oldNine = ledger ? Object.values(ledger.oldNine).flatMap(p => Object.values(p.pairs)) : null;
  assert.equal(negatives.dev47.compatibilityEmissions, strict.negative.reduce((sum, p) => sum + p.emissions, 0));
  if (d30) assert.equal(negatives.dev30.compatibilityEmissions, d30.negativeEmissions);
  const dev47 = { geometry: strict.geometry, negativePages: negatives.dev47.pages,
    negativeEmissions: negatives.dev47.compatibilityEmissions, negativeIndexEmissions: negatives.dev47.indexEmissions,
    changedOutputPagesReviewed: ledger ? Object.keys(ledger.dev47).length : null,
    oldNineGeometric: strict.oldNine.filter(o => o.retained).length,
    oldNineRealCropRetained: oldNine?.filter(j => j.retained).length ?? null,
    oldNineMatchedBySHA256: oldNine?.filter(j => j.method.startsWith('identical-')).length ?? null };
  const pairs = name => [0.5, 0.75].map(t => dev47.geometry[name].thresholds[t].recall.pair);
  const [p50, p75] = pairs(lane);
  const [v31p50, v31p75] = pairs('v31');
  assert.deepEqual([p50.total, p75.total, v31p50.total, v31p75.total], [47, 47, 47, 47]);
  assert.deepEqual([v31p50.hits, v31p75.hits, v31Dev30.substantivePairs], [47, 36, 16], 'frozen v3.1 comparison changed');
  const gate = (pass, value, requirement) => ({ pass, value, requirement });
  const c75 = dev47.geometry[lane].thresholds[0.75].recall.caption;
  assert.equal(c75.total, 47);
  const substantive = d30?.substantivePairs ?? null;
  const gates = {
    dev47Pair50: gate(p50.hits >= 43, p50.hits, '≥43/47 strict same-record pairs at IoU .50'),
    dev47Pair75: gate(p75.hits >= profile.pair75, p75.hits, `≥${profile.pair75}/47 strict same-record pairs at IoU .75`),
    ...(profile.caption75 !== undefined && { dev47Caption75: gate(c75.hits >= profile.caption75, c75.hits,
      `≥${profile.caption75}/47 caption endpoints at IoU .75`) }),
    dev47OldNine: gate(dev47.oldNineGeometric === 9 && dev47.oldNineRealCropRetained === 9, dev47.oldNineRealCropRetained,
      '9/9 old Native matches retained by strict scoring and actual crop inspection'),
    dev47Negative: gate(dev47.negativeEmissions === 0, dev47.negativeEmissions, '0 compatibility records on 3 frozen pure negative pages'),
    dev47IndexNegative: gate(dev47.negativeIndexEmissions === 0, dev47.negativeIndexEmissions, '0 figure/table items, including unpaired, on 3 frozen negative pages'),
    dev30Pairs: gate(substantive !== null && substantive >= profile.dev30Pairs, substantive,
      `≥${profile.dev30Pairs}/16 manually reviewed substantive complete pairs`),
    dev30Tail: gate(Boolean(d30 && d30.captionTail <= profile.tail), d30?.captionTail ?? null,
      `${profile.tail === 0 ? '0' : `≤${profile.tail}`} visually truncated caption tail${profile.tail === 0 ? 's' : ''}`),
    dev30Top: gate(d30?.topTitleTruncation === 0, d30?.topTitleTruncation ?? null, '0 body top/title cuts'),
    ...(profile.tableNotes !== undefined && { dev30Footnotes: gate(d30?.tableNotes.expected === profile.tableNotes
      && d30.tableNotes.independent === profile.tableNotes, d30?.tableNotes.independent ?? null,
      `${profile.tableNotes}/${profile.tableNotes} complete table notes in independent emitted crops and text`) }),
    dev30Negative: gate(negatives.dev30.compatibilityEmissions === 0, negatives.dev30.compatibilityEmissions, '0 compatibility records on 17 frozen pure negative pages'),
    dev30IndexNegative: gate(negatives.dev30.indexEmissions === 0, negatives.dev30.indexEmissions, '0 figure/table items, including unpaired, on 17 frozen negative pages'),
    ...(profile.requireV31Proximity && {
      dev47Pair50VsV31: gate(p50.hits >= v31p50.hits - 1, p50.hits, '≥46/47: within one strict pair of v3.1 at IoU .50'),
      dev47Pair75VsV31: gate(p75.hits >= v31p75.hits - 1, p75.hits, '≥35/47: within one strict pair of v3.1 at IoU .75'),
      dev30PairsVsV31: gate(substantive !== null && substantive >= v31Dev30.substantivePairs - 1, substantive,
        '≥15/16: within one substantive complete pair of v3.1'),
    }),
  };
  const papers = run.receipt.papers.map(({ paper, pdfSha256, pages, elapsedSeconds, peakRssKiB, vision }) =>
    ({ paper, pdfSha256, pages, elapsedSeconds, peakRssKiB, vision }));
  return { schema, pipeline, ...(engineVersion && { engineVersion }), passed: Object.values(gates).every(g => g.pass),
    gates, artifacts, dev47, dev30, negatives,
    custody: { ...inputs.proof, ...run.receipt.executable, previous: (comparison ?? previous).pins, runId: run.receipt.runId },
    cost: { kind: 'cold CPU, cache off', inferredPages: papers.reduce((n, p) => n + p.vision.inferredPages, 0),
      summedCliWallSeconds: papers.reduce((n, p) => n + p.elapsedSeconds, 0),
      peakRssKiB: Math.max(...papers.map(p => p.peakRssKiB)), papers, protocol: run.receipt.clock } };
}

function checkEvidence(inputs, preceding, receiptSha256, manifest, run, strict, profile, comparison) {
  assert.deepEqual([manifest.schema, manifest.receiptSha256, manifest.inputs], [schema, receiptSha256, inputs.proof]);
  verifyManifest(manifest, inputs, preceding, run.records, strict, run.vision, { lane: profile.lane, comparison });
  return auditAssets(manifest, profile.root);
}

export async function verifyDevGate(pins) {
  return verifyPublicDevGate(pins, v4);
}

export async function verifyPublicDevGate({ receiptSha256, manifestSha256, ledgerSha256 }, profile) {
  const inputs = await devInputs();
  const preceding = precedent(inputs);
  const previous = previousAudit(inputs);
  const comparison = profile.loadComparison?.(inputs);
  const run = await loadRun(inputs, receiptSha256, profile);
  const strict = strictScoring(inputs, preceding, previous, run.records, profile, comparison);
  const manifest = pinnedJson(fromAudit(profile, 'manifest'), manifestSha256);
  const assets = checkEvidence(inputs, preceding, receiptSha256, manifest, run, strict, profile, comparison);
  const ledger = pinnedJson(fromAudit(profile, 'ledger'), ledgerSha256);
  const bound = bindLedger(manifest, manifestSha256, preceding.v3Audit, comparison ?? previous, ledger.reviews, profile.lane);
  assert.deepEqual(ledger, { ...bound, reviews: ledger.reviews });
  return summarize(inputs, previous, run, strict, manifest, ledger,
    { receiptSha256, manifestSha256, ledgerSha256, verifiedPngs: assets }, profile, comparison);
}

export async function runPublicDevGate([mode, arg, ...extra], profile = v4) {
  assert(!extra.length && ((['prepare', 'render', 'finalize'].includes(mode) && arg) || (mode === 'inputs' && !arg)),
    `usage: node ${profile.script ?? 'benchmark/detection-v4/dev-gate.mjs'} inputs | prepare <unique Dev run ID> | render <receipt SHA-256> | finalize <manifest SHA-256>`);
  const inputs = await devInputs();
  const preceding = precedent(inputs);
  const previous = previousAudit(inputs);
  if (mode === 'inputs') {
    await modelHash(inputs);
    console.log(json(inputs.proof));
    return;
  }
  const comparison = profile.loadComparison?.(inputs);
  const evidenceOptions = { root: profile.root, lane: profile.lane, comparison };
  const htmlOptions = { root: profile.root, title: profile.title, comparison: comparison?.lane };
  const build = dirname(dirname(profile.root));
  assert.equal(realpathSync(build), build);
  mkdirSync(dirname(profile.root), { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(dirname(profile.root)), dirname(profile.root));
  mkdirSync(profile.root, { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(profile.root), profile.root);
  if (mode === 'prepare' || mode === 'render') {
    const receiptSha256 = mode === 'prepare' ? await runCli(inputs, arg, profile) : arg;
    if (mode === 'prepare') console.error(`Dev inference complete: ${receiptSha256}`);
    const run = await loadRun(inputs, receiptSha256, profile);
    const strict = strictScoring(inputs, preceding, previous, run.records, profile, comparison);
    write(fromAudit(profile, 'strict'), { schema, receiptSha256, ...strict });
    const manifest = evidence(inputs, preceding, run.records, strict, receiptSha256, run.vision, evidenceOptions);
    const manifestSha256 = write(fromAudit(profile, 'manifest'), manifest);
    const assets = checkEvidence(inputs, preceding, receiptSha256, manifest, run, strict, profile, comparison);
    write(fromAudit(profile, 'queue'), { schema, manifestSha256, ...reviewQueue(manifest, comparison ?? previous, profile.lane) });
    const summary = summarize(inputs, previous, run, strict, manifest, null,
      { receiptSha256, manifestSha256, ledgerSha256: null, verifiedPngs: assets }, profile, comparison);
    write(fromAudit(profile, 'summary'), summary);
    writeHtml(manifest, summary, null, htmlOptions);
    console.log(json({ artifacts: summary.artifacts, gates: summary.gates }));
  } else {
    const manifest = pinnedJson(fromAudit(profile, 'manifest'), arg);
    const receiptSha256 = manifest.receiptSha256;
    const run = await loadRun(inputs, receiptSha256, profile);
    const strict = strictScoring(inputs, preceding, previous, run.records, profile, comparison);
    const assets = checkEvidence(inputs, preceding, receiptSha256, manifest, run, strict, profile, comparison);
    const reviews = JSON.parse(readFileSync(join(profile.root, 'reviews.json')));
    const ledger = { ...bindLedger(manifest, arg, preceding.v3Audit, comparison ?? previous, reviews, profile.lane), reviews };
    const ledgerSha256 = write(fromAudit(profile, 'ledger'), ledger);
    const summary = summarize(inputs, previous, run, strict, manifest, ledger,
      { receiptSha256, manifestSha256: arg, ledgerSha256, verifiedPngs: assets }, profile, comparison);
    write(fromAudit(profile, 'summary'), summary);
    writeHtml(manifest, summary, ledger, htmlOptions);
    console.log(json({ artifacts: summary.artifacts, passed: summary.passed, gates: summary.gates, dev30: summary.dev30 }));
    if (!summary.passed) process.exitCode = 1;
  }
}

if (isEntry(import.meta.url)) await runPublicDevGate(process.argv.slice(2));
