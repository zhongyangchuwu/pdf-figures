import assert from 'node:assert/strict';
import test from 'node:test';
import { assignPairs, crossesLane } from '../dist/v3/pair-assignment.js';
import { resolvePageV3 } from '../dist/v3/resolve.js';

const edge = (captionIndex, body, score) => ({ captionIndex, body, score });
const labels = (result) => result.map(({ captionIndex, body }) => [captionIndex, body]).sort((a, b) => a[0] - b[0]);
const sameBody = (a, b) => a.body === b.body;

test('assigns the shared body to the caption with no alternative', () => {
  const options = [edge(0, 'shared', 1), edge(0, 'other', 0.83), edge(1, 'shared', 0.88), edge(3, 'isolated', 0.7)];
  assert.deepEqual(labels(assignPairs(options, 4, sameBody)), [[0, 'other'], [1, 'shared'], [3, 'isolated']]);
});

test('rejects incompatible links even when they use distinct bodies and score higher', () => {
  const box = (y) => [10, y, 200, y + 10];
  const options = [edge(0, 1, 1), edge(1, 0, 1), edge(0, 0, 0.79), edge(1, 1, 0.78)].map(e => ({
    ...e, anchor: box(100 - e.captionIndex * 60), region: box(120 - e.body * 60), sideways: false,
  }));
  const conflict = (a, b) => sameBody(a, b) || crossesLane(a, b);
  assert.deepEqual(labels(assignPairs(options, 2, conflict)), [[0, 0], [1, 1]]);
});

test('keeps independent columns even where their vertical order differs', () => {
  const left = { anchor: [10, 100, 200, 110], region: [10, 60, 200, 70], sideways: false };
  const right = { anchor: [230, 70, 420, 80], region: [230, 110, 420, 120], sideways: false };
  assert.equal(crossesLane(left, right), false);
});

test('leaves a caption unmatched if all its bodies would harm the global result', () => {
  const options = [edge(0, 'shared', 1), edge(1, 'shared', 0.45), edge(2, 'shared', 0.40)];
  assert.deepEqual(labels(assignPairs(options, 3, sameBody)), [[0, 'shared']]);
});

for (const kind of ['figure', 'table']) {
  test(`links adjacent ${kind}s in reading order even when one body has stronger evidence`, () => {
    const tops = kind === 'figure' ? [510, 383] : [635, 508];
    const text = tops.map((top, i) => ({
      text: `${kind === 'figure' ? 'Figure' : 'Table'} ${i + 1}. Measurements by region`,
      rect: [60, top - 10, 285, top], fontSize: 10, hasEOL: true,
    }));
    const plots = kind === 'figure' ? [[54, 535, 300, 625], [54, 405, 300, 498]]
      : [[54, 510, 300, 602], [54, 375, 300, 468]];
    const visual = [
      ...plots.map((rect, i) => ({ kind, rect, score: (i === 1) === (kind === 'figure') ? 0.99 : 0.4 })),
      ...text.map(({ rect }) => ({ kind: `${kind}-caption`, rect, score: 0.96 })),
    ];
    const result = resolvePageV3({ pageIndex: 0, viewBox: [0, 0, 600, 750], text, graphics: [] }, visual, []);
    assert.deepEqual(result.map(r => [r.kind, r.label, r.body?.rect]), [[kind, '1', plots[0]], [kind, '2', plots[1]]]);
  });
}

test('permits a figure caption above its plot but never assigns a closer table to it', () => {
  const text = [{ text: 'Figure 1. A measured curve', rect: [60, 400, 236, 410], fontSize: 10 }];
  const plot = [40, 248, 267, 387];
  const result = resolvePageV3({ pageIndex: 0, viewBox: [0, 0, 600, 750], text, graphics: [] }, [
    { kind: 'table', rect: [40, 413, 267, 560], score: 0.99 }, { kind: 'figure', rect: plot, score: 0.71 },
  ], []);
  assert.deepEqual(result.map(r => r.body?.rect), [plot]);
});

test('keeps a readable caption margin inside the page and clear of adjoining ink', () => {
  const title = 'Figure 1. A measured curve.';
  const text = [
    { text: title, rect: [1, 400, 236, 410], fontSize: 10, hasEOL: true },
    { text: 'The next paragraph is not part of the figure.', rect: [1, 389, 250, 399], fontSize: 10 },
  ];
  const plot = [0, 411, 253, 528];
  const [record] = resolvePageV3({ pageIndex: 0, viewBox: [0, 0, 600, 750], text, graphics: [] },
    [{ kind: 'figure', rect: plot, score: 0.91 }], []);
  const { rect, parts } = record.caption;
  assert.equal(record.caption.text, title);
  assert.deepEqual(rect, parts[0].rect);
  assert.ok(rect[0] >= 0 && rect[0] < 1 && rect[2] > 236);
  assert.ok(rect[1] > 399 && rect[1] < 400 && rect[3] > 410 && rect[3] < plot[1]);
});

test('a visual diagram and its ruled grid stay together under one numbered heading', () => {
  const plots = [[50, 460, 350, 640], [50, 140, 350, 410]];
  const visual = plots.map(rect => ({ rect, score: 0.9, kind: 'figure' }));
  const text = [], graphics = [];
  for (const [i, box] of plots.entries()) {
    text.push({ text: `Table ${i + 5}. Comparison of treatments`, fontSize: 10, rect: [90, box[3]+5, 310, box[3]+15] });
    const bottom = box[1];
    for (const y of [bottom, bottom+80, bottom+95]) graphics.push([50, y, 350, y+0.5]);
    for (let row = 0; row < 6; row++) for (const x of [68, 175, 290]) {
      const y = bottom + 5 + row * 13;
      text.push({ text: String(10+row), fontSize: 9, rect: [x,y,x+13,y+9] });
    }
  }
  const results = resolvePageV3({ pageIndex: 0, viewBox: [0,0,450,750], text, graphics }, visual, []);
  assert.deepEqual(results.map(r => [r.label,r.body?.rect]), [['5',plots[0]], ['6',plots[1]]]);
});

test('numbered neighbors cannot trade columns on the same baseline', () => {
  const left = { anchor:[10,100,190,110], region:[150,120,320,300], ordinal:3, sideways:false };
  const right = { anchor:[155,100,330,110], region:[10,120,180,300], ordinal:4, sideways:false };
  assert.equal(crossesLane(left,right), true);
  assert.equal(crossesLane({...left,region:right.region},{...right,region:left.region}), false);
});
