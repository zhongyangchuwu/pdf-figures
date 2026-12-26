import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { scope, selection, json, pngRender } from '../detection-audit/dev30-sample.mjs';
import { checkPdfs, digest, isEntry, repo } from '../detection-v3/custody.mjs';
import { pages } from './mentions-spec.mjs';

export const out = join(repo, 'build/v4/mentions');
export const truthFile = join(out, 'truth.json');
export const pageKey = (paper, page) => `paper-${String(paper).padStart(2, '0')}-p${String(page).padStart(3, '0')}`;

function poppler(command, ...args) {
  return execFileSync(command, args, { encoding: 'utf8', timeout: 6000, env: { ...process.env, LC_ALL: 'C' } });
}

function xmlText(text) {
  const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'" };
  return text.replace(/&(#x[\da-f]+|#\d+|amp|lt|gt|quot|apos);/giu, (_all, name) => {
    if (name[0] !== '#') return entities[name];
    return String.fromCodePoint(name[1] === 'x' ? Number.parseInt(name.slice(2), 16) : Number(name.slice(1)));
  });
}

function boundingText(xml) {
  const matches = [...xml.matchAll(/<page width="([\d.]+)" height="([\d.]+)">([\s\S]*?)<\/page>/gu)];
  assert.equal(matches.length, 1, 'expected one Poppler CropBox page');
  const [, width, height, body] = matches[0];
  const blocks = [...body.matchAll(/<block[^>]*>([\s\S]*?)<\/block>/gu)].map(([, block]) =>
    [...block.matchAll(/<line[^>]*>([\s\S]*?)<\/line>/gu)].map(([, line]) =>
      [...line.matchAll(/<word xMin="([-\d.]+)" yMin="([-\d.]+)" xMax="([-\d.]+)" yMax="([-\d.]+)">([^<]*)<\/word>/gu)]
        .map(([, ...parts]) => ({ box: parts.slice(0, 4).map(Number), text: xmlText(parts[4]) }))));
  return { width: Number(width), height: Number(height), blocks };
}

function locate(blocks, { block, line, text, occurrence }, key) {
  const lines = blocks[block]?.slice(line);
  const at = `${key} block ${block}, line ${line}: ${text}`;
  assert(lines?.length, at);
  let source = '';
  const words = [];
  for (const [i, wordsOnLine] of lines.entries()) {
    for (const word of wordsOnLine) {
      if (source) source += ' ';
      words.push({ ...word, i, offset: source.length });
      source += word.text;
    }
  }
  let start = -1;
  for (let order = 0; order <= occurrence; order++) {
    start = source.indexOf(text, start + 1);
    assert(start !== -1, `${at}; has ${source}`);
  }
  const end = start + text.length;
  const boxes = [];
  const sourceLines = [];
  const selected = words.filter(word => word.offset < end && word.offset + word.text.length > start);
  assert.equal(selected[0]?.i, 0, at);
  for (const { box, text: word, i, offset } of selected) {
    const [x0, y0, x1, y1] = box;
    // Poppler emits whole words; estimate in-word edges only, retaining the original word box too.
    const left = x0 + (x1 - x0) * Math.max(0, start - offset) / word.length;
    const right = x0 + (x1 - x0) * Math.min(word.length, end - offset) / word.length;
    boxes.push({ word, box, spanBox: [left, y0, right, y1], line: line + i });
    sourceLines[i] ??= lines[i].map(w => w.text).join(' ');
  }
  return { boxes, sourceLines };
}

function freezeFile(path, bytes) {
  try {
    writeFileSync(path, bytes, { flag: 'wx' });
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    assert.equal(digest(readFileSync(path)), digest(bytes), `frozen evidence changed: ${path}`);
  }
}

export async function freezeMentions() {
  const publicScope = scope();
  const dev30 = selection(publicScope);
  const selected = [...new Set(pages.map(p => p.paper))].map(p => publicScope.docs[p]);
  await checkPdfs(selected);
  mkdirSync(join(out, 'source'), { recursive: true });
  const evidence = [];
  const seen = new Set();
  const rasterScratch = mkdtempSync(join(out, '.raster-'));
  try {
    for (const { paper, page, language, rows } of pages) {
      const doc = publicScope.docs[paper];
      const key = pageKey(paper, page);
      const dev47 = publicScope.excluded.some(p => p.sha256 === doc.sha256 && p.pageIndex === page - 1);
      const isDev30 = dev30.pages.some(p => p.paper === paper && p.pageIndex === page - 1);
      assert(dev47 || isDev30, `not an authorized Dev page: ${key}`);
      assert(!seen.has(key), `duplicate page: ${key}`);
      seen.add(key);
      const args = ['-f', String(page), '-l', String(page)];
      const info = poppler('pdfinfo', ...args, '-box', doc.path);
      assert.match(info, /^Page\s+\d+ rot:\s+0\s*$/mu, `source overlay requires unrotated page: ${key}`);
      const raw = poppler('pdftotext', ...args, '-bbox-layout', '-cropbox', doc.path, '-');
      const layout = poppler('pdftotext', ...args, '-layout', doc.path, '-');
      const { width, height, blocks } = boundingText(raw);
      assert(width > 0 && height > 0 && blocks.length > 0, `missing page geometry: ${key}`);
      const annotations = rows.map((row, i) => ({ id: `${key}-${String(i + 1).padStart(2, '0')}`, ...row, ...locate(blocks, row, key) }));
      const imageBase = join(out, 'source', key);
      freezeFile(`${imageBase}.xhtml`, raw);
      freezeFile(`${imageBase}.txt`, layout);
      const scratch = join(rasterScratch, key);
      pngRender(doc.path, page - 1, scratch);
      const image = readFileSync(`${scratch}.png`);
      freezeFile(`${imageBase}.png`, image);
      evidence.push({ key, paper, sourceId: doc.id, pdfSha256: doc.sha256, page, cohort: dev47 ? 'Dev47' : 'Dev30', language, width, height,
        sourceImageSha256: digest(image), sourceLayoutSha256: digest(layout), sourceBboxSha256: digest(raw),
        layout, annotations });
    }
  } finally {
    rmSync(rasterScratch, { recursive: true, force: true });
  }
  const truth = { schema: 1, subsetSha256: publicScope.subsetSha256, labelsSha256: publicScope.labelsSha256, dev30Seed: dev30.seed,
    method: 'Purposive source-only selection; complete physical pages, not full documents or a representative sample. Manual transcriptions and targets located by independent Poppler PDF word boxes; no detections used.',
    targetPolicy: 'One link per distinct object in a citation phrase, including implied numbered range members; panel suffixes identify panels of the same object. Extended Data and Supplementary targets keep distinct namespaces. Unnumbered mentions and all captions/notes (including a caption referring to its own panels or another object) are excluded from body truth. Unavailable target detections do not remove gold links.',
    contextPolicy: 'The selected page’s visible portion of the sentence or clause ending in a colon, with ellipses at page cuts. Transcribed spacing and superscripts may differ from PDF text extraction.',
    pages: evidence };
  const bytes = json(truth);
  freezeFile(truthFile, bytes);
  return { truthSha256: digest(bytes), pages: evidence.length,
    positiveLinks: evidence.flatMap(p => p.annotations).reduce((sum, a) => sum + a.targets.length, 0),
    negativeControls: evidence.flatMap(p => p.annotations).filter(a => !a.targets.length).length };
}

if (isEntry(import.meta.url)) console.log(json(await freezeMentions()));
