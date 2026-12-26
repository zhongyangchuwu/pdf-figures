import assert from 'node:assert/strict';
import { test } from 'node:test';
import { captionCandidates, normalizeCaptionLabel } from '../dist/v3/captions.js';

function row(text, x, y, width, fontSize = 9) {
  return { text, rect: [x, y, x + width, y + fontSize], fontSize, hasEOL: true };
}

function candidates(text, visual = [], native = [], graphics = []) {
  return captionCandidates({ pageIndex: 0, viewBox: [0, 0, 600, 800], text, graphics }, visual, native);
}

const detect = (kind, rect) => ({ kind, rect, score: 0.93 });

for (const [authored, canonical] of [
  ['００７（Ａ）', '7a'], ['七(a)', '7a'], ['Ⅳ', '4'], ['IV', '4'],
  ['S.02', 's2'], ['十二．〇三', '12.3'], ['2–03', '2-3'],
  ['1(02)', '1(2)'], ['12', '12'],
]) {
  test(`normalizes authored label ${authored}`, () => assert.equal(normalizeCaptionLabel(authored), canonical));
}

test('separates qualified captions from main-series labels and prose references', () => {
  const fig = row('Extended Data Fig. 12 | Concentration at rest', 45, 431, 265);
  const table = row('Supplementary Table 12. Distributions', 55, 380, 254);
  const ref = row('Extended Data Fig. 9 shows the control group.', 42, 283, 270);
  const out = candidates([fig, table, ref], [detect('figure', [41, 445, 504, 724])]);
  assert.deepEqual([...new Set(out.map(c => `${c.kind}:${c.label}`))].sort(), ['figure:extended-12', 'table:s12']);
});

test('recovers separately authored bilingual headings on opposite sides of one body', () => {
  const zh = row('图十二 传感器的响应', 73, 627, 105);
  const en = row('Fig. 12 Sensor response', 352, 410, 128);
  const result = candidates([en, zh], [detect('figure', [53, 427, 515, 616])]);
  const paired = result.find(({ parts }) => parts.length === 2);
  assert.equal(paired?.kind, 'figure');
  assert.equal(paired?.label, '12');
  assert.equal(paired?.text, `${zh.text}\n${en.text}`);
  assert.deepEqual(paired?.parts.map(({ rect }) => rect), [zh.rect, en.rect]);
  assert.ok(result.some((c) => c.text === zh.text));
  assert.ok(result.some((c) => c.text === en.text));
});

test('joins English-first adjacent headings, never a figure with a table of the same number', () => {
  const en = row('TABLE IV. Experimental conditions', 78, 514, 145);
  const zh = row('表４ 实验条件', 93, 502, 90);
  const fig = row('图四 实验流程图', 93, 486, 105);
  const result = candidates([zh, fig, en]);
  assert.deepEqual(result.filter(({ parts }) => parts.length === 2).map(({ kind, label, text }) => ({ kind, label, text })),
    [{ kind: 'table', label: '4', text: `${en.text}\n${zh.text}` }]);
});

test('splits bilingual titles on a shared baseline at measured PDF chunk boundaries', () => {
  const zh = { ...row('圖二 探測器配置', 71, 515, 85), hasEOL: false };
  const en = row('Fig. 2 Detector configuration', 160, 515, 127);
  const result = candidates([en, zh]);
  const paired = result.find(({ parts }) => parts.length === 2);
  assert.equal(paired?.text, `${zh.text}\n${en.text}`);
  assert.deepEqual(paired?.parts.map(({ rect }) => rect), [zh.rect, en.rect]);
});

test('keeps a wrapped nominal translation, but not a neighboring line-start reference', () => {
  const zh = row('表三 测量数据列表', 91, 540, 144);
  const en = row('Table 3 List of measurement datasets in the', 65, 524, 197);
  const wrap = row('calibrated operating range', 106, 510, 115);
  const reference = row('Table 4 lists the remaining parameters.', 306, 524, 205);
  const native = { kind: 'table', label: '3', pageIndex: 0,
    caption: { text: `${en.text}\n${wrap.text}`, rect: [65, 510, 262, 533] },
    body: { rect: [56, 386, 271, 507] } };
  const visual = [detect('table', [55, 386, 273, 518]),
    detect('table-caption', [62, 509, 265, 536]), detect('table-caption', reference.rect)];
  const result = candidates([zh, en, wrap, reference], visual, [native]);
  const pair = result.find(({ parts }) => parts.length === 2);
  assert.equal(pair?.text, `${zh.text}\n${en.text}\n${wrap.text}`);
  assert.ok(result.every(({ text }) => !text.includes(reference.text)));
});

test('a body-aligned bare label starts a nearby caption track, not the following paragraph', () => {
  const label = row('FIGURE 3.', 60, 525, 43, 9);
  const rows = [
    row('Measurement errors for the different temperature ranges', 60, 512, 253, 10),
    row('are marked by colored bands. The lowest values are ≤', 60, 498, 242, 10),
    row('.5%.', 60, 484, 19, 10),
  ];
  const prose = row('A separate analysis was performed to estimate the error.', 75, 470, 256, 10);
  const visual = [detect('figure', [52, 540, 321, 658])];
  const output = candidates([label, ...rows, prose], visual);
  assert.equal(output[0]?.text, [label, ...rows].map(({ text }) => text).join('\n'));
  assert.ok(output.every(({ rect }) => rect[1] >= rows[2].rect[1]));
  assert.deepEqual(candidates([label, ...rows, prose]), []);
});

test('uses measured text boundaries even when the visual and Native envelopes include extra leading', () => {
  const lead = row('Table 2. Sensor error for the', 78, 641, 157);
  const wrap = row('two calibration temperatures', 86, 629, 142);
  const note = row('Note: values are temperature adjusted.', 78, 616, 197);
  const sibling = row('Table 3. Supply voltage', 307, 641, 143);
  const oldRect = [76, 628, 236, 651];
  const visualRect = [73, 625, 239, 653];
  const old = { pageIndex: 0, kind: 'table', label: '2', caption: { text: `${lead.text}\n${wrap.text}`, rect: oldRect }, body: null };
  const result = candidates([note, wrap, sibling, lead], [detect('table-caption', visualRect), detect('table-footnote', note.rect)], [old]);
  const titles = result.filter((c) => c.label === '2');
  assert.deepEqual(titles.filter(c => c.text === old.caption.text).map(c => c.rect), [[78, 629, 235, 650]]);
  assert.ok(titles.every(({ text }) => !text.includes('Note:') && !text.includes(sibling.text)));
});

test('an ownerless table-note proposal cannot veto a figure heading and its next line', () => {
  const lead = row('Figure 8.', 70, 432, 42);
  const title = row('Voltage versus applied field.', 70, 420, 149);
  const visual = [detect('figure', [44, 451, 271, 575]), detect('figure-caption', [69, 419, 220, 442]),
    detect('table-footnote', [68, 419, 222, 443])];
  assert.ok(candidates([lead, title], visual).some(c => c.text === `${lead.text}\n${title.text}`));
  const owner = detect('table', [69, 448, 261, 520]);
  assert.equal(candidates([lead, title], [owner, visual[2]]).length, 0);
});

test('rejects explicit prose references, an isolated panel, and model boxes with no authored title', () => {
  const bodyRef = row('Figure 1 shows what changed during the second experiment.', 55, 600, 259);
  const zhRef = row('图二所示结果经重复测量后仍然成立。', 55, 574, 168);
  const panel = row('(b) Instrument sensitivity', 67, 532, 132);
  const inline = row('The other results are in Table 8.', 55, 499, 210);
  const pairedReference = row('图一、图二均给出了测量。', 55, 473, 153);
  const result = candidates([bodyRef, zhRef, panel, inline, pairedReference], [
    detect('figure-caption', bodyRef.rect), detect('figure-caption', zhRef.rect),
    detect('figure-caption', panel.rect), detect('table-caption', inline.rect),
    detect('figure-caption', pairedReference.rect),
    detect('table-caption', [40, 300, 250, 326]),
  ]);
  assert.deepEqual(result, []);
});

test('does not promote a panel reference solely because it appears in the Native menu', () => {
  const line = row('Figure 1d, respectively.', 56, 300, 131);
  const native = { kind: 'figure', label: '1d', pageIndex: 0, caption: { text: line.text, rect: line.rect }, body: null };
  assert.deepEqual(candidates([line], [], [native]), []);
});

test('recovers a quarter-turned heading when the visual box covers the detached title but not its label', () => {
  const label = { text: 'TABLE III.', rect: [145, 495, 155, 545], fontSize: 10 };
  const title = { text: 'Detector windows', rect: [157, 289, 168, 389], fontSize: 10 };
  const cell = { text: 'Corrected temperature measurements', rect: [192, 266, 203, 419], fontSize: 10 };
  const native = { kind: 'table', label: 'III', pageIndex: 0, caption: { text: label.text, rect: label.rect }, body: null };
  const result = candidates([cell, title, label], [detect('table-caption', title.rect)], [native]);
  const complete = result.find(({ text }) => text === `${label.text}\n${title.text}`);
  assert.equal(complete?.label, '3');
  assert.deepEqual(complete?.rect, [145, 289, 168, 545]);
  assert.ok(result.every(({ text }) => !text.includes(cell.text)));
  assert.deepEqual(candidates([cell, title, label], [], [native]), []);
});

test('uses a ruled table edge to identify a detached rotated title without a caption box', () => {
  const label = row('TABLE IX.', 110, -65, 40);
  const title = row('Comparison of the independent detector measurements', 30, -78, 150);
  const cell = row('Calculated results for the archived measurements', 32, -102, 140);
  const turn = ({ rect: [x0, y0, x1, y1], ...item }) => ({ ...item, rect: [-y1, x0, -y0, x1] });
  const old = { pageIndex: 0, kind: 'table', label: 'IX', caption: turn(label), body: null };
  const body = detect('figure', [87, 29, 172, 210]);
  const edge = [86, 29, 87, 209];
  const text = [label, title, cell].map(turn);
  const result = candidates(text, [body], [old], [edge]);
  assert.equal(result[0]?.text, `${label.text}\n${title.text}`);
  assert.deepEqual(candidates(text, [body], [old]), []);
});

test('will not bridge an intervening heading to make a bilingual target', () => {
  const zh = row('图九 测量范围', 73, 663, 104);
  const other = row('Figure 8. A different instrument', 73, 646, 160);
  const en = row('Figure 9. Measurement range', 73, 629, 153);
  const result = candidates([en, zh, other]);
  assert.ok(result.some(({ text }) => text === zh.text));
  assert.ok(result.some(({ text }) => text === en.text));
  assert.ok(result.every(({ parts }) => parts.length === 1));
});

test('does not hide a separately numbered title after a table rule', () => {
  const title = row('Table 1. Operating conditions', 71, 520, 150);
  const cells = row('Experimental input for the selected modes', 71, 507, 184);
  const next = row('Table 2. Operating parameters', 71, 485, 151);
  const result = candidates([title, cells, next], [], [], [[55, 517, 518, 517.6]]);
  assert.ok(result.some(({ text }) => text === next.text));
  assert.ok(result.filter(({ label }) => label === '1').every(({ text }) => text === title.text));
});

test('joins two model-witnessed caption columns below one wide figure without taking article prose', () => {
  const title = row('Figure 5. A wide experiment with many observations', 48, 480, 225);
  const left = [title, row('Quantities were measured in each configuration', 48, 467, 223),
    row('and were adjusted as described for the selected', 48, 454, 225)];
  const right = [row('sample. Each measured change is plotted separately.', 306, 480, 230),
    row('The results are shown throughout the analysis', 306, 467, 218),
    row('with reference data supplied from the archive.', 306, 454, 215)];
  const prose = row('The following section describes the study site and design.', 306, 427, 230);
  const visual = [detect('figure', [41, 501, 546, 703]), detect('figure-caption', [46, 452, 277, 490]),
    detect('figure-caption', [304, 452, 540, 490])];
  const best = candidates([...right, prose, ...left], visual).sort((a, b) => b.confidence - a.confidence)[0];
  assert.deepEqual(best.parts.map((part) => part.text), [left, right].map((lines) => lines.map((line) => line.text).join('\n')));
  assert.ok(candidates([...right, ...left], visual.slice(1)).every((c) => c.parts.length === 1));
});

test('continues into a geometrically aligned column despite missing caption boxes and final punctuation', () => {
  const left = [
    row('Figure 5. A wide experiment with many observations', 48, 480, 225),
    row('Quantities were measured in each configuration', 48, 467, 223),
    row('and were adjusted as described for the selected', 48, 454, 225),
  ];
  const right = [
    row('sample, before the independent configuration with', 306, 480, 230),
    row('the selected input was used for the updated run', 306, 467, 219),
    row('using reference data supplied from the archive', 306, 454, 216),
  ];
  const prose = row('The following section describes the study site and design.', 321, 441, 228);
  const visual = [detect('figure', [41, 501, 546, 703])];
  const best = candidates([...left, ...right, prose], visual).sort((a, b) => b.confidence - a.confidence)[0];
  assert.deepEqual(best.parts.map(({ text }) => text), [left, right].map((rows) => rows.map(({ text }) => text).join('\n')));
  const ended = { ...left[2], text: `${left[2].text} sample.` };
  assert.ok(candidates([...left.slice(0, 2), ended, ...right, prose], visual).every(({ parts }) => parts.length === 1));
});

test('retains raised glyphs and italic runs on a measured caption baseline', () => {
  const top = row('图三 方膜的前', 60, 505, 95, 9);
  const number = { text: '６', rect: [157, 501, 163, 518], fontSize: 9 };
  const tail = row('阶振型', 165, 505, 32, 9);
  const translation = row('Fig. 3 Modal frequencies in a membrane', 59, 490, 140, 9);
  const outputs = candidates([translation, tail, number, top], [
    detect('figure', [55, 523, 420, 645]), detect('figure-caption', [58, 503, 199, 516]),
  ]);
  const title = outputs.find((c) => c.parts.length === 2);
  assert.match(title.text, /前\s*６\s*阶/u);

  const header = row('Figure 8. Summary of the measurements', 64, 373, 218, 10);
  const inline = { text: 'in vitro', fontSize: 10.8, rect: [285, 373, 317, 383] };
  const real = candidates([header, inline], [detect('figure-caption', [63, 372, 320, 385])]);
  assert.ok(real.some((c) => c.text.endsWith('in vitro')));
});

test('keeps a narrow glyph under the preceding italic overhang, without duplicating interior ink', () => {
  const lead = row('Figure 2. The reported value (', 40, 400, 154, 10);
  const marker = row('x', 191, 400, 4, 10);
  const tail = row(') and the control.', 195, 400, 92, 10);
  const duplicate = row('r', 73, 400, 3, 10);
  const visual = [detect('figure-caption', [38, 398, 290, 411])];
  const [candidate] = candidates([lead, marker, tail, duplicate], visual);
  assert.equal(candidate.text, 'Figure 2. The reported value (x) and the control.');
});

test('a numbered table caption below a grid beats a coincident footnote class, but a real note stops it', () => {
  const lead = row('Table 8: Distribution of the sample for each', 48, 440, 218);
  const end = row('condition in our experiment.', 48, 428, 148);
  const note = row('Note: scores are rounded.', 48, 416, 129);
  const out = candidates([lead, end, note], [
    detect('table', [47, 454, 275, 620]), detect('table-caption', [45, 427, 268, 451]),
    detect('table-footnote', [45, 415, 268, 451]),
  ]);
  assert.ok(out.some(c => c.text === `${lead.text}\n${end.text}`));
  assert.ok(out.every(c => !c.text.includes(note.text)));
});

test('restores a descent-only label and removes a repeated glyph at a split word', () => {
  const flat = { ...row('Figure 4.', 51, 400, 36), rect: [51, 400, 87, 402] };
  const title = row('Operating cycle.', 90, 400, 84);
  const start = row('Fig', 51, 340, 12);
  const tail = row('gure 5. Termination.', 59, 340, 94);
  const out = candidates([flat, title, start, tail], [
    detect('figure-caption', [50, 399, 178, 412]), detect('figure-caption', [49, 338, 154, 351]),
  ]);
  assert.deepEqual(out.map(c => c.text), ['Figure 4. Operating cycle.', 'Figure 5. Termination.']);
});

test('a generous visual caption cannot absorb a new paragraph after switching back to body type', () => {
  const lead = row('Figure 3. Model of the complete system.', 55, 420, 218);
  const prose = row('We next present a detailed analysis of results.', 55, 405, 218, 10);
  const out = candidates([lead, prose], [detect('figure-caption', [52, 370, 278, 431])]);
  assert.deepEqual(out.map(t => t.text), [lead.text]);
});
