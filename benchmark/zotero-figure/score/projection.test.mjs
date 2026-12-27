import assert from 'node:assert/strict';
import test from 'node:test';
import { projectPublic, replayPublic } from './projection.mjs';

const custody = Object.fromEntries(['scoreSealSha256', 'adoptionSealSha256', 'nativeGeometrySha256', 'runnerSealSha256',
  'recordsSha256', 'pluginSummarySha256', 'projectionSealSha256'].map((k, i) => [k, String(i).repeat(64)]));
const hidden = '/private/path';
const shown = [
  { id: `${hidden}/id`, sha256: 'f'.repeat(64), page_count: 8, completePages: [3, 7], checks: [{ kind: 'figure', key: 'private-target-key', pageIndex: 3 }] },
  { id: 'paper-title', sha256: 'e'.repeat(64), page_count: 7, completePages: [1], checks: [{ kind: 'table', key: 'private-table-key', pageIndex: 1, complex: true }] },
];

function arm(states, time, emit, unknown) {
  const casesFor = (d, id) => d.checks.map(c => ({
    label: { ...c, text: 'private-caption', rect: [9343, 7542, 9731, 7883] },
    tags: [c.kind, id === 0 ? 'en' : 'zh-CN', ...(c.complex ? ['complex'] : [])],
    body: emit[id] ? { output: { id: hidden, rect: [9343, 7542, 9731, 7883] } } : null,
    caption: null, pair: null,
    ...(c.complex ? { content: { body: emit[id], caption: false, pair: false } } : {}),
  }));
  return {
    scores: shown.map((d, i) => ({ sha256: d.sha256, pages: d.completePages.map(page => ({ page,
      status: unknown[i] ? 'unobserved' : page === 7 ? 'empty' : states[i] === 'partial' ? 'error' : 'ok',
      emitted: { body: emit[i] && page !== 7 ? 1 : 0, caption: 0, pair: 0 }, formula: [] })),
      perThreshold: Object.fromEntries([.50, .75].map(t => [t, { cases: casesFor(d, i) }])) })),
    timing: shown.map((d, i) => ({ sha256: d.sha256, page_count: d.page_count, status: states[i],
      wallSeconds: time[i], conversionSeconds: null, nativeRecords: unknown[i] ? null : emit[i] ? 1 : 0,
      confidential: hidden })),
  };
}

test('publication retains numeric real masks and same-paper states across shuffled lanes, never raw fields', () => {
  const clean = arm(['ok', 'ok'], [1.5, 2.5], [true, true], [false, false]);
  const dirty = arm(['ok', 'partial'], [4.5, 11], [true, false], [false, false]);
  const noStart = arm(['ok', 'unobserved'], [3.5, null], [false, false], [false, true]);
  dirty.scores.reverse();
  noStart.timing.reverse();
  const { data, localIndex } = projectPublic(shown, [clean, clean, dirty, noStart], custody);
  const result = replayPublic(data, false);
  const samePdf = localIndex.papers.indexOf(shown[1].sha256);
  assert.equal(data.paperPages[samePdf], 7);
  assert.deepEqual(data.measurements[2][samePdf].slice(0, 4), [1, 11, null, 0]);
  assert.deepEqual(data.measurements[3][samePdf].slice(0, 4), [5, null, null, null]);
  assert.equal(result['zotero-figure/first'].wallSeconds, 4.5);
  assert.equal(result['zotero-figure/first'].measuredPages, 8);
  assert.deepEqual(result['zotero-figure/cached-png-reanalysis'].paperStates, [1, 0, 0, 0, 0, 1]);
  assert.deepEqual(result['native/cold'].hits, [[2, 0, 0], [2, 0, 0]]);
  assert.deepEqual(result['zotero-figure/first'].emitted, [1, 0, 0]);
  assert.equal(data.alternate.length, 1);
  const bytes = JSON.stringify(data);
  for (const value of [hidden, shown[0].sha256, shown[1].sha256, 'paper-title', 'private-target-key', 'private-caption', '9343']) assert(!bytes.includes(value));
});

test('publication rejects an unknown timing identity, and replay rejects a false hit or fake unstarted cost', () => {
  const clean = arm(['ok', 'ok'], [1, 2], [false, false], [false, false]);
  const nobody = arm(['unobserved', 'unobserved'], [null, null], [false, false], [true, true]);
  assert.throws(() => projectPublic(shown, [clean, clean, nobody, { ...nobody, timing: nobody.timing.map(p => ({ ...p,
    sha256: p.sha256.replaceAll('e', 'a') })) }], custody), /unbound same-PDF timing or score/);
  const { data } = projectPublic(shown, [clean, clean, nobody, nobody], custody);
  const falseHit = structuredClone(data);
  falseHit.targets[0][2][0] = 4;
  assert.throws(() => replayPublic(falseHit, false));
  data.measurements[2][0][1] = 1;
  assert.throws(() => replayPublic(data, false));
});
