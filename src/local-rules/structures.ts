import { algorithmPanelLabels } from './body-evidence.js';
import {
  bounds,
  boundsOf,
  gapX,
  height,
  intersects,
  readingOrder,
  union,
  valid,
  width,
} from './geometry.js';
import { graphicTextLabels, nativeGraphicLabelLinks } from './graphic-labels.js';
import { ruledTableLinks } from './ruled-tables.js';
import { addTableComponentLabels, type TableTextEvidence } from './table-membership.js';
import { tableTextGroups } from './unruled-tables.js';
import type {
  ComponentLink,
  Graphic,
  Line,
  LocalFigurePage,
  LocalRuleRect,
  PaintedComponent,
  PageTextLayout,
  RuleContext,
} from './types.js';

function componentParents(size: number) {
  const parents = Array.from({ length: size }, (_, index) => index);
  const root = (index: number): number => {
    while (parents[index] !== index) {
      parents[index] = parents[parents[index]!]!;
      index = parents[index]!;
    }
    return index;
  };
  return { parents, root };
}

function pageLike(page: LocalFigurePage, rect: LocalRuleRect): boolean {
  const pageArea = width(page.viewBox) * height(page.viewBox);
  return (
    width(rect) * height(rect) >= pageArea * 0.8 ||
    (width(rect) >= width(page.viewBox) * 0.9 && height(rect) >= height(page.viewBox) * 0.85)
  );
}

/** Painted proximity is mandatory geometry, independent of optional semantic joins. */
function paintedComponents(page: LocalFigurePage, layout: PageTextLayout, context: RuleContext) {
  const { unit, barrierLines, captions } = layout;
  const { pageIndex, trace } = context;
  const seen = new Set<string>();
  const rects = page.graphics
    .filter((rect) => {
      if (!valid(rect) || !intersects(page.viewBox, rect) || pageLike(page, rect)) return false;
      // A caption-spanning envelope could swallow the caption and join independent marks.
      if (captions.some((caption) => intersects(caption.rect, rect))) {
        trace?.('paintedComponents', 'rejected', 'caption-spanning-envelope', rect);
        return false;
      }
      const key = rect.join(',');
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    })
    .sort(readingOrder);
  const { parents, root } = componentParents(rects.length);
  const gap = unit * 0.35;
  // Sweep downward; nearby but disconnected marks must not hull the prose beside them.
  for (let i = 0; i < rects.length; i++) {
    const rect = rects[i]!;
    for (let j = i + 1; j < rects.length; j++) {
      const other = rects[j]!;
      if (other[3] < rect[1] - gap) break;
      if (gapX(rect, other) > gap) continue;
      const a = root(i),
        b = root(j);
      if (a === b) continue;
      if (barrierLines.length && !intersects(rect, other)) {
        const hull = union(rect, other);
        if (
          barrierLines.some(
            (line) =>
              intersects(line.rect, hull) &&
              !intersects(line.rect, rect) &&
              !intersects(line.rect, other),
          )
        ) {
          trace?.('paintedComponents', 'rejected', 'prose-barrier', hull);
          continue;
        }
      }
      parents[b] = a;
    }
  }
  const components = new Map<number, LocalRuleRect[]>();
  rects.forEach((rect, index) => {
    const key = root(index);
    const members = components.get(key);
    if (members) members.push(rect);
    else components.set(key, [rect]);
  });
  const groups: PaintedComponent[] = Array.from(components.values(), (members) => ({
    members,
    rect: bounds(members),
  })).sort((a, b) => readingOrder(a.rect, b.rect));
  if (trace)
    groups.forEach((group, index) =>
      trace('paintedComponents', 'candidate', 'painted-component', group.rect, [
        `component:${pageIndex}:${index}`,
      ]),
    );
  return { rects, groups };
}

/** Assemble independent join proposals without mutating the evidence. */
function joinStructures(
  page: LocalFigurePage,
  boxes: readonly LocalRuleRect[],
  labels: readonly ReadonlySet<Line>[],
  links: readonly ComponentLink[],
  tables: readonly TableTextEvidence[],
): Graphic[] {
  const { parents, root } = componentParents(boxes.length);
  // A label bridging two painted branches joins their components, not arbitrary whitespace.
  const labelOwners = new Map<Line, number>();
  labels.forEach((members, index) => {
    for (const line of members) {
      const previous = labelOwners.get(line);
      if (previous !== undefined) parents[root(index)] = root(previous);
      else labelOwners.set(line, index);
    }
  });
  for (const link of links) parents[root(link.to)] = root(link.from);
  const structures = new Map<
    number,
    { rects: LocalRuleRect[]; labels: Set<Line>; ruleBounds?: LocalRuleRect | null }
  >();
  const firstTable = boxes.length - tables.length;
  boxes.forEach((rect, index) => {
    const key = root(index);
    let members = structures.get(key);
    if (!members) {
      members = { rects: [], labels: new Set<Line>() };
      structures.set(key, members);
    }
    members.rects.push(rect);
    for (const line of labels[index]!) members.labels.add(line);
    const table = tables[index - firstTable];
    if (table?.ruleBounded) {
      if (members.ruleBounds === undefined) members.ruleBounds = table.rect;
      else if (members.ruleBounds?.some((edge, i) => edge !== table.rect[i]))
        members.ruleBounds = null;
    }
  });
  return Array.from(structures.values(), ({ rects, labels, ruleBounds }) => ({
    rect: boundsOf(labels, (line) => line.rect, bounds(rects)),
    labels,
    ...(ruleBounds && { ruleBounds }),
  }))
    .filter((graphic) => !pageLike(page, graphic.rect))
    .sort((a, b) => readingOrder(a.rect, b.rect))
    .map((graphic, index) => ({ ...graphic, index }));
}

export function graphicsFromPage(
  page: LocalFigurePage,
  layout: PageTextLayout,
  context: RuleContext,
): Graphic[] {
  const { unit } = layout;
  const { enabled, maxFontSizeEm, maxGapEm } = context.profile.rules.graphicLabels;
  const { rects, groups } = paintedComponents(page, layout, context);
  const tables = tableTextGroups(layout, rects, context);
  if (!groups.length && !tables.length) return [];
  const boxes = [...groups.map((group) => group.rect), ...tables.map((table) => table.rect)];
  const connectors = [
    ...groups.map((group) =>
      group.members.some(
        (rect) =>
          (width(rect) <= unit * 0.6 && height(rect) >= Math.max(unit * 1.5, width(rect) * 4)) ||
          (height(rect) <= unit * 0.3 && width(rect) >= unit * 1.5),
      ),
    ),
    ...tables.map(() => false),
  ];
  const reserved = new Set<Line>();
  for (const table of tables) for (const line of table.labels) reserved.add(line);
  const labels = graphicTextLabels(boxes, connectors, layout, reserved, context);
  addTableComponentLabels(tables, groups, labels, layout, context);
  const links = nativeGraphicLabelLinks(groups, labels, layout, context);
  links.push(...ruledTableLinks(boxes, labels, layout, context, tables));
  const graphics = joinStructures(page, boxes, labels, links, tables);
  if (!links.length || !enabled || !layout.algorithmLeads.length) return graphics;
  // Horizontal rules only become complete authored panels after shared component assembly.
  const authored = algorithmPanelLabels(
    graphics.map((graphic) => graphic.rect),
    layout,
    maxFontSizeEm,
    maxGapEm,
  );
  return graphics.map((graphic, index) => {
    const members = authored[index]!;
    if (!members.size) return graphic;
    const rect = boundsOf(members, (line) => line.rect, graphic.rect);
    context.trace?.('graphicLabels', 'accepted', 'assembled-algorithm-membership', rect, [
      `graphic:${context.pageIndex}:${graphic.index}`,
    ]);
    return {
      ...graphic,
      rect,
      labels: new Set([...graphic.labels, ...members]),
    };
  });
}
