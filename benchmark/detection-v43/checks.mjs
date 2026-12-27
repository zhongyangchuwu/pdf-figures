import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, pin, repo, treeHash } from '../detection-v3/custody.mjs';
import { previous } from './regression.mjs';
import { audit, root } from './release.mjs';

export function testProof() {
  const records = {};
  const frozen = previous.tests.after.tests.map(t => t.name);
  assert.equal(frozen.length, 29);
  const original = ['v42-admission.test.mjs', 'v42-layout.test.mjs'];
  for (const [i, file] of original.entries()) pin(join(repo, 'test', file), previous.tests.source[i]);
  for (const [name, expected] of Object.entries({ v42: 34, v43: 29, compat: 111 })) {
    const tap = readFileSync(join(root, `tests/${name}.tap`), 'utf8');
    const cases = [...tap.matchAll(/^ok \d+ - (.*)$/gmu)].map(m => m[1]);
    assert.equal(cases.length, expected);
    for (const [field, n] of Object.entries({ tests: expected, pass: expected, fail: 0, cancelled: 0, skipped: 0, todo: 0 }))
      assert(tap.includes(`# ${field} ${n}\n`), `${name}: ${field}`);
    if (name === 'v42') assert.deepEqual(cases.filter(t => frozen.includes(t)), frozen);
    records[name] = { passed: cases.length, sha256: digest(tap) };
  }
  return { ...records, retained: frozen.length, source: treeHash(join(repo, 'test')) };
}

// A negative for figures/tables isn't necessarily a blank page. Check every
// new class emission against the original PDF, including the ten tags explicitly
// called out by the source-only Dev30 review on printed page 190. Centre points
// were read from that sheet in top-left PDF points, not from engine proposals.
export function devNegatives(dev) {
  const { dev47, dev30 } = dev.negatives;
  const rows = [...dev47.rows, ...dev30.rows];
  assert.deepEqual([dev47.pages, dev30.pages], [3, 17]);
  assert(rows.every(r => !r.compatibility.length && r.items.every(i => i.kind === 'equation')));
  const nonempty = rows.filter(r => r.items.length);
  assert.deepEqual(nonempty.map(r => r.key), ['paper-09-p004']);
  const [{ items }] = nonempty;
  const centres = [99, 178, 256, 318, 373, 414, 524, 590, 657, 704];
  assert.equal(items.length, centres.length);
  for (const [i, item] of items.entries()) {
    assert.equal(item.label, `式 (${i + 6})`);
    const [l, t, r, b] = item.subjectBox;
    assert(l < 90 && r > 115 && t < centres[i] && b > centres[i] && b - t < 75);
  }
  return { page: nonempty[0].key, confirmed: items.length, falsePositives: 0 };
}

// Post-freeze review only. In §2.1 the conservation laws have distinct
// right-margin tags; the next paragraph explicitly references the second.
export function blindNegatives(blind) {
  const printed = blind.negative.filter(p => p.equations.length);
  assert.deepEqual(printed.map(p => [p.doc, p.page, p.equations.length]), [['b006', 3, 2]]);
  const image = 'images/b006-p3.png';
  pin(join(audit, image), 'e43dbc925957712c6d4e674d9e76f1214a65a0c8d9fae3ff4e46f46e92b49886');
  const index = JSON.parse(pin(join(root, 'blind1/cold-cli/b006.index.json'),
    '520f495a7f1640bc161a343a2a29dd1f7f098715a357725a4dd06602420b90b1'));
  const items = index.items.filter(i => i.page === 3);
  assert.deepEqual(items.map(({ label, subjectBox }) => ({ label, subjectBox })), printed[0].equations);
  const contains = ([l, t, r, b], x, y) => l <= x && x <= r && t <= y && y <= b;
  for (const [i, y] of [465, 503].entries()) {
    const item = items[i];
    assert.equal(item.label, `Eq. (${i + 1})`);
    assert(contains(item.subjectBox, 298, y) && contains(item.captionBox, 513, y));
  }
  assert(items[1].mentions.some(m => m.page === 3 && m.matchText === 'Equation (2)' && contains(m.matchBox, 134, 569)));
  return { image, confirmed: items.length, falsePositives: 0 };
}
