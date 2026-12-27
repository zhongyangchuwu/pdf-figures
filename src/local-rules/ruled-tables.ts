import { algorithmPanelLines } from './body-evidence.js';
import { centerY, contains, corridor, gapY, height, intersects, union, width } from './geometry.js';
import type { TableTextEvidence } from './table-membership.js';
import { textLines } from './text.js';
import type { ComponentLink, Line, LocalRuleRect, PageTextLayout, RuleContext } from './types.js';

/** A drawn row edge can be emitted as abutting strokes, one for each column. */
function horizontalRules(graphics: readonly LocalRuleRect[], unit: number): LocalRuleRect[] {
  const levels: LocalRuleRect[][] = [];
  for (const rect of graphics) {
    if (height(rect) > unit * 0.3 || width(rect) < unit) continue;
    const level = levels[levels.length - 1];
    if (level && Math.abs(centerY(level[0]!) - centerY(rect)) <= unit * 0.2) level.push(rect);
    else levels.push([rect]);
  }
  const rules: LocalRuleRect[] = [];
  for (const level of levels) {
    level.sort((a, b) => a[0] - b[0]);
    let run = level[0]!;
    for (let i = 1; i < level.length; i++) {
      const rect = level[i]!;
      if (rect[0] <= run[2] + unit * 0.2) run = union(run, rect);
      else {
        if (width(run) >= unit * 5) rules.push(run);
        run = rect;
      }
    }
    if (width(run) >= unit * 5) rules.push(run);
  }
  return rules;
}

function ruledSection(
  a: LocalRuleRect,
  b: LocalRuleRect,
  { lines, unit, leading }: PageTextLayout,
  minColumns: number,
): { lines: Line[]; supportedRows: number } | undefined {
  const band = corridor(a, b);
  const inkSlack = unit * 0.2;
  const maxEmptyGap = leading + inkSlack;
  const members: Line[] = [];
  let bottom = band[3];
  for (const line of lines) {
    const rect = line.rect;
    if (rect[3] < band[1]) break;
    if (!intersects(band, rect) || centerY(rect) < band[1] || centerY(rect) > band[3]) continue;
    // No full-width prose crossing the table edge and no blank run between populated bands.
    if (!contains(band, rect, inkSlack) || bottom - rect[3] > maxEmptyGap) return;
    members.push(line);
    bottom = Math.min(bottom, rect[1]);
  }
  if (!members.length || bottom - band[1] > maxEmptyGap) return;

  // Use all native sizes inside the drawn bounds. Gutter whitespace must persist over
  // the section, so a wrapped lexical cell is valid but prose bridging columns is not.
  const cellGap = unit * 0.75;
  const cells = textLines(members.flatMap((line) => line.chunks), unit, cellGap);
  const starts: number[] = [];
  let right = -Infinity;
  for (const { rect } of [...cells].sort((x, y) => x.rect[0] - y.rect[0])) {
    if (rect[0] - right > cellGap) starts.push(rect[0]);
    right = Math.max(right, rect[2]);
  }
  if (starts.length < minColumns) return;
  const occupied = new Set<number>();
  let supportedRows = 0;
  let baseline = Infinity;
  for (const { rect } of cells) {
    const y = centerY(rect);
    if (Math.abs(baseline - y) > unit * 0.4) {
      if (occupied.size >= minColumns) supportedRows++;
      occupied.clear();
      baseline = y;
    }
    const nextColumn = starts.findIndex((x) => x > rect[0]);
    occupied.add(nextColumn === -1 ? starts.length - 1 : nextColumn - 1);
  }
  if (occupied.size >= minColumns) supportedRows++;
  return { lines: members, supportedRows };
}

/** Recover only the nearest rule-bounded grid, optionally preceded by a ruled header. */
export function ruledTableTextGroups(
  graphics: readonly LocalRuleRect[],
  layout: PageTextLayout,
  context: RuleContext,
): TableTextEvidence[] {
  const { enabled, endpointToleranceEm } = context.profile.rules.ruledTables;
  const groups: TableTextEvidence[] = [];
  if (!enabled) return groups;
  const { minRows, minColumns } = context.profile.rules.unruledTables;
  const { captions, unit, leading, barrierLines } = layout;
  const rules = horizontalRules(graphics, unit);
  if (rules.length < 2) return groups;
  const tolerance = unit * endpointToleranceEm;
  for (const caption of captions) {
    if (caption.identity.kind !== 'table') continue;
    let above = -1;
    let below = -1;
    for (let i = 0; i < rules.length; i++) {
      const r = rules[i]!;
      if (r[3] < caption.rect[1] - leading * 1.6) break;
      if (r[0] > caption.rect[0] || r[2] < caption.rect[2]) continue;
      if (r[1] >= caption.rect[3] && gapY(r, caption.rect) <= leading * 1.6) above = i;
      if (r[3] <= caption.rect[1]) {
        below = i;
        break;
      }
    }
    for (const direction of [-1, 1]) {
      const index = direction === -1 ? above : below;
      if (index === -1) continue;
      const first = rules[index]!;
      const passage = corridor(first, caption.rect);
      if (
        captions.some((other) => other !== caption && intersects(other.rect, passage)) ||
        barrierLines.some((line) => intersects(line.rect, passage))
      )
        continue;
      let edge = first;
      let header: Line[] | undefined;
      let body: Line[] | undefined;
      let rect = first;
      for (let i = index + direction; i >= 0 && i < rules.length; i += direction) {
        const rule = rules[i]!;
        if (Math.abs(rule[0] - first[0]) > tolerance || Math.abs(rule[2] - first[2]) > tolerance)
          continue;
        const enclosure = union(first, rule);
        if (captions.some((other) => intersects(other.rect, enclosure))) break;
        const short = gapY(edge, rule) <= leading * minRows;
        if (body && !short) break;
        const section = ruledSection(edge, rule, layout, minColumns);
        if (!section?.supportedRows) break;
        if (section.supportedRows >= minRows) {
          if (body) break;
          body = section.lines;
        } else {
          // A short section may be a header only above the data, regardless of
          // caption direction. Do not step across a short section below the grid.
          if (!short || (direction === 1 ? body || header : !body)) break;
          header = section.lines;
        }
        rect = enclosure;
        edge = rule;
        if (body && (direction === 1 || header)) break;
      }
      if (body) {
        const labels = new Set(body);
        if (header) for (const line of header) labels.add(line);
        groups.push({ rect, labels, ruleBounded: true });
        context.trace?.('ruledTables', 'accepted', 'repeated-cells-within-native-rules', rect);
      }
    }
  }
  return groups;
}

/** Independent link proposals; shared assembly alone owns component joining. */
export function ruledTableLinks(
  boxes: readonly LocalRuleRect[],
  labels: readonly ReadonlySet<Line>[],
  layout: PageTextLayout,
  context: RuleContext,
  tables: readonly TableTextEvidence[],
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
      if (
        tables.some(
          (table) =>
            table.ruleBounded && intersects(table.rect, enclosure) && !contains(table.rect, enclosure),
        )
      ) {
        trace?.('ruledTables', 'rejected', 'crosses-proved-table-edge', enclosure);
        continue;
      }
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
