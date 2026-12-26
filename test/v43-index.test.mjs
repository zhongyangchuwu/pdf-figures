import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPaperIndex } from '../dist/v4/index.js';
import { indexPdf } from '../dist/v4/browser.js';

const text = (text, x, y) => ({ text, rect: [x, y, x + 5 * text.length, y + 10], fontSize: 10 });
const page = (pageIndex, text, visual = []) => ({ pageIndex, rotation: 0, userUnit: 1, viewBox: [0, 0, 600, 800], text, visual });
const display = (y, number) => {
  const body = text('a = b + c', 230, y);
  const tag = number && text(number, 460, y);
  return { runs: tag ? [body, tag] : [body], seed: { kind: 'isolate_formula', score: 0.93, rect: [210, y - 1, 292, y + 12] } };
};

test('a forward equation range resolves to distinct native bodies, not to their number tags or unnumbered displays', () => {
  const rows = ['(1)', '[2]', '(3)', null].map((id, i) => display(600 - 50 * i, id));
  const { items } = buildPaperIndex('doc', '4.3.0', [
    page(0, [text('Compare Eqs. (1)–(3) below.', 60, 690)]),
    page(1, rows.flatMap(r => r.runs), rows.map(r => r.seed)),
  ], []);
  assert.deepEqual(items.map(i => [i.kind, i.label, i.mentions.length]), [
    ['equation', 'Eq. (1)', 1], ['equation', 'Eq. (2)', 1], ['equation', 'Eq. (3)', 1], ['equation', null, 0],
  ]);
  assert.deepEqual(items[1].subjectBox, [230, 240, 275, 250]);
  assert.deepEqual(items[1].captionBox, [460, 240, 475, 250]);
  assert.equal(items[3].captionBox, null);
  for (const item of items.slice(0, 3)) assert.deepEqual(item.mentions, [{ page: 1, matchBox: [100, 100, 160, 110],
    matchText: 'Eqs. (1)–(3)', contextSentence: 'Compare Eqs. (1)–(3) below.' }]);
});

test('Chinese equation-only pages inherit language; a broken lead does not make the entire column hoverable', () => {
  const row = display(570, '（2.3）');
  const { items: [item] } = buildPaperIndex('doc', '4.3.0', [
    page(0, [text('根据上述边界条件与流动速度的关系，我们从动量方', 60, 686), text('程 (2.3) 可推导出最终的结果。', 60, 673)]),
    page(1, row.runs, [row.seed]),
  ], []);
  assert.equal(item.label, '式 (2.3)');
  assert.deepEqual(item.mentions[0].matchBox, [60, 117, 95, 127]);
  assert.match(item.mentions[0].contextSentence, /动量方程 \(2\.3\)/u);
});

test('an unsupported thread count or warmUp value fails before obtaining a worker or model', async () => {
  await assert.rejects(indexPdf(new Uint8Array(), { concurrency: 3 }), /concurrency/u);
  await assert.rejects(indexPdf(new Uint8Array(), { warmUp: 'yes' }), /warmUp/u);
});
