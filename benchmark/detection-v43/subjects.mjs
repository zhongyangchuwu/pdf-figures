import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { geometry, paint } from '../detection-audit/blind-evidence.mjs';
import { digest, isEntry, pin, pinnedJson, readJson } from '../detection-v3/custody.mjs';
import { devInputs } from '../detection-v4/dev-inputs.mjs';
import { scoreFormulas } from './formula-score.mjs';
import { scoreNotes } from './notes.mjs';
import { audit, root } from './release.mjs';
import { oldRoot, previous } from './regression.mjs';

const truth = pinnedJson(join(import.meta.dirname, 'formula-truth.json'), '91c53613f35b0e0585765bfcba82a8d9ffc207e6c45ab69ff0f04cd784c043bc');
const oldReceipt = pinnedJson(join(oldRoot, 'dev-audit/receipt.local.json'), previous.dev.artifacts.receiptSha256);
const currentPath = id => join(root, id.startsWith('m') ? 'modern/v43' : 'dev-run-candidate', `${id}.index.json`);
const lookup = (index, label) => index.items.find(i => i.label === label && i.kind === 'table');

export async function subjects(render = false) {
  const { documents } = await devInputs();
  const { papers } = readJson(join(root, 'dev-audit/receipt.local.json'));
  const modern = readJson(join(root, 'modern/v43/receipt.json')).papers;
  const before = pinnedJson(join(oldRoot, `dev-run-${oldReceipt.runId}/paper-04.index.json`), oldReceipt.papers[4].index.sha256);
  const pages = new Map(), images = {};
  if (render) mkdirSync(join(audit, 'images'), { recursive: true });
  const scores = [], gallery = [];
  let notes;
  for (const { id, sha256, pages: count } of truth) {
    const isModern = id.startsWith('m');
    const num = Number(id.slice(-2));
    const pdf = isModern ? join(oldRoot, `modern/source/${id}.pdf`) : documents[num].path;
    pin(pdf, sha256);
    const index = pinnedJson(currentPath(id), isModern ? modern.find(p => p.id === id).index : papers[num].index.sha256);
    assert.equal(index.pages.length, count);
    const score = scoreFormulas(id, index);
    assert.deepEqual([score.matched, score.falsePositives, score.correctNumbers, score.numberErrors.length],
      [score.expected, 0, score.numbered, 0], id);
    assert.deepEqual([score.correctMentions, score.predictedMentions], [score.expectedMentions, score.expectedMentions], id);
    scores.push({ ...score, pages: count, sha256 });

    // All truth and output boxes are top-left CropBox points. paint() takes
    // native, bottom-left PDF coordinates and renders original PDF operators.
    function image(page, key, box, dpi) {
      const name = `images/${id}-${key}.png`;
      const file = join(audit, name);
      const pk = `${id}-${page}`;
      if (!pages.has(pk)) pages.set(pk, geometry(pdf, page - 1));
      const geom = pages.get(pk);
      const { width, height, rotation } = index.pages[page - 1];
      const [x, , , y] = geom.crop;
      assert.equal(rotation, 0);
      assert(Math.abs(width - geom.extent[2]) < 0.1 && Math.abs(height - geom.extent[3]) < 0.1);
      const [l, t, r, b] = box ?? [0, 0, width, height];
      const rect = box ? [x + l, y - b, x + r, y - t] : null;
      if (render) assert(paint(pdf, page - 1, file, geom, rect, dpi));
      const bytes = readFileSync(file);
      assert.equal(bytes.toString('ascii', 1, 4), 'PNG');
      assert(Math.abs(bytes.readUInt32BE(16) - (r - l) * dpi / 72) <= 2);
      assert(Math.abs(bytes.readUInt32BE(20) - (b - t) * dpi / 72) <= 2);
      images[name] = digest(bytes);
      return name;
    }

    if (id === 'paper-04') {
      const result = scoreNotes(before, index);
      const nonempty = data => data.items.filter(i => i.kind === 'table' && i.footnoteText.trim() && i.footnoteBoxes.length).length;
      assert.deepEqual([nonempty(before), result.before, nonempty(index), result.after], [5, 4, 7, 7]);
      notes = { ...result, nonempty: nonempty(before), tables: result.tables.map((row, i) => {
        const a = lookup(before, row.label), b = lookup(index, row.label);
        assert.deepEqual([a.subjectBox, a.captionBox, a.captionText], [b.subjectBox, b.captionBox, b.captionText]);
        const [l, top, r, bottom] = row.sourceBox;
        const window = [l - 8, Math.min(a.subjectBox[3], top) - 22, Math.max(a.subjectBox[2], r) + 8, bottom + 18];
        const crop = image(row.page, `note-${i + 1}`, window, 216);
        const note = item => ({ text: item.footnoteText, boxes: item.footnoteBoxes });
        return { ...row, window, crop, v42: note(a), v43: note(b) };
      }) };
      continue;
    }
    const items = index.items.filter(i => i.kind === 'equation');
    assert.equal(new Set(items.map(i => i.id)).size, items.length);
    const numbers = new Set();
    for (const item of items) {
      assert.equal(item.label === null, item.captionBox === null);
      if (item.label) assert(item.label.startsWith(id === 'paper-06' ? '式 (' : 'Eq. ('));
      numbers.add(item.page);
      for (const m of item.mentions) {
        assert(m.contextSentence.trim() && m.matchText.trim());
        numbers.add(m.page);
      }
    }
    gallery.push({ id, frames: [...numbers].sort((a, b) => a - b).map(n => ({ ...index.pages[n - 1],
      image: image(n, `p${n}`, null, 180) })), items: items.map(item => {
      const { page, subjectBox, captionBox, mentions, label } = item;
      const [l, t, r, b] = subjectBox;
      return { page, id: item.id, label, subjectBox, captionBox, mentions,
        image: image(page, item.id, [l - 2, t - 2, r + 2, b + 2], 432) };
    }) });
  }
  const sum = field => scores.reduce((s, d) => s + d[field], 0);
  assert.deepEqual(['pages', 'matched', 'correctNumbers', 'correctMentions'].map(sum), [95, 47, 43, 47]);
  return { scores, notes, gallery, images };
}
if (isEntry(import.meta.url)) {
  const { scores, notes, images } = await subjects(process.argv[2] === 'render');
  for (const s of scores) console.log(s.id, s.matched, s.falsePositives, s.correctNumbers, s.correctMentions);
  console.log('complete notes:', notes.before, notes.after, 'images:', Object.keys(images).length);
}
