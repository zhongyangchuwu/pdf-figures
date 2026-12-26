import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, isEntry, repo, treeHash } from '../detection-v3/custody.mjs';
import { baseline, root } from './regression.mjs';

const files = ['v42-admission.test.mjs', 'v42-layout.test.mjs'];
const logs = join(root, 'tests');
function parse(tap) {
  const tests = [...tap.matchAll(/^(not ok|ok) \d+ - (.*)$/gmu)].map(([, state, name]) => ({ name, pass: state === 'ok' }));
  const passed = tests.filter(t => t.pass).length;
  for (const [field, n] of Object.entries({ tests: tests.length, pass: passed, fail: tests.length - passed, skipped: 0, cancelled: 0 }))
    assert(tap.includes(`# ${field} ${n}\n`), `Mismatched ${field} for ${tests.length} cases`);
  assert(tests.length && !tap.includes('ERR_MODULE_NOT_FOUND') && !tap.includes('SyntaxError'));
  return { passed, total: tests.length, tests, sha256: digest(tap) };
}
export function verifyTests() {
  const read = lane => parse(readFileSync(join(logs, `${lane}.tap`), 'utf8'));
  const before = read('v41'), after = read('v42');
  assert.deepEqual(before.tests.map(t => t.name), after.tests.map(t => t.name));
  assert.equal(after.passed, after.total);
  return { before, after, source: files.map(file => digest(readFileSync(join(repo, 'test', file)))), dist: treeHash(join(repo, 'dist')) };
}

if (isEntry(import.meta.url)) {
  mkdirSync(logs, { recursive: true });
  const temp = mkdtempSync(join(root, '.layout-test-'));
  try {
    mkdirSync(join(temp, 'test'));
    symlinkSync(join(baseline, 'dist'), join(temp, 'dist'), 'dir');
    for (const file of files) copyFileSync(join(repo, 'test', file), join(temp, 'test', file));
    for (const [lane, cwd] of [['v41', temp], ['v42', repo]]) {
      const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...files.map(name => `test/${name}`)],
        { cwd, timeout: 20000, encoding: 'utf8' });
      if (run.error) throw run.error;
      const output = join(logs, `${lane}.tap`);
      writeFileSync(output, run.stdout);
      if (run.status && lane === 'v42') console.error(run.stdout, run.stderr);
      const { passed, total } = parse(run.stdout);
      console.log(`${lane}: ${passed}/${total}`);
    }
    verifyTests();
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
