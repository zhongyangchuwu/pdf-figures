import type { DocumentRect } from '../contracts.js';
import type { LocalFigurePage, PdfFigure } from '../index.js';
import {
  boundsOf, centerX, centerY, contains, gapX, gapY, height, median, overlapX, overlapY, union, valid, width,
} from '../local-rules/geometry.js';
import {
  adjacency, area, bodyLayout, captionParts, clipped, covered, inflate, inlineRuns, isPaintedBody,
  nearDuplicate, proseRuns, sameCaption, separates, textBands, type BodyLayout,
} from './body-geometry.js';
import { footerPanelsWithin, panelExtents, panelLabels } from './body-panels.js';
import { illustratedTable, ruledTables, tableGrid, tableOuterEdges } from './body-tables.js';
import type { BodyCandidate, CaptionCandidate, Subpanel, VisualDetection } from './types.js';

type Rect = DocumentRect;
interface Proposal {
  readonly rect: Rect;
  readonly strength: number;
  readonly parts?: readonly Rect[];
  readonly panels?: readonly Subpanel[];
  readonly native?: true;
}

/** Trim measured caption intrusion only at an edge; never carve an interior title out of a crop. */
function withoutCaption(rect: Rect, anchors: readonly Rect[]): Rect | undefined {
  for (const p of anchors) {
    if (covered(p, rect) <= 0.09) continue;
    const sides: [Rect, boolean][] = [
      [[rect[0], p[3], rect[2], rect[3]], p[1] <= rect[1]],
      [[rect[0], rect[1], rect[2], p[1]], p[3] >= rect[3]],
      [[p[2], rect[1], rect[2], rect[3]], p[0] <= rect[0]],
      [[rect[0], rect[1], p[0], rect[3]], p[2] >= rect[2]],
    ];
    const cut = sides.filter(([r, edge]) => edge && valid(r) && area(r) >= area(rect) * 0.68)
      .sort(([a], [b]) => area(b) - area(a))[0]?.[0];
    if (!cut) return;
    rect = cut;
  }
  return rect;
}

/** A competing, captioned exhibit can occupy the far edge of a coarse visual box. */
function withoutAdjacentExhibit(
  rect: Rect, other: Rect, anchors: readonly Rect[], unit: number,
): Rect {
  if (covered(other, rect) < 0.75 || overlapX(rect, other) < width(rect) * 0.75) return rect;
  const cut: Rect | undefined = anchors.every((a) => a[3] < other[1]) && other[3] >= rect[3] - unit * 0.5
    ? [rect[0], rect[1], rect[2], other[1]]
    : anchors.every((a) => a[1] > other[3]) && other[1] <= rect[1] + unit * 0.5
      ? [rect[0], other[3], rect[2], rect[3]] : undefined;
  return cut && valid(cut) && area(cut) >= area(rect) * 0.47 ? cut : rect;
}

function figureEdges(
  seed: Rect, layout: BodyLayout, exclusions: readonly Rect[], prose: readonly Rect[],
  exhibits: readonly Rect[],
): Rect {
  const { unit } = layout;
  const room = inflate(seed, unit * 1.8, unit * 1.6);
  const openTop = (top: number): boolean => {
    const strip: Rect = [seed[0], seed[3], seed[2], top];
    return !exclusions.some((r) => covered(r, strip) > 0.10) &&
      !exhibits.some((r) => covered(r, seed) < 0.65 && covered(seed, r) < 0.65 &&
        overlapY(r, strip) > unit * 0.25 && overlapX(r, strip) > Math.min(width(r), width(strip)) * 0.3);
  };
  // A near-congruent paint object can contain a rasterized title absent from PDF text.
  // Only its top may differ materially; do not extend into unrelated text outside the chart.
  const topPaint = (r: Rect): boolean =>
    r[3] > room[3] && r[3] - seed[3] <= Math.min(unit * 3.6, height(seed) * 0.15) &&
    r[0] >= room[0] && r[2] <= room[2] && Math.abs(r[1] - seed[1]) <= unit * 0.8 &&
    Math.abs(r[0] - seed[0]) <= unit * 0.9 && Math.abs(r[2] - seed[2]) <= unit * 0.9 &&
    openTop(r[3]) && !layout.text.some(({ rect }) => rect[1] >= seed[3] - unit * 0.2 && covered(rect, r) > 0.25);
  const paint = layout.graphics.filter((r) => isPaintedBody(r, layout) &&
    covered(r, seed) >= 0.68 && (contains(room, r) || topPaint(r)));
  const core = paint.length ? boundsOf(paint, (r) => r) : seed;
  let refined = seed;
  const allowed = (r: Rect, title?: Rect): boolean => !exclusions.some((e) => covered(e, r) > 0.11) &&
    !prose.some((line) => covered(line, r) > Math.max(0.2, covered(line, seed) + 0.09) &&
      covered(line, core) < 0.7 && (!title || covered(line, title) < 0.9));
  const withPaint = union(seed, core);
  if (allowed(withPaint)) refined = withPaint;

  // A protruding unrelated row may be trimmed only if it is separated from the painted body.
  for (const line of prose) {
    if (covered(line, refined) < 0.22 || covered(line, core) > 0.02 ||
        overlapX(line, core) < Math.min(width(line), width(core)) * 0.45 ||
        gapY(line, core) < unit * 0.65) continue;
    const above = centerY(line) > centerY(core);
    const cut: Rect = above ? [refined[0], refined[1], refined[2], line[1]]
      : [refined[0], line[3], refined[2], refined[3]];
    if (valid(cut) && contains(cut, core) && area(cut) >= area(refined) * 0.75) refined = cut;
  }

  for (const item of layout.text) {
    const value = item.text.trim();
    const r = item.rect;
    if (contains(refined, r) || !contains(room, r) || value.length > 72 ||
        exclusions.some((x) => covered(r, x) > 0.14) ||
        prose.some((line) => covered(r, line) > 0.75 && covered(line, core) < 0.85)) continue;
    const crossed = covered(r, seed);
    const axis = /^[-−+\d.,%°×eE\s]+$/u.test(value) || height(r) >= width(r) * 2.3;
    // A partly cut label or a nearby tick with a shared perpendicular axis can extend an edge.
    const xAligned = overlapX(r, core) >= width(r) * 0.67 && gapY(r, core) <= unit * (axis ? 1.35 : 0.7);
    const yAligned = overlapY(r, core) >= height(r) * 0.67 && gapX(r, core) <= unit * (axis ? 1.35 : 0.7);
    // A majority of a short glyph already inside the measured crop also proves a close
    // edge, even when the chart's painted curves end before their legend.
    const clippedLabel = value.length <= 24 && crossed >= 0.55 &&
      (overlapX(r, seed) >= width(r) * 0.9 || overlapY(r, seed) >= height(r) * 0.9);
    if (clippedLabel || ((crossed > 0.23 || axis) && (xAligned || yAligned))) {
      const grown = union(refined, r);
      if (allowed(grown)) refined = grown;
    }
  }

  if (paint.length) {
    // A detached text title needs one centered, display-sized line immediately above
    // the same painted column. The strip may not traverse another exhibit or text row.
    const rows = textBands(layout.text.filter(({ rect: r }) => r[3] > refined[3] &&
      r[1] >= seed[3] - unit * 0.25 && gapY(r, core) <= unit * 2 &&
      r[0] >= core[0] - unit * 0.4 && r[2] <= core[2] + unit * 0.4), unit);
    for (let i = rows.length - 1; i >= 0; i--) {
      const [row, other] = inlineRuns(rows[i]!, unit * 0.75);
      if (!row || other) continue;
      const r = row.rect;
      const value = row.chunks.map((chunk) => chunk.text).join(' ').trim();
      if (width(r) < width(core) * 0.2 || Math.abs(centerX(r) - centerX(core)) > width(core) * 0.12 ||
          r[3] - seed[3] > unit * 3.6 || value.length > 85 || !/\p{L}/u.test(value) ||
          /[.!?。！？;；:]$/u.test(value) ||
          !openTop(r[3])) continue;
      // Compare display type to independent text, not to the candidate's own
      // row (which can dominate the font median on a sparse page).
      const ordinaryFont = median(layout.text.filter(({ rect }) => overlapY(rect, r) <= 0).map((item) => item.fontSize), unit);
      if (!row.chunks.some((chunk) => chunk.fontSize >= ordinaryFont * 1.12)) continue;
      const grown = union(refined, r);
      const strip: Rect = [grown[0], refined[3], grown[2], grown[3]];
      if (!layout.text.some(({ rect }) => !contains(r, rect) && covered(rect, strip) > 0.25) &&
          allowed(grown, r)) {
        refined = grown;
        break;
      }
    }

    // A wide raster sometimes comes with both halves of the running head.
    // Cut only a detached, split folio in the page margin, never a centered
    // title, an intervening label, or any part of the paint itself.
    if (!layout.rotated && refined[3] > layout.view[3] - height(layout.view) * 0.1 &&
        refined[3] - core[3] > unit && covered(refined, core) > 0.8 && contains(refined, core)) {
      // Even a sliver of a split running head must clear the crop. Test
      // horizontal membership separately from the detector's vertical jitter.
      const above = layout.text.filter(({ rect: r }) => r[3] > core[3] && r[1] <= refined[3] + unit * 0.25 &&
        overlapX(r, refined) >= width(r) * 0.5);
      const [head, next] = textBands(above, unit);
      if (head && !next && head.chunks.length === above.length && head.rect[1] - core[3] > unit) {
        const [left, right, extra] = inlineRuns(head, unit);
        if (left && right && !extra && gapX(left.rect, right.rect) > width(layout.view) * 0.5 &&
            head.chunks.some(c => /\p{Nd}/u.test(c.text)))
          refined = [refined[0], refined[1], refined[2], core[3]];
      }
    }
  }
  return refined;
}

function stopAtParagraph(rect: Rect, tails: readonly Rect[], layout: BodyLayout): Rect {
  for (const tail of tails) {
    if (tail[1] >= rect[3] || tail[1] < rect[3] - Math.min(layout.unit * 3.5, height(rect) * 0.22) ||
        overlapX(tail, rect) < Math.min(width(tail), width(rect)) * 0.6) continue;
    // Never cut through paint that continues into the body of the chart.
    if (layout.graphics.some(r => r[3] > tail[1] && r[1] < tail[1] - layout.unit &&
        overlapX(r, rect) > 0 && covered(r, rect) > 0.75)) continue;
    rect = [rect[0], rect[1], rect[2], tail[1]];
  }
  return rect;
}

/** Local candidates only: the document pipeline chooses one body per owned top-level caption. */
export function bodyCandidates(
  page: LocalFigurePage,
  caption: CaptionCandidate,
  captions: readonly CaptionCandidate[],
  visual: readonly VisualDetection[],
  native: readonly PdfFigure[],
): BodyCandidate[] {
  const layout = bodyLayout(page, caption);
  const { into, out, unit, view } = layout;
  const table = caption.kind === 'table';
  const anchors = captionParts(caption).map((part) => into(part.rect));
  // A translation is still a boundary for a single-language alternative:
  // sharing a merged candidate must not let the body consume its other half.
  const otherCaptions = captions.filter((other) => !sameCaption(caption, other));
  const foreign = otherCaptions.flatMap((other) => captionParts(other).map((part) => into(part.rect)));
  const footnotes = visual.flatMap(({ kind, rect, score }) => {
    if (kind !== `${caption.kind}-footnote` || score < 0.45) return [];
    const r = into(rect);
    return height(r) <= unit * 3 && width(r) >= unit * 4 ? [r] : [];
  });
  const exclusions = [...anchors, ...foreign, ...footnotes];
  const { prose, tails } = proseRuns(layout.text.filter(({ rect }) =>
    !exclusions.some((r) => covered(rect, r) > 0.3)), unit, !table);
  const tiles: Rect[] = [];
  const raw: Proposal[] = [];
  const anchorScore = (rect: Rect): number => {
    let score = 0;
    for (const anchor of anchors) {
      const local = adjacency(rect, anchor, layout, table);
      if (local > score && !separates(rect, anchor, foreign, unit)) score = local;
    }
    return score;
  };
  const admissible = (r: Rect): boolean =>
    width(r) >= unit * 2.5 && height(r) >= unit * 1.25 &&
    area(r) < area(view) * 0.93 && !foreign.some((cut) => covered(cut, r) > 0.16);

  const adjacentExhibits = visual.flatMap(({ kind, rect, score }) => {
    if (kind !== (table ? 'figure' : 'table') || score < 0.3) return [];
    const other = into(rect);
    const neighbor = otherCaptions.find((candidate) => candidate.kind === kind &&
      candidate.confidence >= (score >= 0.7 ? 0.75 : 0.90) &&
      candidate.parts.some((part) => adjacency(other, into(part.rect), layout, kind === 'table') > 0.55));
    // A coarse proposal can extend through the other body's far edge into
    // its heading. Treat the witnessed pair as a unit when trimming it off.
    return neighbor ? [union(other, into(neighbor.rect))] : [];
  });
  const exhibits = table ? [] : visual.flatMap(({ kind, rect, score }) =>
    (kind === 'figure' || kind === 'table') && score >= 0.35 && valid(rect) ? [into(rect)] : []);
  for (const detection of visual) {
    if (!Number.isFinite(detection.score)) continue;
    const reclassified = detection.kind !== caption.kind;
    if (reclassified && !(table && detection.kind === 'figure' && detection.score >= 0.5)) continue;
    let inView = clipped(into(detection.rect), view);
    if (!inView) continue;
    const coarse = inView;
    if (reclassified && (!illustratedTable(coarse, layout) ||
        adjacentExhibits.some(other => covered(coarse, other) > 0.8))) continue;
    for (const other of adjacentExhibits) inView = withoutAdjacentExhibit(inView, other, anchors, unit);
    const rect = withoutCaption(inView, anchors);
    if (!rect || !admissible(rect)) continue;
    if (!table && detection.score >= 0.35) tiles.push(rect);
    if (anchorScore(rect) > 0.25)
      raw.push({ rect, strength: reclassified ? 0.98 :
        0.61 + 0.31 * Math.sqrt(Math.max(0, Math.min(1, detection.score))) + (inView === coarse ? 0 : 0.065) });
  }
  for (const n of native) {
    if (n.pageIndex !== page.pageIndex || n.kind !== caption.kind || !n.body ||
        anchors.every((r) => covered(r, into(n.caption.rect)) < 0.38 &&
          covered(into(n.caption.rect), r) < 0.38)) continue;
    const inView = clipped(into(n.body.rect), view);
    const rect = inView && withoutCaption(inView, anchors);
    if (rect && admissible(rect) && anchorScore(rect) > 0.22)
      raw.push({ rect, strength: 0.855, parts: n.body.rects.map(into), native: true });
  }

  const tableGuides = table ? raw.filter((candidate) => !candidate.native).map(({ rect }) => rect) : [];
  const seeds = raw.map((candidate) => candidate.rect);
  const proposals = [...raw];
  if (table) {
    proposals.push(...ruledTables(layout, anchors, exclusions, seeds));
    for (const seed of raw) {
      const grid = tableGrid(seed.rect, layout, exclusions);
      if (!grid) continue;
      // Cell evidence may recover clipped rows or columns, but a partial grid must not replace
      // a measured outer boundary or a strong raster proposal.
      const increased = covered(grid.rect, seed.rect) < 0.94;
      const kept = covered(seed.rect, grid.rect);
      if (increased && kept > 0.76) proposals.push({ ...grid, strength: Math.max(seed.strength + 0.035, grid.strength) });
      else if (kept >= 0.62 && grid.strength >= 0.83) proposals.push(grid);
    }
  } else {
    for (const seed of raw) {
      const rect = figureEdges(seed.rect, layout, exclusions, prose, exhibits);
      if (rect.some((value, edge) => Math.abs(value - seed.rect[edge]!) > 0.1))
        proposals.push({ ...seed, rect, strength: seed.strength + 0.06 });
    }
    // An actual bitmap/vector extent is an honest fallback, not a caption-sized guess.
    for (const r of layout.graphics) {
      if (!isPaintedBody(r, layout) || width(r) < unit * 4 || height(r) < unit * 2.7 ||
          !admissible(r) || anchorScore(r) < 0.55 ||
          seeds.some((s) => covered(r, s) >= 0.74)) continue;
      proposals.push({ rect: figureEdges(r, layout, exclusions, prose, exhibits), strength: 0.66 });
    }
    for (const group of panelExtents(caption.text, layout, anchors, exclusions, prose, seeds, tiles)) {
      // A full visual extent may contain shared keys outside individual panels. Only adopt it
      // when it tightly surrounds the evidence, never when it swallows the next column.
      const parent = seeds.find((r) => covered(group.rect, r) >= 0.83 && covered(r, group.rect) >= 0.77 &&
        !prose.some((line) => covered(line, r) > 0.55 && covered(line, group.rect) < 0.2));
      const rect = parent ? figureEdges(union(parent, group.rect), layout, exclusions, prose, exhibits) : group.rect;
      proposals.push({ rect: union(rect, group.rect),
        strength: group.strength, panels: group.panels, parts: group.panels.map((p) => p.rect) });
    }
  }

  const groups = proposals.filter(p => p.panels);
  const ranked: BodyCandidate[] = [];
  for (const p of proposals) {
    const inView = clipped(p.rect, view);
    const initial = inView && withoutCaption(inView, anchors);
    if (!initial) continue;
    const rect = table ? tableOuterEdges(initial, layout, tableGuides, exclusions, prose)
      : stopAtParagraph(initial, tails, layout);
    if (!admissible(rect)) continue;
    const own = anchorScore(rect);
    if (own < 0.25) continue;
    const corridorPenalty = anchors.every((r) => separates(rect, r, prose, unit)) ? 0.13 : 0;
    // Fragments of one witnessed exhibit are not new bodies. In particular,
    // do not split a table's diagram and grid across two labels.
    const fragment = tableGuides.some(guide => covered(rect, guide) > 0.9 && covered(guide, rect) < 0.62) ||
      groups.some(group => covered(rect, group.rect) >= 0.9 && covered(group.rect, rect) < 0.75);
    const confidence = Math.max(0, Math.min(1, 0.27 + p.strength * 0.64 + own * 0.12 -
      corridorPenalty - (fragment ? 0.22 : 0)));
    if (confidence < 0.46) continue;
    const subpanels = (p.panels ?? []).flatMap((panel) => {
      const clip = clipped(panel.rect, rect);
      return clip && covered(panel.rect, clip) >= 0.97 ? [{ label: panel.label, rect: out(clip) }] : [];
    });
    const parts: Rect[] = [];
    for (const part of p.parts ?? []) {
      const clip = clipped(part, rect);
      if (clip && !parts.some((r) => nearDuplicate(clip, r, unit))) parts.push(clip);
    }
    // Refined paint can extend beyond native fragments. rects must account for the emitted body.
    const extent = parts.length ? boundsOf(parts, (r) => r) : undefined;
    ranked.push({ rect: out(rect), rects: (extent?.every((edge, i) => edge === rect[i])
      ? parts : [rect]).map(out), subpanels, confidence });
  }
  // Prefer certified panels on virtually identical geometry; retain meaningfully different boxes.
  ranked.sort((a, b) => b.confidence - a.confidence || b.subpanels.length - a.subpanels.length);
  const accepted: BodyCandidate[] = [];
  for (const item of ranked) {
    const duplicate = accepted.findIndex((other) => nearDuplicate(item.rect, other.rect, unit));
    if (duplicate < 0) accepted.push(item);
    else if (item.subpanels.length > accepted[duplicate]!.subpanels.length &&
        item.confidence >= accepted[duplicate]!.confidence - 0.045) {
      accepted[duplicate] = { ...item, confidence: Math.max(item.confidence, accepted[duplicate]!.confidence) };
    }
  }
  if (!table && accepted.length) {
    const footers = footerPanelsWithin(layout, exclusions);
    for (let i = 0; i < accepted.length; i++) {
      const candidate = accepted[i]!;
      const parent = into(candidate.rect);
      const panels = candidate.subpanels.length ? candidate.subpanels.map((p) => ({ ...p, rect: into(p.rect) }))
        : footers(parent);
      if (panels.length) accepted[i] = { ...candidate,
        subpanels: panelLabels(panels, parent, layout, exclusions, prose).map((p) => ({ ...p, rect: out(p.rect) })) };
    }
  }
  return accepted;
}
