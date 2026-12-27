import {
  boundsOf,
  centerY,
  contains,
  corridor,
  gapY,
  height,
  intersects,
  overlapY,
  union,
  width,
} from './geometry.js';
import { ruledTableTextGroups } from './ruled-tables.js';
import type { TableTextEvidence } from './table-membership.js';
import { proseLine, textLines } from './text.js';
import type {
  Line,
  LocalFigureText,
  LocalRuleRect,
  PageTextLayout,
  RuleContext,
} from './types.js';

/**
 * Repeated cells can prove a table without painted rules. Reconstruct their whitespace from
 * native chunks, not merged prose lines; require multiple rows and two stable cell starts.
 * Nearby native rules can supply the width of a table with a short centered caption;
 * repeated cells, not the rules alone, must still prove its rows and columns.
 */
export function tableTextGroups(
  layout: PageTextLayout,
  graphics: readonly LocalRuleRect[],
  context: RuleContext,
): TableTextEvidence[] {
  const { lines, captions, barriers, unit, leading } = layout;
  if (!captions.some((caption) => caption.identity.kind === 'table')) return [];
  const groups = ruledTableTextGroups(graphics, layout, context);
  const { minRows, minColumns, enabled } = context.profile.rules.unruledTables;
  if (!enabled) return groups;
  const cells = textLines(
    lines.flatMap((line) => line.chunks.filter((chunk) => chunk.fontSize >= unit * 0.85)),
    unit,
    unit * 0.75,
  );
  const paragraphLines = lines.filter((line) => barriers.has(line) || proseLine(line, unit));
  const chunkLines = new Map<LocalFigureText, Line>();
  for (const line of lines) for (const chunk of line.chunks) chunkLines.set(chunk, line);
  for (const caption of captions) {
    if (caption.identity.kind !== 'table') continue;
    let left = caption.rect[0] - unit * 3;
    let right = caption.rect[2] + unit * 3;
    // Use the closest native separator, not a farther page header spanning another column.
    // This only widens the search; repeated cells must still prove membership.
    let nativeDistance = Infinity;
    let nativeLeft = left;
    let nativeRight = right;
    for (const rule of graphics) {
      const distance = gapY(rule, caption.rect);
      if (
        height(rule) > unit * 0.3 ||
        rule[0] > caption.rect[0] ||
        rule[2] < caption.rect[2] ||
        distance > leading * 1.6
      )
        continue;
      if (distance < nativeDistance) {
        nativeDistance = distance;
        nativeLeft = rule[0];
        nativeRight = rule[2];
      } else if (distance === nativeDistance) {
        nativeLeft = Math.min(nativeLeft, rule[0]);
        nativeRight = Math.max(nativeRight, rule[2]);
      }
    }
    left = Math.min(left, nativeLeft);
    right = Math.max(right, nativeRight);
    for (const other of captions) {
      if (other === caption || overlapY(other.rect, caption.rect) <= 0) continue;
      if (other.rect[2] < caption.rect[0]) left = Math.max(left, other.rect[2] + unit * 0.5);
      if (other.rect[0] > caption.rect[2]) right = Math.min(right, other.rect[0] - unit * 0.5);
    }
    const rows: { cells: Line[]; rect: LocalRuleRect }[] = [];
    for (const cell of cells) {
      if (
        cell.rect[0] < left ||
        cell.rect[2] > right ||
        captions.some((other) => intersects(other.rect, cell.rect))
      )
        continue;
      const last = rows[rows.length - 1];
      if (last && Math.abs(centerY(last.cells[0]!.rect) - centerY(cell.rect)) <= unit * 0.4) {
        last.cells.push(cell);
        last.rect = union(last.rect, cell.rect);
      } else rows.push({ cells: [cell], rect: cell.rect });
    }
    const grid = rows.filter(
      ({ cells, rect }) =>
        cells.length >= minColumns &&
        cells.some((cell) => !proseLine(cell, unit)) &&
        cells.some((cell) => cell.rect[0] - rect[0] >= unit * 2.5),
    );
    const columns: { x: number; rows: Set<(typeof rows)[number]> }[] = [];
    for (const row of grid) {
      for (const cell of row.cells) {
        let column = columns.find(
          (candidate) => Math.abs(candidate.x - cell.rect[0]) <= unit * 0.6,
        );
        if (!column) {
          column = { x: cell.rect[0], rows: new Set() };
          columns.push(column);
        }
        column.rows.add(row);
      }
    }
    const stable = columns.filter((column) => column.rows.size >= minRows);
    const supported = grid.filter((row) => {
      let needed = minColumns;
      return stable.some((column) => column.rows.has(row) && --needed <= 0);
    });
    if (stable.length < minColumns || supported.length < minRows) {
      context.trace?.(
        'unruledTables',
        'rejected',
        stable.length < minColumns ? 'missing-stable-columns' : 'missing-repeated-rows',
        caption.rect,
      );
    }
    const chains: (typeof rows)[] = [];
    for (const row of supported) {
      const chain = chains[chains.length - 1];
      const previous = chain?.[chain.length - 1];
      if (!previous || !chain || gapY(previous.rect, row.rect) > leading * 2.2) {
        chains.push([row]);
        continue;
      }
      const passage = corridor(previous.rect, row.rect);
      // Subscripts extend a member's source line into the gap without becoming barriers.
      if (
        captions.some((other) => intersects(other.rect, passage)) ||
        paragraphLines.some(
          (line) =>
            intersects(line.rect, passage) &&
            !row.cells.some((cell) =>
              cell.chunks.some((chunk) => chunkLines.get(chunk) === line),
            ) &&
            !previous.cells.some((cell) =>
              cell.chunks.some((chunk) => chunkLines.get(chunk) === line),
            ),
        )
      ) {
        context.trace?.('unruledTables', 'rejected', 'prose-or-caption-barrier', passage);
        chains.push([row]);
      } else chain.push(row);
    }
    for (const chain of chains) {
      if (chain.length < minRows) continue;
      let rect = boundsOf(chain, (row) => row.rect);
      context.trace?.('unruledTables', 'candidate', 'repeated-cell-grid', rect);
      const passage = corridor(caption.rect, rect);
      if (
        gapY(caption.rect, rect) > leading * 6 ||
        intersects(caption.rect, rect) ||
        captions.some(
          (other) =>
            other !== caption && (intersects(other.rect, rect) || intersects(other.rect, passage)),
        )
      )
        continue;
      const members = new Set(chain.flatMap((row) => row.cells));
      // Include adjacent headers and full-width numeric rows, but never an ordinary paragraph.
      // A lexical header needs a real separator between it and the established cell grid.
      for (const { cells: row, rect: rowRect } of rows) {
        if (gapY(rowRect, rect) > leading * 1.6) continue;
        const aligned = row.some((cell) =>
          stable.some((column) => Math.abs(column.x - cell.rect[0]) <= unit * 0.6),
        );
        const header =
          rowRect[1] >= rect[3] - unit * 0.1 &&
          row.every(
            (cell) => !proseLine(cell, unit) || Math.abs(cell.fontSize - unit) <= unit * 0.08,
          ) &&
          graphics.some(
            (rule) =>
              height(rule) <= unit * 0.3 &&
              rule[0] >= left &&
              rule[2] <= right &&
              width(rule) >= width(rect) * 0.8 &&
              intersects(rule, corridor(rowRect, rect)),
          );
        if (
          !contains(rect, rowRect, unit * 0.1) &&
          !(aligned && row.every((cell) => !proseLine(cell, unit))) &&
          !header
        )
          continue;
        const expanded = union(rect, rowRect);
        if (captions.some((other) => intersects(other.rect, expanded))) continue;
        for (const cell of row) members.add(cell);
      }
      rect = boundsOf(members, (cell) => cell.rect);
      const labels = new Set<Line>();
      for (const cell of members)
        for (const chunk of cell.chunks) labels.add(chunkLines.get(chunk)!);
      for (const line of lines)
        if (line.fontSize < unit * 0.85 && contains(rect, line.rect, unit * 0.8)) labels.add(line);
      const bodyPassage = corridor(caption.rect, rect);
      if (
        paragraphLines.some(
          (line) =>
            !labels.has(line) &&
            (intersects(line.rect, rect) || intersects(line.rect, bodyPassage)),
        )
      ) {
        context.trace?.('unruledTables', 'rejected', 'prose-barrier', rect);
        continue;
      }
      rect = boundsOf(labels, (line) => line.rect, rect);
      // A whitespace grid that shares table rows cannot bridge a proved outer rule
      // into a neighboring column. Discard the contradicted proposal before banding.
      if (
        groups.some((table) => {
          if (!table.ruleBounded || contains(table.rect, rect)) return false;
          for (const line of labels) if (table.labels.has(line)) return true;
          return false;
        })
      ) {
        context.trace?.('unruledTables', 'rejected', 'crosses-proved-table-boundary', rect);
        continue;
      }
      context.trace?.('unruledTables', 'accepted', 'caption-bounded-cells', rect);
      groups.push({ rect, labels });
    }
  }
  return groups;
}
