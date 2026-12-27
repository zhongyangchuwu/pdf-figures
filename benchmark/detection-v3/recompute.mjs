import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { digest, runPaths, sha } from './custody.mjs';
import { calculateScore } from './score.mjs';

const [runId, receiptSha256, ...extra] = process.argv.slice(2);
assert(sha(receiptSha256) && !extra.length, 'usage: node benchmark/detection-v3/recompute.mjs <run-id> <receipt SHA-256>');
const { folder } = runPaths(runId);
const data = await calculateScore(runId, receiptSha256);
const files = Object.fromEntries(Object.entries(data).map(([name, value]) => {
  const bytes = `${JSON.stringify(value, null, 2)}\n`;
  const expected = digest(bytes);
  assert.equal(digest(readFileSync(join(folder, name))), expected, `saved formal score differs: ${name}`);
  return [name, expected];
}));
const { gates, metrics27, cost, model, deltas } = data['summary.json'];
console.log(JSON.stringify({ runId, receiptSha256, files, gates, metrics27, deltas, model,
  timing: cost.timing, freshInferredPages: cost.freshInferredPages, resources: cost.resources }, null, 2));
