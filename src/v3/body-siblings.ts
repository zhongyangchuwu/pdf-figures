import type { DocumentRect as Rect } from '../contracts.js';
import {
  boundsOf, centerX, centerY, connectedComponents, gapX, gapY, height, overlapX, overlapY, union, width,
} from '../local-rules/geometry.js';
import { adjacency, area, covered, iou, separates, type BodyLayout } from './body-geometry.js';
import type { PanelExtent } from './body-panels.js';
import type { Subpanel } from './types.js';

interface Marker { readonly rect: Rect; readonly label: string; readonly bare: boolean }

/** A shared row/column needs a common edge or centre, not just proximity of two corners. */
function neighbors(a: Rect, b: Rect, unit: number, allowCorners = false): boolean {
  const w = Math.min(width(a), width(b)), h = Math.min(height(a), height(b));
  if (overlapX(a, b) > w * 0.1 && overlapY(a, b) > h * 0.1 &&
      (!allowCorners || iou(a, b) > 0.15 || Math.max(covered(a, b), covered(b, a)) > 0.75)) return false;
  const gutter = Math.min(unit * 5, Math.max(unit * 2.5, Math.min(w, h) * 0.36));
  if (gapX(a, b) <= gutter && overlapY(a, b) >= h * 0.7)
    return Math.min(Math.abs(a[1] - b[1]), Math.abs(a[3] - b[3]), Math.abs(centerY(a) - centerY(b))) <= h * 0.22;
  if (gapY(a, b) <= gutter && overlapX(a, b) >= w * 0.7)
    return Math.min(Math.abs(a[0] - b[0]), Math.abs(a[2] - b[2]), Math.abs(centerX(a) - centerX(b))) <= w * 0.22;
  return false;
}

/** Only transcribe printed keys. A panel without its own key has an empty label in the index. */
function labelPanels(group: Rect[], markers: readonly Marker[], unit: number): Subpanel[] {
  const ordered = group.sort((a, b) => b[3] - a[3] || a[0] - b[0]);
  const panels: Subpanel[] = [];
  for (let start = 0; start < ordered.length;) {
    const top = ordered[start]![3];
    let end = start + 1;
    while (end < ordered.length && top - ordered[end]![3] <= unit * 1.5) end++;
    for (const rect of ordered.slice(start, end).sort((a, b) => a[0] - b[0])) {
      const letter = String.fromCharCode(97 + panels.length);
      const key = markers.find(m => m.label === letter &&
        overlapX(m.rect, rect) >= width(m.rect) * 0.75 &&
        (covered(m.rect, rect) > 0.75 || (!m.bare && gapY(m.rect, rect) <= unit * 1.6 &&
          !group.some(other => other !== rect && covered(m.rect, other) > 0.5))));
      panels.push(key ? { rect: union(rect, key.rect), label: key.label } : { rect });
    }
    start = end;
  }
  return !markers.length || panels.filter(p => p.label).length >= 2 ? panels : panels.map(({ rect }) => ({ rect }));
}

/** The caption owns the component, not every tile. Form components before
 * applying the normal single-body distance and lane tests to their hull. */
export function siblingGroups(
  layout: BodyLayout, anchors: readonly Rect[], exclusions: readonly Rect[], prose: readonly Rect[],
  dividers: readonly Rect[], detections: readonly Rect[], markers: readonly Marker[], expected: number,
  reserved: (rect: Rect) => boolean,
): PanelExtent[] {
  const { unit } = layout;
  const usable = (r: Rect) => width(r) >= unit * 3.5 && height(r) >= unit * 2.5 &&
    !exclusions.some(c => covered(c, r) > 0.12) && !reserved(r);
  const candidates = detections.filter(usable);
  const boxes = candidates.filter(r => !candidates.some(outer => outer !== r &&
    covered(r, outer) > 0.82 && area(outer) > area(r) * 1.25));
  // Repeated, disjoint bitmap/plot frames can witness siblings missed by NMS.
  // Ignore dense vector interiors: nodes and bars are not independent exhibits.
  const paint: Rect[] = [];
  for (const r of layout.graphics) {
    if (width(r) >= unit * 5 && height(r) >= unit * 4 && usable(r)) paint.push(r);
    if (paint.length > 64) break;
  }
  // A whole-figure proposal and its disjoint children can both survive
  // detector suppression. Keep the outer box for normal assignment, but
  // build the sibling graph from the children when they account for it.
  for (let i = boxes.length - 1; i >= 0; i--) {
    const outer = boxes[i]!;
    const nested = (r: Rect) => area(r) < area(outer) * 0.78 && covered(r, outer) >= 0.95;
    let children = candidates.filter(nested);
    if (children.length < 2 && paint.length <= 64) children = paint.filter(nested);
    if (children.length < Math.max(2, expected) ||
        children.reduce((sum, r) => sum + area(r), 0) < area(outer) * 0.65 ||
        children.some((r, j) => children.some((s, k) => k !== j && covered(r, s) > 0.1)) ||
        covered(outer, boundsOf(children, r => r)) < 0.87) continue;
    boxes.splice(i, 1, ...children);
  }
  if (paint.length <= 64) {
    for (const r of paint) {
      if (boxes.some(b => covered(r, b) > 0.5 || covered(b, r) > 0.5)) continue;
      if (!boxes.some(b => neighbors(b, r, unit)) && !paint.some(b => b !== r && neighbors(b, r, unit))) continue;
      boxes.push(r);
    }
  }
  if (boxes.length < 2) return [];
  const groups: PanelExtent[] = [];
  // Irregular diagrams can share whitespace at a corner. Require all
  // enumerated tiles to be independently detected; never infer an inset
  // from overlapping PDF paths, or relax the test for whole row envelopes.
  const enumerated = expected >= 3 && boxes.length === expected && boxes.every(r => detections.includes(r));
  const joins = (a: Rect, b: Rect, corners = false) => neighbors(a, b, unit, corners) &&
    !separates(a, b, dividers, unit) && !separates(a, b, exclusions, unit);
  // A centered last panel can align with the whole row, but with neither
  // of its two individual tiles. Apply the same gutter and barrier tests.
  const runs = Array.from(connectedComponents(boxes, (a, b) => joins(a, b, enumerated)),
    tiles => ({ tiles, rect: boundsOf(tiles, r => r) }));
  for (const run of connectedComponents(runs, (a, b) =>
    (a.tiles.length > 1 || b.tiles.length > 1) && joins(a.rect, b.rect))) {
    const component = run.length === 1 ? run[0]!.tiles : run.flatMap(r => r.tiles);
    if (component.length < Math.max(2, expected)) continue;
    const panels = labelPanels(component, markers, unit);
    const hull = boundsOf(panels, p => p.rect);
    if (component.reduce((n, r) => n + area(r), 0) < area(hull) * 0.46 ||
        exclusions.some(r => covered(r, hull) > 0.12) ||
        // Wordy axis labels inside a painted panel are not intervening
        // paragraphs. Do not waive the prose check for detector boxes alone.
        prose.some(line => covered(line, hull) > 0.3 && !component.some(tile =>
          covered(line, tile) > 0.9 && paint.some(r => covered(r, tile) > 0.8 && covered(tile, r) > 0.8)))) continue;
    const keyed = panels.every(p => p.label);
    // An unmarked, paint-only component must repeat a physical frame, not
    // merely align arbitrary adjacent paths on the page.
    if (!keyed && !expected && component.some(r => !detections.includes(r) && !component.some(b => b !== r &&
      Math.min(area(b), area(r)) >= Math.max(area(b), area(r)) * 0.55 && neighbors(b, r, unit)))) continue;
    const owned = anchors.some(anchor => {
      if (adjacency(hull, anchor, layout, false) < 0.4 || separates(hull, anchor, dividers, unit) ||
          overlapY(hull, anchor) > unit * 0.25) return false;
      const centered = Math.abs(centerX(anchor) - centerX(hull)) <= width(hull) * 0.18;
      const spans = overlapX(anchor, hull) >= width(hull) * 0.65;
      const flush = component.length >= 3 && Math.abs(anchor[0] - hull[0]) < unit &&
        (overlapX(anchor, hull) >= width(hull) * 0.5 || component.every(r => overlapY(r, hull) >= height(hull) * 0.8));
      return centered || spans || keyed || !!expected || flush;
    });
    if (owned) groups.push({ rect: hull, panels, strength: 1 });
  }
  return groups;
}
