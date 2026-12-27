import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { DocumentRect } from '../contracts.js';
import type { VisualDetection } from '../v3/types.js';
import { INPUT_SIZE } from './preprocess.js';

const rows = 14;
const anchors = 8400;
const confidenceFloor = Math.fround(0.10);
const classes = new Map<number, { kind: VisualDetection['kind']; threshold: number }>([
  [7, { kind: 'figure', threshold: 0.10 }],
  [8, { kind: 'figure-caption', threshold: 0.10 }],
  [9, { kind: 'table', threshold: 0.25 }],
  [10, { kind: 'table-caption', threshold: 0.10 }],
  [11, { kind: 'table-footnote', threshold: 0.10 }],
  [12, { kind: 'isolate_formula', threshold: 0.10 }],
  [13, { kind: 'formula_caption', threshold: 0.10 }],
]);

function clip(value: number): number {
  return Math.max(0, Math.min(1, value / INPUT_SIZE));
}

function overlap(a: DocumentRect, b: DocumentRect): number {
  const intersection = Math.max(0, Math.min(a[2], b[2]) - Math.max(a[0], b[0])) *
    Math.max(0, Math.min(a[3], b[3]) - Math.max(a[1], b[1]));
  return intersection /
    ((a[2] - a[0]) * (a[3] - a[1]) + (b[2] - b[0]) * (b[3] - b[1]) - intersection);
}

export function decodeOutput(data: Float32Array, page: PDFPageProxy): VisualDetection[] {
  if (data.length !== rows * anchors) throw new RangeError('Incorrect vision output buffer size');
  const candidates: { index: number; kind: VisualDetection['kind']; score: number }[] = [];
  for (let index = 0; index < anchors; index++) {
    let row = 4;
    let score = data[row * anchors + index];
    for (let j = 5; j < rows; j++) {
      const next = data[j * anchors + index];
      if (Number.isNaN(next)) {
        score = next;
        break;
      }
      if (next > score) {
        score = next;
        row = j;
      }
    }
    if (!(confidenceFloor < score && score <= 1)) continue;
    const entry = classes.get(row);
    if (entry && score > entry.threshold) candidates.push({ index, kind: entry.kind, score });
  }
  candidates.sort((a, b) => b.score - a.score);
  const viewport = page.getViewport({ scale: 1 });
  const seen = new Map<VisualDetection['kind'], DocumentRect[]>();
  const result: VisualDetection[] = [];
  for (const { index, kind, score } of candidates) {
    const x = data[index], y = data[anchors + index];
    const w = data[2 * anchors + index], h = data[3 * anchors + index];
    if (w <= 0 || h <= 0 || !Number.isFinite(x) || !Number.isFinite(y) ||
      !Number.isFinite(w) || !Number.isFinite(h)) continue;
    const box: DocumentRect = [x - w / 2, y - h / 2, x + w / 2, y + h / 2];
    const [x0, y0] = viewport.convertToPdfPoint(clip(box[0]) * viewport.width, clip(box[1]) * viewport.height);
    const [x1, y1] = viewport.convertToPdfPoint(clip(box[2]) * viewport.width, clip(box[3]) * viewport.height);
    if (x0 === x1 || y0 === y1) continue;
    const previous = seen.get(kind);
    // Reference NMS uses the unclipped box in model pixels, separately for each kind.
    if (previous?.some(other => overlap(box, other) > 0.45)) continue;
    if (previous) previous.push(box);
    else seen.set(kind, [box]);
    result.push({ kind, rect: [Math.min(x0, x1), Math.min(y0, y1), Math.max(x0, x1), Math.max(y0, y1)], score });
  }
  return result;
}
