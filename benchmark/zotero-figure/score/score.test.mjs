import assert from 'node:assert/strict';
import test from 'node:test';
import { normalizePlugin } from './plugin.mjs';
import { comparePaired, scorePaper, summarize } from './score.mjs';

const identity = { id: 'example', sha256: '0'.repeat(64), page_count: 5 };
const body = [0, 10, 8, 18], caption = [0, 0, 8, 4];
const label = (pageIndex, id = 'f', fields = {}) => ({ id, key: JSON.stringify([identity.sha256, pageIndex, id]),
  kind: 'figure', pageIndex, rect: body, captionRect: caption, ...fields });
const doc = (pages, checks) => ({ ...identity, completePages: pages, checks, language: 'en' });
const row = (states, fields) => ({ id: identity.id, sha256: identity.sha256, pages: states.map((status, page) => ({page, status})),
  objects: [], unpaired_captions: [], formulas: [], flags: [], error: null, ...fields });
const part = (page, rect) => ({ page, rect });
const cap = (id, page, rect = caption) => ({ id, text: 'test', parts: [part(page, rect)] });
const obj = (id, page, body_parts, captions, kind = 'figure') => ({ id, page, kind, body_parts, captions });
const pairs = (caseRow, metric) => Object.values(caseRow[metric]).map(({ hits, total }) => [hits, total]);

test('inclusive exact thresholds, repeated emission and unpaired caption are distinct counts', () => {
  const labelDoc = doc([0, 1], [label(0), label(0, 'table', { kind: 'table', rect: [20, 10, 28, 18] })]);
  const partial = [0, 10, 4, 18];
  const paper = scorePaper(labelDoc, row(['ok', 'empty', 'empty', 'empty', 'empty'], {
    objects: [obj('half', 0, [part(0, partial)], [cap('six', 0, [0, 0, 6, 4])]),
      obj('repeat', 0, [part(0, partial)], [cap('four', 0, [0, 0, 4, 4])])],
    unpaired_captions: [cap('shared', 0), cap('negative', 1)],
  }));
  const summary = summarize([paper]);
  assert.deepEqual(pairs(summary.thresholds[.5], 'precision'), [[1, 2], [2, 4], [1, 2]]);
  assert.deepEqual(pairs(summary.thresholds[.75], 'precision'), [[0, 2], [2, 4], [0, 2]]);
  assert.equal(summary.negative.emitted.caption, 1);
  assert.equal(summary.trueEmpty, 0);
});

test('cross-physical-page link and both independently matching are not synthetic same-page pairs', () => {
  const d = doc([0, 1], [label(0), label(1)]);
  const native = scorePaper(d, row(['ok', 'ok', 'empty', 'empty', 'empty'], {
    objects: [obj('a', 0, [part(0, body)], [cap('a', 0)]), obj('b', 1, [part(1, body)], [cap('b', 1)])],
  }));
  const plugin = scorePaper(d, row(['ok', 'filtered', 'empty', 'empty', 'empty'], {
    objects: [obj('cross', 0, [part(0, body)], [cap('next-page', 1)])],
    unpaired_captions: [cap('current-page', 0)],
  }));
  const report = summarize([plugin]);
  assert.deepEqual(pairs(report.thresholds[.75], 'recall'), [[1, 2], [2, 2], [0, 2]]);
  assert.deepEqual(report.thresholds[.75].missingPair, { bothMatchedUnpaired: 1 });
  assert.deepEqual(report.thresholds[.75].unavailableTargets, { filtered: 1 });
  assert.equal(report.crossPage.noSamePageProjection, 1);
  assert.equal(report.thresholds[.75].precision.pair.rate, null);
  const delta = comparePaired([native], [plugin])[.75];
  assert.equal(delta.fixedScope.pair.nativeOnly, 2);
  assert.equal(delta.bothObserved.pair.nativeOnly, 1);
});

test('unavailable, successful empty, and formula-only negative pages stay distinct', () => {
  const d = doc([0, 1, 2, 3, 4], [label(0), label(2), label(3)]);
  const paper = scorePaper(d, row(['error', 'empty', 'filtered', 'unobserved', 'ok'], {
    objects: [obj('failed', 0, [part(0, body)], [cap('failed', 0)])],
    formulas: [{ id: 'equation', page: 4 }],
  }));
  const summary = summarize([paper]);
  assert.deepEqual(summary.pageStates, { error: 1, empty: 1, filtered: 1, unobserved: 1, ok: 1 });
  assert.equal(summary.trueEmpty, 1);
  assert.equal(summary.formulaOnlyPages, 1);
  assert.equal(summary.negative.formulas, 1);
  assert.deepEqual(summary.negative.emitted, { body: 0, caption: 0, pair: 0 });
  assert.deepEqual(pairs(summary.thresholds[.5], 'recall'), [[0, 3], [0, 3], [0, 3]]);
  assert.deepEqual(pairs(summary.thresholds[.5], 'precision'), [[0, 0], [0, 0], [0, 0]]);
  assert.equal(paper.withheld.length, 3);
});

test('wrong-link lower bound does not credit cross-matched ends', () => {
  const b = [20, 10, 28, 18], c = [20, 0, 28, 4];
  const d = doc([0], [label(0, 'f1'), label(0, 'f2', { rect: b, captionRect: c })]);
  const paper = scorePaper(d, row(['ok', 'empty', 'empty', 'empty', 'empty'], {
    objects: [obj('one', 0, [part(0, body)], [cap('unrelated', 0, c)]),
      obj('two', 0, [part(0, b)], [cap('unrelated-two', 0, caption)])],
  }));
  const report = summarize([paper]).thresholds[.75];
  assert.deepEqual(pairs(report, 'precision'), [[2, 2], [2, 2], [0, 2]]);
  assert.equal(report.wrongLinks, 2);
  assert.deepEqual(report.missingPair, { bothMatchedUnpaired: 2 });
});

test('plugin projection uses only persisted decisions and never turns a crop into caption geometry', () => {
  const result = { id: 'r', kind: 'figure', pageIndex: 0, rect: [0, 0, 8, 18], imageFile: 'images/r.png' };
  const formula = { id: 'q', kind: 'formula', pageIndex: 0, rect: body, imageFile: 'images/q.png' };
  const subject = { id: 'native-region', pageIndex: 0, rect: body };
  const wrap = (result, tag) => ({ result, kind: result.kind, subject, caption: null,
    status: tag, detectedCrop: { pageIndex: 0, rect: result.rect } });
  const events = [{ type: 'attachment-open', pageCount: 5 }, { type: 'page', pageIndex: 0, status: 'analyzed', decisions: [
    wrap(result, 'committed'), wrap(formula, 'committed'), { ...wrap(result, 'duplicate'), result: null },
  ] }, { type: 'page', pageIndex: 2, status: 'skipped', decisions: [] }];
  const readPng = r => ({ path: r.imageFile, sha256: identity.sha256 });
  const out = normalizePlugin(identity, events, [result, formula], readPng);
  assert.deepEqual(out.objects.map(o => [o.id, o.body_parts, o.captions]), [['r', [part(0, body)], []]]);
  assert.equal(out.candidates.length, 1);
  assert.equal(out.review_only_objects[0].id, 'q');
  assert.equal(out.pages[2].status, 'filtered');
  assert.equal(out.pages[1].status, 'unobserved');
  assert.throws(() => normalizePlugin(identity, events, [{ ...result, rect: body }, formula], readPng), /trace\/native result differ/);
});
