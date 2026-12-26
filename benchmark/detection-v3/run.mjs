import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { availableParallelism } from 'node:os';
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, readdirSync, realpathSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { checkPdfs, coldVisionTiming, contained, defaultModel, digest, fileHash, frozenInputs, identity, isEntry, paperFile,
  pinnedJson, prepareRoot, repo, runPaths, sha, treeHash, writeJson } from './custody.mjs';
import { validateV3, writeScore } from './score.mjs';

const usage = `Run from the pdf-figures checkout (Node 24+, compiled v3 and local model required).
  npm run build
  python3 src/v3/vision.py prepare
  # Optional: set PDF_FIGURES_V3_PYTHON to an existing local Python environment.
  node benchmark/detection-v3/run.mjs --seal [--run formal-v3] [--model build/v3/vision/model.onnx]
  node benchmark/detection-v3/run.mjs --authorize <approved seal SHA-256> [--run formal-v3]

--seal does not run any extractor. Use a new --run ID for each new execution.
The authorization command performs one fresh CLI run per frozen PDF, then scores it.
`;
const files = ['inputs.json', 'custody.mjs', 'run.mjs', 'score.mjs', 'recompute.mjs'];
const cli = join(repo, 'dist/cli.js');
const intervalMs = 500;
const terminal = status => status === 'ok' || status === 'error' || status === 'unobserved';

function benchmarkFiles() {
  return Object.fromEntries(files.map(name => [name, digest(readFileSync(new URL(name, import.meta.url)))]));
}

function dependencyInventory(python) {
  const probe = `
import importlib.metadata as m
import json, shutil, sys
packages = {}
for name in ("onnxruntime", "numpy", "Pillow", "flatbuffers", "packaging", "protobuf"):
    files = m.files(name)
    sizes = [p.size for p in files if p.size is not None] if files is not None else []
    packages[name] = {"version": m.version(name), "recordedBytes": sum(sizes) if sizes else None,
                      "filesWithSize": len(sizes), "inventoryFiles": len(files) if files is not None else None}
print(json.dumps({"executable": sys.executable, "version": sys.version.split()[0], "packages": packages,
                  "poppler": {cmd: shutil.which(cmd) for cmd in ("pdfinfo", "pdftoppm")}}))
`;
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1' };
  return JSON.parse(execFileSync(python, ['-c', probe], { cwd: repo, env, encoding: 'utf8', timeout: 5000 }));
}

async function fingerprint(model, expected, python) {
  const path = realpathSync(resolve(model));
  const build = realpathSync(join(repo, 'build'));
  assert(contained(build, path) && path.endsWith('.onnx'), 'model must be a local ONNX file under build/');
  const sha256 = await fileHash(path);
  assert.equal(sha256, expected, 'model differs from pinned ONNX member');
  assert(existsSync(join(repo, 'dist/v3/index.js')) && existsSync(join(repo, 'dist/v3/vision.js')), 'compile v3 with npm run build before sealing');
  const dependencies = dependencyInventory(python);
  const poppler = Object.fromEntries(await Promise.all(Object.entries(dependencies.poppler).map(async ([name, path]) => {
    assert(path, `missing local Poppler executable: ${name}`);
    return [name, { path, sha256: await fileHash(path), executableBytes: statSync(path).size }];
  })));
  return { files: benchmarkFiles(),
    cli: { path: cli, sha256: await fileHash(cli), distSha256: treeHash(join(repo, 'dist')) },
    sourceSha256: treeHash(join(repo, 'src')),
    config: Object.fromEntries(['package.json', 'package-lock.json', 'tsconfig.json'].map(name =>
      [name, digest(readFileSync(join(repo, name)))])),
    model: { path, sha256, bytes: statSync(path).size },
    dependencies: { ...dependencies, poppler, pythonSha256: await fileHash(dependencies.executable),
      packageSizeBasis: 'Python installed distribution metadata size sum (reported files only; not archive downloads or complete dependency closure)' },
    node: { path: process.execPath, version: process.version, platform: process.platform, arch: process.arch, availableParallelism: availableParallelism() },
    runnerEnvironment: Object.fromEntries(['PATH', 'PYTHONPATH', 'PYTHONHOME', 'PYTHONNOUSERSITE', 'LD_LIBRARY_PATH'].map(key =>
      [key, process.env[key] ?? null])) };
}

function readProc(path) {
  try { return readFileSync(path, 'utf8'); }
  catch (error) {
    // A process may exit between procfs enumeration and reading its live files.
    if (!['ENOENT', 'ESRCH', 'EACCES', 'EPERM'].includes(error.code)) throw error;
    return '';
  }
}

function groupRssKiB(group) {
  let total = 0;
  let measured = 0;
  for (const pid of readdirSync('/proc')) {
    if (!/^\d+$/u.test(pid)) continue;
    const stat = readProc(`/proc/${pid}/stat`);
    const pgrp = stat.slice(stat.lastIndexOf(')') + 2).split(' ', 4)[2];
    if (Number(pgrp) !== group) continue;
    const rss = /^VmRSS:\s+(\d+) kB$/mu.exec(readProc(`/proc/${pid}/status`));
    if (rss) {
      total += Number(rss[1]);
      measured++;
    }
  }
  return measured ? total : null;
}

const groupKill = child => {
  if (!child.pid) return;
  try {
    if (process.platform === 'win32') child.kill('SIGKILL');
    else process.kill(-child.pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
};

async function runPaper(doc, i, folder, runtime, abort) {
  const stdout = paperFile(i, 'figures.json');
  const stderr = paperFile(i, 'stderr.log');
  const out = openSync(join(folder, stdout), 'wx', 0o600);
  let log, child, started;
  const env = { ...process.env, PYTHONDONTWRITEBYTECODE: '1', PDF_FIGURES_V3_PYTHON: runtime.dependencies.executable,
    PDF_FIGURES_V3_VISION_CACHE: '0', PDF_FIGURES_V3_VISION_TIMING: '1' };
  delete env.NODE_OPTIONS;
  delete env.NODE_PATH;
  try {
    log = openSync(join(folder, stderr), 'wx', 0o600);
    started = performance.now();
    child = spawn(process.execPath, [cli, '--pipeline', 'v3', '--model', runtime.model.path, '--', doc.path], {
      cwd: repo, env, detached: process.platform !== 'win32', stdio: ['ignore', out, log],
    });
  } finally {
    closeSync(out);
    if (log !== undefined) closeSync(log);
  }
  const timeoutMs = Math.max(180_000, 15_000 * doc.page_count);
  let samples = 0, peakRssKiB = null, stopped = null, fault = null;
  const stop = reason => { stopped ??= reason; groupKill(child); };
  const interrupt = () => stop('interrupted');
  abort.addEventListener('abort', interrupt, { once: true });
  if (abort.aborted) interrupt();
  const timeout = setTimeout(() => stop('timeout'), timeoutMs);
  const sampler = process.platform === 'linux' && child.pid && existsSync('/proc/self/status') ? setInterval(() => {
    const rss = groupRssKiB(child.pid);
    if (rss !== null) {
      samples++;
      peakRssKiB = Math.max(peakRssKiB ?? 0, rss);
    }
  }, intervalMs) : null;
  child.on('error', error => { fault ??= error.message; });
  let code, signal;
  try {
    [code, signal] = await new Promise(done => child.once('close', (...args) => done(args)));
  } finally {
    clearTimeout(timeout);
    clearInterval(sampler);
    abort.removeEventListener('abort', interrupt);
  }
  const cli_wall_s = (performance.now() - started) / 1000;
  let error = stopped ?? fault ?? (code === 0 ? null : `exit ${code ?? signal}`);
  const bytes = readFileSync(join(folder, stdout));
  const messages = readFileSync(join(folder, stderr));
  let nativeRecords = null, vision = null;
  if (!error) {
    try {
      const records = JSON.parse(bytes);
      validateV3(doc, records);
      nativeRecords = records.length;
    } catch (reason) {
      error = `invalid CLI stdout: ${reason.message}`;
    }
    if (!error) {
      try { vision = coldVisionTiming(messages, doc.page_count); }
      catch (reason) { error = `invalid cold-inference evidence: ${reason.message}`; }
    }
  }
  return { status: error ? 'error' : 'ok', error, code, signal, timeoutMs, cli_wall_s, nativeRecords, vision,
    rssSamples: samples, peakRssKiB,
    stdout: { file: stdout, sha256: digest(bytes) }, stderr: { file: stderr, sha256: digest(messages) } };
}

async function main() {
  const { values } = parseArgs({ options: { help: { type: 'boolean' }, seal: { type: 'boolean' },
    authorize: { type: 'string' }, run: { type: 'string', default: 'formal-v3' }, model: { type: 'string' } } });
  if (values.help) return console.log(usage);
  const { seal, folder } = runPaths(values.run);
  assert(values.seal ? values.authorize === undefined : sha(values.authorize), `formal execution requires the approved seal SHA-256\n${usage}`);
  const { documents, frozen, frozenSha256 } = frozenInputs();
  const authorized = values.seal ? null : pinnedJson(seal, values.authorize);
  const runtime = await fingerprint(values.model ?? authorized?.runtime.model.path ?? defaultModel, frozen.modelSha256,
    process.env.PDF_FIGURES_V3_PYTHON || authorized?.runtime.dependencies.executable || 'python3');
  const receiptBase = { schema: 1, runId: values.run, frozenSha256, phase: 'fresh-cli-no-cache' };
  const sealed = { ...receiptBase, runtime, documents: documents.map(identity) };
  if (authorized) assert.deepEqual(sealed, authorized, 'code, model, inputs, run or environment differ from the released seal');
  await checkPdfs(documents, true);
  prepareRoot();
  if (values.seal) {
    return console.log(JSON.stringify({ runId: values.run, seal, sha256: writeJson(seal, sealed), counts: frozen.counts }));
  }

  mkdirSync(folder, { mode: 0o700 }); // An existing attempt is never resumed or overwritten.
  const abort = new AbortController();
  const interrupt = () => abort.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  const papers = [];
  const started = new Date().toISOString();
  try {
    for (const [i, doc] of documents.entries()) {
      const { id, sha256, page_count } = doc;
      const terminal = abort.signal.aborted ? { status: 'unobserved', error: 'interrupted before launch', cli_wall_s: null } :
        await runPaper(doc, i, folder, runtime, abort.signal);
      const paper = { id, sha256, page_count, ...terminal };
      papers.push(paper);
      writeJson(join(folder, paperFile(i, 'receipt.json')), paper);
      console.log(JSON.stringify({ runId: values.run, paper: i + 1, of: documents.length, pages: page_count,
        status: paper.status, seconds: paper.cli_wall_s }));
    }
  } finally {
    process.removeListener('SIGINT', interrupt);
    process.removeListener('SIGTERM', interrupt);
  }
  assert(papers.every(row => terminal(row.status)));
  const receiptSha256 = writeJson(join(folder, 'receipt.local.json'), { ...receiptBase, sealSha256: values.authorize,
    started, ended: new Date().toISOString(), interrupted: abort.signal.aborted, papers,
    resourceProtocol: { rss: 'peak of sampled Linux CLI process-group RSS sum; shared pages may be counted multiple times',
      intervalMs, pss: 'not measured', runnerAndAudit: 'not included' },
    clockProtocol: 'new CLI process per PDF: spawn through exit and raw stdout completion; includes fresh model inference, excludes input verification, hashing, scoring, renders and OS cache clearing' });
  console.log(JSON.stringify({ runId: values.run, receiptSha256 }));
  assert.deepEqual(await fingerprint(runtime.model.path, frozen.modelSha256, runtime.dependencies.executable), runtime,
    'runtime changed during execution');
  const report = await writeScore(values.run, receiptSha256);
  console.log(JSON.stringify(report));
  if (papers.some(p => p.status !== 'ok')) process.exitCode = 1;
}

if (isEntry(import.meta.url)) await main();
