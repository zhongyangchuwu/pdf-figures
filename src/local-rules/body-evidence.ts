import { contains, gapX, height, intersects, overlapX, overlapY } from './geometry.js';
import { proseLine } from './text.js';
import type { Line, LocalRuleRect, PageTextLayout } from './types.js';

/** An authored algorithm lead and repeated instructions prove text inside a painted frame. */
export function algorithmPanelLines(
  rect: LocalRuleRect,
  layout: PageTextLayout,
  maxFontSizeEm = 1.4,
): readonly Line[] {
  const { lines, captions, unit, algorithmLeads } = layout;
  const enclosed = (line: Line) =>
    line.fontSize <= unit * maxFontSizeEm &&
    contains(rect, line.rect, unit * 0.2) &&
    !captions.some((caption) => intersects(caption.rect, line.rect));
  if (!algorithmLeads.some((line) => rect[3] - line.rect[3] <= unit * 2 && enclosed(line)))
    return [];
  const members = lines.filter(enclosed);
  let numbered = 0;
  let controls = 0;
  for (const line of members) {
    if (/^\d+:\s*\S/u.test(line.text) && ++numbered === 3) return members;
    if (
      /^(?:\d+:\s*)?(?:if|for|while|return|end\s+(?:if|for|while))\b/iu.test(line.text) &&
      ++controls === 3
    )
      return members;
  }
  return [];
}

/** Prove authored panel text and shared definitions against complete painted enclosures. */
export function algorithmPanelLabels(
  boxes: readonly LocalRuleRect[],
  layout: PageTextLayout,
  maxFontSizeEm: number,
  maxGapEm: number,
): Set<Line>[] {
  if (!layout.algorithmLeads.length) return boxes.map(() => new Set<Line>());
  const { lines, captions, captionLines, unit, leading } = layout;
  const labels = boxes.map((rect) => new Set(algorithmPanelLines(rect, layout, maxFontSizeEm)));
  // Shared small-type definitions need authored peers, an explicit reference and an equation.
  labels.forEach((members, index) => {
    if (!members.size) return;
    const box = boxes[index]!;
    boxes.forEach((peer, peerIndex) => {
      if (
        peerIndex === index ||
        !labels[peerIndex]!.size ||
        peer[1] >= box[1] ||
        gapX(box, peer) <= 0 ||
        overlapY(box, peer) < Math.min(height(box), height(peer)) * 0.5
      )
        return;
      const note = lines.filter(
        (line) =>
          line.rect[0] >= box[0] - unit * maxGapEm &&
          line.rect[2] <= box[2] + unit * maxGapEm &&
          line.rect[3] <= box[1] &&
          line.rect[3] >= peer[1] - leading &&
          line.fontSize <= unit * maxFontSizeEm &&
          !captionLines.has(line) &&
          !captions.some((caption) => intersects(caption.rect, line.rect)),
      );
      if (
        !note.some((line) => /\b(?:both|these)\s+algorithms\b/iu.test(line.text)) ||
        !note.some((line) => /[∑∏∫]/u.test(line.text)) ||
        !note.some((line) => /=/u.test(line.text)) ||
        note.some((line) => proseLine(line, unit) && line.fontSize >= unit * 0.95)
      )
        return;
      for (const line of note) members.add(line);
    });
  });
  return labels;
}

function overlapArea(a: LocalRuleRect, b: LocalRuleRect): number {
  return Math.max(0, overlapX(a, b)) * Math.max(0, overlapY(a, b));
}

/** Keep accepted edge tolerance, but never grow label bounds farther into prose or a caption. */
export function expansionBarrier(
  base: LocalRuleRect,
  expanded: LocalRuleRect,
  { captions, barrierLines }: PageTextLayout,
  members: ReadonlySet<Line>,
): 'prose-barrier' | 'caption-barrier' | null {
  if (contains(base, expanded)) return null;
  const growsInto = ({ rect }: { rect: LocalRuleRect }) =>
    overlapArea(expanded, rect) > overlapArea(base, rect);
  if (barrierLines.some((line) => !members.has(line) && growsInto(line))) return 'prose-barrier';
  return captions.some(growsInto) ? 'caption-barrier' : null;
}
