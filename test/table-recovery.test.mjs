import assert from 'node:assert/strict';
import { test } from 'node:test';
import { extractPageFigures } from '../dist/index.js';

const text = (text, x, y, width, fontSize = 10) => ({
  text,
  rect: [x, y, x + width, y + fontSize],
  fontSize,
});
const rule = (y, left = 70, right = 510) => [left, y, right, y + 0.7];
const page = (text, graphics) => ({ pageIndex: 0, viewBox: [0, 0, 600, 800], text, graphics });

function wrappedTable() {
  const heading = text('Table 1. Materials and observations.', 145, 697, 195);
  const cells = [
    text('Trial', 95, 670, 27),
    text('Condition and', 200, 675, 74),
    text('duration', 200, 664, 43),
    text('Observations', 340, 670, 69),
  ];
  for (let i = 0; i < 4; i++) {
    const y = 641 - i * 44;
    cells.push(
      text(`Sample ${i + 1}`, 95, y, 56),
      text(`Bath ${i + 1}`, 200, y, 37),
      text('The contents changed from clear', 340, y, 153),
      text('to an opaque mixture after cooling', 340, y - 11, 161),
      text(`with residue in chamber ${i + 1}`, 340, y - 22, 137),
    );
  }
  return { heading, cells, graphics: [rule(689), rule(658), rule(480)] };
}

test('recovers wrapped ruled rows without including the following paragraph, caption or table', () => {
  const { heading, cells, graphics } = wrappedTable();
  const paragraph = text('We next analyzed a separate collection using an independent procedure.', 74, 460, 423);
  const neighbor = text('Table 2. Microscopy record.', 145, 426, 153);
  const tail = [text('Stage', 95, 400, 29), text('Measure', 200, 400, 43)];
  for (let i = 0; i < 4; i++) {
    tail.push(text(`N${i}`, 95, 382 - i * 12, 15), text(`J${i}`, 200, 382 - i * 12, 16));
  }
  const [first, second] = extractPageFigures(page(
    [heading, ...cells, paragraph, neighbor, ...tail],
    [...graphics, rule(418), rule(395), rule(337)],
  ));
  assert.equal(first.caption.text, heading.text);
  assert.deepEqual(first.caption.rect, heading.rect);
  for (const fragment of ['Condition and', 'duration', 'Sample 1', 'with residue in chamber 4']) {
    assert.ok(first.body?.text.includes(fragment), `missing ${fragment}`);
  }
  assert.ok(first.body.rect[1] > paragraph.rect[3]);
  assert.ok(!first.body.text.includes(paragraph.text));
  assert.ok(!first.body.text.includes(neighbor.text));
  assert.ok(!first.body.text.includes('N3'));
  assert.equal(second.caption.text, neighbor.text);
  assert.ok(second.body?.text.includes('N3'));
});

test('keeps compact cells below a segmented native header and stops at the closing rule', () => {
  const heading = text('Table 3. Instrument channels.', 193, 617, 172);
  const prose = [0, 1, 2, 3].map((i) => text(
    'This independent paragraph establishes the surrounding page typography and leading.',
    45, 752 - i * 13, 508, 11,
  ));
  const columns = [
    text('Channel', 94, 590, 42, 8), text('Result', 230, 590, 32, 8), text('Flag', 428, 590, 22, 8),
  ];
  const rows = [];
  for (let i = 0; i < 8; i++) {
    const y = 577 - i * 11;
    rows.push(text(`A${i}`, 94, y, 13, 8), text(`M${i}`, 230, y, 14, 8), text(`Bit ${i}`, 428, y, 23, 8));
  }
  const footer = [
    text('Calibration lab bulletin', 208, 490, 100, 6),
    text('Independent publication', 210, 481, 90, 6),
  ];
  const graphics = [
    rule(599, 70, 171), rule(599, 171, 350), rule(599, 350, 510),
    [70, 585, 171, 599], [171, 585, 350, 599], [350, 585, 510, 599],
    rule(585), rule(497), rule(474),
  ];
  const [table] = extractPageFigures(page([heading, ...prose, ...columns, ...rows, ...footer], graphics));
  assert.equal(table.caption.text, heading.text);
  assert.ok(table.body?.text.includes('Channel'));
  assert.ok(table.body.text.includes('A0'));
  assert.ok(table.body.text.includes('Bit 7'));
  assert.ok(table.body.rect[1] > footer[0].rect[3]);
  for (const line of footer) assert.ok(!table.body.text.includes(line.text));
});

test('does not continue a header through a prose break to a later matching rule', () => {
  const { heading, cells, graphics } = wrappedTable();
  const interruption = text(
    'The remainder of this paragraph provides context for the analysis and is not tabular data.',
    76, 565, 426,
  );
  const [table] = extractPageFigures(page([heading, ...cells, interruption], graphics));
  assert.equal(table.caption.text, heading.text);
  assert.ok(table.body?.text.includes('duration'));
  assert.ok(!table.body.text.includes(interruption.text));
  assert.ok(!table.body.text.includes('Sample 4'));
});

test('preserves the ruled header when the caption is below the data', () => {
  const { cells, graphics } = wrappedTable();
  const heading = text('Table 1. Materials and observations.', 145, 461, 195);
  const [table] = extractPageFigures(page([heading, ...cells], graphics));
  assert.deepEqual(table.caption.rect, heading.rect);
  assert.ok(table.body?.text.includes('Condition and'));
  assert.ok(table.body.text.includes('duration'));
  assert.ok(table.body.text.includes('with residue in chamber 4'));
});

test('does not invent a caption or ownership for a captionless continuation page', () => {
  const { cells, graphics } = wrappedTable();
  const continuation = { ...page(cells.slice(4), graphics.slice(1)), pageIndex: 1 };
  assert.deepEqual(extractPageFigures(continuation), []);
});
