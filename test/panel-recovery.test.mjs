import assert from 'node:assert/strict';
import test from 'node:test';
import { extractPageFigures } from '../dist/index.js';

const lead = 'Figure 1. Response under conditions (a), (b), (c), (d), and (e).';
const captionRect = [30, 87, 375, 97];
const tail = [124, 121, 291, 225];
const panels = [
  [30, 345, 192, 453], [224, 346, 386, 454],
  [30, 232, 192, 333], [224, 233, 386, 334],
  tail,
];
const text = (text, rect) => ({ text, rect, fontSize: 10 });
const markers = [
  text('(a)', [106, 333, 117, 343]), text('(b)', [300, 334, 311, 344]),
  text('(c)', [106, 220, 117, 230]), text('(d)', [300, 221, 311, 231]),
  text('(e)', [201, 109, 212, 119]),
];

function figures({ body = panels, mark = markers, caption = lead, extra = [] } = {}) {
  return extractPageFigures({
    pageIndex: 0,
    viewBox: [0, 0, 800, 500],
    graphics: body,
    text: [text(caption, captionRect), ...mark, ...extra],
  });
}

function assertTailOnly(figure) {
  assert.deepEqual(figure.body?.rects, [[124, 109, 291, 225]]);
}

test('recovers the full marked array above a centered final panel and preserves its caption', () => {
  const [figure] = figures({ extra: [
    text('10', [371, 358, 384, 368]),
    text('Series legend', [40, 435, 112, 445]),
    text('A note outside the figure', [30, 55, 165, 65]),
  ] });
  assert.deepEqual(figure.caption, { text: lead, rect: captionRect });
  assert.deepEqual(figure.body?.rect, [30, 109, 386, 454]);
  for (const [x0, y0, x1, y1] of panels)
    assert.ok(figure.body.rects.some(([left, bottom, right, top]) =>
      left <= x0 && bottom <= y0 && right >= x1 && top >= y1));
  assert.match(figure.body.text, /Series legend/u);
  assert.match(figure.body.text, /(?:^|\n)10(?:\n|$)/u);
  assert.doesNotMatch(figure.body.text, /outside/u);
});

test('similar native boxes without matching visual and caption markers stay independent', () => {
  assertTailOnly(figures({ caption: 'Figure 1. One response curve.' })[0]);
  const [a, b, ...rest] = markers;
  assertTailOnly(figures({ mark: [{ ...a, text: '(b)' }, { ...b, text: '(a)' }, ...rest] })[0]);
});

test('does not join across intervening prose', () => {
  const separated = panels.map((r, i) => i === 4 ? r : [r[0], r[1] + 7, r[2], r[3] + 7]);
  const shifted = markers.map((line, i) => {
    const dy = i === 4 ? 0 : i < 2 ? 7 : 20;
    const [x0, y0, x1, y1] = line.rect;
    return { ...line, rect: [x0, y0 + dy, x1, y1 + dy] };
  });
  assert.equal(figures({ body: separated, mark: shifted })[0].body?.rects.length, panels.length);
  const [figure] = figures({ body: separated, mark: shifted, extra: [
    text('This independent document paragraph separates the illustrations.', [31, 227, 380, 237]),
  ] });
  assertTailOnly(figure);
});

test('does not claim separately captioned panels even when the markers match', () => {
  const separated = panels.map((r, i) => i < 4 ? [r[0], r[1] + 15, r[2], r[3] + 15] : r);
  const shifted = markers.map((line, i) => i < 4 ? { ...line, rect: [
    line.rect[0], line.rect[1] + 15, line.rect[2], line.rect[3] + 15,
  ] } : line);
  const upperCaption = 'Figure 2. An independent illustration.';
  const pair = figures({ body: separated, mark: shifted, extra: [text(upperCaption, [30, 227, 385, 237])] });
  const upper = pair.find(figure => figure.label === '2');
  const lower = pair.find(figure => figure.label === '1');
  assert.equal(upper.caption.text, upperCaption);
  assert.deepEqual(lower.caption, { text: lead, rect: captionRect });
  assert.ok(upper.body?.rect[1] >= 237, 'upper panels stay with their own caption');
  assertTailOnly(lower);
});

test('a next-column array is not pulled in by marker text alone', () => {
  const nextColumn = panels.map((r, i) => i < 4 ? [r[0] + 370, r[1], r[2] + 370, r[3]] : r);
  const shifted = markers.map((line, i) => i < 4 ? { ...line, rect: [
    line.rect[0] + 370, line.rect[1], line.rect[2] + 370, line.rect[3],
  ] } : line);
  assertTailOnly(figures({ body: nextColumn, mark: shifted })[0]);
});
