import { expansionBarrier } from './body-evidence.js';
import {
  centerX,
  centerY,
  height,
  intersects,
  contains,
  overlapX,
  overlapY,
  readingOrder,
  union,
  width,
} from './geometry.js';
import { region } from './regions.js';
import { sameColumn } from './text.js';
import type {
  Graphic,
  Line,
  LocalRuleRect,
  LocalRuleRegion,
  PageTextLayout,
  RuleContext,
} from './types.js';

export function figureTextExclusions(
  layout: PageTextLayout,
  graphics: readonly Graphic[],
  objects: readonly LocalRuleRegion[],
  context: RuleContext,
): Set<Line> {
  const { lines, barrierLines, unit } = layout;
  const { enabled, maxGapEm, maxFontSizeEm } = context.profile.rules.graphicLabels;
  // Uncaptioned diagrams exclude their labels, not prose enclosed by a border/background.
  const diagrams = graphics.filter(
    ({ rect, labels }) =>
      width(rect) >= unit * 3 &&
      height(rect) >= unit * 2 &&
      !barrierLines.some((line) => intersects(rect, line.rect) && !labels.has(line)),
  );
  const excluded = new Set<Line>();
  for (const line of lines) {
    if (
      objects.some(
        ({ rect }) =>
          overlapX(rect, line.rect) >= width(line.rect) * 0.5 &&
          overlapY(rect, line.rect) >= height(line.rect) * 0.5,
      ) ||
      (line.fontSize <= unit * maxFontSizeEm &&
        diagrams.some(
          ({ rect, labels }) =>
            (enabled || labels.has(line)) &&
            contains(rect, line.rect, unit * maxGapEm) &&
            !expansionBarrier(rect, union(rect, line.rect), layout, labels),
        ))
    )
      excluded.add(line);
  }
  return excluded;
}

function headingLine(line: Line, lines: readonly Line[], unit: number): boolean {
  if (line.text.length > 120 || /[.!?。！？;；]$/u.test(line.text)) return false;
  const words = line.text.split(/\s+/u).length;
  if (words > 18) return false;
  if (line.fontSize >= unit * 1.25) return true;
  if (
    words > 10 ||
    line.fontSize < unit * 0.95 ||
    !/^(?:\d+(?:\.\d+)*[.)]?|[IVXLCDM]+[.)])\s+\p{L}/u.test(line.text)
  )
    return false;
  // Same-size numbered titles need clearance on both sides of their baseline.
  return !lines.some((other) => {
    const above = other.rect[1] - line.rect[3];
    const below = line.rect[1] - other.rect[3];
    return (
      ((above >= 0 && above < unit * 0.65) || (below >= 0 && below < unit * 0.4)) &&
      sameColumn(line.rect, other.rect, unit)
    );
  });
}

/** Paragraph membership consumes explicit exclusions, with no hidden figure state. */
export function paragraphRegions(
  pageIndex: number,
  layout: PageTextLayout,
  excludedLines: ReadonlySet<Line>,
  firstOrder: number,
): LocalRuleRegion[] {
  const { unit, leading } = layout;
  const lines = layout.lines.filter((line) => !excludedLines.has(line));
  const paragraphs: {
    last: Line;
    text: string;
    heading: boolean;
    rect: LocalRuleRect;
    hanging: boolean;
  }[] = [];
  for (const line of lines) {
    const heading = headingLine(line, lines, unit);
    let match: (typeof paragraphs)[number] | undefined;
    for (const paragraph of paragraphs) {
      if (paragraph.heading !== heading) continue;
      const { last } = paragraph;
      const distance = centerY(last.rect) - centerY(line.rect);
      if (
        distance < unit * 0.55 ||
        distance > leading * 1.65 ||
        last.rect[1] - line.rect[3] >
          Math.max(unit * 0.7, leading - height(last.rect) + unit * 0.35) ||
        Math.abs(last.fontSize - line.fontSize) > unit * 0.12 ||
        !sameColumn(last.rect, line.rect, unit)
      )
        continue;
      const aligned = heading
        ? Math.abs(centerX(last.rect) - centerX(line.rect)) <= unit * 2 ||
          Math.abs(last.rect[0] - line.rect[0]) <= unit
        : line.rect[0] <= paragraph.rect[0] + unit * 0.8 || paragraph.hanging;
      if (!aligned) continue;
      if (match) {
        match = undefined;
        break;
      }
      match = paragraph;
    }
    if (match) {
      const joined =
        /[-\u00ad]$/u.test(match.text) ||
        (/[\u3400-\u9fff]$/u.test(match.text) && /^[\u3400-\u9fff]/u.test(line.text));
      match.text =
        match.text.replace(/\u00ad$/u, '') + (match.text && !joined ? ' ' : '') + line.text;
      match.last = line;
      match.rect = union(match.rect, line.rect);
    } else {
      paragraphs.push({
        last: line,
        text: line.text,
        heading,
        rect: line.rect,
        hanging: !heading && /^(?:[-•*]|\d+[.)])\s/u.test(line.text),
      });
    }
  }
  return paragraphs
    .sort((a, b) => readingOrder(a.rect, b.rect))
    .map((paragraph, index) => {
      const id = `local:${pageIndex}:paragraph:${index}`;
      return {
        ...region(
          id,
          pageIndex,
          paragraph.heading ? 'heading' : 'text',
          paragraph.rect,
          paragraph.text,
        ),
        flow: 'body' as const,
        sourceBlock: { id, order: firstOrder + index },
      };
    });
}
