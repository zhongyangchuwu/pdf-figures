import assert from 'node:assert/strict';
import { join } from 'node:path';
import { pin, pinnedJson, repo } from '../detection-v3/custody.mjs';
import source from './formula-truth.json' with { type: 'json' };

// For explaining counts only. A detector's subject centre can hit one line
// of a multi-line equation, and the saved PNG can extend far past that box.
// Do not promote these correspondences to successful IoU pairs or tag links.
export function peerRegions(gallery, copies) {
  const folder = join(repo, 'build/zotero-figure');
  const snapshot = pinnedJson(join(folder, 'score/plugin.first.normalized.local.json'),
    'fa244e95149e2fe6377f53b63c976a57fcde7ce1c233adb8bd4e6fe5a0c99a7f');
  const truth = source.find(d => d.id === 'paper-06');
  const { frames, items } = gallery.find(d => d.id === truth.id);
  const peer = snapshot.documents.find(d => d.sha256 === truth.sha256);
  assert.equal(peer.review_only_objects.length, 20);
  const rows = truth.formulas.map(({ number, page, box }) => ({ number, page, box,
    current: items.find(i => i.label === `式 (${number})`).image, regions: [] }));
  for (const { id, page, kind, body_parts, png, captions } of peer.review_only_objects) {
    assert.equal(kind, 'formula');
    assert.equal(body_parts.length, 1);
    const { height, rotation } = frames.find(f => f.page === page + 1);
    assert.equal(rotation, 0);
    const [l, b, r, t] = body_parts[0].rect;
    const x = (l + r) / 2, y = height - (b + t) / 2;
    const hits = rows.filter(({ page: p, box: [left, top, right, bottom] }) =>
      page + 1 === p && x >= left && x <= right && y >= top && y <= bottom);
    assert.equal(hits.length, 1);
    const original = join(folder, 'run/dev123-zotero-figure-v109/outputs/first', peer.id, 'images', `${id}.png`);
    pin(original, png.sha256);
    const image = `peer/${id}.png`;
    copies[image] = original;
    hits[0].regions.push({ id, image, sha256: png.sha256, caption: captions[0]?.text ?? null, rect: [l, height - t, r, height - b] });
  }
  assert.deepEqual(rows.filter(r => r.regions.length !== 1).map(r => [r.number, r.regions.length]),
    [['3', 2], ['15', 3], ['16', 0]]);
  return rows;
}
