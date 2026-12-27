import {
  boundsOf,
  centerX,
  centerY,
  connectedComponents,
  gapY,
  height,
  overlapY,
  readingOrder,
  width,
} from './geometry.js';
import { sameColumn } from './text.js';
import type { Graphic, Line, LocalRuleRect, RuleContext } from './types.js';

interface PanelRow {
  readonly rect: LocalRuleRect;
  readonly members: Graphic[];
}

function panelRows(graphics: readonly Graphic[], minOverlapRatio: number): PanelRow[] {
  // Compare complete rows, not a wide row against each narrow tile of its next row.
  return Array.from(
    connectedComponents(
      graphics,
      (a, b) =>
        overlapY(a.rect, b.rect) >= Math.min(height(a.rect), height(b.rect)) * minOverlapRatio,
    ),
    (members) => ({ rect: boundsOf(members, (graphic) => graphic.rect), members }),
  );
}

/** A centered partial last row need not share the outer edges of the rows before it. */
export function labelledPanelTail(
  tail: Graphic,
  upper: readonly Graphic[],
  caption: string,
  unit: number,
  context: RuleContext,
): boolean {
  if (upper.length < 2) return false;
  const start = 'a'.charCodeAt(0);
  let next = start;
  for (const match of caption.matchAll(/\(([a-z])\)/giu))
    if (match[1]!.toLowerCase().charCodeAt(0) !== next++) return false;
  if (next - start !== upper.length + 1) return false;

  const { maxGapEm, minOverlapRatio } = context.profile.rules.compoundPanels;
  const rows = panelRows(upper, minOverlapRatio).sort((a, b) => readingOrder(a.rect, b.rect));
  const last = rows[rows.length - 1]!;
  const margin = unit * maxGapEm;
  if (
    last.members.length < 2 ||
    last.rect[1] < tail.rect[3] - unit ||
    gapY(last.rect, tail.rect) > margin ||
    tail.rect[0] <= last.rect[0] ||
    tail.rect[2] >= last.rect[2] ||
    Math.abs(centerX(last.rect) - centerX(tail.rect)) > margin
  )
    return false;

  // A footer between rows may have been attached to the next row by proximity. Match each
  // already-proved marker to its visual slot without changing existing label ownership.
  const markers = new Map<string, Line>();
  for (const graphic of [...upper, tail]) {
    for (const line of graphic.labels) {
      const marker = /^\(([a-z])\)$/iu.exec(line.text)?.[1]?.toLowerCase();
      if (!marker) continue;
      const existing = markers.get(marker);
      if (existing && existing !== line) return false;
      markers.set(marker, line);
    }
  }
  if (markers.size !== upper.length + 1) return false;
  next = start;
  const matchesFooter = ({ rect }: Graphic) => {
    const marker = markers.get(String.fromCharCode(next++));
    return (
      marker !== undefined &&
      Math.abs(centerX(marker.rect) - centerX(rect)) <= width(rect) / 4 &&
      Math.abs(centerY(marker.rect) - rect[1]) <= unit
    );
  };
  for (const row of rows) {
    row.members.sort((a, b) => a.rect[0] - b.rect[0]);
    if (!row.members.every(matchesFooter)) return false;
  }
  return matchesFooter(tail);
}

/** Optional panel grouping proposes bands, leaving barriers and ownership to association. */
export function compoundPanelBands(
  direction: readonly Graphic[],
  unit: number,
  context: RuleContext,
): readonly (readonly Graphic[])[] {
  const { enabled, maxGapEm, minOverlapRatio, maxRepeatedGapRatio } =
    context.profile.rules.compoundPanels;
  if (!enabled) return direction.map((graphic) => [graphic]);

  const rows = panelRows(direction, minOverlapRatio);

  // Three repeated row envelopes license a height-relative gap, not a larger caption radius.
  const repeated = new Map<PanelRow, Set<PanelRow>>();
  const ordered = [...rows].sort((a, b) => readingOrder(a.rect, b.rect));
  const grouped = new Set<PanelRow>();
  for (const seed of ordered) {
    if (grouped.has(seed)) continue;
    const aligned = ordered.filter(
      (row) =>
        Math.abs(row.rect[0] - seed.rect[0]) <= unit * 0.2 &&
        Math.abs(row.rect[2] - seed.rect[2]) <= unit * 0.2 &&
        Math.abs(height(row.rect) - height(seed.rect)) <=
          Math.min(height(row.rect), height(seed.rect)) * 0.1,
    );
    for (const row of aligned) grouped.add(row);
    for (let index = 2; index < aligned.length; index++) {
      const a = aligned[index - 2]!,
        b = aligned[index - 1]!,
        c = aligned[index]!;
      const firstGap = gapY(a.rect, b.rect),
        secondGap = gapY(b.rect, c.rect);
      const limit = Math.min(height(a.rect), height(b.rect), height(c.rect)) * maxRepeatedGapRatio;
      if (
        Math.max(height(a.rect), height(b.rect), height(c.rect)) >
          Math.min(height(a.rect), height(b.rect), height(c.rect)) * 1.1 ||
        overlapY(a.rect, b.rect) >= 0 ||
        overlapY(b.rect, c.rect) >= 0 ||
        firstGap > limit ||
        secondGap > limit ||
        Math.abs(firstGap - secondGap) > unit * 0.2
      )
        continue;
      for (const [from, to] of [
        [a, b],
        [b, c],
      ] as const) {
        const next = repeated.get(from) ?? new Set<PanelRow>();
        next.add(to);
        repeated.set(from, next);
      }
    }
  }

  const bands: (readonly Graphic[])[] = [];
  for (const connected of connectedComponents(
    rows,
    (row, other) =>
      (gapY(row.rect, other.rect) <= unit * maxGapEm &&
        sameColumn(row.rect, other.rect, unit) &&
        Math.abs(row.rect[0] - other.rect[0]) <= unit * maxGapEm &&
        Math.abs(row.rect[2] - other.rect[2]) <= unit * maxGapEm) ||
      repeated.get(other)?.has(row) === true ||
      repeated.get(row)?.has(other) === true,
  )) {
    const members =
      connected.length === 1 ? connected[0]!.members : connected.flatMap((row) => row.members);
    bands.push(members);
    if (members.length > 1)
      context.trace?.(
        'compoundPanels',
        'candidate',
        'connected-panel-band',
        undefined,
        members.map((graphic) => `graphic:${context.pageIndex}:${graphic.index}`),
      );
  }
  return bands;
}
