import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { contained, digest, isEntry, paperFile, pin, pinnedJson, readJson, repo, sha, treeHash, writeJson }
  from '../detection-v3/custody.mjs';

const schema = 1;
const engineVersion = '4.1.0';
const root = join(repo, 'build/v41/memory');
const archived = '4.0.0';
const archive = join(repo, 'build/v41/base');
const model = join(repo, 'build/v4/vision/model.onnx');
const baseline = {
  file: 'build/v4/performance/track-c/summary.json',
  sha256: '4370122038922ceffd9562362a30109855338bf7614a7e41792642988982bda5',
};
const protocol = {
  runtime: 'Fresh Linux Node child; one CPU engine; same DISABLE_SYSTEM_FONTS_LOAD=1 as the CLI; public order, cache off; no priming or forced GC.',
  timing: 'Per-paper time includes PDF read/hash, all pages, document teardown and the three CLI-format output writes.',
  rss: 'Linux /proc/self/status VmRSS and VmHWM in KiB; the final VmHWM includes import, initialization, all scans, output writes and engine close.',
  baseline: 'Historical warm used a synthetic primer, cache writes/reopen and getrusage maxRSS. Raw KiB are shown side by side, not treated as controlled deltas.',
};

function runId(id) {
  assert(typeof id === 'string' && /^[a-z0-9][a-z0-9_-]{0,63}$/u.test(id), 'invalid memory run ID');
  return id;
}

function artifactNames(paper) {
  return { stdout: paperFile(paper, 'figures.json'), index: paperFile(paper, 'index.json'), evidence: paperFile(paper, 'vision.json') };
}

function select(documents, paper) {
  assert.equal(documents.length, 17);
  assert.equal(documents.reduce((count, doc) => count + doc.page_count, 0), 355);
  const specs = documents.map((doc, i) => ({ paper: i, path: doc.path, pdfSha256: doc.sha256, pages: doc.page_count }));
  if (paper === null) return specs;
  assert(Number.isInteger(paper) && paper >= 0 && paper < specs.length, '--paper must be a public manifest ordinal (0–16)');
  return [specs[paper]];
}

function coldReceipt(reference, inputs, executable, specs, version) {
  if (reference === null) return undefined;
  const build = version === archived ? 'build/v4' : 'build/v41';
  const coldRoot = join(repo, build, 'dev-audit');
  const file = resolve(repo, reference.file);
  assert(contained(coldRoot, file) && realpathSync(file) === file, 'cold receipt must be under the matching public Dev audit root');
  const receipt = pinnedJson(file, reference.sha256);
  assert.deepEqual(receipt.executable, executable, 'cold receipt belongs to a different executable');
  assert.deepEqual(receipt.inputs, inputs, 'cold receipt belongs to different inputs');
  assert.equal(receipt.papers.length, inputs.pdfsVerified);
  const dir = join(repo, build, `dev-run-${runId(receipt.runId)}`);
  assert.equal(realpathSync(dir), dir);
  for (const { paper, pdfSha256, pages } of specs) {
    const row = receipt.papers[paper];
    assert.deepEqual([row.paper, row.pdfSha256, row.pages], [paper, pdfSha256, pages]);
    assert.deepEqual([row.vision.cache, row.vision.backend, row.vision.pages, row.vision.inferredPages], ['off', 'cpu', pages, pages]);
    for (const [kind, name] of Object.entries(artifactNames(paper))) {
      assert.equal(row[kind].file, name);
      const path = join(dir, name);
      assert.equal(realpathSync(path), path);
      pin(path, row[kind].sha256);
    }
  }
  return receipt;
}

function snapshot(start) {
  const status = readFileSync('/proc/self/status', 'utf8');
  const rss = /^VmRSS:\s+(\d+) kB$/mu.exec(status);
  const hwm = /^VmHWM:\s+(\d+) kB$/mu.exec(status);
  assert(rss && hwm, 'Linux process RSS/high-water fields are not available');
  const { heapUsed, external, arrayBuffers } = process.memoryUsage();
  return { elapsedMs: performance.now() - start, rssKiB: Number(rss[1]), highWaterKiB: Number(hwm[1]), heapUsed, external, arrayBuffers };
}

// Only this child owns the CPU session. It does not load the Dev audit or cold evidence.
async function collect({ id, specs, version }) {
  assert.equal(process.platform, 'linux', 'the memory protocol requires Linux /proc');
  const start = performance.now();
  const initial = snapshot(start);
  const dir = join(root, runId(id));
  assert.equal(realpathSync(dir), dir);
  const vault = realpathSync(join(repo, '../figure-lab/Vault/dev'));
  for (const { path } of specs) assert(contained(vault, path) && realpathSync(path) === path);
  const entry = version === archived ? '../../build/v41/base/dist/v4/' : '../../dist/v4/';
  const { DetectionEngineV4 } = await import(`${entry}node.js`);
  const detector = await import(`${entry}detector.js`);
  assert.equal(detector.engineVersion, version);
  const engine = new DetectionEngineV4({ modelPath: model, cacheDir: false });
  const ready = snapshot(start);
  const papers = [];
  try {
    for (const { paper, path, pdfSha256, pages } of specs) {
      const before = snapshot(start);
      const samples = [];
      const vision = [];
      const { records, index, modelInitSeconds } = await engine.analyze(path, {
        onVisualPage(pageIndex, detections) {
          assert.equal(pageIndex, vision.length);
          vision.push(detections);
          // The frozen v4 had no completion callback. VmHWM covers all work in both builds.
          if (version === archived) samples.push({ page: pageIndex + 1, ...snapshot(start) });
        },
        onProgress({ page, totalPages }) {
          assert.equal(page, samples.length + 1);
          assert.equal(page, vision.length);
          assert.equal(totalPages, pages);
          samples.push({ page, ...snapshot(start) });
        },
      });
      const scanned = snapshot(start);
      assert.equal(samples.length, pages);
      assert.equal(index.docHash, pdfSha256);
      assert.equal(index.pages.length, pages);
      const names = artifactNames(paper);
      const artifacts = {};
      for (const [kind, value] of [['stdout', records], ['index', index], ['evidence', vision]]) {
        const bytes = JSON.stringify(value) + (kind === 'stdout' ? '\n' : '');
        const file = names[kind];
        writeFileSync(join(dir, file), bytes, { flag: 'wx', mode: 0o600 });
        artifacts[kind] = { file, sha256: digest(bytes) };
      }
      const written = snapshot(start);
      papers.push({ paper, pdfSha256, pages, modelInitSeconds, before, samples, scanned, written, artifacts });
      console.log(JSON.stringify({ paper, pages, rssKiB: written.rssKiB, highWaterKiB: written.highWaterKiB }));
    }
  } finally {
    await engine.close();
  }
  return { node: process.version, platform: process.platform, arch: process.arch,
    initial, ready, papers, closed: snapshot(start) };
}

function summarize(evidence, evidenceSha256, dir, specs, cold) {
  const { runtime } = evidence;
  assert.equal(runtime.platform, 'linux');
  assert.equal(runtime.papers.length, specs.length);
  let elapsedMs = 0;
  let highWaterKiB = 0;
  let peakSampleRssKiB = 0;
  function observe(sample) {
    assert(Number.isFinite(sample.elapsedMs) && sample.elapsedMs >= elapsedMs, 'invalid sample clock');
    assert(Number.isSafeInteger(sample.rssKiB) && sample.rssKiB > 0, 'invalid RSS');
    assert(Number.isSafeInteger(sample.highWaterKiB) && sample.highWaterKiB >= sample.rssKiB, 'invalid VmHWM');
    for (const field of ['heapUsed', 'external', 'arrayBuffers']) {
      assert(Number.isSafeInteger(sample[field]) && sample[field] >= 0, `invalid ${field}`);
    }
    elapsedMs = sample.elapsedMs;
    // Linux RSS accounting is approximate: adjacent /proc reads can differ downwards.
    // Preserve every sample and report the largest observed mark, not just the last read.
    highWaterKiB = Math.max(highWaterKiB, sample.highWaterKiB);
    peakSampleRssKiB = Math.max(peakSampleRssKiB, sample.rssKiB);
  }
  observe(runtime.initial);
  observe(runtime.ready);
  let physicalPages = 0;
  const papers = specs.map(({ paper, pdfSha256, pages }, i) => {
    const row = runtime.papers[i];
    assert.deepEqual([row.paper, row.pdfSha256, row.pages], [paper, pdfSha256, pages]);
    assert.equal(row.samples.length, pages);
    assert(Number.isFinite(row.modelInitSeconds) && row.modelInitSeconds >= 0);
    observe(row.before);
    let peakPageRssKiB = 0;
    for (const [pageIndex, sample] of row.samples.entries()) {
      assert.equal(sample.page, pageIndex + 1);
      observe(sample);
      peakPageRssKiB = Math.max(peakPageRssKiB, sample.rssKiB);
    }
    observe(row.scanned);
    observe(row.written);
    physicalPages += pages;
    for (const [kind, file] of Object.entries(artifactNames(paper))) {
      const artifact = row.artifacts[kind];
      assert.equal(artifact.file, file);
      const path = join(dir, file);
      assert.equal(realpathSync(path), path);
      const output = pinnedJson(path, artifact.sha256);
      if (kind === 'index') {
        assert.deepEqual([output.engineVersion, output.docHash, output.pages.length], [evidence.engineVersion, pdfSha256, pages]);
      } else {
        assert(Array.isArray(output));
        if (kind === 'evidence') assert.equal(output.length, pages);
      }
      if (cold) assert.equal(artifact.sha256, cold.papers[paper][kind].sha256, `paper ${paper}: warm ${kind} differs from cold CPU CLI`);
    }
    return { paper, pdfSha256, pages, modelInitSeconds: row.modelInitSeconds,
      runSeconds: (row.written.elapsedMs - row.before.elapsedMs) / 1000, peakPageRssKiB,
      firstPageHighWaterKiB: row.samples[0].highWaterKiB, afterScanRssKiB: row.scanned.rssKiB,
      highWaterKiB, artifacts: row.artifacts };
  });
  observe(runtime.closed);
  const historical = pinnedJson(join(repo, baseline.file), baseline.sha256);
  const runProtocol = evidence.engineVersion === archived ? { ...protocol,
    runtime: 'Fresh Linux Node child; archived v4 defaults including system fonts; one CPU engine; public order, cache off; no priming or forced GC.' } : protocol;
  return { schema, engineVersion: evidence.engineVersion, id: evidence.id, evidenceSha256, protocol: runProtocol, inputProof: evidence.inputProof,
    executable: evidence.executable, cache: 'off', runtime: { node: runtime.node, platform: runtime.platform, arch: runtime.arch },
    coldReceipt: evidence.coldReceipt, coldCpuFreshParity: cold ? true : null,
    physicalPages, highWaterKiB, peakSampleRssKiB, elapsedMs, initialRssKiB: runtime.initial.rssKiB,
    closedRssKiB: runtime.closed.rssKiB, papers,
    baseline: { ...baseline, receiptSha256: historical.receiptSha256, physicalPages: historical.physicalPages,
      warmPeakRssKiB: historical.v4.warmPeakRssKiB, coldPeakRssKiB: historical.v4.coldPeakRssKiB } };
}

async function replay(id, evidenceSha256) {
  const dir = join(root, runId(id));
  assert.equal(realpathSync(dir), dir);
  const evidence = pinnedJson(join(dir, 'evidence.json'), evidenceSha256);
  assert.deepEqual([evidence.schema, evidence.id], [schema, id]);
  assert([archived, engineVersion].includes(evidence.engineVersion));
  const { devInputs } = await import('../detection-v4/dev-inputs.mjs');
  const { documents, proof } = await devInputs();
  assert.deepEqual(evidence.inputProof, proof);
  assert.equal(evidence.executable.modelSha256, proof.modelSha256);
  assert(sha(evidence.executable.srcSha256) && sha(evidence.executable.distSha256));
  const specs = select(documents, evidence.paper);
  assert(evidence.paper !== null || evidence.coldReceipt, 'a full run requires a pinned cold receipt');
  const cold = coldReceipt(evidence.coldReceipt, proof, evidence.executable, specs, evidence.engineVersion);
  return summarize(evidence, evidenceSha256, dir, specs, cold);
}

export async function verifyMemory(id, evidenceSha256) {
  const summary = await replay(id, evidenceSha256);
  assert.deepEqual(readJson(join(root, id, 'summary.json')), summary);
  return summary;
}

async function measure(id, paper, reference, before) {
  runId(id);
  assert(paper !== null || reference, 'a full run requires --cold-receipt and --cold-sha256');
  const { devInputs, modelHash } = await import('../detection-v4/dev-inputs.mjs');
  const inputs = await devInputs();
  const specs = select(inputs.documents, paper);
  const code = before ? archive : repo;
  const version = before ? archived : engineVersion;
  const fingerprint = async () => ({ srcSha256: treeHash(join(code, 'src')), distSha256: treeHash(join(code, 'dist')),
    modelSha256: await modelHash(inputs) });
  const executable = await fingerprint();
  const cold = coldReceipt(reference, inputs.proof, executable, specs, version);
  assert.equal(realpathSync(join(repo, 'build/v41')), join(repo, 'build/v41'));
  mkdirSync(root, { recursive: true, mode: 0o700 });
  assert.equal(realpathSync(root), root);
  const dir = join(root, id);
  mkdirSync(dir, { mode: 0o700 });
  const env = { ...process.env };
  if (before) delete env.DISABLE_SYSTEM_FONTS_LOAD;
  else env.DISABLE_SYSTEM_FONTS_LOAD = '1';
  for (const key of ['NODE_OPTIONS', 'NODE_PATH', 'NODE_COMPILE_CACHE', 'NODE_V8_COVERAGE']) delete env[key];
  const worker = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'collect'], {
    cwd: repo, env, input: JSON.stringify({ id, specs, version }), stdio: ['pipe', 'inherit', 'inherit', 'pipe'],
    timeout: paper === null ? 30 * 60_000 : 5 * 60_000, killSignal: 'SIGKILL', maxBuffer: 4 * 1024 * 1024,
  });
  if (worker.error) throw worker.error;
  assert.equal(worker.status, 0, `memory child failed: ${worker.signal ?? worker.status}`);
  assert.deepEqual(await fingerprint(), executable, 'src, dist or model changed during the warm run');
  const evidence = { schema, engineVersion: version, id, paper, coldReceipt: reference, inputProof: inputs.proof, executable,
    runtime: JSON.parse(worker.output[3]) };
  const evidenceSha256 = writeJson(join(dir, 'evidence.json'), evidence);
  const summary = summarize(evidence, evidenceSha256, dir, specs, cold);
  writeJson(join(dir, 'summary.json'), summary);
  console.log(JSON.stringify({ id, evidenceSha256, physicalPages: summary.physicalPages,
    highWaterKiB: summary.highWaterKiB, coldCpuFreshParity: summary.coldCpuFreshParity }));
}

if (isEntry(import.meta.url)) {
  const [mode, id, ...args] = process.argv.slice(2);
  if (mode === 'measure') {
    const { values } = parseArgs({ args, options: {
      before: { type: 'boolean' },
      paper: { type: 'string' }, 'cold-receipt': { type: 'string' }, 'cold-sha256': { type: 'string' },
    } });
    assert.equal(values['cold-receipt'] === undefined, values['cold-sha256'] === undefined,
      '--cold-receipt and --cold-sha256 must be supplied together');
    const reference = values['cold-receipt'] === undefined ? null : {
      file: relative(repo, resolve(values['cold-receipt'])), sha256: values['cold-sha256'],
    };
    assert(values.paper === undefined || /^\d+$/u.test(values.paper), '--paper must be a public manifest ordinal');
    await measure(id, values.paper === undefined ? null : Number(values.paper), reference, values.before);
  } else if (mode === 'summarize' && args.length === 1) {
    const summary = await replay(id, args[0]);
    console.log(writeJson(join(root, id, 'summary.json'), summary));
  } else if (mode === 'verify' && args.length === 1) {
    console.log(JSON.stringify(await verifyMemory(id, args[0])));
  } else if (mode === 'collect' && id === undefined) {
    const result = await collect(JSON.parse(readFileSync(0, 'utf8')));
    writeFileSync(3, JSON.stringify(result));
  } else {
    throw new Error('Use: memory.mjs measure <id> [--before] [--paper <ordinal>] [--cold-receipt <file> --cold-sha256 <sha>] | summarize|verify <id> <evidence-sha256>');
  }
}
