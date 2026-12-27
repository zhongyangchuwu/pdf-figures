import type { PDFPageProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { DocumentRect } from '../contracts.js';
import { captionSequence } from '../v3/body-panels.js';
import type { Subpanel, V3Figure } from '../v3/types.js';
import { INPUT_SIZE as side } from './preprocess.js';

interface Partition { readonly edges: number[]; readonly score: number }

/** Find a real ink valley near each repeat of the pitch. Do not infer a cut
 * from caption cardinality alone: an axis or photo can cross the entire grid. */
function partition(profile: Uint16Array, cross: number, count: number): Partition | undefined {
  const size = profile.length;
  if (count === 1) return { edges: [0, size], score: 0 };
  const pitch = size / count;
  if (pitch < 21) return;
  const edges = [0];
  const threshold = Math.max(1, cross * 0.014);
  let score = 0;
  for (let i = 1; i < count; i++) {
    const center = pitch * i;
    const end = Math.floor(center + pitch * 0.27);
    let best = 0, cut = 0;
    for (let j = Math.ceil(center - pitch * 0.27); j < end;) {
      if (profile[j] > threshold) { j++; continue; }
      const start = j;
      let ink = 0;
      while (j < end && profile[j] <= threshold) ink += profile[j++];
      const gap = j - start;
      if (gap < 2) continue;
      const mid = (start + j) / 2;
      const weight = 1 + Math.min(gap / 6, 1) - 3 * Math.abs(mid - center) / pitch - ink / (gap * cross * 0.04);
      if (weight > best) {
        best = weight;
        cut = center >= start && center <= j ? center : mid;
      }
    }
    if (!cut) return;
    score += best;
    edges.push(cut);
  }
  edges.push(size);
  return { edges, score };
}

function printedLayout(caption: string): [number, number] {
  if (/\(left\)/iu.test(caption) && /\(right\)/iu.test(caption)) return [2, 2];
  if (/\(top\)/iu.test(caption) && /\(bottom\)/iu.test(caption)) return [2, 1];
  return [captionSequence(caption), 0];
}

/** Some PDFs ship a single flattened bitmap, with neither vector frames nor
 * searchable keys. Use the already-rendered detector input, after ownership
 * is final. This pass cannot enlarge the parent or change its assignment. */
export function bitmapPanels(page: PDFPageProxy, rgb: Float32Array, record: V3Figure): Subpanel[] | undefined {
  if (record.kind !== 'figure' || !record.body || record.subpanels.length) return;
  const [count, columns] = printedLayout(record.caption.text);
  if (count < 2 || count > 16) return;
  const view = page.getViewport({ scale: 1 });
  const [l, b, r, t] = record.body.rect;
  const [x0, y0] = view.convertToViewportPoint(l, b);
  const [x1, y1] = view.convertToViewportPoint(r, t);
  const left = Math.min(x0, x1), top = Math.min(y0, y1);
  const w = Math.abs(x0 - x1), h = Math.abs(y0 - y1);
  const x = Math.max(0, Math.ceil(left * side / view.width)), y = Math.max(0, Math.ceil(top * side / view.height));
  const width = Math.min(side, Math.floor((left + w) * side / view.width)) - x;
  const height = Math.min(side, Math.floor((top + h) * side / view.height)) - y;
  if (width < 24 || height < 21 || width * height < count * 950) return;
  const xs = new Uint16Array(width), ys = new Uint16Array(height);
  const plane = side * side;
  const dark = (i: number) => rgb[i] < 0.88 || rgb[plane + i] < 0.88 || rgb[2 * plane + i] < 0.88;
  for (let j = 0; j < height; j++) {
    for (let k = 0, i = (y + j) * side + x; k < width; k++, i++) {
      if (dark(i)) { xs[k]++; ys[j]++; }
    }
  }
  let best = -Infinity;
  let grid: [number[], number[]] | undefined;
  for (let n = 1; n <= count; n++) {
    if (count % n || columns && columns !== n) continue;
    const m = count / n;
    const aspect = (w / n) / (h / m);
    if (aspect < 0.27 || aspect > 7) continue;
    const horizontal = partition(xs, height, n);
    if (!horizontal) continue;
    const vertical = partition(ys, width, m);
    if (!vertical) continue;
    const score = (horizontal.score + vertical.score) / (n + m - 2) - Math.abs(Math.log(aspect / 1.3)) * 0.3;
    if (score > best) {
      best = score;
      grid = [horizontal.edges, vertical.edges];
    }
  }
  if (!grid) return;
  const [u, v] = grid;
  const panels: Subpanel[] = [];
  for (let row = 1; row < v.length; row++) {
    for (let column = 1; column < u.length; column++) {
      const xL = u[column - 1], xR = u[column], yT = v[row - 1], yB = v[row];
      // A blank slot, a caption-only strip or a lone grid line is not a panel.
      let activeRows = 0, ink = 0;
      for (let j = Math.ceil(yT); j < yB; j++) {
        let marks = 0;
        for (let k = Math.ceil(xL); k < xR; k++) if (dark((y + j) * side + x + k)) marks++;
        ink += marks;
        if (marks >= 2) activeRows++;
      }
      if (activeRows < (yB - yT) * 0.32 || ink < (xR - xL) * (yB - yT) * 0.023) return;
      const [a, c] = view.convertToPdfPoint(left + w * xL / width, top + h * yT / height);
      const [d, e] = view.convertToPdfPoint(left + w * xR / width, top + h * yB / height);
      const rect: DocumentRect = [Math.max(l, Math.min(a, d)), Math.max(b, Math.min(c, e)),
        Math.min(r, Math.max(a, d)), Math.min(t, Math.max(c, e))];
      // Never guess whether rasterized keys are column-major or row-major.
      panels.push({ rect });
    }
  }
  return panels;
}
