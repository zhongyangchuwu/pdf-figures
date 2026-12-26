import assert from 'node:assert/strict';
import { test } from 'node:test';
import { deflateSync } from 'node:zlib';
import { encodeJpegRgba } from 'jpeg-skryba';
import { PDFDocument, PDFName, PDFRawStream, concatTransformationMatrix, drawObject } from 'pdf-lib';
import { prepareRasterPdf } from '../dist/v4/raster-budget.js';

// These fixtures have no fonts; avoid eagerly loading the host's system font catalog.
process.env.DISABLE_SYSTEM_FONTS_LOAD = '1';
const { getDocument, OPS, VerbosityLevel } = await import('pdfjs-dist/legacy/build/pdf.mjs');

const imageWidth = 3200, imageHeight = 2300;

function fixtureImage(doc, bytes, options) {
  const dict = doc.context.obj({ Type: 'XObject', Subtype: 'Image', Width: imageWidth, Height: imageHeight,
    BitsPerComponent: 8, ...options });
  return doc.context.register(PDFRawStream.of(dict, bytes));
}

function paint(doc, image) {
  const page = doc.addPage([120, 100]);
  const name = PDFName.of('Figure');
  page.node.setXObject(name, image);
  page.pushOperators(concatTransformationMatrix(80, 0, 0, 60, 20, 20), drawObject(name));
}

async function render(source, imageCheck) {
  const task = getDocument({ data: source, useSystemFonts: false, verbosity: VerbosityLevel.ERRORS });
  try {
    const pdf = await task.promise;
    const page = await pdf.getPage(1);
    const viewport = page.getViewport({ scale: 1 });
    const surface = pdf.canvasFactory.create(viewport.width, viewport.height);
    try {
      await page.render({ canvas: surface.canvas, canvasContext: surface.context, viewport }).promise;
      const ops = await page.getOperatorList();
      const images = ops.fnArray.flatMap((op, i) => op === OPS.paintImageXObject ? [ops.argsArray[i].slice(1)] : []);
      const pixel = (x, y) => [...surface.context.getImageData(x, y, 1, 1).data].slice(0, 3);
      imageCheck(images, pixel);
    } finally { pdf.canvasFactory.destroy(surface); }
  } finally { await task.destroy(); }
}

test('oversized JPEG retains color and placement with cross-reference streams', async () => {
  const doc = await PDFDocument.create();
  const rgba = new Uint8Array(imageWidth * imageHeight * 4);
  for (let y = 0; y < imageHeight; y++) {
    for (let x = 0; x < imageWidth; x++) {
      const i = (y * imageWidth + x) * 4;
      rgba[i + (x < imageWidth / 2 ? 0 : 2)] = 255;
      rgba[i + 3] = 255;
    }
  }
  const jpg = encodeJpegRgba({ data: rgba, width: imageWidth, height: imageHeight }, 80);
  paint(doc, fixtureImage(doc, jpg, { Filter: 'DCTDecode', ColorSpace: 'DeviceRGB' }));
  const original = await doc.save();
  const prepared = await prepareRasterPdf(original);
  assert.deepEqual(prepared.subarray(0, original.length), original);
  assert.equal(await prepareRasterPdf(prepared), prepared);
  await render(prepared, (dims, pixel) => {
    assert.equal(dims.length, 1);
    assert.ok(dims[0][0] < imageWidth && dims[0][1] < imageHeight);
    const left = pixel(35, 45), right = pixel(85, 45);
    assert.ok(left[0] > 235 && left[1] < 20 && left[2] < 20);
    assert.ok(right[2] > 235 && right[0] < 20 && right[1] < 20);
    assert.deepEqual(pixel(10, 45), [255, 255, 255]);
  });
});

test('predicted Flate image and inverted soft mask retain ink without a transparent-color halo', async () => {
  const doc = await PDFDocument.create();
  const stride = imageWidth * 3 + 1;
  const rgb = new Uint8Array(stride * imageHeight);
  const alpha = new Uint8Array(imageWidth * imageHeight);
  for (let x = 0; x < imageWidth; x++) {
    // Preserve black, half-coverage strokes in the left half. Fully transparent samples are red.
    const transparent = x >= imageWidth / 2 || x % 2 !== 0;
    rgb[x * 3 + 1] = transparent ? 255 : 0;
    alpha[x] = transparent ? 255 : 0;
  }
  for (let y = 1; y < imageHeight; y++) {
    rgb[y * stride] = 2;  // PNG Up: subsequent RGB rows are identical.
    alpha.copyWithin(y * imageWidth, 0, imageWidth);
  }
  const mask = fixtureImage(doc, deflateSync(alpha), { Filter: 'FlateDecode', ColorSpace: 'DeviceGray', Decode: [1, 0] });
  paint(doc, fixtureImage(doc, deflateSync(rgb), {
    ColorSpace: 'DeviceRGB', Filter: 'FlateDecode', SMask: mask,
    DecodeParms: { Predictor: 15, Columns: imageWidth, Colors: 3, BitsPerComponent: 8 },
  }));
  const original = await doc.save({ useObjectStreams: false });
  const prepared = await prepareRasterPdf(original);
  assert.deepEqual(prepared.subarray(0, original.length), original);
  await render(prepared, (dims, pixel) => {
    assert.equal(dims.length, 1);
    assert.ok(dims[0][0] < imageWidth && dims[0][1] < imageHeight);
    assert.ok(pixel(35, 45).every(v => v >= 122 && v <= 133));
    assert.deepEqual(pixel(85, 45), [255, 255, 255]);
    assert.deepEqual(pixel(10, 45), [255, 255, 255]);
  });
});

test('a moderate image with its own opacity plane stays visible under the composite budget', async () => {
  const doc = await PDFDocument.create();
  const shape = { Width: 2048, Height: 1024, Filter: 'FlateDecode', ColorSpace: 'DeviceGray' };
  const samples = new Uint8Array(shape.Width * shape.Height);
  const mask = fixtureImage(doc, deflateSync(samples.fill(128)), shape);
  paint(doc, fixtureImage(doc, deflateSync(samples.fill(0)), { ...shape, SMask: mask }));
  const prepared = await prepareRasterPdf(await doc.save());
  await render(prepared, (dims, pixel) => {
    assert.equal(dims.length, 1);
    assert.ok(dims[0][0] < shape.Width && dims[0][1] < shape.Height);
    assert.ok(pixel(60, 50).every(v => v >= 123 && v <= 131));
    assert.deepEqual(pixel(12, 12), [255, 255, 255]);
  });
});

test('ordinary bytes are returned untouched and preparation honors cancellation', async () => {
  const doc = await PDFDocument.create();
  doc.addPage();
  const original = await doc.save();
  assert.equal(await prepareRasterPdf(original), original);
  const reason = new Error('canceled');
  await assert.rejects(prepareRasterPdf(original, AbortSignal.abort(reason)), error => error === reason);
});

test('a malformed image stream leaves the original PDF for PDF.js recovery', async () => {
  const doc = await PDFDocument.create();
  paint(doc, fixtureImage(doc, Uint8Array.of(0, 1, 2, 3), { Filter: 'FlateDecode', ColorSpace: 'DeviceRGB' }));
  const original = await doc.save({ useObjectStreams: false });
  assert.equal(await prepareRasterPdf(original), original);
});
