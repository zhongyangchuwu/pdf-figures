import assert from 'node:assert/strict';
import test from 'node:test';
import { collectMentions, linkMentions } from '../dist/v4/mentions.js';

const run = (text, x, y, pitch = 5) => ({
  text, rect: [x, y, x + text.length * pitch, y + 10], fontSize: 10,
});
const lines = (texts, leading = 28) => texts.map((text, i) => run(text, 40, 700 - i * leading));
const target = (page = 9) => ({ page, mentions: [] });
const lookups = (labels) => ({
  figure: new Map(), table: new Map(), equation: new Map(labels.map(label => [label, [target()]])),
});
const hits = (targets, label) => targets.equation.get(label)[0].mentions;
const matches = (targets, label) => hits(targets, label).map(hit => hit.matchText);
function collect(chunks, page = 1, exclusions = [], pending = []) {
  collectMentions(page, chunks, exclusions, pending, ([...rect]) => rect);
  return pending;
}

test('binds English, Chinese, fullwidth and suffixed equation labels without aliasing exhibits', () => {
  const texts = [
    'The two derivations use Eq. (3) and Equation 4.',
    'See Eqs. (1)–(3), (5), and (6a).',
    'The dotted references are Equations 3.1 and 3.2.',
    'First sentence. Use Ｅｑ．（０３．０２Ａ） in both cases. Next sentence.',
    '先见式 (2)。也可参见公式（４）。',
    'See Fig. 3 and Table 3 for the data.',
  ];
  const targets = lookups(['1', '2', '3', '4', '5', '6', '6a', '3.1', '3.2', '3.2a']);
  const figure = target(), table = target();
  targets.figure.set('3', [figure]);
  targets.table.set('3', [table]);
  linkMentions(collect(lines(texts)), targets);

  const list = 'Eqs. (1)–(3), (5), and (6a)';
  assert.deepEqual(matches(targets, '1'), [list]);
  assert.deepEqual(matches(targets, '2'), [list, '式 (2)']);
  assert.deepEqual(matches(targets, '3'), ['Eq. (3)', list]);
  assert.deepEqual(matches(targets, '4'), ['Equation 4', '公式（４）']);
  assert.deepEqual(matches(targets, '5'), [list]);
  assert.deepEqual(matches(targets, '6'), []);
  assert.deepEqual(matches(targets, '6a'), [list]);
  assert.deepEqual(matches(targets, '3.1'), ['Equations 3.1 and 3.2']);
  assert.deepEqual(matches(targets, '3.2'), ['Equations 3.1 and 3.2']);
  const fullwidth = 'Ｅｑ．（０３．０２Ａ）';
  const start = 40 + texts[3].indexOf(fullwidth) * 5;
  assert.deepEqual(hits(targets, '3.2a'), [{
    page: 1, matchText: fullwidth, matchBox: [start, 616, start + fullwidth.length * 5, 626],
    contextSentence: 'Use Ｅｑ．（０３．０２Ａ） in both cases.',
  }]);
  assert.equal(hits(targets, '4')[1].contextSentence, '也可参见公式（４）。');
  assert.deepEqual(figure.mentions.map(hit => hit.matchText), ['Fig. 3']);
  assert.deepEqual(table.mentions.map(hit => hit.matchText), ['Table 3']);
});

test('keeps source boxes and a coherent sentence across real paper-06 Chinese wraps', () => {
  const first = '提出的总切应力模型相比, Chen 等[34] 的模型严格满';
  const second = '足总切应力及其法向梯度在壁面上的边界条件式';
  const third = '(5) 和式 (6).';
  const left = [run(first, 40, 700), run(second, 40, 687), run(third, 40, 674)];
  const right = [run('对比结果仅包含其他编号的', 350, 687), run('式 (10)。', 350, 674)];
  const targets = lookups(['5', '6', '10']);
  const next = '为了验证总切应力模型式 (7) ~ 式 (9) 的准确性,';
  linkMentions(collect([...right, ...left, run(next, 40, 661)]), targets);
  const contextSentence = `${first}${second} ${third}`;
  assert.deepEqual(hits(targets, '5'), [{
    page: 1, matchText: '式 (5)', matchBox: [40, 674, 55, 684], contextSentence,
  }]);
  assert.deepEqual(hits(targets, '6'), [{
    page: 1, matchText: '式 (6)', matchBox: [65, 674, 90, 684], contextSentence,
  }]);
  assert.equal(hits(targets, '10')[0].contextSentence, '对比结果仅包含其他编号的式 (10)。');
});

test('uses only the matched portions of PDF runs and ignores the same label in an excluded region', () => {
  const start = run('Now use ', 40, 700, 4);
  const marker = run('Eq.', 72, 700, 4);
  const tail = run(' (3) [12] for the estimate.', 84, 700, 6);
  const legend = run('Eq. (3)', 40, 655);
  const targets = lookups(['3']);
  linkMentions(collect([tail, marker, start, legend], 2, [legend.rect]), targets);
  assert.deepEqual(hits(targets, '3'), [{
    page: 2, matchText: 'Eq. (3)', matchBox: [72, 700, 108, 710],
    contextSentence: 'Now use Eq. (3) [12] for the estimate.',
  }]);
});

test('omits a preceding section heading and joins intra-word wraps in equation hover text', () => {
  const targets = lookups(['4', '9', '10']);
  // Adjacent lines from paper-06, page 7.
  const pending = collect(lines([
    '1.3 壁面摩擦速度预测模型',
    '本文将采用 Chen 等[34] 提出的总切应力模型',
    '(式 (9)) 对壁面摩擦速度表达式 (4) 进行进一步简化,',
    '避免对总切应力梯度的求解. 将总切应力式 (9) 代入',
    '式 (4), 可得湍流边界层壁面摩擦速度的预测公式',
  ], 13));
  collect(lines(['The estimate follows Equa-', 'tion (10) after integration.'], 13), 2, [], pending);
  linkMentions(pending, targets);
  assert.equal(hits(targets, '4')[0].contextSentence,
    '本文将采用 Chen 等[34] 提出的总切应力模型 (式 (9)) 对壁面摩擦速度表达式 (4) 进行进一步简化, 避免对总切应力梯度的求解.');
  assert.deepEqual(hits(targets, '10'), [{
    page: 2, matchText: 'Equa- tion (10)', matchBox: [40, 687, 85, 697],
    contextSentence: 'The estimate follows Equation (10) after integration.',
  }]);
});

test('does not turn m04 list items, m08 display tags or inline citations into equation mentions', () => {
  const m04 = [
    'analog design knowledge in three steps: (1) identifying re-',
    'lationships between performance metrics, (2) associating per-',
    'formance metrics with relevant sub-structures, and (3) linking',
  ];
  const m08 = [
    run('where the u is the number of samples, and C (u) is the av-', 40, 700),
    run('erage path length of all data in the training set. H (i) is har-', 40, 687),
    run('(1)', 370, 725), run('(2)', 370, 713), run('(3)', 670, 700),
  ];
  assert.deepEqual(collect(lines(m04, 13)), []);
  assert.deepEqual(collect(m08), []);
  assert.deepEqual(collect(lines([
    'Earlier work [3] used the same model (4), see Ref. (1).',
    'The equation of state and equation-like terms agree.',
    'Inline identifiers xEq. (3), equation3 and Eq. (3 + x) are not references.',
    'Equation 3.2model and Eq. (2. are malformed.',
    'Supplementary Equation (3) is not in the main paper.',
    '实验用方式 (2) 和模式 (3)，请核对格式 (4)。',
  ])), []);
});

test('expands only comparable ranges and preserves explicitly repeated markers', () => {
  const targets = lookups(['1', '2', '3', '3a', '4', '2.1', '2.2', '2.3', '3.1']);
  linkMentions(collect(lines([
    'Refer to 式 (1) 至 式 (3) for steps.',
    'The calibration uses Equations 2.1–2.3.',
    'Invalid cross-series range: Eqs. (2.3)–(3.1).',
    'Do not expand a suffixed endpoint: Eqs. (2)–(3a).',
    'This is not a range: Eq. (1) to 4 significant figures.',
    'We go from Eq. (1) to Table 3, not across the equations.',
    'We will use Equation 1 and 4 samples in the second run.',
    'Compare Eq. (3) to Eq. (1).',
  ])), targets);
  assert.deepEqual(matches(targets, '1'), ['式 (1) 至 式 (3)', 'Eq. (1)', 'Eq. (1)', 'Equation 1', 'Eq. (1)']);
  assert.deepEqual(matches(targets, '2'), ['式 (1) 至 式 (3)', 'Eqs. (2)']);
  assert.deepEqual(matches(targets, '3'), ['式 (1) 至 式 (3)', 'Eq. (3)']);
  assert.deepEqual(matches(targets, '3a'), []);
  assert.deepEqual(matches(targets, '4'), []);
  assert.deepEqual(matches(targets, '2.1'), ['Equations 2.1–2.3']);
  assert.deepEqual(matches(targets, '2.2'), ['Equations 2.1–2.3']);
  assert.deepEqual(matches(targets, '2.3'), ['Equations 2.1–2.3', 'Eqs. (2.3)']);
  assert.deepEqual(matches(targets, '3.1'), []);
});

test('links a duplicate tag only when exactly one target is on the mention page', () => {
  const targets = lookups(['3']);
  const local = target(2), remote = target(4), localOther = target(4);
  targets.equation.set('2', [local, remote, localOther]);
  const pending = collect(lines(['See Eqs. (2) and (3).']), 2);
  collect(lines(['See Eq. (2).']), 3, [], pending);
  collect(lines(['Use Eq. (2) in this case.']), 4, [], pending);
  linkMentions(pending, targets);
  assert.deepEqual(local.mentions.map(hit => [hit.page, hit.matchText]), [[2, 'Eqs. (2) and (3)']]);
  assert.deepEqual(remote.mentions, []);
  assert.deepEqual(localOther.mentions, []);
  assert.deepEqual(hits(targets, '3').map(hit => hit.page), [2]);
});
