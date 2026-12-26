import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';

const repo = new URL('../', import.meta.url);
const hasReceipts = [
  '../figure-lab/Adoption/Judge/freeze.json',
  'build/zotero-figure/score/score-seal.json',
].some(path => existsSync(new URL(path, repo)));

const benchmarkTests = hasReceipts ? ['benchmark/**/*.test.mjs'] : [
  'benchmark/lab/*.test.mjs',
  'benchmark/zotero-figure/score/projection.test.mjs',
];
if (!hasReceipts) console.log('Standalone checkout: running the engine and portable benchmark tests.');
const result = spawnSync(process.execPath, ['--test', 'test/*.test.mjs', ...benchmarkTests], {
  cwd: repo,
  stdio: 'inherit',
});
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
