import { algorithmPanelLines } from './body-evidence.js';
import { centerY, contains, gapY, height, intersects, union, width } from './geometry.js';
import type { ComponentLink, Line, LocalRuleRect, PageTextLayout, RuleContext } from './types.js';

/** Independent link proposals; shared assembly alone owns component joining. */
export function ruledTableLinks(
  boxes: readonly LocalRuleRect[],
  labels: readonly ReadonlySet<Line>[],
  layout: PageTextLayout,
  context: RuleContext,
): readonly ComponentLink[] {
  const links: ComponentLink[] = [];
  if (!context.profile.rules.ruledTables.enabled) return links;
  const { lines, captions, captionLines, barrierLines, unit, leading } = layout;
  const { pageIndex, trace } = context;
  // Booktabs-style tables have disconnected horizontal rules. Join only with aligned endpoints,
  // intervening cell text, and no prose/caption barrier; empty whitespace is not table evidence.
  for (let i = 0; i < boxes.length; i++) {
    const a = boxes[i]!;
    if (height(a) > unit * 0.3 || width(a) < unit * 5) continue;
    for (let j = i + 1; j < boxes.length; j++) {
      const b = boxes[j]!;
      if (
        height(b) > unit * 0.3 ||
        Math.abs(a[0] - b[0]) > unit * context.profile.rules.ruledTables.endpointToleranceEm ||
        Math.abs(a[2] - b[2]) > unit * context.profile.rules.ruledTables.endpointToleranceEm ||
        gapY(a, b) < unit * 0.5
      )
        continue;
      const enclosure = union(a, b);
      let authored: readonly Line[] | undefined;
      trace?.('ruledTables', 'candidate', 'aligned-horizontal-rules', enclosure, [
        `component:${pageIndex}:${i}`,
        `component:${pageIndex}:${j}`,
      ]);
      if (
        captions.some((c) => intersects(c.rect, enclosure)) ||
        barrierLines.some((line) => {
          if (!intersects(line.rect, enclosure) || labels[i]!.has(line) || labels[j]!.has(line))
            return false;
          authored ??= context.profile.rules.graphicLabels.enabled
            ? algorithmPanelLines(
                enclosure,
                layout,
                context.profile.rules.graphicLabels.maxFontSizeEm,
              )
            : [];
          return !authored.includes(line);
        })
      ) {
        trace?.('ruledTables', 'rejected', 'prose-or-caption-barrier', enclosure);
        continue;
      }
      const levels = new Set<number>();
      let cellCount = 0;
      for (const line of lines) {
        if (captionLines.has(line) || !contains(enclosure, line.rect)) continue;
        levels.add(centerY(line.rect));
        cellCount++;
      }
      if (cellCount < 2) {
        trace?.('ruledTables', 'rejected', 'missing-intervening-cells', enclosure);
        continue;
      }
      const sorted = [...levels].sort((x, y) => y - x);
      if (
        a[1] - sorted[0]! > leading * 2 ||
        sorted[sorted.length - 1]! - b[3] > leading * 2 ||
        sorted.some((level, index) => index > 0 && sorted[index - 1]! - level > leading * 2)
      ) {
        trace?.('ruledTables', 'rejected', 'missing-continuous-cell-rows', enclosure);
        continue;
      }
      links.push({ from: i, to: j });
      trace?.('ruledTables', 'accepted', 'aligned-rules-with-cells', enclosure, [
        `component:${pageIndex}:${i}`,
        `component:${pageIndex}:${j}`,
      ]);
    }
  }
  return links;
}
