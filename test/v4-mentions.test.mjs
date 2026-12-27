import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPaperIndex } from '../dist/v4/paper-index.js';

const text = (str, x, y, step = 5, extra = {}) => ({
  text: str, rect: [x, y, x + str.length * step, y + 10], fontSize: 10, ...extra,
});
const page = (pageIndex, chunks = []) => ({
  pageIndex, viewBox: [0, 0, 600, 800], rotation: 0, userUnit: 1, visual: [], text: chunks,
});
const exhibit = (kind, label, pageIndex, x = 50) => {
  const caption = { rect: [x, 100, x + 90, 110], text: `${kind === 'figure' ? 'Figure' : 'Table'} ${label}. Observations` };
  const rect = [x, 130, x + 90, 210];
  return { kind, label: String(label), pageIndex, caption: { ...caption, parts: [caption] }, body: { rect, rects: [rect] }, subpanels: [] };
};
const mentions = (pages, records) => new Map(buildPaperIndex('fixture', 'v4', pages, records).items.map((item) => [item.id, item.mentions]));

test('links English and Chinese markers, lists, ranges and panel references by exact item identity', () => {
  const chunks = [
    text('We use Fig. 2 in this analysis. A second sentence follows.', 30, 720),
    text('Figures 3 and 4 provide the baseline.', 30, 705),
    text('The comparisons are in Tables 6–9.', 30, 690),
    text('The panels (Fig. 9(a)-(c)) report controls.', 30, 675),
    text('其结果如图 3 所示。可参见表 1。', 30, 660),
    text('另见圖３及表一。', 30, 645),
    text('See Figures 3, 4, and 9 for examples and Table Ⅲ for counts.', 30, 630),
  ];
  const wanted = [
    ['figure', 2], ['figure', 3], ['figure', 4], ['figure', 9], ['figure', 6],
    ['table', 1], ['table', 3], ['table', 6], ['table', 7], ['table', 8], ['table', 9],
  ];
  const records = wanted.map(([kind, label], i) => exhibit(kind, label, i + 1));
  const found = mentions([page(0, chunks), ...records.map((record) => page(record.pageIndex))], records);
  const hits = (id) => found.get(id).map((m) => m.matchText);
  assert.deepEqual(hits('fig-2'), ['Fig. 2']);
  assert.deepEqual(hits('fig-3'), ['Figures 3 and 4', '图 3', '圖３', 'Figures 3, 4, and 9']);
  assert.deepEqual(hits('fig-4'), ['Figures 3 and 4', 'Figures 3, 4, and 9']);
  assert.deepEqual(hits('fig-9'), ['Fig. 9(a)-(c)', 'Figures 3, 4, and 9']);
  assert.deepEqual(hits('tab-1'), ['表 1', '表一']);
  assert.deepEqual(hits('tab-3'), ['Table Ⅲ']);
  assert.deepEqual(hits('fig-6'), []);
  for (const n of [6, 7, 8, 9]) assert.deepEqual(hits(`tab-${n}`), ['Tables 6–9']);
  assert.deepEqual(found.get('fig-2')[0], {
    page: 1, matchText: 'Fig. 2', matchBox: [65, 70, 95, 80], contextSentence: 'We use Fig. 2 in this analysis.',
  });
  assert.equal(found.get('tab-1')[0].contextSentence, '可参见表 1。');
  assert.equal(found.get('fig-9')[0].contextSentence, 'The panels (Fig. 9(a)-(c)) report controls.');
});

test('stitches split numbers and sentences within their column, never across an adjacent column', () => {
  const left = [
    text('Our measurements are in', 30, 720),
    text('Fig.', 30, 707, 5, { hasEOL: true }),
    text('2, which includes both runs.', 30, 694),
  ];
  const right = [
    text('The benchmark does not use Fig.', 300, 720),
    text('7 Our conditions differ.', 300, 707),
    text('No chart appears in this part.', 300, 694),
  ];
  const records = [exhibit('figure', 2, 1), exhibit('figure', 7, 2)];
  const found = mentions([page(0, [...right.reverse(), ...left.reverse()]), page(1), page(2)], records);
  assert.deepEqual(found.get('fig-2'), [{
    page: 1, matchText: 'Fig. 2', matchBox: [30, 83, 50, 106],
    contextSentence: 'Our measurements are in Fig. 2, which includes both runs.',
  }]);
  assert.deepEqual(found.get('fig-7'), [{
    page: 1, matchText: 'Fig. 7', matchBox: [300, 70, 455, 93],
    contextSentence: 'The benchmark does not use Fig. 7 Our conditions differ.',
  }]);
});

test('excludes caption, table notes and figure-body text; rejects wrong labels and preserves genuine lead references', () => {
  const main = exhibit('figure', 2, 0);
  const table = exhibit('table', 2, 0, 170);
  table.footnotes = [{ rect: [170, 110, 270, 121], text: 'Note: See Fig. 2.' }];
  const chapterFigure = exhibit('figure', '2.1', 1);
  const chunks = [
    text('Fig. 2 shows the results only here.', 30, 700),
    text('Configuration Fig. 20 and Fig. 2ab were not selected.', 30, 660),
    text('This refers to Figure 2.1, not Table 20.', 30, 620),
    text('Compare Fig. 2 and Table 2.', 30, 580),
    text('Configure somefig. 2 elsewhere; no reference.', 30, 540),
    text('Fig. 2. Our caption', 50, 100, 4),
    text('Caption compares Fig. 2', 170, 100, 4),
    text('Fig. 2 Table 2', 50, 160, 4),
    text('Note: See Fig. 2.', 170, 110, 4),
  ];
  const found = mentions([page(0, chunks), page(1)], [main, table, chapterFigure]);
  assert.deepEqual(found.get('fig-2').map((m) => m.matchText), ['Fig. 2', 'Fig. 2']);
  assert.deepEqual(found.get('tab-2').map((m) => m.matchText), ['Table 2']);
  assert.deepEqual(found.get('fig-2.1').map((m) => m.matchText), ['Figure 2.1']);
});

test('uses the finest available span across differently sized text runs and clips to the CropBox', () => {
  const lead = text('Compare (', 44, 250, 4);
  const figure = text('Fig.', 80, 250, 4);
  const tail = text(' 2) directly.', 96, 250, 6);
  const bodyPage = {
    ...page(0, [tail, lead, figure]), viewBox: [50, 25, 260, 300], rotation: 270, userUnit: 2,
  };
  const found = mentions([bodyPage, page(1)], [exhibit('figure', 2, 1)]);
  assert.deepEqual(found.get('fig-2'), [{
    page: 1, matchText: 'Fig. 2', matchBox: [60, 80, 116, 100], contextSentence: 'Compare (Fig. 2) directly.',
  }]);
});

test('recognizes compact multilingual references without linking an entirely clipped marker', () => {
  const source = text('参见Fig.2与图2a所示。', 30, 250, 5);
  const hidden = text('Fig.', 0, 225, 5);
  const tail = text('2.', 20, 225, 5);
  const bodyPage = { ...page(0, [hidden, tail, source]), viewBox: [20, 0, 260, 300] };
  const found = mentions([bodyPage, page(1)], [exhibit('figure', 2, 1)]);
  assert.deepEqual(found.get('fig-2').map((hit) => hit.matchText), ['Fig.2', '图2a']);
});

test('a qualified exhibit series cannot attach to an ordinary figure or table with the same number', () => {
  const chunks = [
    text('Extended Data Fig. 2 compares the controls.', 40, 720),
    text('Compare Supplementary Figure 2 and Supplemental Table 2.', 40, 700),
    text('See Fig. 2 and Table 2 in the main article.', 40, 680),
  ];
  const records = [exhibit('figure', 2, 1), exhibit('figure', 'S2', 2), exhibit('table', 2, 3), exhibit('table', 'S2', 4)];
  const found = mentions([page(0, chunks), ...records.map((record) => page(record.pageIndex))], records);
  assert.deepEqual([...found].map(([id, hits]) => [id, hits.map((hit) => hit.matchText)]), [
    ['fig-2', ['Fig. 2']], ['fig-s2', ['Supplementary Figure 2']],
    ['tab-2', ['Table 2']], ['tab-s2', ['Supplemental Table 2']],
  ]);
});

test('expands repeated exhibit markers inside same-kind numbered ranges only', () => {
  const chunks = [
    text('Results are in Table 3 to Table 5.', 35, 720),
    text('分析结果如图 4 ~ 图 6 所示。', 35, 700),
    text('This moves from Table 3 to Figure 5, not a table range.', 35, 680),
    text('Table 3 to Supplementary Table 5 contrasts the two series.', 35, 660),
  ];
  const specs = [['table', 3], ['table', 4], ['table', 5], ['figure', 4], ['figure', 5], ['figure', 6], ['table', 'S5']];
  const records = specs.map(([kind, label], i) => exhibit(kind, label, i + 1));
  const found = mentions([page(0, chunks), ...records.map((record) => page(record.pageIndex))], records);
  assert.deepEqual([...found].map(([id, hits]) => [id, hits.map((hit) => hit.matchText)]), [
    ['tab-3', ['Table 3 to Table 5', 'Table 3', 'Table 3']],
    ['tab-4', ['Table 3 to Table 5']],
    ['tab-5', ['Table 3 to Table 5']],
    ['fig-4', ['图 4 ~ 图 6']],
    ['fig-5', ['图 4 ~ 图 6', 'Figure 5']],
    ['fig-6', ['图 4 ~ 图 6']],
    ['tab-s5', ['Supplementary Table 5']],
  ]);
});

test('keeps compact panel lists and ranges in the match without consuming the next prose word', () => {
  const chunks = [
    text('Signals (Fig. 1b,c) were stable.', 35, 720),
    text('See Fig. 1a–e for all conditions.', 35, 700),
    text('Fig. 1b, a separate replicate, agrees.', 35, 680),
    text('Several conditions span Fig. 1a-', 35, 640),
    text('e in the plot.', 35, 627),
  ];
  const found = mentions([page(0, chunks), page(1)], [exhibit('figure', 1, 1)]);
  assert.deepEqual(found.get('fig-1').map(({ matchText, matchBox }) => [matchText, matchBox]), [
    ['Fig. 1b,c', [80, 70, 125, 80]],
    ['Fig. 1a–e', [55, 90, 100, 100]],
    ['Fig. 1b', [35, 110, 70, 120]],
    ['Fig. 1a- e', [35, 150, 195, 173]],
  ]);
});

test('a soft-wrapped qualifier links only to the supplemental series across lines', () => {
  const chunks = [
    text('See Supple-', 35, 720),
    text('mentary Fig. 1a–e for controls.', 35, 707),
    text('The primary result is in Fig. 1b,c.', 35, 670),
    text('Likewise, Supple\u00admental Fig. 1f provides detail.', 35, 645),
  ];
  const records = [exhibit('figure', 1, 1), exhibit('figure', 'S1', 2)];
  const found = mentions([page(0, chunks), page(1), page(2)], records);
  assert.deepEqual(found.get('fig-1').map((hit) => hit.matchText), ['Fig. 1b,c']);
  assert.deepEqual(found.get('fig-s1').map((hit) => hit.matchText), ['Supple- mentary Fig. 1a–e', 'Supple\u00admental Fig. 1f']);
  assert.equal(found.get('fig-s1')[0].contextSentence, 'See Supple- mentary Fig. 1a–e for controls.');
});

test('extended series, panel lists and ranges stay distinct from ordinary and supplemental numbering', () => {
  const lines = [text('Compare Extended Data Figs. 1a,b and 2c.', 35, 720),
    text('Extended Data Figures 1–3 agree with Fig. 2 and Supplementary Fig. 2.', 35, 700)];
  const records = ['extended-1', 'extended-2', 'extended-3', '2', 's2'].map((label, i) => exhibit('figure', label, i + 1));
  const found = mentions([page(0, lines), ...records.map(r => page(r.pageIndex))], records);
  const results = id => found.get(id).map(m => m.matchText);
  assert.deepEqual(results('fig-extended-2'), ['Extended Data Figs. 1a,b and 2c', 'Extended Data Figures 1–3']);
  assert.deepEqual(results('fig-extended-3'), ['Extended Data Figures 1–3']);
  assert.deepEqual(results('fig-2'), ['Fig. 2']);
  assert.deepEqual(results('fig-s2'), ['Supplementary Fig. 2']);
});

test('sentence context keeps numbered references, mixed-case starts and raised citations', () => {
  const first = 'Models (ref. 8) agreed (Fig. 5).';
  const second = 'pH differed (Fig. 5) between trials (refs. 2,3).';
  const base = text('Smith', 35, 690);
  const raised = { text: '[12]', rect: [60, 695, 72, 702], fontSize: 7 };
  const chunks = [text(`${first} ${second}`, 35, 720), base, raised, text(' used Fig. 5.', 72, 690)];
  const found = mentions([page(0, chunks), page(1)], [exhibit('figure', 5, 1)]);
  assert.deepEqual(found.get('fig-5').map(m => m.contextSentence), [first, second, 'Smith[12] used Fig. 5.']);
});

test('numbered schemes never alias figures in text or ranges', () => {
  const records = ['1', 'scheme-1', 'scheme-2', '2'].map((label, i) => exhibit('figure', label, i + 1));
  const found = mentions([page(0, [text('See Schemes 1–2 and Fig. 2.', 30, 720)]),
    ...records.map(record => page(record.pageIndex))], records);
  assert.deepEqual(found.get('fig-1'), []);
  for (const n of [1, 2]) assert.deepEqual(found.get(`fig-scheme-${n}`).map(m => m.matchText), ['Schemes 1–2']);
  assert.deepEqual(found.get('fig-2').map(m => m.matchText), ['Fig. 2']);
});
