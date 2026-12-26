import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

function samplePdf() {
  const stream = '0.25 g 50 420 350 200 re f\nBT /F1 12 Tf 50 391 Td (Figure 1. Example result.) Tj ET\n';
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}endstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return `${pdf}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`;
}

const cli = fileURLToPath(new URL('../dist/cli.js', import.meta.url));

test('reads a local PDF and returns separate figure and caption bounds', (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'pdf-figures-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'example.pdf');
  writeFileSync(path, samplePdf());
  const run = spawnSync(process.execPath, [cli, path], { encoding: 'utf8', timeout: 10_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 0, run.stderr);
  const [figure, ...remaining] = JSON.parse(run.stdout);
  assert.deepEqual(remaining, []);
  assert.equal(figure.kind, 'figure');
  assert.equal(figure.label, '1');
  assert.equal(figure.pageIndex, 0);
  assert.equal(figure.caption.text, 'Figure 1. Example result.');
  assert.ok(figure.body.rect[1] > figure.caption.rect[3]);
  assert.ok(figure.body.rect[2] - figure.body.rect[0] >= 350);
});

test('keeps legacy end-of-options paths and does not fall back on unknown pipelines', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pdf-figures-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, '--example.pdf'), samplePdf());
  const options = { cwd, encoding: 'utf8', timeout: 10_000 };
  const native = spawnSync(process.execPath, [cli, '--', '--example.pdf'], options);
  assert.ifError(native.error);
  assert.equal(native.status, 0, native.stderr);
  assert.equal(JSON.parse(native.stdout)[0].caption.text, 'Figure 1. Example result.');
  const invalid = spawnSync(process.execPath, [cli, '--pipeline', 'unknown', '--', '--example.pdf'], options);
  assert.ifError(invalid.error);
  assert.equal(invalid.status, 1);
  assert.equal(invalid.stdout, '');
  assert.match(invalid.stderr, /^Usage:/u);
});

test('v4 fails explicitly when the requested visual model is missing', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'pdf-figures-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  writeFileSync(join(cwd, 'example.pdf'), samplePdf());
  const run = spawnSync(process.execPath, [
    cli, '--pipeline', 'v4', '--model', 'missing.onnx', '--', 'example.pdf',
  ], { cwd, encoding: 'utf8', timeout: 10_000 });
  assert.ifError(run.error);
  assert.equal(run.status, 1);
  assert.equal(run.stdout, '');
  assert.match(run.stderr, /pdf-figures:.*missing\.onnx/iu);
});
