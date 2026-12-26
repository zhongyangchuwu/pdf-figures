import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const repo = new URL('../', import.meta.url);
const manifest = new URL('package.json', repo);
const frozen = new URL('frozen/v43-package.json', import.meta.url);
const inputs = file => {
  const metadata = JSON.parse(readFileSync(file));
  delete metadata.scripts.test;
  delete metadata.scripts['v43:verify'];
  return metadata;
};
assert.deepEqual(inputs(manifest), inputs(frozen), 'Package metadata changed beyond the two test launchers');

// The sealed verifier hashes the original package.json byte for byte. Keep its
// code and receipts unchanged, at the same absolute paths, in a read-only view.
const result = spawnSync('bwrap', [
  '--unshare-net', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc',
  '--ro-bind', fileURLToPath(frozen), fileURLToPath(manifest),
  '--', process.execPath, 'benchmark/detection-v43/audit.mjs', 'verify',
], { cwd: repo, stdio: 'inherit' });
if (result.error) throw result.error;
process.exitCode = result.status ?? 1;
