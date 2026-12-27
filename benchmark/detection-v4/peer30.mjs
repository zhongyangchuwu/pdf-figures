import assert from 'node:assert/strict';
import { mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { paint } from '../detection-audit/blind-evidence.mjs';
import { dpi } from '../detection-audit/dev30-sample.mjs';
import { digest, isEntry, pin, pinnedJson, repo, writeJson } from '../detection-v3/custody.mjs';
import { devInputs, precedent } from './dev-inputs.mjs';

export const peerDir = join(repo, 'build/v31/peer30');

/** Actual original PNG + same-record caption crop and native text. No inferred pairings or new boxes. */
export async function peerEvidence(render) {
  const inputs = await devInputs();
  const base = precedent(inputs);
  if (render) mkdirSync(peerDir, { mode: 0o700 });
  const pages = base.v3Evidence.pages.map(({ key, paper, pageIndex, geometry, source, objects, captionOnly }) => {
    const doc = base.plugin[paper];
    assert(!doc.unpaired_captions.some(c => c.page === pageIndex || c.parts.some(p => p.page === pageIndex)));
    const records = [...doc.objects, ...doc.review_only_objects].filter(r => r.page === pageIndex && r.kind !== 'formula').map(r => {
      assert.equal(r.captions.length, 1);
      const [caption] = r.captions;
      assert.equal(caption.parts.length, 1);
      const [part] = caption.parts;
      assert.equal(part.page, pageIndex);
      assert.match(r.id, /^[a-z\d-]+$/u);
      const file = `${key}-${r.id}.png`;
      const output = join(peerDir, file);
      pin(r.png.path, r.png.sha256);
      if (render) assert(paint(inputs.documents[paper].path, pageIndex, output,
        { ...geometry, extent: [0, 0, ...source.size.map(n => n * 72 / dpi)] }, part.rect, dpi));
      return { id: r.id, kind: r.kind, bodySha: r.png.sha256, text: caption.text, rect: part.rect,
        file, captionSha: digest(readFileSync(output)) };
    });
    return { key, status: doc.pages[pageIndex].status, source: source.sha256, labels: objects.map(o => o.label),
      pureNegative: !objects.length && !captionOnly.length, records };
  });
  const file = join(peerDir, 'evidence.json');
  if (render) console.log(writeJson(file, pages));
  return pages;
}

export async function reviewPeer30() {
  const vote = JSON.parse(readFileSync(join(peerDir, 'review.json')));
  const pages = pinnedJson(join(peerDir, 'evidence.json'), vote.evidenceSha256);
  assert.deepEqual(pages, await peerEvidence(false));
  const negatives = pages.filter(p => p.pureNegative);
  const targets = pages.flatMap(page => {
    const unused = new Set(page.records.map(r => r.id));
    const rows = page.labels.map(label => {
      const choice = vote.pages[page.key][label];
      assert(choice.note && typeof choice.pass === 'boolean');
      if (choice.id === null) assert(!choice.pass);
      else assert(unused.delete(choice.id), `missing or reused plugin record ${page.key}: ${choice.id}`);
      return choice;
    });
    assert.equal(unused.size, 0);
    return rows;
  });
  assert.deepEqual([pages.length, targets.length, negatives.length], [30, 16, 17]);
  return { targets: targets.length, substantivePairs: targets.filter(r => r.pass).length,
    misses: targets.filter(r => r.id === null).length, negativePages: negatives.length,
    filteredNegatives: negatives.filter(p => p.status === 'filtered').length,
    negativeEmissions: negatives.reduce((n, p) => n + p.records.length, 0), reviewSha256: digest(JSON.stringify(vote)) };
}

if (isEntry(import.meta.url)) {
  if (process.argv[2] === 'render') await peerEvidence(true);
  else if (process.argv[2] === 'verify') console.log(JSON.stringify(await reviewPeer30()));
  else console.log('Usage: peer30.mjs render | verify');
}
