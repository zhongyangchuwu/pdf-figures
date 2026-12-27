import type { DocumentRect } from '../contracts.js';
import type { LocalFigurePage, LocalFigureText } from '../index.js';
import {
  boundsOf, centerX, centerY, gapX, height, median, overlapX, overlapY, valid, width,
} from '../local-rules/geometry.js';
import type { CaptionCandidate, CaptionPart } from './types.js';

type Rect = DocumentRect;
export const area = (rect: Rect): number => width(rect) * height(rect);
export const intersection = (a: Rect, b: Rect): Rect => [
  Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3]),
];
export const covered = (r: Rect, by: Rect): number =>
  (Math.max(0, overlapX(r, by)) * Math.max(0, overlapY(r, by))) / area(r);
export const iou = (a: Rect, b: Rect): number => {
  const shared = Math.max(0, overlapX(a, b)) * Math.max(0, overlapY(a, b));
  return shared / (area(a) + area(b) - shared);
};
export const nearDuplicate = (a: Rect, b: Rect, unit: number): boolean =>
  iou(a, b) >= 0.97 || a.every((value, edge) => Math.abs(value - b[edge]!) <= unit * 0.22);
export const inflate = (r: Rect, x: number, y = x): Rect =>
  [r[0] - x, r[1] - y, r[2] + x, r[3] + y];

export function clipped(rect: Rect, view: Rect): Rect | undefined {
  if (!valid(rect)) return;
  const clip = intersection(rect, view);
  return valid(clip) ? clip : undefined;
}

export function captionParts(caption: CaptionCandidate): readonly CaptionPart[] {
  return caption.parts.length ? caption.parts : [caption];
}

export function sameCaption(a: CaptionCandidate, b: CaptionCandidate): boolean {
  return a === b || (a.kind === b.kind && a.label === b.label && captionParts(a).some(
    (p) => captionParts(b).some((q) => covered(p.rect, q.rect) >= 0.5 || covered(q.rect, p.rect) >= 0.5),
  ));
}

export interface BodyLayout {
  readonly view: Rect;
  readonly unit: number;
  readonly text: readonly LocalFigureText[];
  readonly graphics: readonly Rect[];
  readonly rotated: boolean;
  readonly into: (rect: Rect) => Rect;
  readonly out: (rect: Rect) => Rect;
}

// Rotate the working axes only. Every public candidate remains in PDF user space.
const sideways = ([x0, y0, x1, y1]: Rect): Rect => [y0, -x1, y1, -x0];
const upright = ([x0, y0, x1, y1]: Rect): Rect => [-y1, x0, -y0, x1];
const unchanged = (rect: Rect): Rect => rect;
const layouts = new WeakMap<LocalFigurePage, { flat?: BodyLayout; side?: BodyLayout }>();

export function bodyLayout(page: LocalFigurePage, caption: CaptionCandidate): BodyLayout {
  const parts = captionParts(caption);
  const rotated = parts.every(({ rect }) => height(rect) > width(rect) * 2.3);
  let cache = layouts.get(page);
  if (!cache) layouts.set(page, cache = {});
  const key = rotated ? 'side' : 'flat';
  if (cache[key]) return cache[key];

  const into = rotated ? sideways : unchanged;
  const view = into(page.viewBox);
  const text = page.text
    .filter((item) => valid(item.rect) && item.text.trim() && item.fontSize > 0)
    .map((item) => rotated ? { ...item, rect: into(item.rect) } : item);
  const unit = Math.max(4, Math.min(20, median(text.map((item) => item.fontSize), 9)));
  const graphics = page.graphics.flatMap((rect) => {
    const item = clipped(into(rect), view);
    return item && !(width(item) >= width(view) * 0.97 && height(item) >= height(view) * 0.97)
      ? [item] : [];
  });
  return cache[key] = { view, unit, text, graphics, rotated, into, out: rotated ? upright : unchanged };
}

export interface TextBand {
  readonly rect: Rect;
  readonly chunks: readonly LocalFigureText[];
}

/** Baseline first, then inline runs. Overlapping inline runs do not imply separate cells. */
export function textBands(text: readonly LocalFigureText[], unit: number): TextBand[] {
  const sorted = text.filter(({ rect }) => height(rect) <= unit * 2.2)
    .sort((a, b) => centerY(b.rect) - centerY(a.rect) || a.rect[0] - b.rect[0]);
  const bands: TextBand[] = [];
  for (let i = 0; i < sorted.length;) {
    const first = sorted[i++]!;
    const chunks = [first];
    while (i < sorted.length && centerY(first.rect) - centerY(sorted[i]!.rect) <= unit * 0.42)
      chunks.push(sorted[i++]!);
    chunks.sort((a, b) => a.rect[0] - b.rect[0]);
    bands.push({ rect: boundsOf(chunks, (item) => item.rect), chunks });
  }
  return bands;
}

export function inlineRuns(band: TextBand, space: number): TextBand[] {
  const runs: TextBand[] = [];
  const chunks = band.chunks;
  for (let i = 0; i < chunks.length;) {
    const run = [chunks[i++]!];
    let farthest = run[0]!.rect[2];
    while (i < chunks.length && chunks[i]!.rect[0] - farthest <= space) {
      const next = chunks[i++]!;
      run.push(next);
      farthest = Math.max(farthest, next.rect[2]);
    }
    runs.push({ rect: boundsOf(run, (item) => item.rect), chunks: run });
  }
  return runs;
}

/** Trace short paragraph tails from a normal preceding line in the same
 * lane. In isolation they can look like a diagram title or chart key. */
export function proseRuns(text: readonly LocalFigureText[], unit: number, trackTails: boolean) {
  const prose: Rect[] = [], tails: Rect[] = [];
  for (const band of textBands(text, unit)) {
    for (const run of inlineRuns(band, unit * 0.8)) {
      const { rect } = run;
      if (trackTails && run.chunks.some(c => /\p{L}/u.test(c.text))) {
        for (let i = prose.length - 1; i >= 0; i--) {
          const line = prose[i]!;
          const leading = centerY(line) - centerY(rect);
          if (leading > unit * 4) break;
          if (leading >= height(line) * 0.85 && leading <= height(line) * 1.65 &&
              Math.abs(line[0] - rect[0]) < unit * 0.85 && rect[2] <= line[2] + unit &&
              Math.abs(height(line) - height(rect)) <= height(line) * 0.22) {
            tails.push(rect);
            break;
          }
        }
      }
      if (width(run.rect) < unit * 11) continue;
      const line = run.chunks.map((item) => item.text).join(' ').trim();
      if (line.split(/\s+/u).length >= 6 || (line.match(/\p{Script=Han}/gu)?.length ?? 0) >= 13)
        prose.push(rect);
    }
  }
  return { prose, tails };
}

/** Positive gap region between facing edges; diagonally unrelated boxes have no corridor. */
export function between(a: Rect, b: Rect): Rect | undefined {
  const y = overlapY(a, b);
  const x = overlapX(a, b);
  if (y <= 0 && x > 0) return [
    Math.max(a[0], b[0]), Math.min(a[3], b[3]), Math.min(a[2], b[2]), Math.max(a[1], b[1]),
  ];
  if (x <= 0 && y > 0) return [
    Math.min(a[2], b[2]), Math.max(a[1], b[1]), Math.max(a[0], b[0]), Math.min(a[3], b[3]),
  ];
}

export function separates(a: Rect, b: Rect, barriers: readonly Rect[], unit: number): boolean {
  const corridor = between(a, b);
  if (!corridor || !valid(corridor)) return false;
  const vertical = overlapX(a, b) > 0;
  return barriers.some((r) => vertical
    ? overlapY(r, corridor) > 0 && overlapX(r, corridor) >= Math.min(width(corridor) * 0.45, unit * 4)
    : overlapX(r, corridor) > 0 && overlapY(r, corridor) >= Math.min(height(corridor) * 0.45, unit * 4));
}

/** Body after the anchor is the usual table placement; before is the usual figure placement. */
export function adjacency(rect: Rect, anchor: Rect, layout: BodyLayout, table: boolean): number {
  const { unit, view, rotated } = layout;
  const shared = overlapX(rect, anchor);
  const across = gapX(rect, anchor);
  if (shared <= 0 && across > unit * 1.2) return 0;
  if (covered(anchor, rect) > 0.2) return 0;
  const above = centerY(rect) >= centerY(anchor);
  const gap = Math.max(0, above ? rect[1] - anchor[3] : anchor[1] - rect[3]);
  if (gap > Math.min(height(view) * 0.23, unit * 14)) return 0;
  const alignment = Math.max(0, shared) / Math.min(width(rect), width(anchor));
  const direction = !rotated && above === table ? 0.8 : 1;
  return direction * (0.45 + 0.55 * alignment) * (1 / (1 + gap / (unit * 5)));
}

export const isHorizontalRule = (rect: Rect, unit: number): boolean =>
  height(rect) <= unit * 0.28 && width(rect) >= unit * 4;

export function isPaintedBody(rect: Rect, layout: BodyLayout): boolean {
  const { unit, view } = layout;
  return width(rect) >= unit * 1.5 && height(rect) >= unit * 1.5 &&
    width(rect) < width(view) * 0.97 && height(rect) < height(view) * 0.97;
}

export function nearX(r: Rect, x: number, unit: number): boolean {
  return Math.min(Math.abs(r[0] - x), Math.abs(r[2] - x), Math.abs(centerX(r) - x)) <= unit * 0.45;
}
