import {
  documentCaptionIdentity,
  type DocumentCaptionIdentity,
} from './local-rules/caption-identity.js';
import {
  boundsOf,
  connectedComponents,
  gapY,
  height,
  intersects,
  overlapX,
  overlapY,
  union,
  width,
} from './local-rules/geometry.js';
import { documentTextBlocks } from './text-blocks.js';
import type {
  DocumentLocation,
  DocumentObjectGroup,
  DocumentRect,
  DocumentRegion,
} from './contracts.js';

const EPSILON = 0.01;
const CAPTION_GAP = 72;
const PANEL_GAP = 24;

function contains(outer: DocumentRect, inner: DocumentRect): boolean {
  return (
    outer[0] <= inner[0] + EPSILON &&
    outer[1] <= inner[1] + EPSILON &&
    inner[2] <= outer[2] + EPSILON &&
    inner[3] <= outer[3] + EPSILON
  );
}

function sameColumn(left: DocumentRect, right: DocumentRect): boolean {
  // Compare overlap without changing independently detected member rectangles.
  return overlapX(left, right) + EPSILON >= 0.9 * Math.min(width(left), width(right));
}

function adjacent(left: DocumentRect, right: DocumentRect): boolean {
  const xOverlap = overlapX(left, right);
  const yOverlap = overlapY(left, right);
  return (
    (-xOverlap <= CAPTION_GAP && yOverlap >= Math.min(height(left), height(right)) / 2) ||
    (-yOverlap <= PANEL_GAP && xOverlap > EPSILON && sameColumn(left, right))
  );
}

function regionBlocks(regions: readonly DocumentRegion[]) {
  return documentTextBlocks(regions).map(({ regions: parts }) => {
    const firstPage = parts[0]!.pageIndex;
    return {
      parts,
      page: parts.every((part) => part.pageIndex === firstPage) ? firstPage : -1,
      rect: boundsOf(parts, (part) => part.rect),
    };
  });
}

/** Reject body text, other captions and unknown native blocks between a caption and candidate panels. */
function unobstructed(
  regions: readonly DocumentRegion[],
  members: ReadonlySet<DocumentRegion>,
  captionBounds: DocumentRect,
  panels: readonly DocumentRegion[],
  envelope: DocumentRect,
  page: number,
  orders: ReadonlySet<number>,
): boolean {
  for (const region of regions) {
    if (members.has(region) || region.pageIndex !== page) continue;
    if (!intersects(envelope, region.rect, EPSILON)) continue;
    // Side-by-side captions can both claim one wide image. Keep those claims
    // until conflict resolution, rather than silently picking either column.
    if (
      region.kind === 'caption' &&
      !intersects(captionBounds, region.rect, EPSILON) &&
      overlapY(captionBounds, region.rect) > EPSILON
    )
      continue;
    if (
      region.flow !== 'body' &&
      region.kind !== 'caption' &&
      panels.some((panel) => contains(panel.rect, region.rect))
    )
      continue;
    return false;
  }
  let first = Infinity;
  let last = -Infinity;
  for (const member of members) {
    if (!member.sourceBlock) continue;
    first = Math.min(first, member.sourceBlock.order);
    last = Math.max(last, member.sourceBlock.order);
  }
  for (let order = first; order <= last; order++) if (!orders.has(order)) return false;
  return true;
}

/**
 * Preserve explicit provider objects even without captions; other regions use
 * conservative same-page caption association. Never extend explicit objects by proximity.
 */
export function documentObjectGroups(
  regions: readonly DocumentRegion[],
): readonly DocumentObjectGroup[] {
  const explicit = new Map<string, DocumentRegion[]>();
  for (const region of regions) {
    if (!region.sourceObject) continue;
    const members = explicit.get(region.sourceObject.id) ?? [];
    members.push(region);
    explicit.set(region.sourceObject.id, members);
  }
  const groups: DocumentObjectGroup[] = [];
  for (const [id, members] of explicit) {
    const kind = members[0]!.sourceObject!.kind;
    if (members.some((r) => r.sourceObject!.kind !== kind || r.pageIndex !== members[0]!.pageIndex))
      throw new Error('Incompatible explicit document object membership');
    const captions = members.filter((r) => r.kind === 'caption');
    let label = '';
    let title = captions.map((r) => r.text).join('\n');
    for (const member of members) {
      const identity = documentCaptionIdentity(member.text);
      if (identity?.kind !== kind) continue;
      label = identity.label;
      title ||= member.text;
      break;
    }
    groups.push({
      id: `object:${id}`,
      kind,
      label,
      title,
      captionRegionIds: captions.map((r) => r.id),
      memberRegionIds: members.map((r) => r.id),
      association: 'backend',
    });
  }
  return [...groups, ...geometricObjectGroups(regions.filter((r) => !r.sourceObject))];
}

function geometricObjectGroups(regions: readonly DocumentRegion[]): readonly DocumentObjectGroup[] {
  const captions: {
    identity: DocumentCaptionIdentity;
    parts: DocumentRegion[];
    page: number;
    rect: DocumentRect;
  }[] = [];
  const blocks = regionBlocks(regions);
  for (const { parts, page, rect } of blocks) {
    const first = parts[0]!;
    const identity = first.kind === 'caption' ? documentCaptionIdentity(first.text) : null;
    if (!identity) continue;
    const existing =
      page < 0
        ? undefined
        : captions.find(
            (caption) =>
              caption.page === page &&
              caption.identity.kind === identity.kind &&
              caption.identity.label === identity.label &&
              sameColumn(caption.rect, rect) &&
              gapY(caption.rect, rect) <= PANEL_GAP,
          );
    if (existing) {
      existing.parts.push(...parts);
      existing.rect = union(existing.rect, rect);
    } else captions.push({ identity, parts: [...parts], page, rect });
  }
  if (!captions.length) return [];
  const orders = new Set<number>();
  for (const region of regions) if (region.sourceBlock) orders.add(region.sourceBlock.order);
  const groups = captions.map(({ identity, parts, page, rect }): DocumentObjectGroup => {
    let panels: DocumentRegion[] = [];
    let association: DocumentObjectGroup['association'] = 'caption-only';
    if (page >= 0) {
      const candidates = blocks.filter(
        (block) =>
          block.page === page &&
          overlapX(block.rect, rect) > EPSILON &&
          block.parts.every(
            (part) => part.kind === 'image' || (identity.kind === 'table' && part.kind === 'table'),
          ),
      );
      for (const component of connectedComponents(candidates, (a, b) => adjacent(a.rect, b.rect))) {
        const hull = boundsOf(component, (block) => block.rect);
        const gap =
          hull[1] >= rect[3] - EPSILON
            ? hull[1] - rect[3]
            : identity.kind === 'table' && rect[1] >= hull[3] - EPSILON
              ? rect[1] - hull[3]
              : Infinity;
        if (gap > CAPTION_GAP || !sameColumn(hull, rect)) continue;
        const proposed = component.flatMap((block) => block.parts);
        const members = new Set([...parts, ...proposed]);
        if (!unobstructed(regions, members, rect, proposed, union(rect, hull), page, orders))
          continue;
        if (association === 'geometry') {
          association = 'ambiguous';
          panels = [];
          break;
        }
        panels = proposed;
        association = 'geometry';
      }
    }
    const members = new Set([...parts, ...panels]);
    return {
      id: `object:${parts[0]!.id}`,
      ...identity,
      title: parts[0]!.text.trim(),
      captionRegionIds: parts.map((part) => part.id),
      memberRegionIds: regions
        .filter(
          (region) =>
            members.has(region) ||
            (region.pageIndex === page &&
              region.flow !== 'body' &&
              region.kind !== 'caption' &&
              panels.some((panel) => contains(panel.rect, region.rect))),
        )
        .map((region) => region.id),
      association,
    };
  });
  const claims = new Map<string, number>();
  for (const group of groups) {
    for (const id of group.memberRegionIds) {
      if (!group.captionRegionIds.includes(id)) claims.set(id, (claims.get(id) ?? 0) + 1);
    }
  }
  return groups.map((group) =>
    group.memberRegionIds.some((id) => (claims.get(id) ?? 0) > 1)
      ? { ...group, memberRegionIds: group.captionRegionIds, association: 'ambiguous' }
      : group,
  );
}

/** Native navigation is single-page; retain every genuine member rectangle on the chosen page. */
export function documentObjectLocation(
  regions: readonly DocumentRegion[],
  group: DocumentObjectGroup,
): DocumentLocation {
  const ids = new Set(group.memberRegionIds);
  let pageIndex = Infinity;
  const rects = new Map<string, DocumentRect>();
  for (const region of regions) {
    if (!ids.has(region.id)) continue;
    if (region.pageIndex < pageIndex) {
      pageIndex = region.pageIndex;
      rects.clear();
    }
    if (region.pageIndex === pageIndex) rects.set(region.rect.join(','), region.rect);
  }
  return {
    pageIndex,
    rects: [...rects.values()],
  };
}
