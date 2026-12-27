import type { DocumentRect } from './contracts.js';
import type { LocalFigureText } from './local-rules/index.js';
import { record } from './contracts.js';

type Matrix = readonly [number, number, number, number, number, number];
const IDENTITY: Matrix = [1, 0, 0, 1, 0, 0];
const EMPTY_CLIP: DocumentRect = [0, 0, 0, 0];
const UNIT_SQUARE: DocumentRect = [0, 0, 1, 1];
const PATH_PAINT = [
  'stroke',
  'closeStroke',
  'fill',
  'eoFill',
  'fillStroke',
  'eoFillStroke',
  'closeFillStroke',
  'closeEOFillStroke',
];

function numbers(value: unknown): ArrayLike<number> | null {
  if (!value || typeof value !== 'object' || !('length' in value)) return null;
  const array = value as ArrayLike<unknown>;
  if (!Number.isSafeInteger(array.length) || array.length < 0) return null;
  for (let index = 0; index < array.length; index++)
    if (!Number.isFinite(array[index])) return null;
  return array as ArrayLike<number>;
}

function multiply(a: Matrix, b: ArrayLike<number>): Matrix {
  return [
    a[0] * b[0]! + a[2] * b[1]!,
    a[1] * b[0]! + a[3] * b[1]!,
    a[0] * b[2]! + a[2] * b[3]!,
    a[1] * b[2]! + a[3] * b[3]!,
    a[0] * b[4]! + a[2] * b[5]! + a[4],
    a[1] * b[4]! + a[3] * b[5]! + a[5],
  ];
}
function transformed(
  rect: ArrayLike<number>,
  [a, b, c, d, e, f]: Matrix,
  padding = 0,
): DocumentRect {
  const x0 = rect[0]!;
  const y0 = rect[1]!;
  const x1 = rect[2]!;
  const y1 = rect[3]!;
  const xa = a * x0 + c * y0 + e;
  const xb = a * x0 + c * y1 + e;
  const xc = a * x1 + c * y0 + e;
  const xd = a * x1 + c * y1 + e;
  const ya = b * x0 + d * y0 + f;
  const yb = b * x0 + d * y1 + f;
  const yc = b * x1 + d * y0 + f;
  const yd = b * x1 + d * y1 + f;
  return [
    Math.min(xa, xb, xc, xd) - padding,
    Math.min(ya, yb, yc, yd) - padding,
    Math.max(xa, xb, xc, xd) + padding,
    Math.max(ya, yb, yc, yd) + padding,
  ];
}

function intersect(a: DocumentRect, b: DocumentRect): DocumentRect {
  const left = Math.max(a[0], b[0]);
  const bottom = Math.max(a[1], b[1]);
  const right = Math.min(a[2], b[2]);
  const top = Math.min(a[3], b[3]);
  return left === a[0] && bottom === a[1] && right === a[2] && top === a[3]
    ? a
    : [left, bottom, right, top];
}

type FontClips = ReadonlyMap<string, ReadonlySet<DocumentRect> | null>;

function textMayBeVisible(
  rect: DocumentRect,
  clips: ReadonlySet<DocumentRect> | null | undefined,
): boolean {
  if (!clips) return true;
  for (const clip of clips)
    if (rect[0] < clip[2] && rect[2] > clip[0] && rect[1] < clip[3] && rect[3] > clip[1])
      return true;
  return false;
}

const DEFAULT_ASCENT = 0.8;
const DEFAULT_DESCENT = -0.2;

/** Project PDF.js font metrics and text transforms without applying the display viewport or rotation. */
function projectText(value: unknown, fontClips: FontClips): readonly LocalFigureText[] {
  const content = record(value);
  const styles = record(content?.styles);
  if (!Array.isArray(content?.items)) throw new Error('PDF text content unavailable');
  const result: LocalFigureText[] = [];
  for (const value of content.items) {
    const item = record(value);
    if (typeof item?.str !== 'string' || !item.str.trim()) continue;
    const matrix = numbers(item.transform);
    const width = item.width;
    if (!matrix || matrix.length !== 6 || typeof width !== 'number' || !Number.isFinite(width))
      continue;
    const fontSize = Math.hypot(matrix[2]!, matrix[3]!);
    const horizontal = Math.hypot(matrix[0]!, matrix[1]!);
    if (fontSize <= 0 || horizontal <= 0 || width <= 0) continue;
    const font = String(item.fontName);
    const style = record(styles?.[font]);
    let ascent =
      typeof style?.ascent === 'number' && Number.isFinite(style.ascent)
        ? style.ascent
        : DEFAULT_ASCENT;
    let descent =
      typeof style?.descent === 'number' && Number.isFinite(style.descent)
        ? style.descent
        : DEFAULT_DESCENT;
    // Finite endpoints still need to describe a nonempty, ordered interval.
    if (ascent <= descent) {
      ascent = DEFAULT_ASCENT;
      descent = DEFAULT_DESCENT;
    }
    const basis: Matrix = [
      matrix[0]! / horizontal,
      matrix[1]! / horizontal,
      matrix[2]! / fontSize,
      matrix[3]! / fontSize,
      matrix[4]!,
      matrix[5]!,
    ];
    const rect = transformed([0, fontSize * descent, width, fontSize * ascent], basis);
    if (
      rect.every(Number.isFinite) &&
      rect[2] > rect[0] &&
      rect[3] > rect[1] &&
      textMayBeVisible(rect, fontClips.get(font))
    )
      result.push({ text: item.str, rect, fontSize, hasEOL: item.hasEOL === true });
  }
  return result;
}

/**
 * Observe painted bounds and native text in PDF coordinates.
 * Text extraction ignores Form/path clips. Discard a text run only when every observed use of
 * its font is clipped and the run is outside all those clips. Shared, unknown and OCR fonts,
 * and partially overlapping runs, remain conservative; no glyph visibility is guessed.
 */
export function pdfFigureGeometry(
  textContent: unknown,
  value: unknown,
  ops: Readonly<Record<string, number>>,
): { readonly text: readonly LocalFigureText[]; readonly graphics: readonly DocumentRect[] } {
  const list = record(value);
  if (!Array.isArray(list?.fnArray) || !Array.isArray(list.argsArray))
    throw new Error('PDF graphics unavailable');
  let matrix = IDENTITY;
  let lineWidth = 1;
  let clip: DocumentRect | null = null;
  let fontName: string | null = null;
  const fontClips = new Map<string, Set<DocumentRect> | null>();
  let pending: ArrayLike<number> | null = null;
  let pendingClip = false;
  const stack: {
    matrix: Matrix;
    lineWidth: number;
    clip: DocumentRect | null;
    fontName: string | null;
  }[] = [];
  const result: DocumentRect[] = [];
  const painted = new Set(PATH_PAINT.map((name) => ops[name]));
  const clipTo = (bounds: ArrayLike<number>, transform = matrix): void => {
    if (bounds.length !== 4) return;
    const rect =
      bounds[0] === bounds[2] || bounds[1] === bounds[3]
        ? EMPTY_CLIP
        : transformed(bounds, transform);
    clip = clip ? intersect(clip, rect) : rect;
  };
  const add = (bounds: ArrayLike<number>, stroke = false, transform = matrix): void => {
    if (bounds.length !== 4 || (clip && (clip[2] <= clip[0] || clip[3] <= clip[1]))) return;
    const scale = stroke
      ? Math.max(Math.hypot(matrix[0], matrix[1]), Math.hypot(matrix[2], matrix[3]))
      : 0;
    const rect = transformed(
      bounds,
      transform,
      stroke ? Math.max(0.1, (lineWidth * scale) / 2) : 0.05,
    );
    const visible = clip ? intersect(rect, clip) : rect;
    if (visible.every(Number.isFinite) && visible[2] > visible[0] && visible[3] > visible[1])
      result.push(visible);
  };
  const finishPath = (op: number, bounds: ArrayLike<number> | null, empty = false): void => {
    // The terminating operator paints against the old clip, then commits any requested clip.
    if (bounds && painted.has(op)) add(bounds, op !== ops.fill && op !== ops.eoFill);
    if (pendingClip) {
      if (bounds) clipTo(bounds);
      else if (empty) clip = EMPTY_CLIP;
    }
    pending = null;
    pendingClip = false;
  };
  const addImage = (next: ArrayLike<number>): void => {
    if (next.length === 6) add(UNIT_SQUARE, false, multiply(matrix, next));
  };
  const observeText = (): void => {
    if (fontName === null || fontClips.get(fontName) === null) return;
    if (clip === null) {
      fontClips.set(fontName, null);
      return;
    }
    let clips = fontClips.get(fontName);
    if (!clips) fontClips.set(fontName, (clips = new Set()));
    if (clip[2] > clip[0] && clip[3] > clip[1]) clips.add(clip);
  };
  for (let index = 0; index < list.fnArray.length; index++) {
    const op = list.fnArray[index];
    if (typeof op !== 'number') continue;
    const args: readonly unknown[] = Array.isArray(list.argsArray[index])
      ? list.argsArray[index]
      : [];
    if (op === ops.save || op === ops.beginGroup || op === ops.paintFormXObjectBegin) {
      stack.push({ matrix, lineWidth, clip, fontName });
      if (op !== ops.save) {
        const group = op === ops.beginGroup ? record(args[0]) : null;
        const next = numbers(op === ops.beginGroup ? group?.matrix : args[0]);
        const bounds = numbers(op === ops.beginGroup ? group?.bbox : args[1]);
        const transform = next?.length === 6 ? multiply(matrix, next) : matrix;
        // Group matrices place the clip only; Form matrices own the enclosed content CTM.
        if (op === ops.paintFormXObjectBegin) matrix = transform;
        if (bounds) clipTo(bounds, transform);
      }
    } else if (op === ops.restore || op === ops.endGroup || op === ops.paintFormXObjectEnd) {
      const state = stack.pop();
      if (state) ({ matrix, lineWidth, clip, fontName } = state);
    } else if (op === ops.transform) {
      const next = numbers(args);
      if (next?.length === 6) matrix = multiply(matrix, next);
    } else if (op === ops.setLineWidth && typeof args[0] === 'number') {
      lineWidth = Math.abs(args[0]);
    } else if (op === ops.setFont) {
      fontName = typeof args[0] === 'string' ? args[0] : null;
    } else if (op === ops.setGState && Array.isArray(args[0])) {
      for (const entry of args[0])
        if (Array.isArray(entry) && entry[0] === 'Font')
          fontName =
            Array.isArray(entry[1]) && typeof entry[1][0] === 'string' ? entry[1][0] : null;
    } else if (
      op === ops.showText ||
      op === ops.showSpacedText ||
      op === ops.nextLineShowText ||
      op === ops.nextLineSetSpacingShowText
    ) {
      observeText();
    } else if (op === ops.constructPath) {
      // Zotero's installed PDF.js uses either a separate paint op (older builds),
      // or [paintOp, pathBuffers, bounds]. Both expose the untransformed path bounds.
      const bounds = numbers(args[2]);
      if (typeof args[0] === 'number')
        finishPath(
          args[0],
          bounds,
          args[2] === null && Array.isArray(args[1]) && args[1].length === 1 && args[1][0] === null,
        );
      else pending = bounds;
    } else if (op === ops.clip || op === ops.eoClip) pendingClip = true;
    else if (op === ops.endPath || painted.has(op)) finishPath(op, pending);
    else if (
      op === ops.paintImageXObject ||
      op === ops.paintInlineImageXObject ||
      op === ops.paintImageMaskXObject ||
      op === ops.paintSolidColorImageMask
    ) {
      // PDF images occupy the unit square under the current transform, not their pixel dimensions.
      add(UNIT_SQUARE);
    } else if (op === ops.paintImageXObjectRepeat || op === ops.paintImageMaskXObjectRepeat) {
      const mask = op === ops.paintImageMaskXObjectRepeat;
      const positions = numbers(args[mask ? 5 : 3]);
      const scaleX = args[1];
      const scaleY = args[mask ? 4 : 2];
      const skewX = mask ? (args[2] ?? 0) : 0;
      const skewY = mask ? (args[3] ?? 0) : 0;
      if (
        positions &&
        typeof scaleX === 'number' &&
        typeof scaleY === 'number' &&
        typeof skewX === 'number' &&
        typeof skewY === 'number'
      )
        for (let at = 0; at + 1 < positions.length; at += 2)
          addImage([scaleX, skewX, skewY, scaleY, positions[at]!, positions[at + 1]!]);
    } else if (op === ops.paintInlineImageXObjectGroup || op === ops.paintImageMaskXObjectGroup) {
      const images = args[op === ops.paintImageMaskXObjectGroup ? 0 : 1];
      if (!Array.isArray(images)) continue;
      for (const image of images) {
        const next = numbers(record(image)?.transform);
        if (next) addImage(next);
      }
    }
  }
  return { text: projectText(textContent, fontClips), graphics: result };
}
