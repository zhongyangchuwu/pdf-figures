import type { DocumentRect } from '../contracts.js';
import {
  boundsOf, centerX, centerY, contains, gapY, height, median, overlapX, overlapY, union, valid, width,
} from '../local-rules/geometry.js';
import {
  adjacency, captionParts, covered, inflate, inlineRuns, isHorizontalRule, nearX,
  separates, textBands, type BodyLayout, type TextBand,
} from './body-geometry.js';
import type { BodyCandidate, CaptionCandidate, CaptionPart, VisualDetection } from './types.js';

type Rect = DocumentRect;
export interface TableExtent {
  readonly rect: Rect;
  readonly strength: number;
}

const cachedRules = new WeakMap<BodyLayout, readonly Rect[]>();

function tableRules(layout: BodyLayout): readonly Rect[] {
  const cached = cachedRules.get(layout);
  if (cached) return cached;
  const { unit, graphics } = layout;
  const order = graphics.filter((r) => height(r) <= unit * 0.28 && width(r) >= unit * 0.45)
    .sort((a, b) => centerY(b) - centerY(a) || a[0] - b[0]);
  const rules: Rect[] = [];
  for (let i = 0; i < order.length;) {
    const first = order[i]!;
    const y = centerY(first);
    let end = i + 1;
    while (end < order.length && y - centerY(order[end]!) <= unit * 0.15) end++;
    const row = order.slice(i, end).sort((a, b) => a[0] - b[0]);
    i = end;
    let run = row[0]!;
    for (let j = 1; j < row.length; j++) {
      const next = row[j]!;
      if (next[0] <= run[2] + unit * 0.4) run = union(run, next);
      else {
        if (isHorizontalRule(run, unit)) rules.push(run);
        run = next;
      }
    }
    if (isHorizontalRule(run, unit)) rules.push(run);
  }
  cachedRules.set(layout, rules);
  return rules;
}

/** A scale printed outside the grid is part of the table, not a caption wrap. */
export function isUnitLine(text: string): boolean {
  const value = text.normalize('NFKC').replace(/\s+/gu, '');
  return /^(?:units?|单位|單位)[:=][\p{L}\p{N}°%‰$¥€./·^×+−()⁻-]{1,24}$/iu.test(value) ||
    /^(?:\((?:[%‰]|[μµkcmnMG]?(?:s|m|g|Hz|W|V|A|Pa|J|L|B)|°[CF])\)|\[[%‰]\])$/u.test(value);
}

function includeUnit(rect: Rect, rules: readonly Rect[], layout: BodyLayout, exclusions: readonly Rect[]): Rect {
  const { unit } = layout;
  const top = rules.find(r => Math.abs(r[3] - rect[3]) <= unit * 0.8);
  if (!top) return rect;
  const above = layout.text.filter(({ rect: r }) => r[1] >= top[3] - unit * 0.2 && r[1] <= top[3] + unit &&
    overlapX(r, rect) > 0);
  const row = textBands(above, unit).at(-1);
  if (!row || row.rect[0] < rect[0] || row.rect[2] > rect[2] || row.rect[3] <= rect[3] ||
      !isUnitLine(row.chunks.map(c => c.text).join(' ')) ||
      exclusions.some(r => covered(r, union(rect, row.rect)) > 0.12)) return rect;
  return union(rect, row.rect);
}

/** A local rule confirms the visual envelope where cell alignment alone is ambiguous. */
export function tableOuterEdges(
  rect: Rect, layout: BodyLayout, guides: readonly Rect[], exclusions: readonly Rect[], prose: readonly Rect[],
): Rect {
  const { unit } = layout;
  const guide = guides.find((r) => covered(r, rect) >= 0.74 && covered(rect, r) >= 0.74);
  // Native ruled grids also need their unit, even without a visual guide.
  const rules = tableRules(layout).filter((r) => overlapX(r, rect) >= width(rect) * 0.86);
  if (!guide) return includeUnit(rect, rules, layout, exclusions);
  // The same final row may win as either a cell envelope or a ruled grid
  // after a subpixel renderer change. Prefer the measured closing stroke
  // when both outer rules span exactly the same columns and the gap is blank.
  const spansGrid = (r: Rect) => Math.abs(r[0] - rect[0]) <= unit * 0.4 && Math.abs(r[2] - rect[2]) <= unit * 0.4;
  if (rules.some(r => spansGrid(r) && Math.abs(r[3] - rect[3]) <= unit * 0.75)) {
    const closing = rules.find(r => spansGrid(r) && r[3] < rect[1] && rect[1] - r[1] <= unit &&
      Math.abs(r[1] - guide[1]) <= unit * 0.65);
    if (closing && !layout.text.some(({ rect: r }) => centerY(r) < rect[1] &&
        centerY(r) >= closing[1] && overlapX(r, rect) > 0)) rect = union(rect, closing);
  }
  for (const rule of rules) {
    if (rule[1] > rect[1] + unit * 0.45 && rule[1] - rect[1] <= unit * 2.4 &&
        Math.abs(rule[1] - guide[1]) <= unit * 0.8 &&
        prose.some((r) => r[3] < rule[1] && covered(r, rect) > 0.36))
      rect = [rect[0], rule[1], rect[2], rect[3]];
    if (rule[3] <= rect[3] + unit * 0.45 || rule[3] - rect[3] > unit * 2.4 ||
        Math.abs(rule[3] - guide[3]) > unit * 0.8) continue;
    const expanded: Rect = [rect[0], rect[1], rect[2], rule[3]];
    const header: Rect = [rect[0], rect[3], rect[2], rule[3]];
    if (!exclusions.some((r) => covered(r, expanded) > 0.16) &&
        !prose.some((r) => covered(r, header) > 0.4) &&
        layout.text.some(({ rect: r }) => covered(r, header) > 0.45))
      rect = expanded;
  }
  return includeUnit(rect, rules, layout, exclusions);
}

interface CellRow extends TextBand {
  readonly cells: readonly TextBand[];
}

function cellRows(layout: BodyLayout, region: Rect, exclusions: readonly Rect[]): CellRow[] {
  const local = layout.text.filter(({ rect }) => covered(rect, region) >= 0.72 &&
    !exclusions.some((exclusion) => covered(rect, exclusion) >= 0.36));
  return textBands(local, layout.unit).map((band) => ({
    ...band, cells: inlineRuns(band, layout.unit * 0.88),
  }));
}

function tableCells(rows: readonly CellRow[], unit: number): number[] {
  // Count recurring left, center or right alignments in distinct rows. A prose column by
  // itself, hanging footnotes and isolated superscripts cannot establish a cell column.
  const votes = new Map<number, Set<CellRow>>();
  for (const row of rows) {
    if (row.cells.length < 2) continue;
    for (const { rect, chunks } of row.cells) {
      if (width(rect) > unit * 16 || chunks.every(({ text }) => /^\p{P}+$/u.test(text.trim()))) continue;
      for (const x of [rect[0], centerX(rect), rect[2]]) {
        const key = Math.round(x / (unit * 0.5));
        let voter = votes.get(key);
        if (!voter) votes.set(key, voter = new Set());
        voter.add(row);
      }
    }
  }
  const minRows = Math.max(2, Math.min(4, Math.ceil(rows.length * 0.3)));
  const positions: number[] = [];
  for (const [key] of [...votes].filter(([, voters]) => voters.size >= minRows)
    .sort((a, b) => b[1].size - a[1].size)) {
    const x = key * unit * 0.5;
    if (positions.every((other) => Math.abs(x - other) > unit * 2)) positions.push(x);
  }
  return positions;
}

function structured(row: CellRow, x: readonly number[], unit: number): boolean {
  // Distinct cells must support the alignments, not just two sides of one cell.
  let matched = 0;
  for (const cell of row.cells) {
    if (x.some((position) => nearX(cell.rect, position, unit))) matched++;
    if (matched >= 2) return true;
  }
  return false;
}

/** A diagram above a ruled grid can make the whole table look like a
 * figure. Require aligned rules, repeated cells and a terminal rule before
 * admitting the visual envelope under a table heading. */
export function illustratedTable(rect: Rect, layout: BodyLayout): boolean {
  const { unit } = layout;
  const rules = tableRules(layout).filter(r => overlapX(r, rect) >= width(rect) * 0.8 &&
    width(r) <= width(rect) * 1.15 && centerY(r) <= rect[3] + unit * 0.5 && centerY(r) >= rect[1] - unit * 0.5);
  const top = rules[0], bottom = rules.at(-1);
  if (!top || !bottom || gapY(top, bottom) < unit * 2.1 ||
      Math.abs(bottom[1] - rect[1]) > unit * 1.5) return false;
  const rows = cellRows(layout, union(top, bottom), []);
  const columns = tableCells(rows, unit);
  return rows.filter(row => structured(row, columns, unit)).length >= 2;
}

/** Native table proposals do not need a visual detection; a complete repeated grid is evidence. */
export function ruledTables(
  layout: BodyLayout, anchors: readonly Rect[], exclusions: readonly Rect[], seeds: readonly Rect[],
): TableExtent[] {
  const { unit } = layout;
  const rules = tableRules(layout);
  const candidates: TableExtent[] = [];
  for (let i = 0; i < rules.length; i++) {
    const top = rules[i]!;
    for (let j = i + 1; j < rules.length; j++) {
      const bottom = rules[j]!;
      if (gapY(top, bottom) > height(layout.view) * 0.87) break;
      if (gapY(top, bottom) < unit * 2.1 ||
          Math.min(width(top), width(bottom)) < Math.max(width(top), width(bottom)) * 0.77 ||
          overlapX(top, bottom) < Math.min(width(top), width(bottom)) * 0.92) continue;
      const frame = union(top, bottom);
      if (exclusions.some((r) => covered(r, frame) > 0.18) ||
          !anchors.some((r) => adjacency(frame, r, layout, true) > 0.4 &&
            !separates(frame, r, exclusions, unit))) continue;
      const rows = cellRows(layout, inflate(frame, unit * 0.25, 0), exclusions);
      if (rows.length < 3) continue;
      const columns = tableCells(rows, unit);
      const aligned = rows.filter((row) => structured(row, columns, unit));
      if (aligned.length < 3) continue;
      const supported = seeds.some((seed) => covered(seed, frame) >= 0.65 || covered(frame, seed) >= 0.78);
      const middle = rules.slice(i + 1, j).some((rule) => overlapX(rule, frame) >= width(frame) * 0.68 &&
        gapY(top, rule) > unit * 0.7 && gapY(bottom, rule) > unit * 0.7);
      const first = rows[0]!;
      const last = rows[rows.length - 1]!;
      // A matching pair of rules must bound actual content, not span a detached paragraph.
      if (gapY(top, first.rect) > unit * 2.5 || gapY(bottom, last.rect) > unit * 2.5) continue;
      let separator = false;
      for (let k = 1; k < rows.length; k++) {
        if (gapY(rows[k - 1]!.rect, rows[k]!.rect) > unit * 4.0) {
          separator = true;
          break;
        }
      }
      if (separator) continue;
      const ink = boundsOf(rows, (row) => row.rect, frame);
      candidates.push({ rect: ink, strength: middle || supported ? 0.94 : 0.88 });
    }
  }
  // Suppress the header or subtotal subframe when the complete frame shares its columns.
  return candidates.filter((candidate) => !candidates.some((outer) => outer !== candidate &&
    height(outer.rect) > height(candidate.rect) + unit && contains(outer.rect, candidate.rect, unit * 0.25) &&
    width(candidate.rect) >= width(outer.rect) * 0.88));
}

/** Fine adjustment to a visual or native table; only extend through supported cell rows. */
export function tableGrid(
  seed: Rect, layout: BodyLayout, exclusions: readonly Rect[],
): TableExtent | undefined {
  const { unit } = layout;
  const rows = cellRows(layout, inflate(seed, unit * 2.3, unit * 3.2), exclusions);
  const inside = rows.filter((row) => overlapY(row.rect, seed) > 0 && overlapX(row.rect, seed) > 0);
  if (inside.length < 3) return;
  const columns = tableCells(inside, unit);
  const supported = inside.filter((row) => structured(row, columns, unit));
  if (supported.length < 3 || supported.length / inside.length < 0.32) return;

  let first = rows.indexOf(supported[0]!);
  let last = rows.indexOf(supported[supported.length - 1]!);
  // Wrapped headings and multi-line cells are licensed only beside the grid and along its columns.
  const grid = boundsOf(supported, (row) => row.rect);
  const leading = median(inside.slice(1).map((row, i) =>
    centerY(inside[i]!.rect) - centerY(row.rect)), unit * 1.2);
  const attached = (row: CellRow, neighbor: CellRow): boolean =>
    gapY(row.rect, neighbor.rect) <= Math.min(unit * 2.0, leading * 1.15) &&
    Math.abs(centerY(row.rect) - centerY(neighbor.rect)) <= Math.max(unit * 1.4, leading * 1.65) &&
    (structured(row, columns, unit) || (overlapY(row.rect, seed) > 0 &&
      width(row.rect) < width(grid) * 0.84 && row.cells.some((cell) =>
        columns.some((x) => nearX(cell.rect, x, unit))))) &&
    !separates(row.rect, neighbor.rect, exclusions, unit);
  while (first > 0 && attached(rows[first - 1]!, rows[first]!)) first--;
  while (last + 1 < rows.length && attached(rows[last + 1]!, rows[last]!)) last++;
  // A wide unrelated paragraph in a core band cannot pull the body toward the next column.
  const used = rows.slice(first, last + 1).filter((row) =>
    row.rect[0] >= grid[0] - unit * 2 && row.rect[2] <= grid[2] + unit * 2);
  if (used.length < 3) return;
  let rect = boundsOf(used, (row) => row.rect);
  for (const rule of tableRules(layout)) {
    if (overlapX(rule, rect) >= width(rect) * 0.77 &&
        rule[0] >= rect[0] - unit * 2.4 && rule[2] <= rect[2] + unit * 2.4 &&
        gapY(rule, rect) <= unit * 1.55 &&
        !exclusions.some((r) => covered(r, union(rule, rect)) > 0.14)) rect = union(rect, rule);
  }
  if (covered(seed, rect) < 0.48 || width(rect) < width(seed) * 0.67 ||
      exclusions.some((r) => covered(r, rect) > 0.18)) return;
  return { rect, strength: supported.length >= 5 ? 0.83 : 0.79 };
}

const NOTE_LEAD = /^(?:notes?\s*[:.：]|sources?\s*[:.：]|abbreviations?\s*[:.：]|values?\s+(?:are|represent|express|denote)\b|[附备說说]?注\s*[:：.]|(?:数据来源|资料来源|来源)\s*[:：]|(?:\*+|[†‡]+|[a-z][.)]|\([a-z\d]+\))\s)/iu;
const TEST_NOTE_LEAD = /^(?:all\s+)?(?:associations|comparisons|correlations|differences)\s+were\s+tested\s+(?:by|using|with)\b/iu;
const ABBREVIATION_ENTRY = /^[A-Z][a-z]*[A-Z\d][A-Za-z\d-]*(?:\s*\([^;)]{1,24}\))?[,=:]\s+\p{L}/u;

function hasNoteGlossary(value: string, atStart: boolean): boolean {
  let entries = 0;
  for (const entry of value.split(';')) {
    if (ABBREVIATION_ENTRY.test(entry.trimStart())) {
      if (++entries === 2) return true;
    } else if (atStart) return false;
  }
  return false;
}

function noteLineText({ chunks }: TextBand, unit: number): string {
  return chunks.reduce((line, run, i) => {
    const gap = i ? run.rect[0] - chunks[i - 1]!.rect[2] : 0;
    return line + (i && gap > unit * 0.08 ? ' ' : '') + run.text.trim();
  }, '');
}

/** Select PDF-backed note lines beneath one chosen table; never return model pixels as text regions. */
export function tableNotes(
  layout: BodyLayout, body: BodyCandidate, captions: readonly CaptionCandidate[], visual: readonly VisualDetection[],
): CaptionPart[] {
  const detections = visual.filter((item) => item.kind === 'table-footnote' && item.score >= 0.55 && valid(item.rect));
  if (!detections.length) return [];
  const { into, out, unit, text } = layout;
  const rect = into(body.rect);
  const barriers = captions.flatMap((caption) => captionParts(caption).map((part) => into(part.rect)));
  for (const item of visual) {
    if ((item.kind !== 'table' && item.kind !== 'figure') || item.score < 0.45 || !valid(item.rect)) continue;
    const r = into(item.rect);
    if (covered(r, rect) < 0.55 && covered(rect, r) < 0.55) barriers.push(r);
  }
  const blocks: CaptionPart[] = [];
  for (const item of detections.sort((a, b) => b.score - a.score)) {
    const note = into(item.rect);
    const noteHeight = height(note);
    const tall = noteHeight > unit * 7.5;
    if (note[3] > rect[1] + unit * 0.55 || gapY(rect, note) > unit * 1.55 ||
        noteHeight > unit * 10 || (tall && item.score < 0.75) || width(note) < unit * 3 ||
        overlapX(note, rect) < width(note) * 0.86 || separates(rect, note, barriers, unit)) continue;

    const room = inflate(note, unit * 0.3);
    const lines = textBands(text.filter(({ rect: r }) => r[3] <= rect[1] &&
      covered(r, room) >= 0.8 && overlapX(r, rect) >= width(r) * 0.92 &&
      !barriers.some((barrier) => covered(r, barrier) > 0.25)), unit)
      .flatMap((line) => inlineRuns(line, unit * 0.8));
    const first = lines[0];
    if (!first || gapY(rect, first.rect) > unit * 1.7) continue;
    const lead = first.chunks[0]!;
    const next = first.chunks[1];
    const leading = lead.text.trim();
    const marked = NOTE_LEAD.test(leading) || /^\p{Lu}{2,}\s*[:,=]/u.test(leading) ||
      (next && /^[a-z\d*†‡]$/ui.test(lead.text.trim()) && next.fontSize > lead.fontSize * 1.12 &&
        centerY(lead.rect) - centerY(next.rect) >= unit * 0.18);
    let needsGlossary = false;
    if (!marked) {
      if (item.score < 0.75) continue;
      const smallerThanBody = !tall && lead.fontSize <= 0.91 *
        median(text.filter(({ rect: r }) => covered(r, rect) >= 0.9).map((r) => r.fontSize), unit);
      if (!smallerThanBody) {
        // Test descriptions can be ordinary methods prose. Here they must
        // lead an actual abbreviation glossary inside the same detection.
        if (!TEST_NOTE_LEAD.test(noteLineText(first, unit))) continue;
        needsGlossary = true;
      }
    }
    let last = first;
    let strictTail = tall || needsGlossary;
    const used = [first];
    for (let i = 1; i < lines.length; i++) {
      const row = lines[i]!;
      const gap = gapY(last.rect, row.rect);
      if (overlapY(last.rect, row.rect) > unit * 0.3 ||
          Math.abs(row.rect[0] - first.rect[0]) > unit * 1.45 ||
          Math.abs(row.chunks[0]!.fontSize - last.chunks[0]!.fontSize) > unit * 0.4 ||
          separates(last.rect, row.rect, barriers, unit)) break;
      // A detached key can follow a finished note paragraph. Do not extend
      // the larger gap (or the tail of a newly admitted long note) into prose.
      const detached = gap > unit * 0.68;
      const paragraphEnd = (detached || strictTail) &&
        width(last.rect) < width(note) * 0.75 && /[.!?。]\s*$/u.test(last.chunks.at(-1)!.text);
      if (detached || paragraphEnd) {
        if (gap > unit || !paragraphEnd || !hasNoteGlossary(noteLineText(row, unit), true)) break;
        strictTail = true;
      }
      used.push(row);
      last = row;
    }
    const bounds = boundsOf(used, (row) => row.rect);
    if (blocks.some((part) => covered(bounds, part.rect) > 0.55 || covered(part.rect, bounds) > 0.55)) continue;
    const linesText = used.map((row) => noteLineText(row, unit));
    if (needsGlossary && !linesText.some((value) => hasNoteGlossary(value, false))) continue;
    blocks.push({ rect: bounds, text: linesText.join('\n') });
  }
  return blocks.sort((a, b) => b.rect[3] - a.rect[3]).map(({ rect, text }) => ({ rect: out(rect), text }));
}
