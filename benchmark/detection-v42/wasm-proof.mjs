import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { digest, isEntry, paperFile, writeJson } from '../detection-v3/custody.mjs';
import { devInputs, model, modelHash, validateVision } from '../detection-v4/dev-inputs.mjs';
import { buildRoot, engineVersion, readBrowserPackage } from './package-browser.mjs';
import { startWasmServer } from './wasm-server.mjs';

const selection = [4, 6, 16]; // Zero-based frozen public Dev order, identical to the v4.1 browser check.
const v42 = { buildRoot, engineVersion };
const schema = 1;

function runDirectory(id, release) {
  assert(/^[a-z\d][a-z\d-]{0,48}$/u.test(id), 'Expected a run ID of lowercase letters, digits, or hyphens');
  return join(release.buildRoot, 'wasm', id);
}

function readLocal(path) {
  assert.equal(realpathSync(path), path, `Expected a local evidence file: ${path}`);
  return readFileSync(path);
}

async function loadContext(release) {
  const { buildRoot, engineVersion } = release;
  const { members, metadata } = readBrowserPackage(release);
  const inputs = await devInputs();
  const modelSha256 = await modelHash(inputs);
  const papers = selection.map(paper => {
    const doc = inputs.documents[paper];
    assert(doc && doc.page_count > 1, `Dev paper ${paper} must be multipage`);
    const info = { paper, key: String(paper).padStart(2, '0'), pdfSha256: doc.sha256, pages: doc.page_count,
      inputBytes: statSync(doc.path).size, modelSha256, packageSha256: metadata.manifestSha256 };
    const file = `dev-run-candidate/${paperFile(paper, 'index.json')}`;
    const cli = readLocal(join(buildRoot, file));
    const index = JSON.parse(cli);
    checkIndex(index, info, file, engineVersion);
    const cpu = { file, fileSha256: digest(cli), indexSha256: digest(JSON.stringify(index)) };
    return { info, cpu, index, path: doc.path };
  });
  assert.equal(new Set(papers.map(paper => paper.info.pdfSha256)).size, selection.length, 'Expected distinct public PDFs');
  return { members, metadata, inputs: inputs.proof, modelSha256, papers };
}

function checkIndex(index, info, source, engineVersion) {
  assert.deepEqual([index.schemaVersion, index.engineVersion, index.docHash], ['1.0', engineVersion, info.pdfSha256], source);
  assert.deepEqual(index.pages.map(({ page }) => page), Array.from({ length: info.pages }, (_, i) => i + 1), source);
  assert(Array.isArray(index.items) && index.items.length > 0 && index.items.every(item =>
    Number.isInteger(item.page) && item.page > 0 && item.page <= info.pages), `${source}: invalid indexed items`);
}

function checkProgress(events, length, pages, indexedItems) {
  assert.equal(events.length, length, 'Incomplete per-page progress');
  let previous = 0;
  for (const [i, event] of events.entries()) {
    assert.deepEqual([event.page, event.totalPages], [i + 1, pages]);
    assert(Number.isFinite(event.elapsedMs) && event.elapsedMs >= previous, 'Invalid progress timings');
    previous = event.elapsedMs;
    assert.equal(event.partialItemsSha256, digest(JSON.stringify(event.partialItems)), 'Progress payload digest mismatch');
    assert.equal(event.partialItems.length, indexedItems[i].length, `Wrong partial item count on page ${i + 1}`);
    for (const [j, partial] of event.partialItems.entries()) {
      const final = indexedItems[i][j];
      for (const field of ['id', 'page', 'kind', 'label', 'subjectBox', 'captionBox', 'footnoteBoxes', 'footnoteText', 'confidence']) {
        assert.deepEqual(partial[field], final[field], `Stale ${field} in page ${i + 1} progress`);
      }
      // A later page may extend a legend; linking and final flags also happen after progress.
      assert(final.captionText.startsWith(partial.captionText));
      assert.equal(partial.subpanels.length, final.subpanels.length);
      for (const [k, panel] of partial.subpanels.entries()) {
        const complete = final.subpanels[k];
        assert.deepEqual([panel.label, panel.box], [complete.label, complete.box]);
        assert(complete.captionText.startsWith(panel.captionText));
      }
    }
  }
}

function runMetadata(id, context) {
  return { schema, id, engineVersion: context.metadata.manifest.engineVersion, backend: 'chromium-wasm', package: context.metadata,
    modelSha256: context.modelSha256, inputs: context.inputs,
    papers: context.papers.map(({ info, cpu }) => ({ ...info, cpu })) };
}

function evaluate(root, run, runSha256, context) {
  const { engineVersion } = context.metadata.manifest;
  const papers = context.papers.map(({ info, cpu, index: cli }) => {
    const file = paperFile(info.paper, 'browser.json');
    const payload = readLocal(join(root, file));
    const { schema: evidenceSchema, transfers, result } = JSON.parse(payload);
    assert.equal(evidenceSchema, schema);
    for (const [key, value] of Object.entries(info)) assert.equal(result[key], value, `Dev paper ${info.key} · ${key}`);
    for (const key of ['pdf', 'model', 'wasm']) {
      assert(Number.isInteger(transfers[key]) && transfers[key] > 0, `No completed browser ${key} transfer for ${info.key}`);
    }
    const { index, environment, progress, abort, vision, elapsedMs } = result;
    checkIndex(index, info, file, engineVersion);
    assert.match(environment.userAgent, /(?:Headless)?Chrome\/\d+/u, 'Expected real Chromium');
    assert.equal(environment.secureContext, true);
    assert.equal(environment.crossOriginIsolated, false);
    assert.deepEqual([result.inputSha256, result.afterAbortSha256, result.afterReopenSha256], Array(3).fill(info.pdfSha256));
    const browserIndexSha256 = digest(JSON.stringify(index));
    assert.equal(result.indexSha256, browserIndexSha256, `Browser-reported index digest for Dev paper ${info.key}`);
    // Compare full index, in original field/array order. No filtering, normalization or numeric tolerance.
    assert.equal(browserIndexSha256, cpu.indexSha256, `Whole-index CPU/WASM SHA-256 mismatch for Dev paper ${info.key}`);
    assert.deepEqual(index, cli, `Whole-index CPU/WASM mismatch for Dev paper ${info.key}`);
    validateVision(vision, info.pages);
    const items = Array.from({ length: info.pages }, () => []);
    for (const item of index.items) items[item.page - 1].push(item);
    checkProgress(progress, info.pages, info.pages, items);
    assert(Number.isFinite(elapsedMs) && elapsedMs >= progress.at(-1).elapsedMs);
    const halfway = Math.floor(info.pages / 2);
    assert.deepEqual([abort.outcome, abort.reason, abort.sameReason, abort.afterPage, abort.completedAtRequest, abort.completedAtSettlement],
      ['rejected', 'AbortError', true, halfway, halfway, halfway]);
    checkProgress(abort.progress, halfway, info.pages, items);
    assert.deepEqual(abort.progress.map(event => event.partialItemsSha256),
      progress.slice(0, halfway).map(event => event.partialItemsSha256), 'Abort probe and reopened progress differ');
    const timings = [abort.progress.at(-1).elapsedMs, abort.scheduledMs, abort.requestedMs, abort.settledMs];
    assert(timings.every((value, i) => Number.isFinite(value) && (!i || value >= timings[i - 1])), 'Invalid abort timings');
    assert.equal(abort.latencyMs, abort.settledMs - abort.requestedMs);
    return { paper: info.paper, pdfSha256: info.pdfSha256, pages: info.pages, items: index.items.length,
      exact: true, cpuIndexSha256: cpu.indexSha256, browserIndexSha256, evidence: { file, sha256: digest(payload) },
      environment, transfers, progressPages: progress.length, elapsedMs, abortAfterPage: halfway, abortLatencyMs: abort.latencyMs,
      additionalPages: abort.completedAtSettlement - abort.completedAtRequest,
      reopenNextPageMs: progress[halfway].elapsedMs - progress[halfway - 1].elapsedMs };
  });
  return { schema, id: run.id, engineVersion, backend: run.backend, runSha256,
    entry: run.package.manifest.entry, manifestSha256: run.package.manifestSha256, zipSha256: run.package.zipSha256,
    modelSha256: run.modelSha256, papers };
}

export async function driveChromium(server, root, executable, timeoutMs) {
  const profile = mkdtempSync(join(root, '.chromium-'));
  const log = join(root, 'chromium.log');
  const signals = ['SIGINT', 'SIGTERM'];
  const interrupted = Promise.withResolvers();
  const interrupt = signal => interrupted.reject(new Error(`Chromium WASM proof interrupted by ${signal}`));
  let child, closed, timer;
  try {
    const fd = openSync(log, 'wx', 0o600);
    try {
      child = spawn(executable, ['--headless', `--user-data-dir=${profile}`, '--no-first-run', '--no-default-browser-check',
        '--disable-background-networking', '--proxy-server=direct://',
        ...(process.env.V42_CHROMIUM_NO_SANDBOX === '1' ? ['--no-sandbox'] : []), server.url],
      { stdio: ['ignore', fd, fd] });
    } finally {
      closeSync(fd);
    }
    let spawnError;
    child.once('error', error => { spawnError = error; });
    closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
    for (const signal of signals) process.once(signal, interrupt);
    const deadline = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error(`Chromium evidence timed out after ${timeoutMs} ms; see ${log}`)), timeoutMs);
    });
    await Promise.race([server.finished, interrupted.promise, deadline, closed.then(({ code, signal }) => {
      throw new Error(`Chromium closed before completing the evidence run (${spawnError?.message ?? signal ?? code}); see ${log}`);
    })]);
  } finally {
    clearTimeout(timer);
    for (const signal of signals) process.removeListener(signal, interrupt);
    if (child && child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    if (closed) {
      const force = setTimeout(() => child.kill('SIGKILL'), 2000);
      try { await closed; } finally { clearTimeout(force); }
    }
    rmSync(profile, { recursive: true, force: true });
  }
}

export async function runWasm(id = 'local', release = v42) {
  const output = join(release.buildRoot, 'wasm');
  const root = runDirectory(id, release);
  const executable = process.env.V42_CHROMIUM ?? '/usr/sbin/chromium';
  const timeoutMs = Number(process.env.V42_WASM_TIMEOUT_MS ?? 900_000);
  assert(Number.isInteger(timeoutMs) && timeoutMs > 0 && timeoutMs <= 2_147_483_647, 'Invalid V42_WASM_TIMEOUT_MS');
  const context = await loadContext(release);
  mkdirSync(output, { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(output), output, 'Expected local WASM evidence root');
  mkdirSync(root, { mode: 0o700 });
  const run = runMetadata(id, context);
  const runSha256 = writeJson(join(root, 'run.json'), run);
  const server = await startWasmServer({ papers: context.papers, members: context.members, modelPath: model,
    record(info, result, transfers) {
      writeJson(join(root, paperFile(info.paper, 'browser.json')), { schema, transfers, result });
    } });
  try {
    await driveChromium(server, root, executable, timeoutMs);
  } finally {
    await server.close();
  }
  const proof = evaluate(root, run, runSha256, context);
  const proofSha256 = writeJson(join(root, 'proof.json'), proof);
  return { directory: root, proofSha256, ...proof };
}

export async function verifyWasm(id = 'local', release = v42) {
  const root = runDirectory(id, release);
  const runBytes = readLocal(join(root, 'run.json'));
  const run = JSON.parse(runBytes);
  const context = await loadContext(release);
  assert.deepEqual(run, runMetadata(id, context), 'Run inputs, CPU pins, or package changed');
  const proof = evaluate(root, run, digest(runBytes), context);
  const proofBytes = readLocal(join(root, 'proof.json'));
  assert.deepEqual(proof, JSON.parse(proofBytes), 'Stored proof differs from the offline re-evaluation');
  return { directory: root, proofSha256: digest(proofBytes), ...proof };
}

if (isEntry(import.meta.url)) {
  const [action, id, ...extra] = process.argv.slice(2);
  assert((action === 'run' || action === 'verify') && !extra.length,
    'Usage: node benchmark/detection-v42/wasm-proof.mjs run|verify [RUN_ID]');
  console.log(JSON.stringify(await (action === 'run' ? runWasm(id) : verifyWasm(id))));
}
