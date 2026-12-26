import assert from 'node:assert/strict';
import test from 'node:test';
import { buildPaperIndex } from '../dist/v4/paper-index.js';

const page = (pageIndex, visual = [], options = {}) => ({
  pageIndex, viewBox: [0, 0, 600, 800], rotation: 0, userUnit: 1, text: [], visual, ...options,
});
const record = (kind, label, pageIndex, rect, captionRect, str, extra = {}) => ({
  kind, label, pageIndex, body: rect && { rect, rects: [rect] }, subpanels: [],
  caption: { rect: captionRect, text: str, parts: [{ rect: captionRect, text: str }] }, ...extra,
});
const visual = (kind, score, rect) => ({ kind, score, rect });

test('publishes precise crop-relative coordinates, real evidence, and authored subpanel and footnote text', () => {
  const subject = [30, 90, 180, 220];
  const caption = [25, 42, 175, 70];
  const notes = [{ rect: [22, 24, 140, 40], text: 'Note: sampling bounds.' }];
  const subpanels = [{ label: 'a', rect: [30, 90, 100, 220] }, { label: '(b)', rect: [105, 90, 180, 220] }];
  const value = '图 九 比较。 (a) 对照组； (b) 试验组。';
  const source = page(3, [visual('figure', 0.87, subject), visual('table', 0.99, subject)], {
    viewBox: [25, 30, 225, 280], rotation: -90, userUnit: 2,
  });
  const figure = record('figure', '九', 3, subject, caption, value, { footnotes: notes, subpanels });
  const result = buildPaperIndex('doc', 'v4', [source], [figure]);
  const confidence = result.items[0].confidence;
  assert.ok(confidence > 0.75 && confidence < 1);
  const adjacent = { ...figure, caption: { ...figure.caption, rect: [25, 62, 175, 90] } };
  assert.ok(buildPaperIndex('doc', 'v4', [source], [adjacent]).items[0].confidence > confidence);
  assert.deepEqual(result, {
    schemaVersion: '1.0', docHash: 'doc', engineVersion: 'v4',
    pages: [{ page: 4, width: 400, height: 500, rotation: 270 }],
    items: [{
      id: 'fig-9', kind: 'figure', label: '图 9', page: 4,
      subjectBox: [10, 120, 310, 380], captionBox: [0, 420, 300, 476], captionText: value,
      footnoteBoxes: [[0, 480, 230, 500]], footnoteText: 'Note: sampling bounds.',
      subpanels: [
        { label: '(a)', box: [10, 120, 150, 380], captionText: '对照组；' },
        { label: '(b)', box: [160, 120, 310, 380], captionText: '试验组。' },
      ],
      mentions: [], confidence, flags: [],
    }],
  });
});

test('a repeated legend on the next leaf extends only the matching full-page exhibit, not its PDF box', () => {
  const fig = record('figure', 'extended-3', 0, [50, 100, 560, 710], [50, 82, 322, 96], 'Extended Data Fig. 3 | Continued.');
  const line = (text, x, y) => ({ text, rect: [x, y, x + 230, y + 10], fontSize: 10 });
  const text = [line('Extended Data Fig. 3 | Detail of', 45, 731), line('the first trial and', 45, 718),
    line('the last trial.', 315, 731), line('All values adjusted.', 315, 718),
    line('See Extended Data Fig. 3.', 45, 600)];
  const [item] = buildPaperIndex('doc', 'v4', [page(0), page(1, [], { text })], [fig]).items;
  assert.equal(item.label, 'Extended Data Figure 3');
  assert.deepEqual(item.captionBox, [50, 704, 322, 718]);
  assert.ok(item.flags.includes('caption-continues'));
  assert.match(item.captionText, /the first trial and\nthe last trial\.\nAll values adjusted\.$/u);
  assert.deepEqual(item.mentions.map(m => m.contextSentence), ['See Extended Data Fig. 3.']);
  const other = { ...fig, caption: { ...fig.caption, text: 'Figure 3. Different series.' }, label: '3' };
  const [plain] = buildPaperIndex('doc', 'v4', [page(0), page(1, [], { text })], [other]).items;
  assert.equal(plain.captionText, other.caption.text);
  assert.deepEqual(plain.mentions, []);
});

test('keeps one child-only parent item, deduplicates duplicate records and flags ambiguous numbering', () => {
  const a = record('figure', '9a', 1, [50, 450, 170, 580], [50, 430, 180, 445], 'Fig. 9(a) Control');
  const b = record('figure', '9b', 1, [200, 450, 320, 580], [200, 430, 330, 445], 'Fig. 9(b) Treatment');
  const another = record('figure', '9', 3, [50, 400, 170, 580], [50, 380, 180, 395], 'Figure 9. Another section');
  const pages = [page(3), page(1)];
  const records = [another, b, b, a];
  const result = buildPaperIndex('doc', 'v4', pages, records);
  assert.deepEqual(result, buildPaperIndex('doc', 'v4', [...pages].reverse(), [...records].reverse()));
  assert.deepEqual(result.items.map(({ id, label, page, subjectBox, confidence }) => ({ id, label, page, subjectBox, confidence })), [
    { id: 'fig-9', label: 'Figure 9', page: 2, subjectBox: [50, 220, 320, 350], confidence: 0 },
    { id: 'fig-9-p4', label: 'Figure 9', page: 4, subjectBox: [50, 220, 170, 400], confidence: 0 },
  ]);
  assert.deepEqual(result.items[0].subpanels.map(({ label, captionText }) => [label, captionText]), [
    ['(a)', 'Fig. 9(a) Control'], ['(b)', 'Fig. 9(b) Treatment'],
  ]);
  for (const item of result.items) assert.deepEqual(item.flags, ['low-confidence', 'needs-review']);
});

test('unpaired requires strong, non-duplicate subject evidence, never a caption or a tiny detection', () => {
  const body = [50, 500, 250, 650];
  const captionOnly = [300, 500, 530, 535];
  const description = record('table', '3', 0, null, captionOnly, 'Table 3. Missing actual table');
  const table = record('table', '2', 0, body, [50, 650, 230, 665], 'Table 2. Paired measurements');
  const proseBox = [30, 235, 260, 280];
  const prose = [240, 252, 264].map((y) => ({ text: 'These are three long regular prose lines to ignore.', rect: [30, y, 260, y + 9], fontSize: 9 }));
  const input = page(0, [
    visual('table', 0.98, body), visual('figure', 0.97, [80, 525, 230, 635]),
    visual('table-caption', 0.96, captionOnly), visual('table', 0.94, captionOnly),
    visual('figure', 0.98, proseBox), visual('figure', 0.99, [420, 365, 435, 375]),
    visual('figure', 0.89, [300, 300, 500, 470]),
    visual('figure', 0.95, [50, 60, 200, 200]), visual('table', 0.93, [52, 62, 202, 202]),
  ], { text: prose });
  const { items } = buildPaperIndex('doc', 'v4', [input, page(1)], [table, description]);
  assert.deepEqual(items.map(({ id }) => id), ['tab-2', 'unpaired-p1-1']);
  assert.deepEqual(items[1], {
    id: 'unpaired-p1-1', kind: 'figure', label: null, page: 1, subjectBox: [50, 600, 200, 740],
    captionBox: null, captionText: '', footnoteBoxes: [], footnoteText: '', subpanels: [],
    mentions: [], confidence: 0.95, flags: ['unpaired', 'needs-review'],
  });
});

test('does not attach ambiguous repeated labels to a distant section', () => {
  const body = [50, 500, 250, 650];
  const caption = [50, 470, 250, 490];
  const text = [{ text: 'See Table 1 for measurements.', rect: [50, 700, 200, 710], fontSize: 10 }];
  const records = [record('table', '1', 0, body, caption, 'Table 1. Section A'), record('table', '1', 2, body, caption, 'Table 1. Section B')];
  const { items } = buildPaperIndex('doc', 'v4', [page(0, [], { text }), page(1, [], { text }), page(2, [], { text })], records);
  assert.deepEqual(items.map(({ id, mentions }) => [id, mentions.map((m) => [m.page, m.matchText])]), [
    ['tab-1', [[1, 'Table 1']]], ['tab-1-p3', [[3, 'Table 1']]],
  ]);
});
