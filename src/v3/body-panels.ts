import type { DocumentRect } from '../contracts.js';
import {
  boundsOf, centerX, centerY, contains, gapX, gapY, height, overlapX, overlapY, union, width,
} from '../local-rules/geometry.js';
import {
  adjacency, covered, inflate, iou, isPaintedBody, separates, type BodyLayout,
} from './body-geometry.js';
import type { Subpanel } from './types.js';
import { siblingGroups } from './body-siblings.js';

type Rect = DocumentRect;
interface Marker {
  readonly rect: Rect;
  readonly label: string;
  readonly bare: boolean;
}
export interface PanelExtent {
  readonly rect: Rect;
  readonly panels: readonly Subpanel[];
  readonly strength: number;
}

export function captionSequence(text: string): number {
  const letters = new Set<string>();
  for (const m of text.matchAll(/[（(]([a-z])[）)](?:\s*[-–—−~至]\s*[（(]([a-z])[）)])?/giu)) {
    const start = m[1]!.toLowerCase().charCodeAt(0);
    const end = m[2]?.toLowerCase().charCodeAt(0) ?? start;
    for (let letter = start; letter <= end; letter++) letters.add(String.fromCharCode(letter));
  }
  for (const m of text.matchAll(/[（(]([a-z])\s*([-–—−~至,，])\s*([a-z])[）)]/giu)) {
    const first = m[1]!.toLowerCase().charCodeAt(0), last = m[3]!.toLowerCase().charCodeAt(0);
    letters.add(String.fromCharCode(first));
    letters.add(String.fromCharCode(last));
    if (!/[,，]/u.test(m[2]!)) {
      for (let code = first + 1; code < last; code++) letters.add(String.fromCharCode(code));
    }
  }
  for (const m of text.matchAll(/(?:^|[.!?。；;]\s+)([a-z])\s*[,，]/gu)) letters.add(m[1]!);
  let count = 0;
  while (letters.has(String.fromCharCode(97 + count))) count++;
  return count >= 2 ? count : 0;
}

function panelMarkers(layout: BodyLayout, exclusions: readonly Rect[], includeBare = true): Marker[] {
  const { unit, text } = layout;
  const markers: Marker[] = [];
  for (const { rect, text: chunk } of text) {
    const token = chunk.trim().normalize('NFKC');
    const parenthesized = /^\(\s*([a-z])\s*\)(?:\s|$|\p{L}|\p{N})/iu.exec(token);
    const bareToken = includeBare && /^[a-z][.)]?[.:]?$/iu.test(token) ? token[0] : undefined;
    if ((!parenthesized && !bareToken) || height(rect) > unit * (parenthesized ? 2.5 : 2) ||
        (!parenthesized && width(rect) > unit * 2) ||
        exclusions.some((r) => covered(rect, r) >= 0.32)) continue;
    const bare = !parenthesized;
    if (bare && text.some((other) => other.rect !== rect &&
        Math.abs(centerY(other.rect) - centerY(rect)) <= unit * 0.25 &&
        gapX(other.rect, rect) <= unit * 0.45 && width(other.rect) > unit * 0.45)) continue;
    const label = (parenthesized?.[1] ?? bareToken)!.toLowerCase();
    const duplicate = markers.findIndex((m) => m.label === label && (covered(rect, m.rect) >= 0.7 ||
      !bare && !m.bare && Math.abs(centerY(rect) - centerY(m.rect)) <= unit * 1.85 &&
      Math.abs(rect[0] - m.rect[0]) <= unit * 4));
    if (duplicate < 0) markers.push({ rect, label, bare });
    else if (!bare) markers[duplicate] = { rect: union(markers[duplicate]!.rect, rect), label, bare };
  }
  return markers;
}

function markerRows(markers: readonly Marker[], unit: number): Marker[][] {
  const ordered = [...markers].sort((a, b) => centerY(b.rect) - centerY(a.rect));
  const rows: Marker[][] = [];
  for (const m of ordered) {
    const row = rows.at(-1);
    if (row && centerY(row[0]!.rect) - centerY(m.rect) <= unit * 1.4) row.push(m);
    else rows.push([m]);
  }
  for (const row of rows) row.sort((a, b) => a.rect[0] - b.rect[0]);
  return rows;
}

function boxPanels(
  markers: readonly Marker[], sources: readonly Rect[], unit: number, footer: boolean,
): Subpanel[] | undefined {
  const selected: Subpanel[] = [];
  for (const marker of markers) {
    const m = marker.rect;
    let rect: Rect | undefined;
    let best = -Infinity;
    for (const r of sources) {
      if (width(r) < unit * 3 || height(r) < unit * 2.1 || selected.some((p) => iou(r, p.rect) > 0.24))
        continue;
      const x = centerX(m);
      const dx = footer ? Math.abs(x - centerX(r)) : Math.abs(x - r[0]);
      const dy = Math.abs(centerY(m) - r[footer ? 1 : 3]);
      if (dy > unit * 2 || dx > Math.max(unit * 1.5, width(r) * (footer ? 0.25 : 0.33)) ||
          markers.some((other) => other !== marker && contains(r, other.rect, unit * 0.42))) continue;
      const score = Math.min(width(r), height(r)) * 0.065 - dy / unit - dx / width(r);
      if (score > best) {
        best = score;
        rect = r;
      }
    }
    if (!rect) return;
    selected.push({ label: marker.label, rect: union(rect, m) });
  }
  return selected;
}

/** Marker gutters delimit ownership only. Output envelopes come from PDF paint and actual glyphs. */
function slottedPanels(
  markers: readonly Marker[], layout: BodyLayout, anchors: readonly Rect[],
  exclusions: readonly Rect[], prose: readonly Rect[], parents: readonly Rect[],
): Subpanel[] | undefined {
  const { unit } = layout;
  const rows = markerRows(markers, unit);
  const markerBounds = boundsOf(markers, (m) => m.rect);
  const parent = parents.filter((r) => contains(r, markerBounds, unit * 2.3))
    .sort((a, b) => width(a) * height(a) - width(b) * height(b))[0];
  // A left-anchored page grid has no inferred right edge from its caption's line length.
  const floor = Math.max(layout.view[1], ...anchors.filter((r) => r[3] < markerBounds[1]).map((r) => r[3]));
  const ceiling = Math.min(layout.view[3], ...anchors.filter((r) => r[1] > markerBounds[3]).map((r) => r[1]));
  const anchorBelow = anchors.some((r) => r[3] < markerBounds[1]);
  for (const footer of [false, true]) {
    const result: Subpanel[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i]!;
      const line = boundsOf(row, (m) => m.rect);
      const prior = rows[i - 1]?.[0]?.rect;
      const next = rows[i + 1]?.[0]?.rect;
      const pitch = prior ? centerY(prior) - centerY(line) : next ? centerY(line) - centerY(next) : unit * 10;
      const top = footer
        ? Math.min(ceiling, (prior?.[1] ?? parent?.[3] ?? line[3] + pitch) + unit * 0.2)
        : Math.min(ceiling, line[3] + unit * 1.8);
      const bottom = footer ? line[1] - unit * 0.45
        : Math.max(floor, next ? next[3] + unit * 1.8 : Math.max(parent?.[1] ?? -Infinity,
          line[1] - pitch * 1.2, anchorBelow ? floor : -Infinity));
      for (let j = 0; j < row.length; j++) {
        const m = row[j]!;
        const left = footer ? (row[j - 1] ? (centerX(row[j - 1]!.rect) + centerX(m.rect)) / 2
          : parent?.[0] ?? Math.min(...anchors.map((r) => r[0]), markerBounds[0])) : m.rect[0] - unit * 0.65;
        const right = row[j + 1]
          ? (footer ? (centerX(row[j + 1]!.rect) + centerX(m.rect)) / 2 : row[j + 1]!.rect[0] - unit * 0.65)
          : parent?.[2] ?? layout.view[2] - unit;
        const slot: Rect = [left, bottom, right, top];
        if (right - left < unit * 2 || top - bottom < unit * 1.4) continue;
        const pieces = layout.graphics.filter((r) => covered(r, slot) >= 0.8 &&
          width(r) >= unit * 0.32 && height(r) >= unit * 0.22 &&
          !exclusions.some((b) => covered(r, b) > 0.22));
        if (!pieces.length) continue;
        const paint = boundsOf(pieces, (r) => r);
        if (width(paint) < unit * 2.4 || height(paint) < unit * 1.7 ||
          (pieces.length < 3 && !pieces.some((r) => isPaintedBody(r, layout)))) continue;
        // Local ticks, legends and marker stay with the paint; document prose and detached glyphs do not.
        const nearPaint = inflate(paint, unit * 2.7, unit * 1.8);
        const labels = layout.text.filter(({ rect }) => {
          if (covered(rect, slot) < 0.73 || exclusions.some((r) => covered(rect, r) > 0.2) ||
              prose.some((r) => covered(rect, r) > 0.6 && covered(r, paint) < 0.85)) return false;
          const edgeKey = width(rect) <= unit * 3.5 && overlapY(rect, paint) >= height(rect) * 0.9 &&
            gapX(rect, paint) <= unit * (height(rect) > width(rect) ? 2.9 : 1.9);
          return covered(rect, nearPaint) >= 0.8 || edgeKey;
        });
        result.push({ label: m.label, rect: boundsOf(labels, ({ rect }) => rect, union(paint, m.rect)) });
      }
    }
    if (result.length === markers.length) return result;
  }
}

/** Marked footer rows can be backed by separate plot rectangles or repeated packed image strips. */
function footerPanels(
  markers: readonly Marker[], layout: BodyLayout, parent: Rect | undefined,
): Subpanel[] | undefined {
  if (!parent || markers.some((m) => m.bare || !contains(parent, m.rect, layout.unit * 0.8))) return;
  const { unit } = layout;
  const rows = markerRows(markers, unit);
  const columns = rows[0]!.length;
  if (columns < 2 || rows.some((r) => r.length !== columns)) return;
  const packed = rows.length >= 2;
  const result: Subpanel[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const line = boundsOf(row, (m) => m.rect);
    const previous = rows[i - 1];
    const top = previous ? Math.min(...previous.map((m) => m.rect[1])) : parent[3];
    const paint = layout.graphics.filter((r) => r[1] >= line[3] - unit * 0.3 &&
      r[3] <= top + unit * 0.3 && covered(r, parent) >= 0.90 &&
      width(r) >= unit * 4 && height(r) >= unit * 3)
      .sort((a, b) => a[0] - b[0]);
    let dividers: number[];
    if (paint.length === columns && paint.every((p, j) =>
      centerX(row[j]!.rect) >= p[0] - unit && centerX(row[j]!.rect) <= p[2] + unit &&
      (!j || paint[j - 1]![2] < p[0] - unit))) {
      dividers = paint.slice(1).map((p, j) => (paint[j]![2] + p[0]) / 2);
    } else if (packed && paint.length === 1 && width(paint[0]!) >= width(parent) * 0.86) {
      const strip = paint[0]!;
      dividers = Array.from({ length: columns - 1 }, (_, j) => strip[0] + width(strip) * (j + 1) / columns);
    } else return;
    for (let j = 0; j < columns; j++) {
      const m = row[j]!;
      const rect: Rect = [dividers[j - 1] ?? parent[0], Math.max(parent[1], m.rect[1]), dividers[j] ?? parent[2], top];
      if (!contains(rect, m.rect, unit * 0.8)) return;
      result.push({ label: m.label, rect });
    }
  }
  return result;
}

/** Decorate a measured parent; labels in nearby body text cannot expand that parent. */
export function footerPanelsWithin(layout: BodyLayout, exclusions: readonly Rect[]): (parent: Rect) => Subpanel[] {
  const candidates = panelMarkers(layout, exclusions, false);
  return (parent) => {
    const markers = markerRows(candidates.filter((m) => covered(m.rect, parent) >= 0.68), layout.unit).flat();
    if (markers.length < 2 || markers.some((m, i) => m.label.charCodeAt(0) !== 97 + i)) return [];
    return footerPanels(markers, layout, parent) ?? [];
  };
}

/** Retain cut paint and nearby axis titles without crossing into a neighboring panel. */
export function panelLabels(
  panels: readonly Subpanel[], parent: Rect, layout: BodyLayout, exclusions: readonly Rect[], prose: readonly Rect[],
): Subpanel[] {
  const { unit } = layout;
  const rects = panels.map((panel) => panel.rect);
  for (const { text, rect: glyph } of layout.text) {
    if (text.trim().length > 48 || !contains(parent, glyph) ||
        exclusions.some((r) => covered(glyph, r) >= 0.14) ||
        prose.some((r) => covered(glyph, r) >= 0.75 && covered(r, parent) < 0.75) ||
        rects.some((r) => contains(r, glyph))) continue;
    let owner = -1;
    let nearest = Infinity;
    for (const [i, { rect }] of panels.entries()) {
      const dy = gapY(glyph, rect);
      const dx = gapX(glyph, rect);
      const xLabel = overlapX(glyph, rect) >= width(glyph) * 0.9 && dy <= unit * 1.15;
      const yLabel = overlapY(glyph, rect) >= height(glyph) * 0.9 && dx <= unit * 0.9;
      if ((!xLabel && !yLabel) || dx + dy >= nearest) continue;
      nearest = dx + dy;
      owner = i;
    }
    if (owner < 0) continue;
    const rect = rects[owner]!;
    const expanded = union(rect, glyph);
    if (!rects.some((r, i) => i !== owner && iou(expanded, r) > iou(rect, r) + 0.005))
      rects[owner] = expanded;
  }
  for (const ink of layout.graphics) {
    if (!contains(parent, ink) || width(ink) < unit * 0.28 || height(ink) < unit * 0.28 ||
        exclusions.some((r) => covered(ink, r) >= 0.12) || rects.some((r) => contains(r, ink))) continue;
    const owner = panels.findIndex(({ rect }) => covered(ink, rect) >= 0.68 &&
      width(ink) <= width(rect) * 0.55 && height(ink) <= height(rect) * 0.55);
    if (owner < 0) continue;
    const rect = rects[owner]!;
    const expanded = union(rect, ink);
    if (!rects.some((r, i) => i !== owner && iou(expanded, r) > iou(rect, r) + 0.005))
      rects[owner] = expanded;
  }
  return panels.map((panel, i) => ({ ...panel, rect: rects[i]! }));
}

export function panelExtents(
  text: string, layout: BodyLayout, anchors: readonly Rect[], exclusions: readonly Rect[],
  prose: readonly Rect[], seeds: readonly Rect[],
  detections: readonly Rect[],
): PanelExtent[] {
  const { unit } = layout;
  const expected = captionSequence(text);
  const markers = panelMarkers(layout, exclusions);
  const separators = layout.graphics.filter((r) =>
    (width(r) < unit * 0.35 && height(r) >= unit * 4) ||
    (height(r) < unit * 0.35 && width(r) >= unit * 8));
  const barriers = markers.length < 2 ? prose : prose.filter(line =>
    !markers.some(m => !m.bare && covered(m.rect, line) >= 0.8));
  const dividers = [...barriers, ...separators];
  // Separate adjacent caption lanes before constructing the graph; rejecting
  // a connected component afterwards would also lose both legitimate groups.
  const foreign = exclusions.filter(r => !anchors.includes(r));
  // In a stack of figures, a caption between two rows usually describes
  // the row above it. Do not reserve the next figure's top row as well.
  const facing = foreign.filter(other => detections.some(r => r[1] >= other[3] - unit * 0.25 &&
    adjacency(r, other, layout, false) >= 0.4 && !separates(r, other, exclusions, unit)));
  const reserved = (tile: Rect) => foreign.some(other =>
    overlapX(other, tile) >= Math.min(width(other), width(tile)) * 0.5 &&
    anchors.every(anchor => {
      if (other[1] >= tile[3] - unit * 0.25 && anchor[3] <= tile[1] + unit * 0.25 && facing.includes(other)) return false;
      const otherLane = overlapX(tile, anchor) <= 0 && overlapX(other, anchor) <= 0;
      // Staggered plots can touch the neighboring caption's baseline while
      // their own caption is a line below. Compare gaps only within a lane.
      if (gapY(tile, other) > gapY(tile, anchor) + unit &&
          !(otherLane && tile[1] >= other[3] && !separates(tile, other, exclusions, unit))) return false;
      return adjacency(tile, other, layout, false) >= 0.4 || (otherLane && overlapY(other, anchor) > 0);
    }));
  const results = siblingGroups(layout, anchors, exclusions, barriers, dividers, detections, markers, expected, reserved);
  if (markers.length < 2 || !markers.some((m) => m.label === 'a')) return results;
  const sources = [...seeds, ...layout.graphics.filter((r) => isPaintedBody(r, layout))];
  const ordered = markerRows(markers, unit).flat();
  for (let i = 0; i < ordered.length; i++) {
    const first = ordered[i]!;
    if (first.label !== 'a') continue;
    const run = [first];
    for (let j = i + 1; j < ordered.length; j++) {
      const marker = ordered[j]!;
      if (marker.label === 'a') break;
      if (marker.label !== String.fromCharCode(97 + run.length)) continue;
      run.push(marker);
    }
    if (run.length < (expected || 2)) continue;
    let count = expected || run.length;
    if (expected && run.length > expected) {
      // A caption can wrap into a second column. Continue its ordinal run only while a
      // single measured parent contains the prefix AND the additional printed markers.
      for (const seed of seeds) {
        let inParent = 0;
        for (const marker of run) {
          if (!contains(seed, marker.rect, unit * 1.5)) break;
          inParent++;
        }
        count = Math.max(count, inParent);
      }
    }
    run.length = count;
    const markerBounds = boundsOf(run, (m) => m.rect);
    const parent = seeds.find((r) => contains(r, markerBounds, unit * 1.5));
    if (!expected && (!parent || (run.length < 3 && run.some((m) => m.bare)))) continue;
    const rowOrder = markerRows(run, unit).flat();
    if (rowOrder.some((m, index) => m !== run[index])) continue;

    const alternatives = [footerPanels(run, layout, parent), boxPanels(run, sources, unit, true),
      boxPanels(run, sources, unit, false), slottedPanels(run, layout, anchors, exclusions, prose, seeds)];
    for (const panels of alternatives) {
      if (!panels || panels.some(p => reserved(p.rect))) continue;
      const hull = boundsOf(panels, (p) => p.rect);
      if (exclusions.some((r) => covered(r, hull) > 0.16) ||
          !anchors.some((r) => overlapX(r, hull) > 0 && gapY(r, hull) <= unit * 8 &&
            !separates(r, hull, exclusions, unit))) continue;
      let crossed = false;
      for (let k = 0; k < panels.length && !crossed; k++) {
        const a = panels[k]!.rect;
        for (let j = k + 1; j < panels.length; j++) {
          const b = panels[j]!.rect;
          if (iou(a, b) > 0.15 || separates(a, b, exclusions, unit) ||
              (j === k + 1 && separates(a, b, dividers, unit))) {
            crossed = true;
            break;
          }
        }
      }
      if (!crossed) results.push({ rect: hull, panels, strength: expected ? 0.98 : 0.92 });
    }
  }
  return results;
}
