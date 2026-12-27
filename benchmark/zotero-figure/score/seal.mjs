import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { digest, local, pinned, writeLocal } from './freeze.mjs';
import { layoutWitnesses, scope } from './native.mjs';

const [subsetSha256, labelsSha256, nativeGeometrySha256] = process.argv.slice(2);
assert.equal(process.argv.length, 5, 'usage: node seal.mjs <subset SHA> <labels SHA> <Native geometry SHA>');
const { docs } = scope(subsetSha256, labelsSha256);
const layout = layoutWitnesses(docs);
const native = JSON.parse(pinned(new URL('native.geometry.local.json', local), nativeGeometrySha256));
const bound = JSON.parse(pinned(new URL('native.binding.local.json', local), native.nativeBindingSha256));
assert.deepEqual([bound.subsetSha256, bound.labelsSha256], [subsetSha256, labelsSha256]);
const files = Object.fromEntries(['freeze.mjs', 'native.mjs', 'plugin.mjs', 'PREREG.md', 'score.mjs', 'score.test.mjs', 'seal.mjs']
  .map(name => [name, digest(readFileSync(new URL(name, import.meta.url)))]));
const scoreSealSha256 = writeLocal('score-seal.json', { schema: 1, files, subsetSha256, labelsSha256,
  layouts: { count: layout.count, cohortSha256: layout.cohortSha256, ledgerSha256: layout.ledgerSha256 }, nativeGeometrySha256 });
console.log(JSON.stringify({ scoreSealSha256 }));
