import assert from 'node:assert/strict';
import { join } from 'node:path';
import { digest, isEntry, pin, pinnedJson, readJson, repo, treeHash } from '../detection-v3/custody.mjs';
import { validateVision } from '../detection-v4/dev-inputs.mjs';

const base = join(repo, 'build/v41');
const root = join(base, 'engine-browser');
const layouts = new Map([[4, '复杂长表与表注'], [6, '双语题注、多面板和双栏'], [16, '通栏母图与长图注']]);

function validateProgress(events, pages, index) {
  let last = 0;
  for (const [i, event] of events.entries()) {
    assert.deepEqual([event.page, event.totalPages], [i + 1, pages]);
    assert(Number.isFinite(event.elapsedMs) && event.elapsedMs >= last);
    last = event.elapsedMs;
    assert.equal(event.partialCount, event.partialItems.length);
    assert.equal(event.partialItemsSha256, digest(JSON.stringify(event.partialItems)));
    const actual = index.items.filter(item => item.page === event.page);
    assert.equal(actual.length, event.partialCount);
    for (const [j, partial] of event.partialItems.entries()) {
      const final = actual[j];
      for (const field of ['id', 'kind', 'label', 'page', 'subjectBox', 'captionBox', 'footnoteText', 'footnoteBoxes', 'subpanels', 'confidence']) {
        assert.deepEqual(partial[field], final[field], `stale partial ${field} on page ${event.page}`);
      }
      assert(final.captionText.startsWith(partial.captionText));
    }
  }
}

export function verifyWasm(receiptSha256, id) {
  assert.match(id, /^[a-z\d][a-z\d-]{0,48}$/u);
  const cold = pinnedJson(join(base, 'dev-audit/receipt.local.json'), receiptSha256);
  const dir = join(base, 'wasm', id);
  const run = readJson(join(dir, 'run.json'));
  assert.equal(run.runId, id);
  assert.deepEqual(run.inputs, cold.inputs);
  assert.equal(cold.engineVersion, '4.1.0');
  assert.equal(cold.executable.distSha256, treeHash(join(repo, 'dist')));
  assert.deepEqual(run.papers.map(p => p.paper), [...layouts.keys()]);
  const manifest = pinnedJson(join(root, 'manifest.json'), run.packageSha256);
  assert.deepEqual(manifest, run.package);
  let packageBytes = 0;
  for (const [name, info] of Object.entries(manifest.files)) {
    const bytes = pin(join(root, name), info.sha256);
    assert.equal(bytes.length, info.bytes);
    packageBytes += bytes.length;
  }
  const papers = run.papers.map(({ paper, pages, pdfSha256 }) => {
    const source = cold.papers[paper];
    const folder = join(dir, `paper-${String(paper).padStart(2, '0')}`);
    const receipt = readJson(join(folder, 'receipt.json'));
    assert.deepEqual([receipt.runId, receipt.modelSha256, receipt.packageSha256, receipt.paper, receipt.pdfSha256, receipt.pages],
      [id, cold.executable.modelSha256, run.packageSha256, paper, source.pdfSha256, source.pages]);
    const load = name => pinnedJson(join(folder, `${name}.json`), receipt.files[name].sha256);
    const index = load('index'), progress = load('progress'), abort = load('abort'), visual = load('vision');
    const cpu = pin(join(base, `dev-run-${cold.runId}`, source.index.file), source.index.sha256);
    // Compare the entire API output. No tolerance, suppression, normalization or field selection.
    assert.deepEqual(index, JSON.parse(cpu));
    assert.equal(digest(JSON.stringify(index)), source.index.sha256);
    assert.equal(index.items.length, receipt.items);
    assert(index.items.length > 0);
    assert.match(receipt.environment.userAgent, /Chrome\/\d+/u);
    assert.deepEqual(progress.environment, receipt.environment);
    assert.deepEqual([index.docHash, progress.inputSha256, progress.afterAbortSha256, progress.afterRerunSha256], Array(4).fill(pdfSha256));
    assert.deepEqual([index.engineVersion, index.schemaVersion, index.pages.length, progress.pages.length], ['4.1.0', '1.0', pages, pages]);
    validateVision(visual, pages);
    validateProgress(progress.pages, pages, index);
    assert.deepEqual(progress.pages.map(p => p.detectionCount), visual.map(p => p.length));
    const halfway = Math.floor(pages / 2);
    assert.deepEqual([abort.outcome, abort.reason, abort.sameReason, abort.completedAtRequest, abort.completedAtSettlement, abort.progress.length],
      ['rejected', 'AbortError', true, halfway, halfway, halfway]);
    validateProgress(abort.progress, pages, index);
    assert.deepEqual(abort.progress.map(e => e.partialItemsSha256), progress.pages.slice(0, halfway).map(e => e.partialItemsSha256));
    assert(abort.scheduledMs <= abort.requestedMs && abort.requestedMs <= abort.settledMs);
    assert.equal(abort.abortLatencyMs, abort.settledMs - abort.requestedMs);
    assert.equal(abort.rerunNextPageMs, progress.pages[halfway].elapsedMs - progress.pages[halfway-1].elapsedMs);
    assert(abort.abortLatencyMs < abort.rerunNextPageMs);
    return { paper, layout: layouts.get(paper), pages, items: index.items.length, environment: receipt.environment,
      exact: true, indexSha256: source.index.sha256, pdfSha256, files: receipt.files, elapsedMs: progress.elapsedMs,
      panels: index.items.reduce((n, i) => n + i.subpanels.length, 0), mentions: index.items.reduce((n, i) => n + i.mentions.length, 0),
      progress: progress.pages.map(({ page, elapsedMs, partialCount }) => ({ page, elapsedMs, partialCount })),
      after: halfway, additionalPages: abort.completedAtSettlement - abort.completedAtRequest,
      abortMs: abort.abortLatencyMs, scheduleToSettledMs: abort.settledMs - abort.scheduledMs, nextPageMs: abort.rerunNextPageMs };
  });
  assert(papers.some(row => row.panels > 0));
  return { id, packageSha256: run.packageSha256, packageBytes, entry: manifest.entry, papers, evidence: treeHash(dir) };
}

if (isEntry(import.meta.url)) {
  const { papers } = verifyWasm(...process.argv.slice(2));
  console.log(JSON.stringify(papers.map(({ paper, pages, items, exact, abortMs, additionalPages }) =>
    ({ paper, pages, items, exact, abortMs, additionalPages }))));
}
