import { documentCaptionIdentity } from './caption-identity.js';
import {
  boundsOf,
  centerY,
  gapX,
  height,
  median,
  overlapX,
  readingOrder,
  union,
  width,
} from './geometry.js';
import type { Line, LocalFigureText, LocalRuleRect, TextRow } from './types.js';

/** Character weighting prevents a handful of headings or plot ticks setting the body scale. */
export function textScale(text: readonly LocalFigureText[], fallback: number): number {
  const samples: { size: number; weight: number }[] = [];
  for (const chunk of text) {
    if (!Number.isFinite(chunk.fontSize) || chunk.fontSize <= 0) continue;
    samples.push({ size: chunk.fontSize, weight: Math.max(1, chunk.text.trim().length) });
  }
  samples.sort((a, b) => a.size - b.size);
  const half = samples.reduce((sum, t) => sum + t.weight, 0) / 2;
  let weight = 0;
  for (const sample of samples) {
    weight += sample.weight;
    if (weight >= half) return sample.size;
  }
  return fallback;
}

/** Aligned prose starts and sibling caption leads reveal gutters narrower than a cell-gap cutoff. */
function columnBoundaries(rows: readonly TextRow[], unit: number): number[] {
  const alignments: {
    x: number;
    count: number;
    rows: number;
    lastRow: number;
    bottom: number;
    top: number;
  }[] = [];
  const captionGutters: number[] = [];
  rows.forEach((row, rowIndex) => {
    let firstCaptionX: number | undefined;
    row.chunks.forEach((chunk, index) => {
      const previous = row.chunks[index - 1];
      if (documentCaptionIdentity(chunk.text)) {
        if (firstCaptionX === undefined) firstCaptionX = chunk.rect[0];
        else if (
          previous &&
          chunk.rect[0] - firstCaptionX >= unit * 6 &&
          chunk.rect[0] - previous.rect[2] > unit * 0.75
        )
          captionGutters.push(chunk.rect[0]);
      }
      if (chunk.text.trim().length < 16 || width(chunk.rect) < unit * 6) return;
      if (previous && chunk.rect[0] - previous.rect[2] < unit * 0.75) return;
      let alignment = alignments.find((group) => Math.abs(group.x - chunk.rect[0]) <= unit * 0.6);
      if (!alignment) {
        alignment = {
          x: chunk.rect[0],
          count: 0,
          rows: 0,
          lastRow: -1,
          bottom: chunk.rect[1],
          top: chunk.rect[3],
        };
        alignments.push(alignment);
      }
      alignment.x = (alignment.x * alignment.count + chunk.rect[0]) / (alignment.count + 1);
      alignment.count++;
      if (alignment.lastRow !== rowIndex) {
        alignment.rows++;
        alignment.lastRow = rowIndex;
      }
      alignment.bottom = Math.min(alignment.bottom, chunk.rect[1]);
      alignment.top = Math.max(alignment.top, chunk.rect[3]);
    });
  });
  const starts: number[] = [];
  for (const alignment of alignments.sort((a, b) => a.x - b.x)) {
    if (alignment.rows < 3 || alignment.top - alignment.bottom < unit * 2) continue;
    // Nearby indents and hanging caption text belong to the same column.
    if (!starts.length || alignment.x - starts[starts.length - 1]! >= unit * 12)
      starts.push(alignment.x);
  }
  return [...new Set([...starts.slice(1), ...captionGutters])].sort((a, b) => a - b);
}

/** Different text scales share a track only at a local attachment, such as a math script. */
function compatibleTypography(a: LocalFigureText, b: LocalFigureText): boolean {
  const smaller = Math.min(a.fontSize, b.fontSize);
  const larger = Math.max(a.fontSize, b.fontSize);
  return larger <= smaller * 1.5 || gapX(a.rect, b.rect) <= larger * 0.5;
}

/** A PDF stream may put the parenthesized panel lead in its own text chunk. */
export function panelCaptionLead(text: string): boolean {
  return /^\s*\([a-z]\)(?:\s|$)/iu.test(text);
}

function appendTrack(
  lines: Line[],
  chunks: readonly LocalFigureText[],
  boundaries: readonly number[],
  unit: number,
  cellGap: number,
): void {
  let first = 0;
  let content = '';
  let prefix = '';
  let start: 'caption' | 'panel' | undefined;
  const emit = (end: number): void => {
    const parts = first === 0 && end === chunks.length ? chunks : chunks.slice(first, end);
    lines.push({
      rect: boundsOf(parts, (part) => part.rect),
      text: content.replace(/\s+/gu, ' ').trim(),
      fontSize: textScale(parts, unit),
      chunks: parts,
    });
  };
  for (let index = 0; index < chunks.length; index++) {
    const chunk = chunks[index]!;
    const previous = index > first ? chunks[index - 1] : undefined;
    if (previous) {
      const gap = chunk.rect[0] - previous.rect[2];
      const columnGap =
        gap > unit * 0.75 &&
        boundaries.some(
          (x) => x > previous.rect[2] + unit * 0.5 && x <= chunk.rect[0] + unit * 0.6,
        );
      const captionRestart =
        start === 'caption' && gap > unit * 0.75 && documentCaptionIdentity(chunk.text);
      const panelRestart =
        start === 'panel' &&
        gap > unit * 0.12 &&
        chunk.rect[0] - chunks[first]!.rect[0] >= unit * 6 &&
        Math.abs(chunk.fontSize - chunks[first]!.fontSize) <= unit * 0.08 &&
        panelCaptionLead(chunk.text);
      if (gap > cellGap || previous.hasEOL || columnGap || captionRestart || panelRestart) {
        emit(index);
        first = index;
        content = '';
        prefix = '';
        start = undefined;
      } else if (gap > unit * 0.12) content += ' ';
    }
    content += chunk.text;
    if (!start && prefix.length < 40) {
      prefix += (prefix ? ' ' : '') + chunk.text;
      if (documentCaptionIdentity(prefix)) start = 'caption';
      else if (panelCaptionLead(prefix)) start = 'panel';
    }
  }
  emit(chunks.length);
}

/** Build visual rows, then split column/cell gaps instead of trusting PDF content-stream order. */
export function textLines(
  text: readonly LocalFigureText[],
  unit: number,
  cellGap = unit * 2.5,
): Line[] {
  const rows: TextRow[] = [];
  for (const chunk of [...text].sort(
    (a, b) => readingOrder(a.rect, b.rect) || a.text.localeCompare(b.text),
  )) {
    let row: (typeof rows)[number] | undefined;
    let fontDifference = Infinity;
    for (let i = rows.length - 1; i >= 0; i--) {
      const candidate = rows[i]!;
      if (candidate.rect[1] > chunk.rect[3] + unit) break;
      if (
        Math.abs(centerY(candidate.rect) - centerY(chunk.rect)) <=
        Math.min(height(chunk.rect), height(candidate.rect)) * 0.4
      ) {
        // A script can be encountered before its base, so visual rows may contain
        // mixed sizes. Prefer a matching size over a coincident neighboring tick row.
        let difference = Infinity;
        for (const other of candidate.chunks)
          difference = Math.min(difference, Math.abs(other.fontSize - chunk.fontSize));
        if (!row || difference < fontDifference) {
          row = candidate;
          fontDifference = difference;
        }
        if (fontDifference === 0) break;
      }
    }
    if (row) {
      row.chunks.push(chunk);
      row.rect = union(row.rect, chunk.rect);
    } else rows.push({ rect: chunk.rect, chunks: [chunk] });
  }
  for (const row of rows)
    row.chunks.sort((a, b) => a.rect[0] - b.rect[0] || a.text.localeCompare(b.text));
  const boundaries = columnBoundaries(rows, unit);
  const lines: Line[] = [];
  for (const row of rows) {
    const tracks: LocalFigureText[][] = [];
    for (const chunk of row.chunks) {
      let best: LocalFigureText[] | undefined;
      let fontDifference = Infinity;
      for (const track of tracks) {
        const previous = track[track.length - 1]!;
        // Overprinted text streams are not consecutive words. Keep both, without
        // treating either stream as invisible; small kerning overlaps remain legal.
        if (chunk.rect[0] < previous.rect[2] - unit * 0.2) continue;
        // A distant matching font must not steal a locally attached math script.
        if (chunk.rect[0] - previous.rect[2] > cellGap) continue;
        if (!compatibleTypography(previous, chunk)) continue;
        const difference = Math.abs(chunk.fontSize - previous.fontSize);
        // A long run that overprints this track's later words starts another stream,
        // even when its left edge happens to fit after the current prefix.
        if (
          difference > Math.min(chunk.fontSize, previous.fontSize) * 0.08 &&
          width(chunk.rect) >= unit * 6 &&
          row.chunks.some(
            (other) =>
              other !== chunk &&
              Math.abs(other.fontSize - previous.fontSize) <= unit * 0.05 &&
              overlapX(other.rect, chunk.rect) > unit * 0.2,
          )
        )
          continue;
        if (difference < fontDifference) {
          best = track;
          fontDifference = difference;
        }
      }
      if (best) best.push(chunk);
      else tracks.push([chunk]);
    }
    for (const track of tracks) appendTrack(lines, track, boundaries, unit, cellGap);
  }
  return lines.sort((a, b) => readingOrder(a.rect, b.rect) || a.text.localeCompare(b.text));
}

export function lineLeading(lines: readonly Line[], unit: number): number {
  const distances: number[] = [];
  for (let i = 0; i < lines.length; i++) {
    const a = lines[i]!;
    for (let j = i + 1; j < lines.length; j++) {
      const b = lines[j]!;
      const distance = centerY(a.rect) - centerY(b.rect);
      if (distance > unit * 2.2) break;
      if (
        distance > unit * 0.7 &&
        overlapX(a.rect, b.rect) > Math.min(width(a.rect), width(b.rect)) * 0.5
      ) {
        distances.push(distance);
        break;
      }
    }
  }
  return median(distances, unit * 1.25);
}

export function sameColumn(a: LocalRuleRect, b: LocalRuleRect, unit: number): boolean {
  return (
    overlapX(a, b) >= Math.min(width(a), width(b)) * 0.5 ||
    (gapX(a, b) === 0 && Math.abs(a[0] - b[0]) <= unit)
  );
}

export function proseLine(line: Line, unit: number): boolean {
  if (line.text.length < 25 || width(line.rect) < unit * 12) return false;
  const letters = line.text.match(/\p{L}/gu)?.length ?? 0;
  const numbers = line.text.match(/\p{N}/gu)?.length ?? 0;
  const words = line.text.match(/\p{L}{2,}/gu)?.length ?? 0;
  const ideographs = line.text.match(/[\u3400-\u9fff]/gu)?.length ?? 0;
  // Aligned model names and numeric measurements are table cells, not a prose paragraph.
  return letters >= numbers * 2 && (words >= 4 || ideographs >= 12);
}
