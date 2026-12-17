import { documentCaptionIdentity, type DocumentCaptionIdentity } from './caption-identity.js';
import {
  boundsOf,
  centerX,
  centerY,
  contains,
  height,
  overlapX,
  valid,
  width,
} from './geometry.js';
import { lineLeading, proseLine, sameColumn } from './text.js';
import type { Caption, Line, LocalRuleRect } from './types.js';

export function captionsFromLines(
  lines: readonly Line[],
  unit: number,
  leading: number,
  graphics: readonly LocalRuleRect[],
): { captions: Caption[]; captionLines: ReadonlySet<Line> } {
  const seeds = new Map<Line, DocumentCaptionIdentity>();
  for (const line of lines) {
    const identity = documentCaptionIdentity(line.text);
    if (identity) seeds.set(line, identity);
  }
  if (!seeds.size) return { captions: [], captionLines: new Set<Line>() };
  const proseLeading = lineLeading(
    lines.filter((line) => !seeds.has(line)),
    unit,
  );
  const separators: LocalRuleRect[] = [];
  const enclosures: LocalRuleRect[] = [];
  for (const rect of graphics) {
    if (!valid(rect)) continue;
    if (height(rect) <= unit * 0.3 && width(rect) >= unit * 6) separators.push(rect);
    if (width(rect) >= unit * 3 && height(rect) >= unit * 2) enclosures.push(rect);
  }
  const sameParagraphBaseline = (previous: Line, next: Line, allowIndent = false): boolean => {
    const indent = previous.rect[0] - next.rect[0];
    if (
      Math.abs(previous.fontSize - next.fontSize) > unit * 0.05 ||
      indent < -unit ||
      indent > (allowIndent ? 2 : 1) * unit ||
      !sameColumn(previous.rect, next.rect, unit)
    )
      return false;
    const distance = centerY(previous.rect) - centerY(next.rect);
    const gap = previous.rect[1] - next.rect[3];
    return (
      distance >= unit * 0.7 &&
      distance <= proseLeading * 1.35 &&
      // Native ascent/descent boxes can overlap even on distinct paragraph baselines.
      gap >= -unit * 0.25 &&
      gap <= Math.min(unit * 0.65, proseLeading - height(previous.rect) + unit * 0.25) &&
      !enclosures.some((rect) => contains(rect, previous.rect) !== contains(rect, next.rect))
    );
  };
  const used = new Set<Line>();
  const captions: Caption[] = [];
  for (const [seed, identity] of seeds) {
    // An unpunctuated label followed by a sentence predicate can start a prose paragraph.
    // Require a matching body-text baseline too: the identity alone remains valid for captions.
    const paragraphReference =
      /^\s*(?:fig(?:ure)?\.?|table)\s*\S+(?<![.:：,，])(?:\s*\([^().:：]{1,40}\))?\s+(?:also\s+)?(?:shows?|displays?|illustrates?|summari[sz]es?|presents?|compares?|reports?|describes?|demonstrates?|contains?)\b/iu.test(
        seed.text,
      ) &&
      Math.abs(seed.fontSize - unit) <= unit * 0.05 &&
      lines.some(
        (next) =>
          !seeds.has(next) && proseLine(next, unit) && sameParagraphBaseline(seed, next, true),
      );
    if (paragraphReference) continue;
    // A numbered reference on the next normal paragraph baseline is not a caption lead.
    if (
      lines.some(
        (previous) =>
          !seeds.has(previous) &&
          proseLine(previous, unit) &&
          sameParagraphBaseline(previous, seed, !/[.!?。！？]\s*$/u.test(previous.text)) &&
          (proseLine(seed, unit) ||
            // A short reference can be the final words of an unfinished prose sentence.
            (Math.abs(seed.fontSize - unit) <= unit * 0.05 &&
              !/[.!?。！？]\s*$/u.test(previous.text))),
      )
    )
      continue;
    const parts = [seed];
    used.add(seed);
    let last = seed;
    for (const line of lines) {
      if (line === seed || used.has(line) || seeds.has(line)) continue;
      if (centerY(line.rect) >= centerY(last.rect)) continue;
      const gap = last.rect[1] - line.rect[3];
      if (gap > Math.max(unit * 0.65, leading - height(last.rect) + unit * 0.2)) continue;
      if (gap < -unit * 0.2 || !sameColumn(last.rect, line.rect, unit)) continue;
      // Body prose is commonly only one point larger than a caption; a 15% tolerance crosses
      // that typography boundary and can swallow the paragraph after an otherwise valid caption.
      if (Math.abs(line.fontSize - seed.fontSize) > Math.min(unit, seed.fontSize) * 0.08) continue;
      // A nearby diagram's labels are not caption continuation, even at the same font size.
      if (enclosures.some((rect) => contains(rect, line.rect) && !contains(rect, seed.rect)))
        continue;
      // Caption wrapping cannot cross a table's top rule into its header/cells.
      if (
        separators.some(
          (r) =>
            r[1] >= line.rect[3] - unit * 0.1 &&
            r[3] <= last.rect[1] + unit * 0.1 &&
            overlapX(r, seed.rect) >= Math.min(width(r), width(seed.rect)) * 0.6 &&
            overlapX(r, line.rect) >= Math.min(width(r), width(line.rect)) * 0.6,
        )
      )
        continue;
      // Continuations hang under the label or share its left edge; a paragraph indent is a boundary.
      if (
        Math.abs(line.rect[0] - seed.rect[0]) > unit * 3 &&
        Math.abs(centerX(line.rect) - centerX(seed.rect)) > unit * 2
      )
        continue;
      parts.push(line);
      used.add(line);
      last = line;
    }
    captions.push({
      identity,
      rect: boundsOf(parts, (line) => line.rect),
      text: parts.map((p) => p.text).join('\n'),
    });
  }
  return { captions, captionLines: used };
}

/** Long prose and aligned paragraph rows are barriers, not labels inside a plot. */
export function bodyLines(
  lines: readonly Line[],
  captionLines: ReadonlySet<Line>,
  unit: number,
  leading: number,
): Set<Line> {
  const prose = lines.filter(
    (l) =>
      !captionLines.has(l) &&
      l.fontSize >= unit * 0.85 &&
      l.fontSize <= unit * 1.25 &&
      proseLine(l, unit),
  );
  const barriers = new Set(
    prose.filter(
      (line) =>
        (line.text.length >= 55 && /[.!?。！？,，;；]/u.test(line.text)) ||
        prose.some(
          (other) =>
            other !== line &&
            Math.abs(centerY(other.rect) - centerY(line.rect)) <= leading * 1.6 &&
            Math.abs(centerY(other.rect) - centerY(line.rect)) >= unit * 0.6 &&
            sameColumn(line.rect, other.rect, unit) &&
            Math.abs(line.rect[0] - other.rect[0]) <= unit * 2,
        ),
    ),
  );
  // Short final lines inherit a proved paragraph's typography and line spacing.
  for (const line of lines) {
    if (barriers.has(line) || captionLines.has(line)) continue;
    for (const previous of barriers) {
      const gap = previous.rect[1] - line.rect[3];
      if (
        gap >= -unit * 0.15 &&
        gap <= leading * 0.65 &&
        Math.abs(line.fontSize - previous.fontSize) <= unit * 0.08 &&
        Math.abs(line.rect[0] - previous.rect[0]) <= unit * 2 &&
        sameColumn(line.rect, previous.rect, unit)
      ) {
        barriers.add(line);
        break;
      }
    }
  }
  return barriers;
}
