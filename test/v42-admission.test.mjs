import assert from 'node:assert/strict';
import test from 'node:test';
import { resolvePageV3 } from '../dist/v3/resolve.js';
import { buildPaperIndex } from '../dist/v4/paper-index.js';

const row = (text, x, y, w, fontSize = 9, hasEOL = true) => ({
  text, rect: [x, y, x + w, y + fontSize], fontSize, hasEOL,
});
const detection = (kind, rect, score = 0.98) => ({ kind, rect, score });
const page = (pageIndex, text = [], visual = [], graphics = []) => ({
  pageIndex, viewBox: [0, 0, 600, 800], rotation: 0, userUnit: 1, text, visual, graphics,
});
const resolve = (source) => resolvePageV3(source, source.visual, []);
const cropBox = ([x0, y0, x1, y1]) => [x0, 800 - y1, x1, 800 - y0];

test('IEEE-style portrait bios follow references across columns and pages; unrelated portraits remain', () => {
  const first = [320, 600, 388, 682];
  const second = [46, 520, 115, 606];
  const participant = [320, 455, 388, 539];
  const referencePage = page(4, [
    row('REFERENCES', 49, 402, 64),
    row('[1] M. Singh and S. Perez, “Compact antennas,”', 49, 384, 226),
    row('IEEE Trans. Antennas, vol. 9, pp. 22–37, 2023.', 61, 372, 212),
    row('Amira K. Shah (Member, IEEE) received the', 399, 669, 161),
    row('B.S. degree in electrical engineering from', 399, 657, 157),
    row('Coastal University, in 2018.', 399, 645, 113),
  ], [detection('figure', first)], [first]);
  const bioPage = page(5, [
    row('Victor Chen received the Ph.D. degree in', 126, 592, 153),
    row('electrical engineering from Lake University.', 126, 580, 159),
    row('The participant wore a head-mounted camera', 399, 525, 163),
    row('while completing the second calibration trial.', 399, 513, 155),
  ], [detection('figure', second), detection('figure', participant)], [second, participant]);
  const { items } = buildPaperIndex('doc', 'v4.2', [bioPage, page(8), referencePage], []);
  assert.deepEqual(items.map(({ page, label, subjectBox }) => ({ page, label, subjectBox })), [
    { page: 6, label: null, subjectBox: cropBox(participant) },
  ]);
});

test('repeated back-matter photo slots with matching text wrap do not require English degree keywords', () => {
  const photos = [[44, 585, 112, 670], [44, 435, 112, 520]];
  const bios = photos.flatMap(([, , , top]) => ['M. S. García leads a group at the', 'national observatory. Her team studies',
    'imaging and adaptive optics across', 'a range of instruments.'].map((text, i) => row(text, 122, top - 10 - 11 * i, 154)));
  const source = page(6, [row('REFERENCES', 44, 730, 104), ...bios], photos.map(r => detection('figure', r)), photos);
  assert.deepEqual(buildPaperIndex('doc', 'v4.2', [source], []).items, []);
});

test('heading-free final page recognizes varied author slots but preserves an uncaptioned study portrait', () => {
  const first = [49, 505, 119, 579];
  const second = [53, 375, 116, 465];
  const third = [313, 640, 383, 730];
  const participant = [313, 455, 383, 545];
  const wrapped = (x, top, lines, offset = 0) => lines.map((text, i) => row(text, x, top - 9 - 10 * i + offset, 165));
  const source = page(13, [
    ...wrapped(130, first[3], ['Mara Silva received the M.Sc. in applied',
      'engineering from a university laboratory.',
      'Her work covers signal processing and',
      'methods for evaluating wireless systems.'], 8),
    ...wrapped(130, second[3], ['Noel Chen is a Senior Researcher at the',
      'institute for network systems and design.',
      'The team studies applied communications',
      'and resource allocation in networks.']),
    ...wrapped(394, third[3], ['Evan de la Vega is a Research Professor at the',
      'center for computer systems and software.',
      'The group works on network performance',
      'and the reliability of mobile systems.']),
    ...wrapped(394, participant[3], ['A participant is a researcher in the study',
      'and wears the camera during the experiment.',
      'The image shows how the equipment was',
      'positioned for the calibration session.']),
  ], [first, second, third, participant].map(rect => detection('figure', rect)),
  [first, second, third, participant]);
  assert.deepEqual(buildPaperIndex('doc', 'v4.2', [source], []).items.map(item => item.subjectBox),
    [cropBox(participant)]);
});

test('end-of-paper Chinese biographies require a local wrap and preserve authored portrait figures', () => {
  const portrait = [47, 570, 111, 651];
  const bio = [row('王晓，获电子工程博士学位，现任副教授。', 123, 638, 150),
    row('主要研究方向为低功耗传感与信号处理。', 123, 626, 150)];
  const realTitle = row('图 8. 用于历史图像实验的档案肖像', 47, 550, 190);
  const early = page(0, bio, [detection('figure', portrait)], [portrait]);
  const uncaptioned = page(6, bio, [detection('figure', portrait)], [portrait]);
  const captioned = page(7, [...bio, realTitle], [detection('figure', portrait, 0.41),
    detection('figure-caption', realTitle.rect)], [portrait]);
  const records = resolve(captioned);
  assert.deepEqual(records.map(({ label, body }) => [label, body?.rect]), [['8', portrait]]);
  const { items } = buildPaperIndex('doc', 'v4.2', [uncaptioned, early, captioned], records);
  assert.deepEqual(items.map(({ page, label }) => [page, label]), [[1, null], [8, '图 8']]);
});

test('rejects a display equation, subsection headers and native prose but preserves painted exhibits', () => {
  const equation = [48, 482, 278, 514];
  const romanHeading = [321, 660, 555, 690];
  const chineseHeading = [320, 520, 547, 553];
  const prose = [45, 343, 281, 390];
  const painted = [321, 343, 557, 390];
  const plottedEquation = [322, 223, 552, 258];
  const paragraph = (x) => [
    row('Measurements across the three', x, 372, 106, 9, false), row('intervals were averaged separately.', x + 109, 372, 116),
    row('The independent checks used', x, 360, 106, 9, false), row('the same calibration procedure.', x + 109, 360, 116),
    row('Further details of this procedure', x, 348, 106, 9, false), row('are provided in the supplement.', x + 109, 348, 116),
  ];
  const input = page(0, [
    row('zₜ = α xₜ + ϵₜ', 106, 491, 102), row('(1)', 258, 491, 13),
    row('II. SYSTEM MODEL', 325, 674, 108, 10), row('2.3 损失函数的定义', 325, 532, 105, 10),
    ...paragraph(49), ...paragraph(325),
    row('zₜ = α xₜ + ϵₜ', 371, 236, 102), row('(2)', 533, 236, 13),
  ], [detection('figure', equation), detection('figure', romanHeading), detection('table', chineseHeading),
    detection('table', prose), detection('table', painted), detection('figure', plottedEquation)], [
    [322, 386, 555, 387], [322, 344, 555, 345], [328, 224, 547, 246],
  ]);
  assert.deepEqual(buildPaperIndex('doc', 'v4.2', [input], []).items.map(({ kind, subjectBox }) => [kind, subjectBox]), [
    ['table', cropBox(painted)], ['figure', cropBox(plottedEquation)],
  ]);
});

test('a misleading equation cannot claim a real caption ahead of a weak scientific figure', () => {
  const title = row('Figure 5. Error distribution by wavelength', 50, 462, 209);
  const equation = [48, 482, 278, 514];
  const real = [48, 330, 278, 455];
  const input = page(0, [title, row('zₜ = α xₜ + ϵₜ', 106, 491, 102), row('(1)', 258, 491, 13)], [
    detection('figure', equation, 0.99), detection('figure', real, 0.35), detection('figure-caption', title.rect),
  ]);
  assert.deepEqual(resolve(input).map(({ label, body }) => [label, body?.rect]), [['5', real]]);
});

test('line-start figure references do not claim a local panel or duplicate an earlier main caption', () => {
  const body = [48, 535, 276, 691];
  const title = row('Fig. 4. Frequency response by temperature', 50, 510, 217);
  const earlier = page(0, [title], [detection('figure', body, 0.38), detection('figure-caption', title.rect)]);
  const panel = [48, 535, 271, 636];
  const english = row('Fig. 4(b), in contrast, remains stable after calibration.', 50, 516, 212);
  const chinese = row('图4b中还可以看到相位随温度变化。', 50, 659, 182);
  const ambiguousPanel = [324, 437, 539, 567];
  const ambiguousLead = row('Fig. 4(c) Held-out trial', 327, 414, 130);
  const later = page(1, [english, chinese, ambiguousLead, row('(b)', 150, 543, 15)], [
    detection('figure', panel), detection('figure', ambiguousPanel),
    detection('figure-caption', english.rect), detection('figure-caption', chinese.rect),
  ]);
  const records = [...resolve(earlier), ...resolve(later)];
  assert.deepEqual(records.map(({ label, pageIndex }) => [label, pageIndex]), [['4', 0]]);
  const { items } = buildPaperIndex('doc', 'v4.2', [earlier, later], records);
  assert.deepEqual(items.map(({ label, page, subjectBox }) => [label, page, subjectBox]), [
    ['Figure 4', 1, cropBox(body)], [null, 2, cropBox(panel)], [null, 2, cropBox(ambiguousPanel)],
  ]);
  assert.ok(items[0].mentions.some(({ page, matchText }) => page === 2 && matchText === 'Fig. 4(b)'));
});

test('sibling captions can own weak, separately detected panels on the same page', () => {
  const a = [48, 507, 267, 630];
  const b = [298, 507, 520, 630];
  const source = page(0, [row('Fig. 8(a) Input chirp', 52, 484, 115), row('Fig. 8(b) Processed trace', 302, 484, 130)], [
    detection('figure', a, 0.27), detection('figure', b, 0.31),
  ]);
  const { items } = buildPaperIndex('doc', 'v4.2', [source], resolve(source));
  assert.deepEqual(items.map(({ label, subpanels }) => [label, subpanels.map(panel => [panel.label, panel.box])]), [
    ['Figure 8', [['(a)', cropBox(a)], ['(b)', cropBox(b)]]],
  ]);
});

test('a table unit line is not absorbed by a raster-supported caption', () => {
  const title = row('Table 2. Mean delay by load', 48, 550, 164);
  const unit = row('Unit: ms', 48, 537, 48);
  const body = [42, 400, 275, 526];
  const source = page(0, [title, unit], [detection('table', body), detection('table-caption', [45, 532, 273, 565])]);
  assert.deepEqual(resolve(source).map(({ caption }) => caption.text), [title.text]);
});
