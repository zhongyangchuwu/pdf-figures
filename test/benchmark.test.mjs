import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { scoreDocument } from '../benchmark/score.mjs';

const figure = (x, id) => ({
  id, kind: 'figure', pageIndex: 0, rect: [x, 0, x + 10, 10], captionRect: [x, 12, x + 10, 14],
});

test('reassigns a shared candidate to maximize distinct matches', () => {
  const expected = [figure(0, 'first'), figure(4, 'second')];
  const result = scoreDocument(expected, [figure(1), figure(-3)]);
  assert.equal(result.paired, 2);
  assert.deepEqual(result.checks.map((check) => check.pair.prediction), [1, 0]);
  assert.equal(scoreDocument(expected, [figure(1)]).paired, 1);
});

test('does not turn independently found boxes into a matched native pair', () => {
  const object = figure(0, 'first');
  const result = scoreDocument([object], [
    { ...object, captionRect: null },
    { ...object, rect: null },
    { ...object, kind: 'table' },
    { ...object, pageIndex: 1 },
  ]);
  assert.equal(result.body, 1);
  assert.equal(result.caption, 1);
  assert.equal(result.paired, 0);
  assert.equal(result.predictionsOnSelectedPages, 3);
});

const runner = fileURLToPath(new URL('../benchmark/run.mjs', import.meta.url));
const saved = new URL('../benchmark/baselines/pdffigures2.json', import.meta.url);
const execute = (...args) => spawnSync(process.execPath, [runner, ...args], { encoding: 'utf8', timeout: 5000 });

test('scores an archived result without PDF files and rejects a different PDF identity', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'figure-benchmark-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const snapshot = JSON.parse(readFileSync(saved, 'utf8'));
  const doc = snapshot.documents.find(({ id }) => id === 'd-icml10_1');
  const path = join(dir, 'prediction.json');
  const run = () => execute('--predictions', path, '--pdf-dir', dir);
  writeFileSync(path, JSON.stringify({ ...snapshot, documents: [doc] }));
  const ok = run();
  assert.equal(ok.status, 0, ok.stderr);
  const report = JSON.parse(ok.stdout);
  assert.equal(report.totals.expected, 4);
  assert.equal(report.totals.body, 4);

  writeFileSync(path, JSON.stringify({ ...snapshot, documents: [{ ...doc, sha256: '0'.repeat(64) }] }));
  const mismatch = run();
  assert.equal(mismatch.status, 1);
  assert.equal(mismatch.stdout, '');
  assert.match(mismatch.stderr, /d-icml10_1: prediction PDF SHA-256 mismatch/);
});
