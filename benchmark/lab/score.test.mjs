// SPDX-License-Identifier: AGPL-3.0-only
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { score } from './score.mjs';

const fixture = () => JSON.parse(readFileSync(new URL('fixture.json', import.meta.url), 'utf8'));
const signature = rows => Object.values(rows).map(({ hits, total }) => [hits, total]);

test('wrong links never become pairs and a free caption competes as one endpoint', () => {
  const { documents: [{ pages }] } = score(fixture());
  const at = (p, t) => pages[p].thresholds[t];
  const loose = at(0, 0.5), strict = at(0, 0.75);
  assert.deepEqual(loose.cases.slice(0, 2).map(c => c.failure), ['bothMatchedUnpaired', 'bothMatchedUnpaired']);
  assert.equal(loose.cases[0].body.bodyIoU, 1); // Enclosing box, not disjoint part area.
  assert.deepEqual(loose.wrongLinks.map(({ bodyLabels, captionLabels }) => [bodyLabels, captionLabels]),
    [[['A'], ['B']], [['B'], ['A']]]);
  assert.equal(loose.cases[2].pair.bodyIoU, 0.5);
  assert.equal(strict.cases[2].pair, null);
  const captions = t => at(1, t).cases.map(c => c.caption?.output.caption ?? null);
  assert.deepEqual(captions(0.5), ['typed-half', 'free']);
  assert.deepEqual(captions(0.75), ['free', null]);
});

test('failures retain recall targets; only complete pages supply precision emissions', () => {
  const { summary, documents: [{ pages, diagnostics }] } = score(fixture());
  assert.deepEqual(summary.completePages, { observed: 3, total: 4 });
  assert.deepEqual(signature(summary.thresholds[0.5].recall), [[4, 5], [6, 7], [2, 5]]);
  assert.deepEqual(signature(summary.thresholds[0.75].recall), [[3, 5], [5, 7], [1, 5]]);
  assert.deepEqual(signature(summary.thresholds[0.5].completePrecision), [[3, 4], [5, 6], [1, 3]]);
  assert.deepEqual(signature(summary.thresholds[0.75].completePrecision), [[2, 4], [4, 6], [0, 3]]);
  assert.deepEqual(pages[2].emitted, { body: 0, caption: 1, pair: 0 });
  assert.equal(diagnostics.crossPageEdges, 1);
  assert.deepEqual(diagnostics.emptyWithGeometry, { body: 0, caption: 1, pair: 0 });
  assert.deepEqual(diagnostics.withheld, { body: 1, caption: 1, pair: 1 });
});

test('without emitted boxes, precision is undefined; an omitted page state is invalid', () => {
  const input = fixture();
  const doc = input.documents[0];
  doc.objects = [];
  doc.unpaired_captions = [];
  doc.pages[0].status = 'unobserved';
  const { summary } = score(input);
  assert.deepEqual(summary.thresholds[0.5].recall.pair, { hits: 0, total: 5, rate: 0 });
  assert.deepEqual(summary.thresholds[0.5].completePrecision.pair, { hits: 0, total: 0, rate: null });
  doc.pages.pop();
  assert.throws(() => score(input), /incomplete page states/);
});
