import { captionCandidates } from './captions.js';
import { subjectAdmission } from './admission.js';
import { bodyCandidates } from './bodies.js';
import { tableNotes } from './body-tables.js';
import { adjacency, bodyLayout, covered, inflate } from './body-geometry.js';
import { assignPairs, crossesLane } from './pair-assignment.js';
import type { PageLink, PairOption } from './pair-assignment.js';
import type { DocumentRect } from '../contracts.js';
import { boundsOf, contains, gapY, overlapX, union, width } from '../local-rules/geometry.js';
import type { PdfFigure } from '../index.js';
import type { LocalFigurePage } from '../local-rules/types.js';
import type { BodyCandidate, CaptionCandidate, V3Figure, VisualDetection } from './types.js';

interface Proposal extends PairOption, PageLink {
  readonly caption: CaptionCandidate;
  readonly body: BodyCandidate;
}

const coversSmaller = (a: DocumentRect, b: DocumentRect): number => Math.max(covered(a, b), covered(b, a));

function sameCaption(a: CaptionCandidate, b: CaptionCandidate): boolean {
  if (a.kind !== b.kind || a.label !== b.label) return false;
  return coversSmaller(a.rect, b.rect) >= 0.6 ||
    a.parts.some((part) => b.parts.some((other) => coversSmaller(part.rect, other.rect) >= 0.6));
}

function groupCaptions(captions: readonly CaptionCandidate[]): number[] {
  const groups = captions.map((_, i) => i);
  const root = (i: number): number => {
    while (i !== groups[i]) i = groups[i]!;
    return i;
  };
  for (const [i, caption] of captions.entries())
    for (let j = 0; j < i; j++)
      if (sameCaption(caption, captions[j]!)) groups[root(i)] = root(j);
  return groups.map((_, i) => root(i));
}

/** A raster proposal identifies the exhibit. When PDF paint and enclosed
 * labels witness all four edges, use the physical ink rather than renderer-
 * dependent fractions of a detector pixel. Never collapse a partial chart. */
function inkBounds(page: LocalFigurePage, caption: CaptionCandidate, body: BodyCandidate): BodyCandidate {
  const { text, graphics, into, out, unit, view, rotated } = bodyLayout(page, caption);
  const rect = into(body.rect);
  const tolerance = unit * 0.75;
  const room = inflate(rect, tolerance);
  let ink: DocumentRect | undefined;
  for (const mark of graphics) {
    if (contains(room, mark) && covered(mark, rect) >= 0.5) ink = ink ? union(ink, mark) : mark;
  }
  if (!ink) return body;
  const paintTop = ink[3];
  let detachedFolio = false;
  for (const run of text) {
    if (!contains(room, run.rect) || covered(run.rect, rect) < 0.5 ||
        caption.parts.some(part => covered(run.rect, into(part.rect)) > 0.5)) continue;
    // An isolated folio in the outer margin can resemble a cut axis tick.
    // Retain numeric scales, including ticks inside the paint and shared rows.
    if (!rotated && caption.kind === 'figure' && run.text.trim() === String(page.pageIndex + 1) &&
        run.rect[1] >= paintTop + unit * 0.6 && view[3] - run.rect[3] <= (view[3] - view[1]) * 0.08 &&
        Math.min(run.rect[0] - view[0], view[2] - run.rect[2]) < width(view) * 0.12 &&
        !text.some(other => other !== run && gapY(run.rect, other.rect) === 0)) {
      detachedFolio = true;
      continue;
    }
    ink = union(ink, run.rect);
  }
  for (const panel of body.subpanels) ink = union(ink, into(panel.rect));
  if (ink.every((edge, i) => edge === rect[i]) ||
      ink.some((edge, i) => Math.abs(edge - rect[i]!) > tolerance &&
        !(i === 3 && detachedFolio && edge < rect[3])) ||
      covered(rect, ink) < 0.88 || covered(ink, rect) < 0.88 ||
      caption.parts.some(part => covered(into(part.rect), ink!) > 0.08)) return body;
  const measured = out(ink);
  return { ...body, rect: measured, rects: [measured] };
}

/** Protect glyph overhang without turning a one-line label into a whole
 * line of leading. Separate tracks need room at their outside edges. */
function captionCrop(page: LocalFigurePage, candidate: CaptionCandidate, body?: BodyCandidate): V3Figure['caption'] {
  const { into, out, text, graphics, unit, view } = bodyLayout(page, candidate);
  const parts = candidate.parts.map(({ rect, text: wording }) => {
    const [x0, y0, x1, y1] = into(rect);
    const separate = candidate.parts.length > 1;
    const wrapped = wording.includes('\n');
    const dx = unit * (separate ? 0.45 : wrapped ? 0.28 : 0.12);
    const dy = separate ? unit * 0.18 : wrapped ? unit * 0.14 : Math.min(unit, y1 - y0) * 0.045;
    let left = Math.max(view[0], x0 - dx);
    let bottom = Math.max(view[1], y0 - dy);
    let right = Math.min(view[2], x1 + dx);
    // Heading capitals can protrude above the reported ascent. Leave
    // more room above than below; the next row is never part of the guard.
    const ascentGuard = separate ? unit * 0.32 : wrapped ? unit * 0.18 : Math.min(unit, y1 - y0) * 0.12;
    let top = Math.min(view[3], y1 + ascentGuard);
    const avoid = ([l, b, r, t]: DocumentRect) => {
      if (r <= left || l >= right || b >= top || t <= bottom) return;
      if (t <= y0) bottom = Math.max(bottom, (t + y0) / 2);
      else if (b >= y1) top = Math.min(top, (b + y1) / 2);
      else if (r <= x0) left = Math.max(left, (r + x0) / 2);
      else if (l >= x1) right = Math.min(right, (l + x1) / 2);
    };
    if (body) avoid(into(body.rect));
    for (const run of text) avoid(run.rect);
    for (const mark of graphics) avoid(mark);
    return { text: wording, rect: right > left && top > bottom ? out([left, bottom, right, top]) : rect };
  });
  return { text: candidate.text, rect: boundsOf(parts, part => part.rect), parts };
}

function pageResult(
  page: LocalFigurePage, candidate: CaptionCandidate, body?: BodyCandidate, footnotes?: V3Figure['footnotes'],
): V3Figure {
  return {
    kind: candidate.kind,
    label: candidate.label,
    pageIndex: page.pageIndex,
    caption: captionCrop(page, candidate, body),
    body: body ? { rect: body.rect, rects: body.rects } : null,
    subpanels: body?.subpanels ?? [],
    ...(footnotes?.length ? { footnotes } : {}),
  };
}

export function proposePageV3(
  page: LocalFigurePage,
  visual: readonly VisualDetection[],
  native: readonly PdfFigure[],
): { captions: CaptionCandidate[]; groups: number[]; proposals: Proposal[] } {
  const captions = captionCandidates(page, visual, native);
  const groups = groupCaptions(captions);
  const admission = subjectAdmission(page);
  const proposals = captions.flatMap((caption, i) => {
    const layout = bodyLayout(page, caption);
    const table = caption.kind === 'table';
    return bodyCandidates(page, caption, captions, visual, native).flatMap((body) => {
      if (admission.isTextSubject(body.rect)) return [];
      const region = layout.into(body.rect);
      let anchor = layout.into(caption.parts[0]!.rect);
      let placement = adjacency(region, anchor, layout, table);
      for (let j = 1; j < caption.parts.length; j++) {
        const part = layout.into(caption.parts[j]!.rect);
        const fit = adjacency(region, part, layout, table);
        if (fit > placement) {
          anchor = part;
          placement = fit;
        }
      }
      // A high-confidence detection next door should not beat a weaker body
      // in the caption's own column. Charge the unmatched alternative once.
      const lane = Math.max(0, overlapX(anchor, region)) / Math.min(width(anchor), width(region));
      const distance = gapY(anchor, region) / layout.unit;
      return [{
        caption, body, captionIndex: groups[i]!, anchor, region, sideways: layout.rotated,
        ordinal: /^\d+$/u.test(caption.label) ? Number(caption.label) : undefined,
        score: body.confidence * 0.6 + caption.confidence * 0.3 + placement * 0.25 - 0.5 -
          (1 - lane) * 0.4 - 0.12 * distance / (distance + 2),
      }];
    });
  });
  proposals.sort((a, b) => b.score - a.score);
  return { captions, groups, proposals };
}

export function resolvePageV3(
  page: LocalFigurePage,
  visual: readonly VisualDetection[],
  native: readonly PdfFigure[],
): V3Figure[] {
  const { captions, groups, proposals } = proposePageV3(page, visual, native);
  const selected = assignPairs(proposals, captions.length, (a, b) =>
    coversSmaller(a.body.rect, b.body.rect) >= 0.67 || crossesLane(a, b));
  const results = selected.map(({ caption, body }) => {
    const measured = inkBounds(page, caption, body);
    return pageResult(page, caption, measured,
      caption.kind === 'table' ? tableNotes(bodyLayout(page, caption), measured, captions, visual) : undefined);
  });
  // Strong authored captions can be useful without a body, but a visual patch or
  // a weak line-start reference alone is not a top-level exhibit.
  const accepted = new Set(selected.map(({ captionIndex }) => captionIndex));
  const byConfidence = captions.map((_, i) => i).sort((a, b) => captions[b]!.confidence - captions[a]!.confidence);
  for (const i of byConfidence) {
    const caption = captions[i]!;
    const group = groups[i]!;
    if (caption.confidence < 0.78 || accepted.has(group)) continue;
    if (selected.some(({ body }) => caption.parts.some((part) => coversSmaller(body.rect, part.rect) > 0.75))) continue;
    accepted.add(group);
    results.push(pageResult(page, caption));
  }
  return results.sort((a, b) => b.caption.rect[3] - a.caption.rect[3] || a.caption.rect[0] - b.caption.rect[0]);
}
