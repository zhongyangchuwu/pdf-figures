import {
  contains,
  gapY,
  height,
  intersects,
  overlapX,
  overlapY,
  union,
  width,
} from './geometry.js';
import type {
  Line,
  LocalRuleRect,
  PageTextLayout,
  PaintedComponent,
  RuleContext,
  TextEvidence,
} from './types.js';

export interface TableTextEvidence extends TextEvidence {
  /** The native outer rules are a limit, not evidence for adding another separator nearby. */
  readonly ruleBounded?: true;
}

/** Painted members are top-down: join aligned vertical strokes without spanning a missing run. */
function hasVerticalSpan(
  members: readonly LocalRuleRect[],
  minimum: number,
  unit: number,
): boolean {
  const tolerance = unit * 0.2;
  const runs: { left: number; right: number; bottom: number; top: number }[] = [];
  for (const member of members) {
    if (width(member) > unit * 0.3) continue;
    if (height(member) >= minimum) return true;
    const run = runs.find(
      (other) =>
        Math.abs(other.left - member[0]) <= tolerance &&
        Math.abs(other.right - member[2]) <= tolerance &&
        member[3] >= other.bottom - tolerance &&
        member[1] <= other.top + tolerance,
    );
    if (run) {
      run.bottom = Math.min(run.bottom, member[1]);
      run.top = Math.max(run.top, member[3]);
      if (run.top - run.bottom >= minimum) return true;
    } else {
      runs.push({ left: member[0], right: member[2], bottom: member[1], top: member[3] });
    }
  }
  return false;
}

function addBoundedLabels(target: Set<Line>, table: TableTextEvidence): void {
  // The graphic label pass can attach a nearby footer to the closing rule before
  // table assembly. Only proved cell text may extend past a native edge.
  for (const line of target)
    if (!contains(table.rect, line.rect) && !table.labels.has(line)) target.delete(line);
  for (const line of table.labels) target.add(line);
}

/** Table evidence independently licenses compatible separators, then joins their labels. */
export function addTableComponentLabels(
  tables: readonly TableTextEvidence[],
  groups: readonly PaintedComponent[],
  labels: readonly Set<Line>[],
  layout: PageTextLayout,
  context: RuleContext,
): void {
  const { captions, barrierLines, unit, leading } = layout;
  tables.forEach((table, index) => {
    if (table.ruleBounded) {
      addBoundedLabels(labels[groups.length + index]!, table);
      groups.forEach((group, graphicIndex) => {
        if (contains(table.rect, group.rect)) addBoundedLabels(labels[graphicIndex]!, table);
      });
      return;
    }
    for (const line of table.labels) labels[groups.length + index]!.add(line);
    groups.forEach((group, graphicIndex) => {
      const r = group.rect;
      const contained = contains(table.rect, r, unit * 0.8);
      const separator =
        height(r) <= unit * 0.3 &&
        overlapX(r, table.rect) >= width(table.rect) * 0.8 &&
        ((r[0] >= table.rect[0] - unit * 1.2 && r[2] <= table.rect[2] + unit * 1.2) ||
          groups.some(
            (other) =>
              other !== group &&
              height(other.rect) <= unit * 0.3 &&
              Math.abs(other.rect[0] - r[0]) <= unit * 0.2 &&
              Math.abs(other.rect[2] - r[2]) <= unit * 0.2 &&
              gapY(other.rect, table.rect) <= leading * 1.6 &&
              (overlapY(other.rect, table.rect) > 0 ||
                (r[1] >= table.rect[3] && other.rect[3] <= table.rect[1]) ||
                (other.rect[1] >= table.rect[3] && r[3] <= table.rect[1])),
          )) &&
        width(r) >= width(table.rect) * 0.8 &&
        gapY(r, table.rect) <= leading * 1.6;
      // A connected header rule and column divider has a tall L/T-shaped hull, not the
      // height of a separator. Its native thin strokes can still prove the same cell grid.
      const scaffold =
        contains(table.rect, r, leading * 1.6) &&
        overlapX(r, table.rect) >= width(table.rect) * 0.8 &&
        overlapY(r, table.rect) >= height(table.rect) * 0.8 &&
        group.members.every(
          (member) => height(member) <= unit * 0.3 || width(member) <= unit * 0.3,
        ) &&
        group.members.some(
          (member) => height(member) <= unit * 0.3 && width(member) >= width(table.rect) * 0.8,
        ) &&
        hasVerticalSpan(group.members, height(table.rect) * 0.8, unit);
      if (!contained && !separator && !scaffold) return;
      const enclosure = union(r, table.rect);
      if (
        captions.some((caption) => intersects(caption.rect, enclosure)) ||
        barrierLines.some((line) => !table.labels.has(line) && intersects(line.rect, enclosure))
      ) {
        context.trace?.('unruledTables', 'rejected', 'prose-or-caption-barrier', enclosure);
        return;
      }
      for (const line of table.labels) labels[graphicIndex]!.add(line);
    });
  });
}
