import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const replay = fileURLToPath(new URL('../benchmark/replay.mjs', import.meta.url));
const pdfSha256 = 'a'.repeat(64);

function fixture(t) {
  const directory = mkdtempSync(join(tmpdir(), 'pdf-figures-replay-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const geometry = join(directory, 'geometry');
  mkdirSync(geometry);
  const capture = join(geometry, 'synthetic.json');
  writeFileSync(capture, `${JSON.stringify({
    documentId: 'synthetic',
    pdfSha256,
    sourceFingerprint: 'synthetic-source',
    pages: [{
      pageIndex: 0,
      viewBox: [0, 0, 600, 800],
      text: [
        { text: 'First text check', rect: [20, 300, 120, 312], fontSize: 12 },
        { text: 'Figure 1. Example result.', rect: [50, 391, 190, 403], fontSize: 12 },
      ],
      graphics: [[50, 420, 400, 620]],
    }],
  })}\n`);
  const corpus = join(directory, 'corpus.json');
  writeFileSync(corpus, JSON.stringify({ documents: [{ id: 'synthetic', sha256: pdfSha256 }] }));
  function run(output, ...options) {
    const result = spawnSync(process.execPath, [
      replay, '--corpus', corpus, '--geometry', geometry, '--output', output, ...options,
    ], { encoding: 'utf8', timeout: 10_000 });
    assert.ifError(result.error);
    return result;
  }
  return { directory, corpus, capture, run };
}

const readJson = (path) => JSON.parse(readFileSync(path, 'utf8'));

test('replays native geometry and compares exact observations without loading a PDF', (t) => {
  const { directory, corpus, capture, run } = fixture(t);
  const output = join(directory, 'output.json');
  const diagnostics = join(directory, 'diagnostics.json');
  const profile = join(directory, 'profile.json');
  writeFileSync(profile, JSON.stringify({ rules: { graphicLabels: { enabled: false } } }));
  const first = run(output, '--diagnostics', diagnostics, '--profile', profile);
  assert.equal(first.status, 0, first.stderr);
  assert.equal(JSON.parse(first.stdout).changedDocuments, null);
  const report = readJson(output);
  assert.match(report.run.sourceCommit, /^[a-f0-9]{40}$/);
  assert.match(report.run.sourceSha256['dist/local-rules/index.js'], /^[a-f0-9]{64}$/);
  assert.equal(report.run.profile.rules.graphicLabels.enabled, false);
  assert.equal(report.observations.length, 1);
  const [observation] = report.observations;
  assert.equal(observation.backend, 'local-rules');
  assert.equal(observation.adapterVersion, '4');
  assert.equal(observation.status, 'completed');
  assert.equal(observation.pdfSha256, pdfSha256);
  assert.equal(observation.parsed.sourceFingerprint, 'synthetic-source');
  assert.ok(observation.parsed.regions.some((region) => region.text === 'First text check'));
  assert.ok(observation.objectGroups.some((group) => group.kind === 'figure' && group.label === '1'));
  assert.equal(report.replay.inputs[0].sha256, createHash('sha256').update(readFileSync(capture)).digest('hex'));
  const events = readJson(diagnostics).documents[0].events;
  assert.ok(events.some((event) => event.ruleId === 'captionAssociation' && event.outcome === 'accepted'));

  writeFileSync(corpus, JSON.stringify({ documents: [{ id: 'synthetic', pdf: { sha256: pdfSha256 } }] }));
  const compared = join(directory, 'compared.json');
  const comparison = run(compared, '--baseline', output, '--profile', profile);
  assert.equal(comparison.status, 0, comparison.stderr);
  assert.deepEqual(readJson(compared).replay.comparisons, [{
    documentId: 'synthetic', regionsIdentical: true, objectGroupsIdentical: true,
    baselineStatus: 'completed', status: 'completed',
  }]);

  const changed = join(directory, 'changed-baseline.json');
  observation.objectGroups[0].title = 'Different title';
  observation.parsed.sourceFingerprint = 'different-native-capture';
  writeFileSync(changed, JSON.stringify(report));
  const mismatch = join(directory, 'mismatch.json');
  const diff = run(mismatch, '--baseline', changed, '--profile', profile);
  assert.equal(diff.status, 0, diff.stderr);
  assert.equal(readJson(mismatch).replay.comparisons[0].regionsIdentical, true);
  assert.equal(readJson(mismatch).replay.comparisons[0].objectGroupsIdentical, false);
  assert.deepEqual(JSON.parse(diff.stdout).changedDocuments, ['synthetic']);
});

test('refuses absent or corrupt baselines without writing a report', (t) => {
  const { directory, run } = fixture(t);
  const baseline = join(directory, 'baseline.json');
  const output = join(directory, 'output.json');
  const observation = {
    documentId: 'synthetic', pdfSha256, status: 'completed',
    parsed: { regions: [], sourceFingerprint: 'unrelated-source' }, objectGroups: [],
  };
  for (const [observations, error] of [
    [[], /Missing\/different baseline: synthetic/],
    [[{ ...observation, pdfSha256: 'b'.repeat(64) }], /Missing\/different baseline: synthetic/],
    [[{ ...observation, objectGroups: undefined }], /Baseline lacks a completed replay result/],
  ]) {
    writeFileSync(baseline, JSON.stringify({ observations }));
    const result = run(output, '--baseline', baseline);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, error);
    assert.equal(existsSync(output), false);
  }
});
