import assert from 'node:assert/strict';
import test from 'node:test';
import { displayEquations } from '../dist/v4/equations.js';

const span = (text, rect, fontSize = 10) => ({ text, rect, fontSize });
const body = (rect, score = 0.83) => ({ kind: 'isolate_formula', rect, score });
const caption = (rect, score = 0.79) => ({ kind: 'formula_caption', rect, score });
const page = (text, visual, graphics = []) => ({
  pageIndex: 0, viewBox: [10, 20, 610, 820], rotation: 0, userUnit: 1, text, visual, graphics,
});
const boxes = (items) => items.map(({ rect, number, numberBox }) => [rect, number ?? null, numberBox ?? null]);

test('refines justified displays and binds native left or right numbers, including split fullwidth spans', () => {
  const a = [55, 690, 177, 700];
  const b = [142, 630, 240, 640];
  const c = [55, 570, 105, 580];
  const n1 = [278, 690, 294, 700];
  const n2 = [55, 630, 72, 640];
  const n3 = [267, 570, 294, 580];
  const p = page([
    span('1 + x = y', a), span('(1)', n1),
    span('F(x) = y', b), span('[4]', n2),
    span('a = β + c', c), span('【', [267, 570, 271, 580]), span('２', [272, 570, 277, 580]),
    span('．', [277, 570, 279, 580]), span('３', [280, 570, 285, 580]),
    span('Ｂ', [285, 574, 289, 580], 6), span('】', [290, 570, 294, 580]),
  ], [body([54, 687, 180, 702]), body([142, 627, 245, 643]), body([51, 569, 108, 581]), caption(n3)]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[a, '1', n1], [b, '4', n2], [c, '2.3b', n3]]);
});

test('keeps a complete multiline display instead of either highly scored fragment', () => {
  const tag = [548, 479, 563, 489];
  const p = page([
    span('Write the proposed construction in terms of its components.', [313, 517, 566, 527]),
    span('K = { a(x), b(x),', [318, 499, 490, 509]), span('c(x), … }', [443, 480, 535, 490]),
    span('The resulting representation describes the accepted relationships.', [312, 462, 568, 472]),
    span('（４）', tag),
  ], [body([312, 462, 538, 521], 0.64), body([312, 496, 493, 512], 0.92),
    body([440, 475, 538, 493], 0.89), caption([545, 478, 564, 491])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[[318, 480, 535, 509], '4', tag]]);
});

test('keeps fraction numerator, denominator, and painted accent without swallowing adjacent prose', () => {
  const rect = [55, 637, 127, 664.7];
  const p = page([
    span('These are the inputs to the model.', [55, 669, 293, 679]),
    span('y =', [55, 643, 80, 653]), span('L(x)', [100, 653, 126, 663]),
    span('d', [112, 637, 117, 647]), span('to compute the best result.', [55, 622, 173, 632]),
  ], [body([50, 634, 129, 666])], [[97, 650, 127, 650.6], [102, 664, 123, 664.7], [33, 646, 163, 647]]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[rect, null, null]]);
});

test('recovers a native math line from a formula-caption proposal alone', () => {
  const rect = [102, 525, 245, 535];
  const tag = [280, 525, 293, 535];
  const p = page([
    span('T(a, b) ;', [102, 525, 144, 535]), span('a, b ∈ P.', [153, 525, 245, 535]),
    span('(2.3)', tag), span('The model has several variables.', [103, 509, 260, 519]),
  ], [caption([278, 524, 296, 536])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[rect, '2.3', tag]]);
});

test('does not consume an in-expression numeric argument or a number on another baseline', () => {
  const rect = [63, 559, 149, 569];
  const p = page([
    span('x = f', [63, 559, 92, 569]), span('(1)', [92, 559, 107, 569]), span('− 2', [115, 559, 149, 569]),
    span('(9)', [281, 537, 293, 547]),
  ], [body([61, 556, 151, 572])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[rect, null, null]]);
});

test('ignores a left-column label while refining display math in the right column', () => {
  const rect = [317, 558, 407, 568];
  const n = [550, 558, 564, 568];
  const columns = [620, 607, 594].flatMap(y => [
    span('The preceding example described the relevant inputs.', [55, y, 280, y + 10]),
    span('The current example makes a different assumption.', [317, y, 555, y + 10]),
  ]);
  const p = page([...columns, span('(9)', [289, 558, 302, 568]), span('x = f(y)', rect), span('(8)', n)],
    [body([315, 555, 409, 571])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[rect, '8', n]]);
});

test('rejects a procedural list, a prose fragment with inline math, and an isolated single symbol', () => {
  const p = page([
    span('1. When', [60, 650, 98, 660]), span('E(h) → 0, S → 5;', [100, 650, 215, 660]),
    span('2. When', [60, 632, 98, 642]), span('E(h) → 3, S → 1;', [100, 632, 215, 642]),
    span('Refer back to the earlier definitions for', [58, 590, 249, 600]), span('x = 2.', [251, 590, 282, 600]),
    span('β', [132, 549, 139, 559]),
  ], [body([59, 629, 218, 662]), body([250, 587, 284, 602]), body([128, 546, 143, 561])]);
  assert.deepEqual(displayEquations(p, []), []);
});

test('rejects bibliography entries and equations authored inside figures or tables', () => {
  const eq = [105, 671, 175, 681];
  const tag = [288, 671, 303, 681];
  const p = page([span('x = y', eq), span('(7)', tag)], [body(eq), caption(tag)]);
  assert.deepEqual(displayEquations(p, [[66, 621, 380, 718]]), []);
  assert.deepEqual(displayEquations({ ...p, visual: [...p.visual, { kind: 'table', rect: [66, 621, 380, 718], score: 0.92 }] }, []), []);
  const refs = page([
    span('References', [65, 540, 117, 551]), span('[4]', [64, 518, 75, 528]),
    span('Chen, A., Baker, C. det(A) = 0.', [88, 518, 225, 528]),
  ], [body([85, 515, 232, 531]), caption([63, 518, 76, 529])]);
  assert.deepEqual(displayEquations(refs, []), []);
});

test('separates a number sharing the formula run when independently corroborated', () => {
  const right = [150, 700, 200, 710]; // ten equal advances: "a = b (1a)"
  const p = page([span('a = b (1a)', right)], [body(right), caption([178, 699, 201, 711])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[[150, 700, 175, 710], '1a', [180, 700, 200, 710]]]);
  assert.deepEqual(boxes(displayEquations({ ...p, visual: [body(right)] }, [])), [[right, null, null]]);
});

test('preserves native results across detector jitter and quarter-turn page rotation', () => {
  const rect = [120, 700, 250, 710];
  const tag = [287, 700, 303, 710];
  const p = page([span('a = x − z', rect), span('(12)', tag)], [body(rect), caption(tag)]);
  const sibling = { ...p, visual: [body([118, 699, 248, 709], 0.71), caption([288, 699, 301, 713], 0.9)] };
  assert.deepEqual(displayEquations(p, []), displayEquations(sibling, []));
  const counterclockwise = ([x, y, r, t]) => [-t, x, -y, r];
  const rotate = run => ({ ...run, rect: counterclockwise(run.rect) });
  const sideways = { ...p, rotation: 90, viewBox: counterclockwise(p.viewBox), text: p.text.map(rotate), visual: p.visual.map(rotate) };
  assert.deepEqual(boxes(displayEquations(sideways, [])), [[counterclockwise(rect), '12', counterclockwise(tag)]]);
});

test('uses tightly corroborated native graphic ink, not a background image or unnumbered plot fragment', () => {
  const graphic = [121, 690, 251, 715];
  const tag = [288, 698, 303, 708];
  const p = page([span('(1)', tag)], [body([119, 688, 254, 718]), caption(tag)], [graphic]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[graphic, '1', tag]]);
  assert.deepEqual(displayEquations({ ...p, graphics: [p.viewBox] }, []), []);
  assert.deepEqual(displayEquations({ ...p, visual: p.visual.slice(0, 1) }, []), []);
});

test('keeps a close label after the punctuation of a full-width display when no number proposal exists', () => {
  const tag = [285, 599, 297, 609];
  const p = page([
    span('z = (p × a) + (p × b)', [55, 599, 277, 609]),
    span(',', [277, 599, 280, 609]), span('(4)', tag),
  ], [body([54, 597, 298, 611])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[[55, 599, 280, 609], '4', tag]]);
});

test('separates independently numbered displays within a single coarse body proposal', () => {
  const upper = [55, 691, 120, 701];
  const lower = [55, 672, 118, 682];
  const n1 = [280, 691, 295, 701];
  const n2 = [280, 672, 295, 682];
  const p = page([span('a = t + q', upper), span('b = a − s', lower), span('(1)', n1), span('(2)', n2)],
    [body([52, 670, 123, 704]), caption(n1), caption(n2)]);
  assert.deepEqual(boxes(displayEquations(p, [])), [[upper, '1', n1], [lower, '2', n2]]);
});

test('associates distant fullwidth tags with independently numbered two-line systems in one column', () => {
  const first = [578, 649, 598, 673], second = [578, 595, 598, 619];
  const p = page([
    ...[0, 1, 2].flatMap(i => {
      const y = 410 + i * 36;
      return [span('This is ordinary prose', [58, y, 200, y + 10]),
        span('continuing across the centre', [204, y, 398, y + 10]),
        span('on the same line.', [402, y, 600, y + 10])];
    }),
    span('a = b + c', [60, 668, 135, 678]), span('d = b − c', [60, 644, 135, 654]),
    span('y = m + n', [60, 614, 135, 624]), span('z = m − n', [60, 590, 135, 600]),
    span('（８）', first), span('（９）', second),
  ], [body([55, 588, 138, 680]), caption([578, 655, 598, 667]), caption([578, 601, 598, 613])]);
  assert.deepEqual(boxes(displayEquations(p, [])), [
    [[60, 644, 135, 678], '8', first], [[60, 590, 135, 624], '9', second],
  ]);
});
