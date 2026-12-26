import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, isEntry, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';

const v42 = { buildRoot: join(repo, 'build/v42'), engineVersion: '4.2.0' };
function sample() {
  const status = readFileSync('/proc/self/status', 'utf8');
  const field = name => Number(new RegExp(`^${name}:\\s+(\\d+) kB$`, 'mu').exec(status)[1]);
  const { heapUsed, external, arrayBuffers } = process.memoryUsage();
  return { rssKiB: field('VmRSS'), peakKiB: field('VmHWM'), heapUsed, external, arrayBuffers };
}

// Pass the verified public input list on stdin. The measured process must not
// load the benchmark, retain the corpus, force GC or prime the model.
async function collect({ buildRoot, engineVersion }) {
  assert.equal(process.env.DISABLE_SYSTEM_FONTS_LOAD, '1');
  const docs = JSON.parse(readFileSync(0, 'utf8'));
  assert.equal(docs.length, 17);
  const initial = sample();
  const { DetectionEngineV4 } = await import('../../dist/v4/node.js');
  const engine = new DetectionEngineV4({ cacheDir: false });
  const papers = [];
  try {
    for (const [paper, doc] of docs.entries()) {
      const pages = [], evidence = [];
      const start = performance.now();
      const { index, records } = await engine.analyze(doc.path, {
        onProgress({ page, totalPages }) {
          assert.equal(totalPages, doc.page_count);
          assert.equal(page, pages.length + 1);
          pages.push(sample());
        },
        onVisualPage(i, detections) { assert.equal(i, evidence.length); evidence.push(detections); },
      });
      assert.deepEqual([index.docHash, index.engineVersion, pages.length], [doc.sha256, engineVersion, doc.page_count]);
      const hashes = { index: digest(JSON.stringify(index)), stdout: digest(JSON.stringify(records) + '\n'),
        evidence: digest(JSON.stringify(evidence)) };
      const end = sample();
      papers.push({ paper, sha256: doc.sha256, pages, hashes, end, seconds: (performance.now() - start) / 1000 });
      console.log(JSON.stringify({ paper, rss: end.rssKiB, peak: end.peakKiB }));
    }
  } finally { await engine.close(); }
  const closed = sample();
  writeJson(join(buildRoot, 'memory.json'), { initial, papers, closed, dist: treeHash(join(repo, 'dist')) });
}

export function verifyMemory({ buildRoot: root } = v42) {
  const { initial, papers, closed, dist } = readJson(join(root, 'memory.json'));
  const cold = readJson(join(root, 'dev-audit/receipt.local.json'));
  assert.equal(dist, cold.executable.distSha256);
  assert.equal(papers.length, 17);
  for (const [i, p] of papers.entries()) {
    const c = cold.papers[i];
    assert.deepEqual([p.paper, p.sha256, p.pages.length], [i, c.pdfSha256, c.pages]);
    for (const key of ['index', 'stdout', 'evidence']) assert.equal(p.hashes[key], c[key].sha256, `${i}: warm ${key}`);
  }
  const pages = papers.flatMap(p => p.pages);
  assert.equal(pages.length, 355);
  const endRssKiB = papers.map(p => p.end.rssKiB);
  const peakKiB = Math.max(initial.peakKiB, ...pages.map(p => p.peakKiB), ...papers.map(p => p.end.peakKiB), closed.peakKiB);
  const postWarmPeak = Math.max(...endRssKiB.slice(0, 12));
  const tailGrowthKiB = closed.rssKiB - postWarmPeak;
  assert(tailGrowthKiB <= 0, 'RSS at close exceeds every one of the first twelve document-end samples');
  return { papers: papers.length, pages: pages.length, initialKiB: initial.rssKiB, peakKiB,
    closedKiB: closed.rssKiB, endRssKiB, tailGrowthKiB, parity: true };
}

export async function memoryCommand(release = v42) {
  if (process.argv[2] === 'worker') await collect(release);
  else if (process.argv[2] === 'run') {
    const { spawnSync } = await import('node:child_process');
    const { devInputs } = await import('../detection-v4/dev-inputs.mjs');
    const { documents } = await devInputs();
    const result = spawnSync(process.execPath, [process.argv[1], 'worker'], { cwd: repo,
      input: JSON.stringify(documents.map(({ path, page_count, sha256 }) => ({ path, page_count, sha256 }))),
      stdio: ['pipe', 'inherit', 'inherit'], env: { ...process.env, DISABLE_SYSTEM_FONTS_LOAD: '1' } });
    if (result.error) throw result.error;
    assert.equal(result.status, 0);
  } else if (process.argv[2] === 'verify') console.log(verifyMemory(release));
  else throw new Error('Use run | verify');
}

if (isEntry(import.meta.url)) await memoryCommand();
