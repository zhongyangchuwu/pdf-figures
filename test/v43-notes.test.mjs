import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePageV3 } from '../dist/v3/resolve.js';
import { tableOuterEdges } from '../dist/v3/body-tables.js';
import { buildPaperIndex } from '../dist/v4/paper-index.js';

const line = (text, y, right = 510, left = 59) => ({ text, rect: [left, y, right, y + 9], fontSize: 10 });
const detection = (kind, rect, score = 0.92) => ({ kind, rect, score });
const body = [54, 390, 530, 550];
const viewBox = [0, 0, 620, 800];
const title = line('Table 12. Observed visit outcomes.', 556, 310);
const cells = Array.from({ length: 8 }, (_, i) => 533 - i * 19).flatMap((y, i) => [
  line(i ? `Visit ${i}` : 'Visits', y, 117),
  line(i ? `${20 + i * 2}` : 'Samples', y, 258, 198),
  line(i ? `${45 + i}` : 'Valid results', y, 453, 383),
]);
const graphics = [[54, 549, 530, 550], [54, 530, 530, 531], [54, 390, 530, 391]];
const topLeft = ([left, bottom, right, top]) => [left, 800 - top, right, 800 - bottom];

function indexNotes(lines, note, score = 0.92, otherVisuals = []) {
  const visual = [detection('table', body), ...(note ? [detection('table-footnote', note, score)] : []), ...otherVisuals];
  const page = { pageIndex: 0, viewBox, text: [title, ...cells, ...lines], graphics, rotation: 0, userUnit: 1, visual };
  const records = resolvePageV3(page, visual, []);
  const { items } = buildPaperIndex('a'.repeat(64), 'test', [page], records);
  const table = items.find(item => item.label === 'Table 12');
  assert.ok(table?.captionBox, 'the selected table must be paired for this fixture');
  return table;
}

const statistical = [
  line('All comparisons were tested using a permutation procedure. The reported effect is the', 377),
  line('signed difference between matched visits; the probabilities are adjusted for repeated sampling.', 366),
  line('CI, confidence interval; IQR, interquartile range; SD, standard deviation of raw values;', 355),
  line('SE, standard error after weighting; CV, coefficient of variation with respect to the', 344),
  line('overall mean computed from the complete cases. The effective count is the number of', 333),
  line('independent visits, with repeated samples collapsed before computing the threshold for', 322),
  line('statistical significance.', 311, 177),
];

function expectNote(table, lines) {
  assert.equal(table.footnoteText, lines.map(({ text }) => text).join('\n'));
  assert.deepEqual(table.footnoteBoxes, [topLeft([lines[0].rect[0], lines.at(-1).rect[1],
    Math.max(...lines.map(({ rect }) => rect[2])), lines[0].rect[3]])]);
}

test('keeps a long, table-sized statistical note and its glossary without taking adjacent prose', () => {
  const prose = line('The next section reports how the field teams were recruited.', 298, 400);
  const lines = [...statistical, prose];
  const table = indexNotes(lines, [55, 296, 518, 388]);
  expectNote(table, statistical);
  const { subjectBox, captionBox } = indexNotes(lines, null);
  assert.deepEqual(table.subjectBox, subjectBox);
  assert.deepEqual(table.captionBox, captionBox);
});

test('recovers same-font statistical notes in an ordinary-sized detection only with glossary evidence', () => {
  const note = [55, 352, 518, 388];
  expectNote(indexNotes(statistical.slice(0, 3), note), statistical.slice(0, 3));
  const prose = [...statistical.slice(0, 2), line('Our comparison method was selected before the interviews began.', 355)];
  const rejected = indexNotes(prose, note);
  assert.equal(rejected.footnoteText, '');
  assert.deepEqual(rejected.footnoteBoxes, []);
});

test('crosses a small paragraph gap only for an attached abbreviation key', () => {
  const lead = line('Values denote the number of occupied plots.', 377, 267);
  const key = line('DS, dry season; WS, wet season; RH, relative humidity.', 360, 387);
  const unrelated = line('The next analysis focuses on an independent site.', 347, 374);
  const note = [55, 345, 518, 388];
  expectNote(indexNotes([lead, key, unrelated], note), [lead, key]);
  expectNote(indexNotes([lead, { ...key, text: unrelated.text }, unrelated], note), [lead]);
  expectNote(indexNotes([lead, { ...key, rect: [59, 354, 387, 363] }], note), [lead]);
});

test('does not recover the expanded note from a weak, shifted, blocked, or missing visual', () => {
  const bounds = [55, 306, 518, 388];
  const cases = [
    indexNotes(statistical, bounds, 0.70),
    indexNotes(statistical, [220, 306, 618, 388]),
    indexNotes(statistical, bounds, 0.92, [detection('figure', [55, 306, 520, 378])]),
    indexNotes(statistical, null),
  ];
  for (const table of cases) {
    assert.equal(table.footnoteText, '');
    assert.deepEqual(table.footnoteBoxes, []);
  }
});

test('an aligned closing rule wins over a tight last-row crop, but never across text or a column change', () => {
  const lastRow = [54, 396, 530, 550];
  const layout = { unit: 8, text: cells, graphics };
  assert.deepEqual(tableOuterEdges(lastRow, layout, [body], [], []), body);
  const raster = [52, 391.5, 531, 555];
  assert.deepEqual(tableOuterEdges(raster, layout, [raster], [], []), [52, 390, 531, 555]);
  const interrupted = { ...layout, text: [...cells, line('Source: census', 388, 130)] };
  assert.deepEqual(tableOuterEdges(lastRow, interrupted, [body], [], []), lastRow);
  const narrow = { ...layout, graphics: [graphics[0], [70, 390, 520, 391]] };
  assert.deepEqual(tableOuterEdges(lastRow, narrow, [body], [], []), lastRow);
});
