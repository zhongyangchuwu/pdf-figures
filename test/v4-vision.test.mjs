import assert from 'node:assert/strict';
import { test } from 'node:test';
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';
import { analyzeDocument } from '../dist/v4/index.js';
import { decodeOutput } from '../dist/v4/decode.js';
import { preprocessRgba } from '../dist/v4/preprocess.js';
import { renderInput } from '../dist/v4/raster.js';
import { bitmapPanels } from '../dist/v4/raster-panels.js';

const side = 640;
const pixels = side * side;
const anchors = 8400;

function testPdf(content, rotations) {
  const pageIds = rotations.map((_, i) => `${i + 4} 0 R`).join(' ');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    `<< /Type /Pages /Count ${rotations.length} /Kids [${pageIds}] /MediaBox [-20 -40 220 300] /CropBox [-30 40 250 320] >>`,
    `<< /Length ${content.length} >>\nstream\n${content}endstream`,
    ...rotations.map(rotation => `<< /Type /Page /Parent 2 0 R /UserUnit 2 /Rotate ${rotation} /Contents 3 0 R >>`),
  ];
  let pdf = '%PDF-1.6\n';
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return `${String(offset).padStart(10, '0')} 00000 n \n`;
  });
  return new TextEncoder().encode(`${pdf}xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.join('')}trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${pdf.length}\n%%EOF\n`);
}

function box(data, index, [x0, y0, x1, y1], scores) {
  for (const [row, value] of [(x0 + x1) / 2, (y0 + y1) / 2, x1 - x0, y1 - y0].entries()) {
    data[row * anchors + index] = value;
  }
  for (const [kind, score] of scores) data[(4 + kind) * anchors + index] = score;
}

function assertRectNear(actual, expected, tolerance) {
  assert.equal(actual.length, expected.length);
  for (const [i, value] of actual.entries()) {
    assert(Math.abs(value - expected[i]) <= tolerance, `${actual} differs from ${expected} at ${i}`);
  }
}

test('canvas renders the visible CropBox and restores absolute coordinates at every rotation', async () => {
  const rotations = [0, 90, 180, 270];
  const task = getDocument({ data: testPdf('1 0 0 rg 47 87 50 64 re f\n0 0 1 rg 0 -10 200 49 re f\n', rotations) });
  try {
    const pdf = await task.promise;
    const data = new Float32Array(3 * pixels);
    const pageBounds = [
      [179, 367, 312, 524], [116, 179, 273, 312], [328, 116, 461, 273], [367, 328, 524, 461],
    ];
    for (const [i, expectedPixels] of pageBounds.entries()) {
      const page = await pdf.getPage(i + 1);
      data.fill(NaN);
      await renderInput(page, pdf.canvasFactory, data);
      let left = side, top = side, right = 0, bottom = 0;
      for (let p = 0; p < pixels; p++) {
        const r = data[p], g = data[pixels + p], b = data[2 * pixels + p];
        assert(r >= 0 && r <= 1 && g >= 0 && g <= 1 && b >= 0 && b <= 1);
        assert(r >= b, 'blue artwork below the visible CropBox is excluded');
        if (r < 0.9 || g > 0.4 || b > 0.4) continue;
        const x = p % side, y = Math.floor(p / side);
        left = Math.min(left, x); top = Math.min(top, y);
        right = Math.max(right, x + 1); bottom = Math.max(bottom, y + 1);
      }
      const observedPixels = [left, top, right, bottom];
      assertRectNear(observedPixels, expectedPixels, 2);
      const detection = new Float32Array(14 * anchors);
      box(detection, 0, observedPixels, [[3, 0.9]]);
      assertRectNear(decodeOutput(detection, page)[0].rect, [47, 87, 97, 151], 0.8);
    }
  } finally {
    await task.destroy();
  }
});

test('packed bitmap panels need ink on both sides of real gutters, including rotated CropBoxes', async () => {
  const tiles = [0, 1, 2].flatMap(x => [0, 1].map(y => [x * 60 + 10, y * 80 + 80, 50, 70]));
  const task = getDocument({ data: testPdf(tiles.map(t => `${t.join(' ')} re f\n`).join(''), [0, 90, 180, 270]) });
  try {
    const pdf = await task.promise;
    const rgb = new Float32Array(3 * pixels);
    const record = { kind: 'figure', caption: { text: 'Figure 1. Trials (a–c) and (d–f).' },
      body: { rect: [10, 80, 180, 230] }, subpanels: [] };
    for (let i = 1; i <= 4; i++) {
      const page = await pdf.getPage(i);
      await renderInput(page, pdf.canvasFactory, rgb);
      const parts = bitmapPanels(page, rgb, record);
      assert.equal(parts.length, 6);
      for (const [x, y, w, h] of tiles) {
        assert.equal(parts.filter(({ rect: [l, b, r, t] }) =>
          x >= l - 1 && y >= b - 1 && x + w <= r + 1 && y + h <= t + 1).length, 1);
      }
      assert.ok(parts.every(p => !p.label), 'no invented reading order for raster keys');
      assert.equal(bitmapPanels(page, rgb, { ...record, caption: { text: 'Figure 1. A single composite.' } }), undefined);
      rgb.fill(0);
      assert.equal(bitmapPanels(page, rgb, record), undefined, 'caption alone cannot divide a continuous photo');
    }
  } finally { await task.destroy(); }
});

test('decoder clips to the view, applies ten-class argmax and stable per-kind NMS before clipping', async () => {
  const task = getDocument({ data: testPdf('', [0]) });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const data = new Float32Array(14 * anchors);
    box(data, 0, [-400, 0, 160, 160], [[3, 0.9]]);
    box(data, 1, [0, 0, 160, 160], [[3, 0.8]]);
    box(data, 2, [0, 2, 160, 162], [[3, 0.8]]); // same confidence, later duplicate
    box(data, 3, [0, 0, 160, 160], [[4, 0.7]]); // other kind survives
    box(data, 4, [200, 200, 300, 300], [[3, 0.85], [9, 0.95]]);
    box(data, 5, [200, 200, 300, 300], [[0, 0.85], [3, 0.85]]);
    box(data, 6, [200, 200, 300, 300], [[3, 0.10]]);
    box(data, 7, [200, 200, 300, 300], [[5, 0.25]]);
    box(data, 8, [400, 400, 399, 500], [[5, 0.9]]);
    box(data, 9, [641, 641, 700, 700], [[7, 0.9]]);
    box(data, 10, [400, 400, 500, 500], [[3, 0.95], [9, NaN]]);
    box(data, 11, [400, 400, 500, 500], [[6, 1.1]]);
    box(data, 12, [200, 200, 300, 300], [[3, 0.101], [4, 0.101]]);
    box(data, 13, [80, 200, 300, 300], [[8, 0.88]]);
    box(data, 14, [81, 200, 300, 300], [[8, 0.82]]);
    const detections = decodeOutput(data, page);
    assert.deepEqual(detections.map(d => [d.kind, d.score]), [
      ['formula_caption', Math.fround(0.95)], ['figure', Math.fround(0.9)], ['isolate_formula', Math.fround(0.88)],
      ['figure', Math.fround(0.8)], ['figure-caption', Math.fround(0.7)],
      ['figure', Math.fround(0.101)],
    ]);
    for (const detection of [detections[1], detections[3], detections[4]]) {
      assertRectNear(detection.rect, [-20, 235, 40, 300], 1e-8);
    }
    for (const detection of [detections[0], detections[5]]) {
      assertRectNear(detection.rect, [55, 178.125, 92.5, 218.75], 1e-8);
    }
    assert.throws(() => decodeOutput(data.subarray(1), page), RangeError);
  } finally {
    await task.destroy();
  }
});

test('Pillow-equivalent bicubic byte rounding precedes planar float32 normalization', () => {
  const rgba = Uint8ClampedArray.of(0, 93, 128, 255, 255, 128, 0, 255, 255, 0, 93, 255, 128, 255, 255, 255);
  const input = new Float32Array(3 * pixels);
  preprocessRgba(rgba, 2, 2, input);
  const samples = [
    [0, 0, [0, 100, 153]], [320, 320, [160, 120, 119]], [639, 0, [255, 117, 0]],
    [0, 639, [255, 0, 64]], [639, 639, [94, 255, 255]], [161, 403, [205, 19, 100]],
  ];
  for (const [x, y, expected] of samples) {
    const i = y * side + x;
    assert.deepEqual([input[i], input[pixels + i], input[2 * pixels + i]],
      expected.map(value => Math.fround(value * Math.fround(1 / 255))));
  }
  assert.throws(() => preprocessRgba(rgba, 2, 2, input.subarray(1)), RangeError);
});

test('page progress includes empty pages, is isolated from the final index and can cancel at EOF', async () => {
  const task = getDocument({ data: testPdf('', [0, 90, 180]) });
  try {
    const pdf = await task.promise;
    const detector = {
      async detect(page) {
        return page.pageNumber === 2 ? [{ kind: 'figure', rect: [10, 60, 180, 250], score: 0.95 }] : [];
      },
    };
    const seen = [];
    const { index } = await analyzeDocument(pdf, {}, detector, 'a'.repeat(64), {
      onProgress: ({ page, totalPages, partialItems }) => {
        seen.push([page, totalPages, partialItems.map(item => item.id)]);
        for (const item of partialItems) item.subjectBox[0] = -100;
      },
    });
    assert.deepEqual(seen, [[1, 3, []], [2, 3, ['unpaired-p2-1']], [3, 3, []]]);
    assert.deepEqual(index.items[0].subjectBox, [60, 100, 400, 480]);
    for (const stop of [1, 3]) {
      const controller = new AbortController();
      const calls = [];
      await assert.rejects(analyzeDocument(pdf, {}, detector, 'a'.repeat(64), {
        signal: controller.signal,
        onProgress: ({ page }) => {
          calls.push(page);
          if (page === stop) controller.abort();
        },
      }), { name: 'AbortError' });
      assert.deepEqual(calls, [1, 2, 3].slice(0, stop));
    }
  } finally {
    await task.destroy();
  }
});
