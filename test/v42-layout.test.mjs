import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePageV3 } from '../dist/v3/resolve.js';
import { buildPaperIndex } from '../dist/v4/paper-index.js';
import { bounds, contains } from '../dist/local-rules/geometry.js';

const line = (text, rect, fontSize = 10) => ({ text, rect, fontSize, hasEOL: true });
const page = (text, graphics = []) => ({ pageIndex: 0, viewBox: [0, 0, 620, 800], text, graphics });
const figure = (rect, score = 0.94) => ({ kind: 'figure', rect, score });
const title = line('Figure 3. Predictions by input scale.', [195, 190, 405, 200]);
const tileRow = (n, y, w, h) => Array.from({ length: n }, (_, i) => {
  const x = 300 - (n * (w + 10) - 10) / 2 + i * (w + 10);
  return [x, y, x + w, y + h];
});

function grouped(tiles, keys = [], detections = tiles) {
  const input = page([title, ...keys], tiles);
  const visual = detections.map((rect, i) => figure(rect, i === detections.length - 1 ? 0.99 : 0.91));
  const records = resolvePageV3(input, visual, []);
  assert.equal(records.length, 1);
  const [record] = records;
  assert.equal(record.label, '3');
  assert.deepEqual(record.body?.rect, bounds([...tiles, ...keys.map(k => k.rect)]));
  assert.equal(record.subpanels.length, tiles.length);
  for (const [i, tile] of tiles.entries()) {
    assert.ok(contains(record.subpanels[i].rect, tile));
    assert.ok(contains(record.body.rect, record.subpanels[i].rect));
  }
  const { items } = buildPaperIndex('a'.repeat(64), '4.2.0', [{ ...input, visual, rotation: 0, userUnit: 1 }], records);
  assert.equal(items.length, 1, 'no orphan tile in the gallery');
  const [x0, y0, x1, y1] = record.body.rect;
  assert.deepEqual(items[0].subjectBox, [x0, 800 - y1, x1, 800 - y0]);
  assert.equal(items[0].subpanels.length, tiles.length);
  return items[0];
}

test('a centered short caption owns all five panels, not just its nearest or highest-score tile', () => {
  const tiles = tileRow(5, 225, 91, 93);
  const keys = tiles.map(([x], i) => line(`(${String.fromCharCode(97 + i)})`, [x + 39, 211, x + 51, 221]));
  const item = grouped(tiles, keys, [...tiles].reverse());
  assert.deepEqual(item.subpanels.map(p => p.label), ['(a)', '(b)', '(c)', '(d)', '(e)']);
  assert.ok(item.confidence > 0.75 && !item.flags.includes('low-confidence'));
});

test('a centered lower panel aligns to the full row, not either tile alone', () => {
  grouped([...tileRow(2, 360, 205, 125), [180, 215, 420, 345]]);
});

test('an intervening caption closes the previous figure, not the first row of the next one', () => {
  const upper = [83, 545, 517, 710];
  const titles = [line('Figure 2. Reference layout.', [83, 523, 517, 533]), title];
  const grid = [...tileRow(2, 365, 212, 145), ...tileRow(2, 215, 212, 140)];
  const images = [upper, ...grid];
  const records = resolvePageV3(page(titles, images), images.map(r => figure(r)), []);
  assert.deepEqual(records.map(r => [r.label, r.body?.rect, r.subpanels.length]),
    [['2', upper, 0], ['3', bounds(grid), 4]]);
});

test('2×2 grid retains the far row without fabricating sublabels', () => {
  const item = grouped([...tileRow(2, 385, 197, 155), ...tileRow(2, 215, 197, 155)]);
  assert.ok(item.subpanels.every(p => p.label === ''));
});

test('3×2 grid joins across the direct caption range in row-major order', () => {
  grouped([...tileRow(3, 385, 145, 150), ...tileRow(3, 215, 145, 150)]);
});

test('stacked panels and a spanning panel with two smaller siblings keep their shared caption', () => {
  const top = [98, 355, 502, 490];
  grouped([top, [98, 215, 502, 340]]);
  grouped([top, ...tileRow(2, 215, 197, 125)]);
});

test('a single surviving center detection can recover repeated disjoint PDF image frames', () => {
  const tiles = tileRow(3, 215, 150, 120);
  assert.equal(grouped(tiles, [], [tiles[1]]).confidence, 0, 'paint alone does not prove the detector class');
});

test('independent Figure 3 and Figure 4 captions reserve their own columns even with touching plots', () => {
  const tiles = tileRow(2, 215, 230, 140);
  const labels = [line('Figure 3. Input.', [124, 190, 230, 200]), line('Figure 4. Output.', [364, 190, 470, 200])];
  const records = resolvePageV3(page(labels, tiles), tiles.map(r => figure(r)), []);
  assert.deepEqual(records.map(r => [r.label, r.body?.rect, r.subpanels]), [['3', tiles[0], []], ['4', tiles[1], []]]);
});

test('two neighboring two-panel figures each keep their own tiles and caption', () => {
  const tiles = tileRow(4, 215, 110, 132);
  const labels = [line('Figure 3. Before the intervention.', [72, 190, 290, 200]),
    line('Figure 4. After the intervention.', [310, 190, 528, 200])];
  const records = resolvePageV3(page(labels, tiles), tiles.map(r => figure(r)), []);
  assert.deepEqual(records.map(r => [r.label, r.body?.rect, r.subpanels.map(p => p.rect)]),
    [['3', bounds(tiles.slice(0, 2)), tiles.slice(0, 2)], ['4', bounds(tiles.slice(2)), tiles.slice(2)]]);
});

test('staggered figure captions do not claim a tile touching their baseline in the opposite column', () => {
  const left = [[60, 310, 165, 450], [172, 310, 287, 450]];
  const right = [[305, 340, 415, 450], [423, 340, 540, 450]];
  const images = [...left, ...right];
  const titles = [line('Figure 3. Treatment.', [60, 285, 287, 295]), line('Figure 4. Control.', [305, 315, 540, 325])];
  const records = resolvePageV3(page(titles, images), images.map(r => figure(r)), []);
  assert.deepEqual(records.map(r => [r.label, r.body?.rect, r.subpanels.map(p => p.rect)]),
    [['4', bounds(right), right], ['3', bounds(left), left]]);
});

test('enumerated irregular panels can share a corner without admitting duplicate inset detections', () => {
  const plots = [[95, 315, 505, 485], [95, 271, 220, 365], [259, 215, 505, 301]];
  const caption = line('Figure 3. (a) Overview, (b) detail and (c) response.', [95, 190, 505, 200]);
  const resolve = tiles => resolvePageV3(page([caption], tiles), tiles.map(r => figure(r)), [])[0];
  const item = resolve(plots);
  assert.deepEqual(item.body.rect, bounds(plots));
  assert.deepEqual(item.subpanels.map(p => p.rect), plots);
  const duplicate = [95, 306, 220, 405];
  assert.ok(!resolve([plots[0], duplicate, plots[2]]).subpanels.some(p => contains(p.rect, duplicate)));
});

test('gallery preserves a small unlabelled corner panel but not a second copy of the same panel', () => {
  const tiles = [[80, 310, 540, 480], [80, 286, 206, 366], [245, 221, 540, 300]];
  const record = {
    kind: 'figure', label: '3', pageIndex: 0, body: { rect: bounds(tiles), rects: tiles },
    caption: { ...title, parts: [title] }, subpanels: tiles.map(rect => ({ rect })),
  };
  const input = { ...page([title], tiles), visual: tiles.map(r => figure(r)), rotation: 0, userUnit: 1 };
  const { items } = buildPaperIndex('a'.repeat(64), '4.2.0', [input], [record, record]);
  assert.deepEqual(items.map(item => item.subpanels.map(p => p.box)),
    [[[80, 320, 540, 490], [80, 434, 206, 514], [245, 500, 540, 579]]]);
});

test('a coarse parent does not hide its three measured sibling frames', () => {
  const tiles = tileRow(3, 215, 145, 122);
  tiles[1][3] += 1;
  for (const candidates of [[bounds(tiles)], [bounds(tiles), ...tiles]]) {
    const item = grouped(tiles, [], candidates);
    assert.deepEqual(item.subpanels.map(p => p.box[0]), tiles.map(r => r[0]));
  }
});

test('neither body text between rows nor an unowned adjacent column may enter the hull', () => {
  const plots = [[80, 342, 520, 485], [80, 215, 520, 317]];
  const prose = line('The next paragraph discusses these data and their limitations.', [93, 325, 500, 335]);
  const [result] = resolvePageV3(page([title, prose], plots), plots.map(r => figure(r)), []);
  assert.deepEqual(result.body?.rect, plots[1]);
  const pair = tileRow(2, 215, 225, 145);
  const left = line('Figure 3. Schematic.', [112, 190, 230, 200]);
  const [single] = resolvePageV3(page([left], pair), pair.map(r => figure(r)), []);
  assert.deepEqual(single.body?.rect, pair[0]);
});

const table = [60, 350, 480, 540];
const heading = line('Table 1. Measured latency by system', [68, 558, 302, 568]);
const rules = [[60, 539, 480, 540], [60, 350, 480, 351]];
function tabulate(scale, extra = []) {
  const [record] = resolvePageV3(page([heading, scale, ...extra], rules), [
    { kind: 'table', rect: table, score: 0.98 }, { kind: 'table-caption', rect: heading.rect, score: 0.94 },
  ], []);
  assert.equal(record.caption.text, heading.text);
  return record.body?.rect;
}

for (const unit of ['Unit: ms', '(% )', '单位：万元']) {
  test(`a unit just above the first rule stays in the body, outside the caption: ${unit}`, () => {
    assert.deepEqual(tabulate(line(unit, [405, 543, 478, 553])), [60, 350, 480, 553]);
  });
}

test('a split unit is retained but distant, overhanging and non-unit rows are not', () => {
  assert.deepEqual(tabulate(line('Unit:', [400, 542, 441, 552]), [line('ms', [444, 542, 470, 552])]), [60, 350, 480, 552]);
  for (const row of [line('Unit: ms', [410, 552, 470, 561]), line('Unit: ms', [463, 542, 520, 552]),
    line('Other results', [380, 542, 471, 552])]) assert.deepEqual(tabulate(row), table);
});

test('a normal paragraph tail is not a flowchart title even in the detector fringe', () => {
  const chart = [68, 216, 532, 488];
  const prior = line('The resulting dependencies can be evaluated in either direction', [68, 503, 526, 513]);
  const tail = line('under the same conditions', [68, 490, 223, 500]);
  const [record] = resolvePageV3(page([title, prior, tail], [chart]), [figure([68, 216, 532, 499])], []);
  assert.ok(contains(record.body.rect, chart));
  assert.ok(record.body.rect[3] <= tail.rect[1]);
});

test('a detached folio is not an axis tick, but a numeric scale on the same row stays', () => {
  const plot = [310, 610, 566, 748];
  const cap = line('Figure 7. Operating time by channel.', [310, 588, 520, 598]);
  const folio = line('8', [561, 757, 566, 765], 8);
  const detect = extra => resolvePageV3({ ...page([folio, cap, ...extra], [plot]), pageIndex: 7 },
    [figure([310, 610, 566, 765])], [])[0].body.rect;
  assert.deepEqual(detect([]), plot);
  assert.equal(detect([line('4', [446, 757, 451, 765], 8)])[3], 765);
});
