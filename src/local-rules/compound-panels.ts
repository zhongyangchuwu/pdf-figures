import { boundsOf, connectedComponents, gapY, height, overlapY, readingOrder } from './geometry.js';
import { sameColumn } from './text.js';
import type { Graphic, LocalRuleRect, RuleContext } from './types.js';

interface PanelRow {
  readonly rect: LocalRuleRect;
  readonly members: readonly Graphic[];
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

  // Compare complete horizontal rows, not a wide row against each narrow tile of its next row.
  // A native path may cover several subplots while the adjacent row has separate operators.
  const rows = Array.from(
    connectedComponents(
      direction,
      (a, b) =>
        overlapY(a.rect, b.rect) >= Math.min(height(a.rect), height(b.rect)) * minOverlapRatio,
    ),
    (members): PanelRow => ({ rect: boundsOf(members, (graphic) => graphic.rect), members }),
  );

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
