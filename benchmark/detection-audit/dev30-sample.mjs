import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { checkPdfs, digest, identity, isEntry, paperFile, pinnedJson, readJson, repo, sha } from '../detection-v3/custody.mjs';

export const seed = 'zotero-pdf-figures/dev30/audit-v1';
export const dpi = 132;
export const out = join(repo, 'build/v3-dev30-audit');
export const json = value => `${JSON.stringify(value, null, 2)}\n`;

// Consume only the two pinned Dev inputs that define the frame. No receipt,
// prediction, review index, other cohort, or detection result is opened here.
export function scope() {
  const { subsetSha256, labelsSha256, counts } = readJson(new URL('../detection-v3/inputs.json', import.meta.url));
  const base = join(repo, 'build/zotero-figure/score');
  const subset = pinnedJson(join(base, 'subset.local.json'), subsetSha256);
  const refs = pinnedJson(join(base, 'reference.local.json'), labelsSha256);
  const docs = subset.documents;
  assert.equal(refs.subsetSha256, subsetSha256);
  assert.equal(docs.length, counts.papers);
  assert.equal(new Set(docs.map(d => d.sha256)).size, docs.length);
  const bySha = new Map(refs.documents.map(d => [d.sha256, d]));
  assert.equal(bySha.size, docs.length);
  const frame = [];
  const excluded = [];
  for (const [paper, doc] of docs.entries()) {
    assert(sha(doc.sha256));
    const ref = bySha.get(doc.sha256);
    assert.deepEqual(identity(ref), identity(doc));
    const scored = new Set(ref.completePages);
    assert.equal(scored.size, ref.completePages.length);
    assert(ref.checks.every(t => scored.has(t.pageIndex)));
    assert([...scored].every(p => Number.isInteger(p) && p >= 0 && p < doc.page_count));
    for (let pageIndex = 0; pageIndex < doc.page_count; pageIndex++) {
      const key = `${paperFile(paper, '').slice(0, -1)}-p${String(pageIndex + 1).padStart(3, '0')}`;
      if (scored.has(pageIndex)) excluded.push({ sha256: doc.sha256, pageIndex });
      else frame.push({ key, paper, sha256: doc.sha256, pageIndex });
    }
  }
  assert.deepEqual([frame.length, excluded.length, frame.length + excluded.length], [322, 33, counts.physicalPages]);
  return { docs, excluded, frame, subsetSha256, labelsSha256 };
}

export function selection({ frame, excluded, subsetSha256, labelsSha256 }) {
  assert.equal(new Set(frame.map(p => `${p.sha256}:${p.pageIndex}`)).size, frame.length);
  const ranked = frame.map(p => ({ ...p, rank: digest(JSON.stringify([seed, p.sha256, p.pageIndex])) }));
  ranked.sort((a, b) => a.rank < b.rank ? -1 : a.rank > b.rank ? 1 : a.key.localeCompare(b.key));
  return { schema: 1, seed, method: 'SHA-256 of UTF-8 JSON.stringify([seed, PDF SHA-256, zero-based physical page]); ascending hex, then page key; first 30 without replacement',
    subsetSha256, labelsSha256, framePages: frame.length, frameSha256: digest(json(frame)), excludedPages: excluded.length,
    pages: ranked.slice(0, 30) };
}

export function pngRender(path, pageIndex, destination, crop = []) {
  const page = String(pageIndex + 1);
  execFileSync('pdftoppm', ['-q', '-f', page, '-l', page, '-singlefile', '-r', String(dpi), '-cropbox', '-png', ...crop, path, destination],
    { timeout: 8000, stdio: ['ignore', 'ignore', 'pipe'] });
}

function freeze(path, bytes) {
  try {
    writeFileSync(path, bytes, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(readFileSync(path, 'utf8'), bytes, 'frozen selection differs from recalculation');
  }
}

if (isEntry(import.meta.url)) {
  const [mode, ...extra] = process.argv.slice(2);
  assert(['freeze', 'render', 'recompute'].includes(mode) && !extra.length, 'usage: node dev30-sample.mjs freeze|render|recompute');
  const inputs = scope();
  const sample = selection(inputs);
  const sampleFile = join(out, 'sample.json');
  if (mode === 'freeze') {
    mkdirSync(out, { recursive: true });
    freeze(sampleFile, json(sample));
  } else {
    assert.equal(readFileSync(sampleFile, 'utf8'), json(sample), 'frozen selection differs from recalculation');
  }
  if (mode === 'render') {
    await checkPdfs(inputs.docs, true);
    const source = join(out, 'source');
    mkdirSync(source, { recursive: true });
    for (const p of sample.pages) pngRender(inputs.docs[p.paper].path, p.pageIndex, join(source, p.key));
  }
  console.log(json({ mode, frame: sample.framePages, excluded: sample.excludedPages, pages: sample.pages.length,
    sampleSha256: digest(json(sample)), keys: sample.pages.map(p => p.key) }));
}
