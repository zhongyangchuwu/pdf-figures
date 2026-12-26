import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { geometry, paint } from '../detection-audit/blind-evidence.mjs';
import { digest, isEntry, pin, pinnedJson, readJson, repo, treeHash, writeJson } from '../detection-v3/custody.mjs';
import { model } from '../detection-v4/dev-inputs.mjs';
import { audit, baseline } from './regression.mjs';

// The natural tables mostly carry units inside the header. Keep controls with
// a standalone scale *above* the rule separate from the licensed-paper score.
const dir = join(audit, 'controls');
const pdf = join(dir, 'boundaries.pdf');
const text = (x, y, value, size = 10) => `BT /F1 ${size} Tf ${x} ${y} Td (${value.replace(/[()]/gu, '\\$&')}) Tj ET\n`;
const line = (x, y, u, v) => `${x} ${y} m ${u} ${v} l S\n`;
function table(n, unit) {
  let stream = text(65, 686, `Table ${n}. Results by method and evaluation setting.`, 11) + text(474, 665, unit);
  for (const y of [660, 637, 480]) stream += line(64, y, 532, y);
  for (const [i, label] of ['Method', 'Small', 'Medium', 'Large', 'Average'].entries()) stream += text(76 + i * 98, 645, label);
  for (let i = 0; i < 8; i++) {
    stream += text(76, 620 - 19 * i, `Pipeline ${i + 1}`);
    for (let j = 1; j < 5; j++) stream += text(76 + j * 98, 620 - 19 * i, (17 + i * 1.65 + j * 5.31).toFixed(2));
  }
  return stream;
}
function chart() {
  let stream = text(68, 681, 'The resulting dependencies can be evaluated in either direction by applying the same procedure') +
    text(68, 668, 'under the same conditions.') + '0.4 w 0.2 0.4 0.55 RG 68 418 464 248 re S\n';
  for (let i = 0; i < 3; i++) {
    const x = i * 148 + 104;
    stream += `0.85 0.94 0.96 rg ${x} 511 96 62 re B 0 g\n` + text(x + 24, 539, ['Samples', 'Encoder', 'Results'][i], 12);
    if (i < 2) stream += line(x + 96, 542, x + 148, 542) + line(x + 139, 547, x + 148, 542) + line(x + 139, 537, x + 148, 542);
  }
  return stream + text(168, 398, 'Figure 1. Stages of the measurement procedure.', 11);
}
function documentBytes() {
  const streams = [table(1, 'Unit: ms'), table(2, '(% )'), chart()];
  const objects = ['<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Kids [${streams.map((_, i) => `${i * 2 + 4} 0 R`).join(' ')}] /Count ${streams.length} >>`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'];
  for (const stream of streams) objects.push(
    `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 3 0 R >> >> /Contents ${objects.length + 2} 0 R >>`,
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`);
  let data = '%PDF-1.4\n';
  const offsets = objects.map((object, i) => {
    const position = data.length;
    data += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(position).padStart(10, '0')} 00000 n \n`;
  });
  return `${data}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${data.length}\n%%EOF\n`;
}

const arms = { v41: baseline, v42: repo };
const expected = [
  { label: 'Table 1', probe: 'Unit: ms', rect: [64, 480, 532, 674] },
  { label: 'Table 2', probe: '(% )', rect: [64, 480, 532, 674] },
  { label: 'Figure 1', probe: '流程框与前文仅隔 2 pt', rect: [68, 418, 532, 666] },
];
function measure(render) {
  const receipt = readJson(join(dir, 'receipt.json'));
  const sha = digest(documentBytes());
  pin(pdf, sha);
  const rows = expected.map((t, i) => ({ ...t, page: i + 1 }));
  for (const [lane, base] of Object.entries(arms)) {
    const { index, dist } = receipt[lane];
    assert.equal(treeHash(join(base, 'dist')), dist);
    const result = pinnedJson(join(dir, `${lane}.json`), index);
    assert.deepEqual([result.docHash, result.pages.length, result.engineVersion], [sha, rows.length, lane === 'v41' ? '4.1.0' : '4.2.0']);
    for (const row of rows) {
      const item = result.items.find(r => r.page === row.page && r.label === row.label);
      if (!item) { row[lane] = { pass: false }; continue; }
      const [x, y, u, v] = item.subjectBox;
      const box = [x, 800 - v, u, 800 - y];
      const pass = box.every((n, i) => Math.abs(n - row.rect[i]) <= (i === 3 ? 1.8 : 5));
      const file = `p${row.page}-${lane}.png`;
      if (render) assert(paint(pdf, row.page - 1, join(dir, file), geometry(pdf, row.page - 1), box, 144));
      row[lane] = { pass, file, box, caption: item.captionText };
    }
  }
  return { sha, rows, receipt };
}
export const verifyEdges = () => measure(false);
if (isEntry(import.meta.url)) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(pdf, documentBytes(), { flag: 'wx' });
  const receipt = {};
  for (const [lane, base] of Object.entries(arms)) {
    const file = join(dir, `${lane}.json`);
    const { PDF_FIGURES_V4_EVIDENCE, ...environment } = process.env;
    const env = { ...environment, PDF_FIGURES_V4_INDEX: file };
    execFileSync(process.execPath, [join(base, 'dist/cli.js'), '--pipeline', 'v4', '--model', model, '--', pdf], { cwd: repo, env, timeout: 30000 });
    receipt[lane] = { index: digest(JSON.stringify(readJson(file))), dist: treeHash(join(base, 'dist')) };
  }
  writeJson(join(dir, 'receipt.json'), receipt);
  console.log(JSON.stringify(measure(true).rows));
}
