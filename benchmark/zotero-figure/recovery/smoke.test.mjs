import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { test } from 'node:test';
import { digest, repo } from '../score/freeze.mjs';
import { scorePaper } from '../score/score.mjs';
import { caseDeltas, comparePage, displayBox, paperView } from './compare.mjs';
import { geometryModule, root } from './evidence.mjs';
import { measure, runPaths } from './run.mjs';

const a = [50, 420, 400, 620], b = [50, 650, 280, 760];
const c1 = [50, 390, 170, 403], c2 = [50, 628, 170, 641];
const figure = (label, box, cap) => ({ kind: 'figure', pageIndex: 0, label,
  body: { rect: box, rects: [box], text: '' }, caption: { rect: cap, text: `Figure ${label}. <ink>` } });

test('independent endpoints can hit while the native links fail', async () => {
  const { liveRows, normalize } = await import(geometryModule());
  const doc = { sha256: 'smoke', id: 'smoke', page_count: 1, language: 'en', completePages: [0], checks: [
    { key: 'one', id: 'figure-1', pageIndex: 0, kind: 'figure', rect: a, captionRect: c1 },
    { key: 'two', id: 'figure-2', pageIndex: 0, kind: 'figure', rect: b, captionRect: c2 },
  ] };
  const before = [figure('1', b, c1), figure('2', a, c2)];
  const after = [figure('1', a, c1), figure('2', b, c2)];
  const geometry = rows => scorePaper(doc, normalize(doc, liveRows(rows), []));
  const alias = new Map([['one', { page: 'P99', target: 'F1' }], ['two', { page: 'P99', target: 'F2' }]]);
  const rows = caseDeltas([[geometry(before)], [geometry(after)], [geometry(after)]], alias);
  assert.equal(rows.length, 4);
  for (const row of rows) assert.deepEqual(row.transitions, { body: 'retained', caption: 'retained', pair: 'gained' });
  assert.equal(comparePage(before, after).captions.retained, 2);
  const clipped = [{ ...after[0], caption: { ...after[0].caption, rect: [50, 390, 160, 403] } }];
  assert.equal(comparePage(after, clipped).captions.modified.length, 1);
  assert.equal(comparePage(after, clipped).captions.missing.length, 1);
});

test('original page overlays respect offsets, rotation and caption boundaries', () => {
  const paperCrop = { crop: [50, 390, 600, 800], rotate: 90, points: [410, 550] };
  assert.deepEqual(displayBox(a, paperCrop), [30, 0, 200, 350]);
  const packet = { alias: 'P99', paperCrop, targets: [], paperImage: '/private/synthetic.png' };
  const html = paperView(packet, { rows: [figure('1', a, c1)], status: 'ok' }, { rows: [], status: 'empty' });
  assert.match(html, /viewBox="30 0 200 350"/u);
  assert.match(html, /&lt;ink&gt;/u);
  assert(!html.includes(packet.paperImage));
});

test('a newly released run cannot reuse the prior run directory or protocol', () => {
  const first = runPaths('candidate'), corrected = runPaths('candidate-v2');
  assert.notEqual(first.result, corrected.result);
  assert.notEqual(first.protocolPath, corrected.protocolPath);
  assert.throws(() => runPaths('candidate/../candidate'), /invalid run identity/u);
});

function syntheticPdf(title) {
  const stream = `0.25 g 50 420 350 200 re f\nBT /F1 12 Tf 50 391 Td (${title}) Tj ET\n`;
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>', '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>', `<< /Length ${stream.length} >>\nstream\n${stream}endstream`];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((o, i) => {
    const offset = pdf.length;
    pdf += `${i + 1} 0 obj\n${o}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return `${pdf}xref\n0 6\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

test('normal Node entry writes the full synthetic result in cold and resident warm modes', { timeout: 10000 }, async () => {
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const folder = mkdtempSync(join(root, 'smoke-'));
  const fixture = (id, caption) => {
    const path = join(folder, `${id}.pdf`);
    const pdf = syntheticPdf(caption);
    writeFileSync(path, pdf, { flag: 'wx', mode: 0o600 });
    return { path, id, sha256: digest(pdf), page_count: 1 };
  };
  const caption = 'Figure 1. Synthetic result.';
  const doc = fixture('synthetic', caption);
  const warmup = fixture('warmup', 'Warmup only.');
  const measured = await measure(join(folder, 'native'), [doc], warmup, new URL('dist/node.js', repo).href, geometryModule());
  for (const mode of ['cold', 'warm']) {
    const output = readFileSync(join(folder, 'native', mode, '00', 'figures.json'));
    assert.equal(measured[mode][0].status, 'ok');
    assert.equal(measured[mode][0].outputs['figures.json'], digest(output));
    const [result] = JSON.parse(output);
    assert.equal(result.caption.text, caption);
    const [l, b, r, t] = result.body.rect;
    assert(l <= a[0] && b <= a[1] && r >= a[2] && t >= a[3], 'body must contain the synthetic ink');
    assert(b > result.caption.rect[3], 'body must not include the caption');
  }
  assert.equal(measured.cold[0].outputs['figures.json'], measured.warm[0].outputs['figures.json']);
});
