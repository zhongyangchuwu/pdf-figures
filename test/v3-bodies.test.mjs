import assert from 'node:assert/strict';
import test from 'node:test';
import { bodyCandidates } from '../dist/v3/bodies.js';
import { panelLabels } from '../dist/v3/body-panels.js';
import { tableNotes, tableOuterEdges } from '../dist/v3/body-tables.js';
import { bodyLayout } from '../dist/v3/body-geometry.js';

const viewBox = [0, 0, 620, 760];
const text = (text, rect) => ({ text, rect, fontSize: 10 });
const page = (graphics = [], text = []) => ({ pageIndex: 0, viewBox, graphics, text });
const title = (kind, label, rect, value, parts = [{ rect, text: value }]) =>
  ({ kind, label, rect, text: value, parts, confidence: 1 });
const detection = (kind, rect, score = 0.8) => ({ kind, rect, score });
const inside = (r, b) => r[0] >= b[0] && r[1] >= b[1] && r[2] <= b[2] && r[3] <= b[3];
const extent = (rects) => [Math.min(...rects.map((r) => r[0])), Math.min(...rects.map((r) => r[1])),
  Math.max(...rects.map((r) => r[2])), Math.max(...rects.map((r) => r[3]))];

function tableFixture() {
  const caption = title('table', '1', [70, 565, 450, 575], 'Table 1. A comparison of observations');
  const table = [65, 352, 461, 560];
  const rules = [[65, 559, 461, 560], [65, 534, 461, 535], [65, 352, 461, 353]];
  const cells = Array.from({ length: 13 }, (_, i) => 545 - i * 15).flatMap((y, i) => [
    text(i ? `Visit ${i}` : 'Visit number', [71, y, 128, y + 9]),
    text(i ? `${14 + i}` : 'Treatment', [197, y, 250, y + 9]),
    text(i ? `${40 + i}` : 'Control group', [391, y, 454, y + 9]),
  ]);
  const outside = text('This separate paragraph begins after the closing rule, outside the table.',
    [70, 326, 455, 341]);
  return { caption, rules, cells, outside, table };
}

test('recovers all repeated table rows and the last column without taking neighboring prose', () => {
  const { caption, rules, cells, outside, table } = tableFixture();
  const rough = [79, 386, 434, 548];
  const found = bodyCandidates(page(rules, [...cells, outside]), caption, [caption],
    [detection('table', rough)], []);
  assert.deepEqual(found[0].rect, table);
  assert.ok(found.some((body) => body.rect.every((coordinate, edge) => coordinate === rough[edge])),
    'the differing unrefined visual extent remains an alternative');
  for (const cell of cells) assert.ok(inside(cell.rect, found[0].rect), cell.text);
  assert.ok(outside.rect[3] < found[0].rect[1]);
});

test('recognizes segmented rules after a local quarter turn while returning PDF coordinates', () => {
  const { caption, rules, cells, outside, table } = tableFixture();
  const turn = ([x0, y0, x1, y1]) => [600 - y1, x0, 600 - y0, x1];
  const rotated = title('table', '1', turn(caption.rect), caption.text);
  const fragments = rules.flatMap(([left, bottom, right, top]) => [
    [left, bottom, 190, top], [190.4, bottom, 384, top], [384, bottom, right, top],
  ]).map(turn);
  const local = page(fragments, [...cells, outside].map((t) => ({ ...t, rect: turn(t.rect) })));
  const found = bodyCandidates(local, rotated, [rotated], [], []);
  assert.deepEqual(found[0].rect, turn(table));
  assert.ok(found[0].rects.every((r) => inside(r, found[0].rect)));
});

test('extends a clipped axis tick and does not keep detached article prose in the best body', () => {
  const caption = title('figure', '2', [60, 185, 307, 196], 'Figure 2. A response to treatment');
  const ink = [70, 220, 305, 377];
  const tick = text('900', [301, 280, 316, 288]);
  const legend = text('Series B (mean)', [281, 346, 317, 356]);
  const prose = text('A separate paragraph starts above the chart and is not a title.', [65, 405, 330, 416]);
  const original = [65, 220, 309, 414];
  const [best] = bodyCandidates(page([ink], [tick, legend, prose]), caption, [caption],
    [detection('figure', original)], []);
  assert.ok(inside(tick.rect, best.rect));
  assert.ok(inside(legend.rect, best.rect));
  assert.ok(best.rect[3] <= prose.rect[1]);
});

test('preserves an edge legend when its repair barely changes the full figure IoU', () => {
  const caption = title('figure', '4', [42, 180, 560, 196], 'Figure 4. Combined plots');
  const detected = [39, 208, 570, 700];
  const paint = [46, 214, 548, 690];
  const legend = text('Reference', [557, 400, 575, 408]);
  const [best] = bodyCandidates(page([paint], [legend]), caption, [caption], [],
    [native(caption, detected)]);
  assert.ok(inside(legend.rect, best.rect));
  assert.deepEqual(extent(best.rects), best.rect);
});

test('only actual bilingual caption members are excluded, not the union across their body', () => {
  const before = { rect: [72, 560, 380, 571], text: '图1 位置与响应' };
  const after = { rect: [72, 228, 382, 239], text: 'Fig. 1 Location and response' };
  const caption = title('figure', '1', extent([before.rect, after.rect]),
    `${before.text}\n${after.text}`, [before, after]);
  const body = [80, 250, 408, 540];
  const [best] = bodyCandidates(page(), caption, [caption], [detection('figure', body)], []);
  assert.deepEqual(best.rect, body);
});

const tiles = [[60, 486, 206, 596], [249, 487, 396, 596], [60, 324, 206, 435], [249, 325, 396, 435]];
const labels = [
  text('(a)', [127, 474, 139, 483]), text('(b)', [317, 475, 329, 484]),
  text('(c)', [127, 312, 139, 321]), text('(d)', [317, 313, 329, 322]),
];
const panelCaption = title('figure', '1', [60, 295, 397, 306], 'Figure 1. Responses by treatment (a)–(d).');
const native = (caption, rect, rects = [rect]) => ({
  kind: caption.kind, label: caption.label, pageIndex: 0,
  caption: { rect: caption.rect, text: caption.text }, body: { rect, rects, text: '' },
});

test('a single-language alternative cannot borrow the other caption as figure content', () => {
  const en = title('figure', '2', [80, 215, 340, 225], 'Fig. 2 Surface detail');
  const zh = title('figure', '2', [145, 229, 260, 239], '图 2 表面细节');
  const both = title('figure', '2', extent([zh.rect, en.rect]), `${zh.text}\n${en.text}`, [zh, en]);
  const plot = [75, 242, 345, 406];
  const menu = [native(en, [75, 229, 345, 406])];
  const visual = [detection('figure', plot)];
  const alternatives = [zh, en, both];
  const [best] = bodyCandidates(page(), both, alternatives, visual, menu);
  assert.deepEqual(best.rect, plot);
  const singles = bodyCandidates(page(), en, alternatives, visual, menu);
  assert.ok(singles.every(({ rect }) => !inside(zh.rect, rect)));
});

test('prefers the complete ordered four-panel figure over an old single-panel association', () => {
  const found = bodyCandidates(page(tiles, labels), panelCaption, [panelCaption], [],
    [native(panelCaption, tiles[3])]);
  const best = found[0];
  assert.deepEqual(best.subpanels.map(({ label }) => label), ['a', 'b', 'c', 'd']);
  for (let i = 0; i < tiles.length; ++i) {
    const panel = best.subpanels[i];
    assert.ok(inside(tiles[i], panel.rect) && inside(labels[i].rect, panel.rect));
    assert.ok(inside(panel.rect, best.rect));
  }
  assert.ok(found.some((candidate) => candidate.rect[0] === tiles[3][0] && candidate.rect[2] === tiles[3][2]));
});

test('recovers physically marked continuation panels under the same cross-column figure', () => {
  const leftCaption = title('figure', '1', [60, 295, 208, 306], 'Figure 1. First views (a)–(b).');
  const parent = extent([...tiles, ...labels.map((item) => item.rect)]);
  const [best] = bodyCandidates(page(tiles, labels), leftCaption, [leftCaption],
    [detection('figure', parent)], []);
  assert.deepEqual(best.subpanels.map(({ label }) => label), ['a', 'b', 'c', 'd']);
  assert.ok(inside(parent, best.rect));
});

test('does not invent missing panels or join marked boxes across a painted divider', () => {
  const old = [native(panelCaption, tiles[3])];
  const divided = bodyCandidates(page([...tiles, [224, 318, 226, 605]], labels),
    panelCaption, [panelCaption], [], old);
  assert.ok(divided.every((candidate) => candidate.subpanels.length === 0));
  const missing = bodyCandidates(page([tiles[3]], labels), panelCaption, [panelCaption], [], old);
  assert.ok(missing.every((candidate) => candidate.subpanels.length === 0));
});

test('maintains bounded real body ranges and removes near duplicates without dropping distinct crops', () => {
  const caption = title('figure', '4', [46, 200, 380, 212], 'Figure 4. Test samples');
  const first = [45, 230, 378, 452];
  const distinct = [70, 234, 241, 439];
  const input = [first, [45.4, 230.5, 378.5, 452.3], distinct,
    [-15, 220, 398, 491], [NaN, 220, 380, 440], [360, 450, 345, 555], [-20, 235, -10, 390]];
  const found = bodyCandidates(page(), caption, [caption], input.map((r) => detection('figure', r)), []);
  assert.equal(found.filter((b) => Math.abs(b.rect[0] - first[0]) < 1 && Math.abs(b.rect[3] - first[3]) < 1).length, 1);
  assert.ok(found.some((b) => b.rect[0] === 0));
  assert.ok(found.some((b) => b.rect[0] === distinct[0] && b.rect[2] === distinct[2]));
  for (const candidate of found) {
    assert.ok(inside(candidate.rect, viewBox));
    assert.ok(candidate.rects.every((r) => inside(r, candidate.rect)));
  }
});

test('cannot produce a subject from a running-text mention alone', () => {
  const caption = title('figure', '3', [70, 270, 320, 280], 'Figure 3 illustrates the outcome above.');
  const prose = text('A separate passage follows this discussion in ordinary running text.', [70, 255, 374, 267]);
  assert.deepEqual(bodyCandidates(page([], [prose]), caption, [caption], [], []), []);
});

test('recognizes spaced full-width panel labels and uses separate raster rows without emitting them as bodies', () => {
  const top = [50, 438, 450, 530], bottom = [50, 320, 450, 412];
  const markers = [text('（ ａ）', [140, 425, 151, 434]), text('（ ｂ）', [347, 425, 358, 434]),
    text('（ ａ） First measurement', [124, 412, 195, 422]), text('（ ｂ） Second measurement', [326, 412, 398, 422]),
    text('（ ｃ）', [142, 307, 153, 316]), text('（ ｄ）', [347, 307, 358, 316]),
    text('（ ｃ） Third measurement', [124, 294, 195, 304]), text('（ ｄ） Fourth measurement', [326, 294, 398, 304])];
  const caption = title('figure', '2', [120, 275, 381, 285], 'Fig. 2. Recorded responses');
  const [best] = bodyCandidates(page([top, bottom], markers), caption, [caption],
    [detection('figure', [50, 294, 450, 530])], []);
  assert.deepEqual(best.subpanels.map((p) => p.label), ['a', 'b', 'c', 'd']);
  assert.ok(best.subpanels.every(({ rect }, i) => inside(markers[i < 2 ? i : i + 2].rect, rect)));
  assert.deepEqual(best.rect, [50, 294, 450, 530]);
});

test('removes an adjacent confidently detected table from an overextended figure proposal', () => {
  const figure = title('figure', '1', [120, 200, 370, 210], 'Fig. 1. Results by cohort');
  const table = title('table', '1', [90, 601, 510, 611], 'Table 1. Cohort statistics');
  const plot = [70, 217, 492, 461], next = [61, 467, 510, 598];
  const [best] = bodyCandidates(page(), figure, [figure, table],
    [detection('figure', [62, 217, 509, 598]), detection('table', next)], []);
  assert.ok(inside(plot, best.rect));
  assert.equal(best.rect[3], next[1]);
});

test('recovers the full chart when a merged visual box ends inside the neighboring table title', () => {
  const plot = title('figure', '5', [102, 90, 422, 100], 'Figure 5. Composite plot');
  const stats = title('table', '3', [48, 529, 489, 555], 'Table 3. Summaries by condition');
  const coarse = detection('figure', [42, 106, 490, 546], 0.47);
  const table = detection('table', [37, 353, 496, 526], 0.43);
  const [best] = bodyCandidates(page([[60, 118, 460, 225], [60, 240, 460, 348]]),
    plot, [plot, stats], [coarse, table], []);
  assert.ok(inside([60, 118, 460, 348], best.rect));
  assert.ok(best.rect[3] <= table.rect[1]);
});

test('assigns a label in a panel gutter to its nearest chart only', () => {
  const upper = { label: 'a', rect: [60, 440, 235, 560] };
  const lower = { label: 'b', rect: [60, 310, 235, 425] };
  const label = text('Measured angle (degrees)', [100, 429, 196, 438]);
  const parent = [59, 305, 238, 561];
  const ink = [67, 436, 92, 456];
  const [first, second] = panelLabels([upper, lower], parent, { unit: 10, text: [label], graphics: [ink] }, [], []);
  assert.ok(inside(label.rect, first.rect));
  assert.ok(inside(ink, first.rect));
  assert.deepEqual(second.rect, lower.rect);
});

test('snaps to the table rules without losing a spanning header or taking the paragraph below', () => {
  const heading = text('Conditions by sample type', [163, 554, 298, 565]);
  const prose = text('This paragraph starts outside the table and refers to its results.', [46, 322, 447, 334]);
  const layout = { unit: 10, graphics: [[45, 567, 465, 568], [45, 549, 465, 550], [45, 340, 465, 341]],
    text: [heading, prose] };
  const rect = tableOuterEdges([45, 320, 465, 550], layout, [[44, 339, 466, 568]], [], [prose.rect]);
  assert.ok(inside(heading.rect, rect));
  assert.ok(rect[1] > prose.rect[3]);
});

test('restores the top of a matching paint object without extending the crop to a running header', () => {
  const caption = title('figure', '1', [68, 220, 455, 230], 'Figure 1. Recorded rates');
  const rough = [61, 255, 455, 541];
  const paint = [62, 258, 456, 571];
  const header = text('Research journal', [99, 588, 165, 597]);
  const visual = [detection('figure', rough)];
  const [best] = bodyCandidates(page([paint], [header]), caption, [caption], visual, []);
  assert.ok(inside(paint, best.rect));
  assert.ok(header.rect[1] > best.rect[3]);

  const intruding = { ...header, rect: [99, 553, 165, 562] };
  const [blocked] = bodyCandidates(page([paint], [intruding]), caption, [caption], visual, []);
  assert.ok(intruding.rect[1] > blocked.rect[3]);
});

test('removes a split folio from a coarse body but preserves a detached chart title in the same margin', () => {
  const caption = title('figure', '2', [94, 327, 498, 337], 'Figure 2. Output');
  const paint = [60, 350, 561, 690];
  const visual = [detection('figure', [61, 351, 560, 713], 0.94)];
  const head = [text('Journal', [56, 705, 95, 714]), text('42', [536, 705, 547, 714])];
  const [clean] = bodyCandidates(page([paint], head), caption, [caption], visual, []);
  assert.ok(inside(paint, clean.rect) && clean.rect[3] < head[0].rect[1]);
  const sliver = detection('figure', [61, 351, 560, 706], 0.94);
  const [smallOverlap] = bodyCandidates(page([paint], head), caption, [caption], [sliver], []);
  assert.ok(inside(paint, smallOverlap.rect) && smallOverlap.rect[3] < head[0].rect[1]);
  const centered = text('Phase 2 measurements', [226, 704, 398, 714]);
  const [retained] = bodyCandidates(page([paint], [centered]), caption, [caption], visual, []);
  assert.ok(inside(centered.rect, retained.rect));
});

test('includes a detached display title over its painted column, without taking nearby prose or a neighbor', () => {
  const caption = title('figure', '1', [65, 211, 435, 221], 'Figure 1. Outcomes by cohort');
  const plot = [65, 245, 435, 575];
  const heading = { ...text('Measured Outcomes for the Extended Treatment Group', [135, 583, 360, 599]), fontSize: 15 };
  const footer = text('series B', [78, 250, 115, 259]);
  const above = text('This sentence belongs to the article, not the plot.', [66, 607, 416, 618]);
  const beside = { ...heading, rect: [452, 583, 609, 599] };
  const local = page([plot], [heading, footer, above, beside]);
  const visual = [detection('figure', plot)];
  const [best] = bodyCandidates(local, caption, [caption], visual, []);
  assert.ok(inside(heading.rect, best.rect));
  assert.ok(above.rect[1] > best.rect[3]);
  assert.ok(beside.rect[0] > best.rect[2]);

  const competing = detection('figure', [63, 582, 437, 650]);
  const [blocked] = bodyCandidates(local, caption, [caption], [...visual, competing], []);
  assert.ok(heading.rect[1] > blocked.rect[3]);
  const [runningText] = bodyCandidates(page([plot], [{ ...heading, fontSize: 10 }, footer, above]),
    caption, [caption], visual, []);
  assert.ok(heading.rect[1] > runningText.rect[3]);
});

test('returns note lines separately from the ruled table and leaves the next section out', () => {
  const { caption, rules, cells, table } = tableFixture();
  const marker = { ...text('a', [78, 343, 82, 350]), fontSize: 6 };
  const first = text('Measures are shown as mean values.', [85, 339, 276, 348]);
  const last = text('SE: standard error.', [78, 327, 167, 336]);
  const section = text('Discussion', [70, 299, 193, 310]);
  const visual = [detection('table', table), detection('table-footnote', [72, 325, 300, 351], 0.9),
    detection('table-footnote', [73, 325, 302, 350], 0.81)];
  const local = page(rules, [...cells, marker, first, last, section]);
  const [best] = bodyCandidates(local, caption, [caption], visual, []);
  assert.deepEqual(best.rect, table);
  assert.deepEqual(tableNotes(bodyLayout(local, caption), best, [caption], visual), [{
    rect: extent([marker.rect, first.rect, last.rect]),
    text: 'a Measures are shown as mean values.\nSE: standard error.',
  }]);
});

test('ignores unsupported note boxes above the table, in its body and across an intervening caption', () => {
  const { caption, rules, cells, table } = tableFixture();
  const next = title('figure', '2', [70, 338, 443, 348], 'Figure 2. The individual observations');
  const paragraph = text('The individual observations are then discussed in greater detail.', [73, 327, 440, 336]);
  const after = { ...paragraph, text: 'Notes: individual observations are listed in the next figure.' };
  const before = text('Notes: unrelated information', [73, 586, 235, 596]);
  const local = page(rules, [...cells, before, after]);
  const visual = [detection('table', table)];
  const [best] = bodyCandidates(local, caption, [caption], visual, []);
  assert.deepEqual(tableNotes(bodyLayout(local, caption), best, [caption, next], [
    ...visual, detection('table-footnote', [67, 583, 452, 600], 0.9),
    detection('table-footnote', [67, 357, 452, 380], 0.9),
    detection('table-footnote', [67, 325, 452, 337], 0.9),
  ]), []);
  const withProse = page(rules, [...cells, paragraph]);
  assert.deepEqual(tableNotes(bodyLayout(withProse, caption), best, [caption], [
    ...visual, detection('table-footnote', [67, 325, 452, 337], 0.9),
  ]), []);
});
