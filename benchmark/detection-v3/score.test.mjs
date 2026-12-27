import assert from 'node:assert/strict';
import test from 'node:test';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';
import { normalizeV3 } from './score.mjs';
import { coldVisionTiming } from './custody.mjs';

const doc = { id: 'synthetic', sha256: '0'.repeat(64), page_count: 3, language: 'en', completePages: [0, 1, 2], checks: [] };
const label = (id, kind, rect, captionRect) => ({ id, key: JSON.stringify([doc.sha256, 0, id]), kind, pageIndex: 0, rect, captionRect });
const record = (body, rect, overrides = {}) => ({ pageIndex: 0, kind: 'figure', label: '1',
  body: body && { rect: body, rects: [body] }, caption: { rect, text: 'Figure 1: synthetic', parts: [{ rect, text: 'Figure 1: synthetic' }] },
  subpanels: [], ...overrides });
const b1 = [0, 12, 8, 20], c1 = [0, 6, 8, 10];
const b2 = [12, 12, 20, 20], c2 = [12, 6, 20, 10];

test('swapped real caption links cannot be reassembled from individually matched endpoints', () => {
  const refs = { ...doc, checks: [label('a', 'figure', b1, c1), label('b', 'figure', b2, c2)] };
  const scored = scorePaper(refs, normalizeV3(refs, 'ok', [record(b1, c2), record(b2, c1)]));
  const at50 = scored.perThreshold[.5];
  assert.deepEqual(at50.cases.map(c => [c.body.output.object, c.caption.output.caption, c.pair, c.failure]),
    [[0, 1, null, 'bothMatchedUnpaired'], [1, 0, null, 'bothMatchedUnpaired']]);
  assert.equal(at50.wrongLinks.length, 2);
});

test('multipart subject is unioned, linked transcript stays on its original ID, and duplicates cost precision', () => {
  const refs = { ...doc, checks: [label('a', 'figure', b1, c1)] };
  const half = [0, 12, 4, 20];
  const partial = record(half, c1, { body: { rect: half, rects: [[0, 12, 2, 20], [2, 12, 4, 20]] } });
  const exact = record(b1, c1, { kind: 'table' });
  const negativeReference = record(null, c1, { pageIndex: 1 });
  const result = scorePaper(refs, normalizeV3(refs, 'ok', [negativeReference, partial, exact, partial]));
  const match = result.perThreshold[.5].cases[0].pair;
  assert.equal(match.output.object, 1);
  assert.equal(match.output.caption, 1);
  assert.equal(match.bodyIoU, .5);
  assert.equal(result.perThreshold[.75].cases[0].pair, null);
  const report = summarize([result]);
  assert.deepEqual(report.thresholds[.5].precision.pair, { hits: 1, total: 3, rate: 1 / 3 });
  assert.deepEqual(report.negative.emitted, { body: 0, caption: 1, pair: 0 });
  assert.equal(report.negative.trueEmpty, 1);
});

test('unstarted and failed CLI papers retain fixed recall targets and are not successful empty negatives', () => {
  const refs = { ...doc, checks: [label('a', 'figure', b1, c1)] };
  for (const status of ['error', 'unobserved']) {
    const report = summarize([scorePaper(refs, normalizeV3(refs, status, [], 'CLI did not complete'))]);
    assert.deepEqual(report.thresholds[.5].recall.pair, { hits: 0, total: 1, rate: 0 });
    assert.equal(report.thresholds[.5].precision.pair.rate, null);
    assert.deepEqual(report.negative.states, { [status]: 2 });
    assert.equal(report.negative.trueEmpty, 0);
  }
});

test('rejects CLI geometry claiming a different box than the actual emitted body parts', () => {
  const contradictory = record(b1, c1, { body: { rect: b1, rects: [[2, 12, 8, 20]] } });
  assert.throws(() => normalizeV3(doc, 'ok', [contradictory]), /body endpoint differs/);
});

test('missing, partial and cached visual terminals cannot count as fresh inference', () => {
  const run = { cache: 'off', pages: 3, inferredPages: 3,
    modelInitSeconds: 0.1, pageSeconds: 0.3, elapsedSeconds: 0.4, totalSeconds: 0.5 };
  const event = patch => JSON.stringify({ vision: { ...run, ...patch } });
  assert.equal(coldVisionTiming(`ordinary diagnostic\n${event()}\n`, 3).inferredPages, 3);
  assert.throws(() => coldVisionTiming(event({ cache: 'hit', inferredPages: 0 }), 3), /freshly cover/);
  assert.throws(() => coldVisionTiming(event({ pages: 2, inferredPages: 2 }), 3), /freshly cover/);
  assert.throws(() => coldVisionTiming('[]', 3), /terminal/);
});
