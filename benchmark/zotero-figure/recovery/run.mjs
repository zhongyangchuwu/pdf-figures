import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, createReadStream, mkdirSync, openSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { digest, lab, pinned, repo } from '../score/freeze.mjs';
import { geometryModule, inputs, loadBaseline, modes, root, write } from './evidence.mjs';

const here = name => new URL(name, import.meta.url);
const worker = fileURLToPath(here('worker.mjs'));
const clock = () => process.hrtime.bigint();
const seconds = (start, end) => Number(end - start) / 1e9;
const inputsOfProtocol = ['PROTOCOL.md', 'evidence.mjs', 'run.mjs', 'worker.mjs', 'compare.mjs', 'smoke.test.mjs'];
const descends = (base, path) => {
  const rel = relative(base, path);
  return rel && !rel.startsWith('..') && !isAbsolute(rel);
};
const read = (path, sha256) => JSON.parse(pinned(path, sha256));

export function runPaths(runId) {
  assert(/^candidate(?:-[a-z0-9]+)*$/u.test(runId), 'invalid run identity');
  return { result: join(root, runId),
    protocolPath: join(root, `protocol${runId.slice('candidate'.length)}.local.json`) };
}
function treeFingerprint(dir) {
  const files = readdirSync(dir, { recursive: true, withFileTypes: true }).filter(e => !e.isDirectory());
  assert(files.every(e => e.isFile()), 'source or build must not contain special files or symlinks');
  const entries = files.map(e => relative(dir, join(e.parentPath, e.name))).sort();
  return { entries, sha256: digest(JSON.stringify(entries.map(p => [p, digest(readFileSync(join(dir, p)))]))) };
}
function sourceFingerprint() {
  const files = ['package.json', 'package-lock.json', 'tsconfig.json'];
  const src = treeFingerprint(fileURLToPath(new URL('src/', repo))).sha256;
  return digest(JSON.stringify([src, ...files.map(p => [p, digest(readFileSync(new URL(p, repo)))])]));
}

export function fingerprint(path) {
  const dir = realpathSync(path);
  assert(descends(fileURLToPath(new URL('build/', repo)), dir), 'candidate must be an independent build under ignored build/');
  const { entries, sha256 } = treeFingerprint(dir);
  assert(entries.includes('node.js'), 'compile the package Node entry before release');
  return { entry: pathToFileURL(join(dir, 'node.js')).href, sha256 };
}

async function verifyPdf(doc) {
  const path = realpathSync(doc.path);
  assert(path === doc.path && descends(realpathSync(new URL('Vault/dev/', lab)), path), 'not the released public Dev input');
  const hash = createHash('sha256');
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  assert.equal(hash.digest('hex'), doc.sha256, 'released PDF bytes differ');
}

function startWorker(entry, geometry, diagnostics) {
  const fd = openSync(diagnostics, 'wx', 0o600);
  const launched = clock();
  let child;
  try {
    child = spawn(process.execPath, [worker, entry, geometry.href], { stdio: ['pipe', 'pipe', fd] });
  } finally {
    closeSync(fd);
  }
  const closed = new Promise(ok => child.once('close', (code, signal) => ok({ code, signal })));
  let fault;
  child.on('error', e => { fault ??= e; });
  child.stdin.on('error', e => { fault ??= e; });
  const stream = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const lines = stream[Symbol.asyncIterator]();
  const next = async (event, sha256, limit) => {
    let timer;
    try {
      const value = await Promise.race([lines.next(), new Promise((_, reject) => {
        timer = setTimeout(() => reject(Object.assign(new Error(`timeout: ${event}`), { code: 'ETIMEDOUT' })), limit * 1000);
      })]);
      const at = clock();
      if (value.done) throw fault ?? new Error(`worker closed before ${event}`);
      const msg = JSON.parse(value.value);
      assert.deepEqual([msg.event, msg.sha256], [event, sha256]);
      return { at, msg };
    } finally {
      clearTimeout(timer);
    }
  };
  return {
    launched,
    ready: () => next('ready', undefined, 25),
    async run(doc, dir, cold) {
      const request = `${JSON.stringify({ doc, dir })}\n`;
      const sent = clock();
      child.stdin.write(request);
      const native = await next('native', doc.sha256, 15 + 3 * doc.page_count);
      const done = await next('done', doc.sha256, 10);
      const error = native.msg.error ?? done.msg.error;
      return { status: error ? 'error' : 'ok', error,
        native_wall_s: seconds(cold ? launched : sent, native.at), conversion_wall_s: seconds(native.at, done.at) };
    },
    async close(failed = false) {
      child.stdin.end();
      if (failed) child.kill('SIGKILL');
      const force = setTimeout(() => child.kill('SIGKILL'), 3000);
      try { return await closed; } finally { clearTimeout(force); stream.close(); }
    },
  };
}

export async function measure(folder, docs, warmup, entry, geometry) {
  assert(!docs.some(d => d.sha256 === warmup.sha256), 'prewarm must not be scored');
  mkdirSync(folder, { mode: 0o700 });
  const measureMode = async mode => {
    const dir = join(folder, mode);
    mkdirSync(dir, { mode: 0o700 });
    const timedPaper = async (doc, alias, warm = null) => {
      const record = { ...Object.fromEntries(['id', 'sha256', 'page_count'].map(k => [k, doc[k]])),
        status: 'unobserved', native_wall_s: null, conversion_wall_s: null, startup_wall_s: null, outputs: {} };
      const paper = join(dir, alias);
      mkdirSync(paper, { mode: 0o700 });
      let child;
      let reusable = true;
      try {
        if (!warm && mode === 'warm') throw new Error('warm session unavailable');
        child = warm ?? startWorker(entry, geometry, join(paper, 'stderr.log'));
        if (!warm) record.startup_wall_s = seconds(child.launched, (await child.ready()).at);
        Object.assign(record, await child.run(doc, paper, !warm));
        for (const name of record.status === 'ok' ? ['figures.json', 'normalized.json'] : ['normalized.json']) {
          try { record.outputs[name] = digest(readFileSync(join(paper, name))); }
          catch (e) { if (record.status === 'ok' || e.code !== 'ENOENT') throw e; }
        }
      } catch (error) {
        reusable = false;
        record.status = error.code === 'ETIMEDOUT' ? 'timeout' : child ? 'error' : 'unobserved';
        record.error = String(error);
      } finally {
        if (child && (!warm || !reusable)) {
          const exit = await child.close(!reusable);
          if (exit.code !== 0 && record.status === 'ok') Object.assign(record, { status: 'error', error: `worker exit: ${JSON.stringify(exit)}` });
        }
        write(paper, 'receipt.json', record);
      }
      return { record, reusable };
    };
    let warm;
    const rows = [];
    if (mode === 'warm') {
      warm = startWorker(entry, geometry, join(dir, 'worker.stderr.log'));
      try {
        const ready = await warm.ready();
        const pre = await timedPaper(warmup, 'prewarm', warm);
        write(dir, 'prewarm.json', { startup_wall_s: seconds(warm.launched, ready.at), status: pre.record.status });
        if (pre.record.status !== 'ok') {
          if (pre.reusable) await warm.close();
          warm = null;
        }
      } catch (e) {
        await warm.close(true);
        warm = null;
        write(dir, 'prewarm.json', { status: 'error', error: String(e) });
      }
    }
    try {
      for (const [i, doc] of docs.entries()) {
        const alias = String(i).padStart(2, '0');
        const { record, reusable } = await timedPaper(doc, alias, warm);
        rows.push(record);
        if (!reusable) warm = null;
      }
    } finally {
      if (warm) assert.equal((await warm.close()).code, 0, 'warm worker did not exit cleanly');
    }
    return rows;
  };
  const results = {};
  for (const mode of modes) results[mode] = await measureMode(mode);
  return results;
}

async function main([operation, a, b, c, runId = 'candidate', source, ...extra]) {
  assert.equal(extra.length, 0);
  if (operation === 'source' && !a && !b && !c) {
    console.log(sourceFingerprint());
    return;
  }
  if (operation === 'fingerprint' && a && !b && !c) {
    console.log(fingerprint(a).sha256);
    return;
  }
  if (operation === 'seal' && a && !c) {
    loadBaseline(a);
    const id = b ?? 'candidate';
    const { protocolPath } = runPaths(id);
    const files = Object.fromEntries(inputsOfProtocol.map(name => [name, digest(readFileSync(here(name)))]));
    console.log(JSON.stringify({ protocolSha256: write(root, relative(root, protocolPath), { schema: 2, runId: id, baselineSha256: a, files }) }));
    return;
  }
  assert(operation === 'run' && a && b && c && source, 'usage: run.mjs source | fingerprint <compiled-dir> | seal <baseline-sha> <run-id> | run <protocol-sha> <compiled-dir> <released-build-sha> <run-id> <source-sha>');
  const { result, protocolPath } = runPaths(runId);
  const protocol = read(protocolPath, a);
  assert.deepEqual([protocol.schema, protocol.runId], [2, runId]);
  for (const name of inputsOfProtocol) pinned(here(name), protocol.files[name]);
  assert.equal(sourceFingerprint(), source, 'released source changed after compilation');
  loadBaseline(protocol.baselineSha256);
  const build = fingerprint(resolve(b));
  assert.equal(build.sha256, c, 'candidate does not match Main release');
  const { subset } = inputs();
  for (const doc of [...subset.documents, subset.warmup]) await verifyPdf(doc);
  mkdirSync(result, { mode: 0o700 });
  const runtime = { node: process.version, platform: process.platform, arch: process.arch, parallelism: availableParallelism(),
    packageLockSha256: digest(readFileSync(new URL('package-lock.json', repo))) };
  const releaseSha256 = write(result, 'release.json', { schema: 2, runId, protocolSha256: a, build: c, source, runtime });
  const measured = await measure(join(result, 'native'), subset.documents, subset.warmup, build.entry, geometryModule());
  assert.deepEqual(fingerprint(resolve(b)), build, 'compiled files changed during timing');
  assert.equal(sourceFingerprint(), source, 'released source changed during timing');
  const receiptSha256 = write(result, 'receipt.json', { schema: 2, runId, releaseSha256, measured });
  console.log(JSON.stringify({ receiptSha256, status: Object.fromEntries(modes.map(mode => [mode, measured[mode].map(p => p.status)])) }));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) await main(process.argv.slice(2));
