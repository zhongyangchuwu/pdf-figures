import assert from 'node:assert/strict';
import { lstatSync, realpathSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { local, pinned, repo, sha, writeLocal } from './freeze.mjs';
import { layoutWitnesses, scope, timingSummary } from './native.mjs';
import { comparePaired, scorePaper, semantic, summarize } from './score.mjs';

const phases = ['first', 'cached-png-reanalysis'];
const kinds = new Set(['figure', 'table', 'formula']);
const pngMagic = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
const geo = region => [{ page: region.pageIndex, rect: region.rect }];
const key = ({ libraryID, attachmentKey }) => JSON.stringify([libraryID, attachmentKey]);
const identity = ({ id, sha256, page_count }) => [id, sha256, page_count];

function contained(root, rel) {
  assert(typeof rel === 'string' && rel && !rel.startsWith('/') && !rel.split('/').includes('..'), `bad relative path: ${rel}`);
  const path = resolve(root, rel);
  assert.equal(realpathSync(path), path, `symlinked evidence: ${rel}`);
  assert(lstatSync(path).isFile(), `not a regular evidence file: ${rel}`);
  return path;
}

function records(root, expected) {
  const raw = pinned(contained(root, 'records.sha256'), expected).toString().trimEnd().split('\n');
  const hashes = new Map();
  for (const line of raw) {
    const match = /^([a-f0-9]{64}) [ *](.+)$/u.exec(line);
    assert(match, 'malformed runner digest list');
    const rel = match[2].replace(/^\.\//u, '');
    assert(!hashes.has(rel), 'duplicate runner receipt');
    hashes.set(rel, match[1]);
  }
  const bytes = rel => pinned(contained(root, rel), hashes.get(rel));
  return { hashes, bytes, json: rel => JSON.parse(bytes(rel)) };
}

// No region candidate is ever upgraded to emitted output. Resolve only native
// committed result IDs present in this phase's stored manifest and PNG receipt.
export function normalizePlugin(doc, events, nativeResults, pngFor) {
  const pages = Array.from({ length: doc.page_count }, (_, page) => ({ page, status: 'unobserved', nativeStatus: null }));
  const objects = [], review_only_objects = [], candidates = [], unresolved = [];
  const usedPages = new Set(), usedIds = new Set();
  const persisted = new Map(nativeResults.map(r => [r.id, r]));
  assert.equal(persisted.size, nativeResults.length);
  const opened = events.filter(e => e.type === 'attachment-open');
  assert(opened.length <= 1);
  if (opened.length) assert.equal(opened[0].pageCount, doc.page_count);
  for (const e of events.filter(e => e.type === 'page')) {
    assert(Number.isInteger(e.pageIndex) && pages[e.pageIndex] && !usedPages.has(e.pageIndex), 'duplicate/invalid physical page');
    usedPages.add(e.pageIndex);
    const page = pages[e.pageIndex];
    const status = { analyzed: 'ok', skipped: 'filtered', failed: 'error', aborted: 'error' }[e.status];
    assert(status, `unrecognized plugin page outcome: ${e.status}`);
    Object.assign(page, { status, nativeStatus: e.status, reason: e.reason ?? null, cache: e.cache ?? null,
      detectionRan: e.detectionRan ?? null, error: e.error ?? null, traceSequence: e.sequence,
      regionCount: e.regions?.length ?? null, localRejections: (e.localRejections ?? []).map(r => r.reason) });
    for (const d of e.decisions ?? []) {
      if (!d.result) {
        candidates.push({ page: e.pageIndex, sequence: e.sequence, nativeId: d.nativeId, status: d.status, kind: d.kind, subject: d.subject, caption: d.caption });
        continue;
      }
      const stored = persisted.get(d.result.id);
      assert(stored && !usedIds.has(stored.id), 'native result missing/duplicate in manifest');
      usedIds.add(stored.id);
      for (const field of ['id', 'imageFile', 'rect', 'pageIndex', 'kind', 'tag', 'comment']) {
        assert.deepEqual(stored[field], d.result[field], `trace/native result differ: ${field}`);
      }
      assert.equal(d.result.pageIndex, e.pageIndex);
      assert(kinds.has(d.kind) && stored.kind === d.kind && d.result.kind === d.kind);
      const png = pngFor(stored, d);
      const o = { id: stored.id, kind: d.kind, page: e.pageIndex, body_parts: d.subject ? geo(d.subject) : [],
        captions: d.caption ? [{ id: d.caption.id, text: d.caption.text ?? null, parts: geo(d.caption) }] : [], png,
        provenance: { traceSequence: e.sequence, subject: d.subject, footer: d.footnote, detectedCrop: d.detectedCrop,
          renderCrop: d.renderCrop, raster: d.raster, nativeResult: d.result, status: d.status } };
      (o.kind === 'formula' ? review_only_objects : objects).push(o);
    }
    if (page.status === 'ok' && !(e.decisions ?? []).some(d => d.result) && !e.unboundResultIds?.length) page.status = 'empty';
  }
  for (const result of nativeResults) {
    if (usedIds.has(result.id)) continue;
    const png = pngFor(result, null);
    // Manifest output exists, but no observed native endpoints support scoring.
    unresolved.push({ id: result.id, page: result.pageIndex, kind: result.kind, png });
    if (kinds.has(result.kind) && result.kind === 'formula') {
      review_only_objects.push({ id: result.id, page: result.pageIndex, kind: result.kind, png, body_parts: [], captions: [],
        provenance: { status: 'unbound-manifest-result' } });
    } else if (result.kind === 'figure' || result.kind === 'table') {
      objects.push({ id: result.id, page: result.pageIndex, kind: result.kind, png, body_parts: [], captions: [],
        provenance: { status: 'unbound-manifest-result' } });
    }
    if (pages[result.pageIndex]?.status === 'empty') pages[result.pageIndex].status = 'ok';
  }
  const starts = events.filter(e => e.type === 'attachment-start'), finishes = events.filter(e => e.type === 'attachment-finish');
  assert(starts.length <= 1 && finishes.length <= 1);
  const ended = finishes[0];
  const begin = starts[0];
  if (ended) assert(begin && ['completed', 'failed', 'aborted'].includes(ended.status));
  const ms = ended && begin ? ended.timestampMs - begin.timestampMs : null;
  return { id: doc.id, sha256: doc.sha256, pages, objects, review_only_objects,
    formulas: review_only_objects.filter(o => o.kind === 'formula').map(({ id, page, png }) => ({ id, page, png })),
    unpaired_captions: [], candidates, unresolved, flags: [], error: ended?.error ?? null,
    terminal: ended?.status ?? (begin ? 'no-terminal' : 'unobserved'), attachment_wall_s: Number.isFinite(ms) && ms > 0 ? ms / 1000 : null };
}

function readPhase(phase, record, imports, root) {
  const hasBatch = record.hashes.has(`${phase}.json`);
  const hasTrace = record.hashes.has(`${phase}.trace.json`);
  const batch = hasBatch ? record.json(`${phase}.json`) : null;
  const trace = hasTrace ? record.json(`${phase}.trace.json`) : [];
  assert(Array.isArray(trace));
  if (batch) {
    assert.equal(batch.phase, phase);
    assert.deepEqual(batch.outputs.map(o => [key(o), identity(o)]), imports.map(o => [key(o), identity(o)]));
  }
  assert(batch?.status !== 'ok' || hasTrace, 'no trace in successful phase');
  const known = new Set(imports.map(key));
  const events = new Map();
  const batchIds = new Set();
  let prev = 0;
  for (const e of trace) {
    assert(e.schemaVersion === 1 && Number.isInteger(e.sequence) && e.sequence > prev && Number.isFinite(e.timestampMs));
    prev = e.sequence;
    assert(e.type !== 'trace-error', 'instrumentation emitted a trace error');
    if (e.batchId !== null) batchIds.add(e.batchId);
    if (!e.type.startsWith('attachment-') && e.type !== 'page') continue;
    const name = key(e);
    assert(known.has(name), 'trace contains out-of-scope document');
    const list = events.get(name);
    if (list) list.push(e);
    else events.set(name, [e]);
  }
  assert(batchIds.size <= 1, 'traces from multiple batch invocations');
  const projections = imports.map((doc, i) => {
    const rel = batch?.outputs[i].manifest ?? null;
    assert(!rel || rel === `outputs/${phase}/${doc.id}/manifest.json`);
    const manifest = rel ? record.json(rel) : { results: [] };
    assert(Array.isArray(manifest.results));
    if (rel) assert.deepEqual([manifest.libraryID, manifest.attachmentKey], [doc.libraryID, doc.attachmentKey]);
    const pngFor = (stored, decision) => {
      const file = stored.imageFile;
      assert(typeof stored.id === 'string' && !/[\/\\]/u.test(stored.id) && file === `images/${stored.id}.png`);
      if (decision) assert.equal(decision.result.imagePath, `/run/data/zotero-figure/results/${doc.libraryID}/${doc.attachmentKey}/${file}`);
      const found = `${dirname(rel)}/${file}`;
      const image = record.bytes(found);
      assert(image.subarray(0, pngMagic.length).equals(pngMagic), 'not an actual PNG');
      if (decision?.writtenImage) {
        assert.deepEqual(decision.writtenImage, { resultId: stored.id, imageFile: file, byteLength: image.length });
      }
      return { path: resolve(root, found), sha256: record.hashes.get(found) };
    };
    return normalizePlugin(doc, events.get(key(doc)) ?? [], manifest.results, pngFor);
  });
  return { batch: batch && { terminal: batch.status, elapsedMs: batch.elapsedMs, succeeded: batch.succeeded ?? null, failed: batch.failed ?? null }, projections };
}

export function authorizedRun(name, authSha256) {
  assert(/^[a-z0-9_-]+\.json$/iu.test(name) && name !== 'score-seal.json');
  const auth = JSON.parse(pinned(new URL(name, local), authSha256));
  assert(auth.schema === 1 && /^[a-z0-9_-]+$/iu.test(auth.run) && sha(auth.runnerSealSha256) && sha(auth.recordsSha256));
  const seal = JSON.parse(pinned(new URL('score-seal.json', local), auth.scoreSealSha256));
  for (const [name, hash] of Object.entries(seal.files)) {
    assert(/^[a-z0-9.-]+$/iu.test(name));
    pinned(new URL(name, import.meta.url), hash);
  }
  const { subset, docs } = scope(seal.subsetSha256, seal.labelsSha256);
  const native = JSON.parse(pinned(new URL('native.geometry.local.json', local), seal.nativeGeometrySha256));
  const root = fileURLToPath(new URL(`build/zotero-figure/run/${auth.run}`, repo));
  assert.equal(realpathSync(root), root);
  const runner = JSON.parse(pinned(contained(root, 'seal.json'), auth.runnerSealSha256));
  assert.deepEqual([runner.runID, runner.trace, runner.zoteroVersion, runner.pluginVersion, runner.sha256.input,
    runner.sha256.stockXpi, runner.sha256.model], [auth.run, true, '9.0.3', '1.0.9', seal.subsetSha256,
    '14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9',
    '6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac']);
  const record = records(root, auth.recordsSha256);
  const plan = record.json('plan.json');
  assert.equal(plan.mode, 'formal');
  assert.equal(plan.trace, true);
  assert.deepEqual(plan.documents.map(identity), subset.documents.map(identity));
  const imported = record.json('imports.json');
  assert.equal(imported.pluginVersion, '1.0.9');
  assert.equal(imported.zoteroVersion, '9.0.3');
  const imports = imported.documents;
  assert.deepEqual(imports.map(identity), subset.documents.map(identity));
  assert.equal(new Set(imports.map(key)).size, imports.length);
  return { docs, native, root, record, imports, run: auth.run, recordsSha256: auth.recordsSha256 };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  assert.equal(process.argv.length, 4, 'usage: node plugin.mjs <local Main authorization filename> <authorization SHA>');
  const [name, authSha256] = process.argv.slice(2);
  const { docs, native, root, record, imports, run, recordsSha256 } = authorizedRun(name, authSha256);
  const layouts = layoutWitnesses(docs).selected;
  const phaseReports = {};
  let first, reviewInputSha256;
  for (const [i, phase] of phases.entries()) {
    const { batch, projections } = readPhase(phase, record, imports, root);
    const bySha = new Map(projections.map(p => [p.sha256, p]));
    const papers = docs.map(d => scorePaper(d, bySha.get(d.sha256), layouts));
    const timings = projections.map((p, paper) => ({ paper, page_count: imports[paper].page_count,
      status: p.terminal === 'completed' && p.pages.every(r => r.status !== 'unobserved' && r.status !== 'error') ? 'ok' : p.terminal === 'completed' ? 'partial' : p.terminal,
      attachment_wall_s: p.attachment_wall_s }));
    if (i === 0) {
      first = projections;
      const documents = projections.map((p, index) => {
        const filename = `plugin.first.paper-${String(index).padStart(2, '0')}.local.json`;
        return { pdfSha256: p.sha256, status: timings[index].status, projection: {
          path: `score/${filename}`, sha256: writeLocal(filename, p) } };
      });
      reviewInputSha256 = writeLocal('plugin.first.review-input.local.json', { runDirectory: run,
        formalReceipt: { path: `run/${run}/records.sha256`, sha256: recordsSha256 }, documents });
    }
    const normSha256 = writeLocal(`plugin.${phase}.normalized.local.json`, { authSha256, run: root, documents: projections });
    const geometrySha256 = writeLocal(`plugin.${phase}.geometry.local.json`, { normSha256, papers });
    const summary = summarize(papers);
    phaseReports[phase] = { geometrySha256, metrics: summary, comparisonToFrozenNative: comparePaired(native.modes[i === 0 ? 'cold' : 'warm'], papers),
      phaseReceipt: batch, timing: timingSummary(timings, ['attachment_wall_s']), papers: timings,
      unboundManifestRows: projections.reduce((n, p) => n + p.unresolved.length, 0),
      traceDiagnostics: {
        physicalPageOutcomes: Object.fromEntries([...Map.groupBy(projections.flatMap(p => p.pages), p => p.nativeStatus ?? 'unobserved')]
          .map(([name, pages]) => [name, pages.length])),
        cache: Object.fromEntries([...Map.groupBy(projections.flatMap(p => p.pages), p => p.cache ?? 'not-observed')]
          .map(([name, pages]) => [name, pages.length])),
        notPersistedCandidates: projections.reduce((n, p) => n + p.candidates.length, 0),
      } };
    if (i === 1) {
      const warm = new Map(projections.map(p => [p.sha256, p]));
      const comparable = first.filter(p => p.terminal === 'completed' && warm.get(p.sha256).terminal === 'completed');
      phaseReports[phase].endpointParityToFirst = { papers: comparable.length, matched: comparable.filter(p =>
        JSON.stringify(semantic(p)) === JSON.stringify(semantic(warm.get(p.sha256)))).length };
    }
  }
  console.log(JSON.stringify({ reviewInputSha256, summarySha256: writeLocal('plugin.summary.json', { authSha256,
    clockComparableToNative: false, phases: phaseReports }) }));
}
