import type { DocumentRect } from '../contracts.js';
import { centerX, centerY, height, overlapY, width } from '../local-rules/geometry.js';

export interface PageLink {
  readonly anchor: DocumentRect;
  readonly region: DocumentRect;
  readonly sideways: boolean;
  readonly ordinal?: number;
}

export function crossesLane(a: PageLink, b: PageLink): boolean {
  if (a.sideways !== b.sideways) return false;
  // A reversal matters only within a shared lane; staggered exhibits in
  // separate columns are independently ordered.
  const { anchor: p, region: r } = a;
  const { anchor: q, region: s } = b;
  // The vertical test alone cannot see a left/right reversal in a row
  // of consecutively numbered exhibits sharing a common baseline.
  if (a.ordinal !== undefined && b.ordinal !== undefined && Math.abs(a.ordinal - b.ordinal) === 1 &&
      overlapY(p, q) >= Math.min(height(p), height(q)) * 0.5 &&
      overlapY(r, s) >= Math.min(height(r), height(s)) * 0.5 &&
      (centerX(p) - centerX(q)) * (centerX(r) - centerX(s)) < 0) return true;
  const lane = Math.min(p[2], q[2], r[2], s[2]) - Math.max(p[0], q[0], r[0], s[0]);
  return lane >= 0.5 * Math.min(width(p), width(q), width(r), width(s)) &&
    (centerY(p) - centerY(q)) * (centerY(r) - centerY(s)) < 0;
}

export interface PairOption {
  readonly captionIndex: number;
  readonly score: number;
}

/** Exact weighted assignment with additional conflicts (overlapping bodies or crossed links). */
export function assignPairs<T extends PairOption>(
  options: readonly T[],
  captionCount: number,
  conflict: (a: T, b: T) => boolean,
): T[] {
  const groups = Array.from({ length: captionCount }, () => [] as number[]);
  const neighbors = groups.map(() => new Set<number>());
  const blocked = options.map(() => new Set<number>());
  for (const [i, a] of options.entries()) {
    groups[a.captionIndex]!.push(i);
    for (let j = 0; j < i; j++) {
      const b = options[j]!;
      if (a.captionIndex === b.captionIndex || !conflict(a, b)) continue;
      blocked[i]!.add(j);
      blocked[j]!.add(i);
      neighbors[a.captionIndex]!.add(b.captionIndex);
      neighbors[b.captionIndex]!.add(a.captionIndex);
    }
  }
  const weight = (index: number) => options[index]!.score;
  for (const group of groups) group.sort((a, b) => weight(b) - weight(a));

  const seen = new Set<number>();
  const matches: T[] = [];
  for (const [start, group] of groups.entries()) {
    if (!group.length || seen.has(start)) continue;
    const component = [start];
    seen.add(start);
    for (const id of component) {
      for (const other of neighbors[id]!) {
        if (seen.has(other)) continue;
        seen.add(other);
        component.push(other);
      }
    }
    if (component.length === 1) {
      if (weight(group[0]!) > 0) matches.push(options[group[0]!]!);
      continue;
    }
    component.sort((a, b) => neighbors[b]!.size - neighbors[a]!.size || groups[a]!.length - groups[b]!.length);
    // Blocking a choice is monotone. The first unblocked edge in each remaining
    // group bounds what that group can add, even if those edges conflict with each other.
    const chosen: number[] = [];
    const used = new Uint32Array(options.length);
    let best: number[] = [];
    let bestScore = 0;
    const solve = (depth: number, score: number): void => {
      let upperBound = score;
      for (let i = depth; i < component.length; i++) {
        const edge = groups[component[i]!]!.find((index) => !used[index]);
        if (edge !== undefined) upperBound += Math.max(0, weight(edge));
      }
      if (upperBound <= bestScore) return;
      if (depth === component.length) {
        bestScore = score;
        best = chosen.slice();
        return;
      }
      for (const edge of groups[component[depth]!]!) {
        if (weight(edge) <= 0) break;
        if (used[edge]) continue;
        chosen.push(edge);
        for (const index of blocked[edge]!) used[index]!++;
        solve(depth + 1, score + weight(edge));
        for (const index of blocked[edge]!) used[index]!--;
        chosen.pop();
      }
      solve(depth + 1, score);
    };
    solve(0, 0);
    for (const index of best) matches.push(options[index]!);
  }
  return matches;
}
