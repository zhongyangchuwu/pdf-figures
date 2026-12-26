import { algorithmPanelLines, expansionBarrier } from './body-evidence.js';
import {
  boundsOf,
  contains,
  corridor,
  gapY,
  height,
  intersects,
  overlapX,
  overlapY,
  union,
  width,
} from './geometry.js';
import { compoundPanelBands, labelledPanelTail } from './compound-panels.js';
import { region } from './regions.js';
import { sameColumn } from './text.js';
import type {
  Caption,
  Graphic,
  LocalRuleRect,
  LocalRuleRegion,
  PageTextLayout,
  RuleContext,
} from './types.js';

function bandBlocked(
  band: LocalRuleRect,
  members: readonly Graphic[],
  caption: Caption,
  layout: PageTextLayout,
): boolean {
  // A nearer panel subcaption is not intervening document prose.
  const passage = corridor(caption.rect, band);
  return (
    layout.barrierLines.some(
      (line) =>
        (intersects(line.rect, band) || intersects(line.rect, passage)) &&
        !members.some((graphic) => graphic.labels.has(line)),
    ) ||
    layout.captions.some((other) => other !== caption && intersects(other.rect, band))
  );
}

function proposeBand(
  caption: Caption,
  captionId: string,
  graphics: readonly Graphic[],
  layout: PageTextLayout,
  context: RuleContext,
): readonly Graphic[] {
  const { captions, barrierLines, unit, leading } = layout;
  const { maxDistanceLines, minWidthEm, minHeightEm } = context.profile.association;
  const distanceLimit = leading * maxDistanceLines;
  const { pageIndex, trace } = context;
  const above: Graphic[] = [],
    below: Graphic[] = [];
  for (const graphic of graphics) {
    const r = graphic.rect;
    if (!sameColumn(caption.rect, r, unit)) continue;
    if (width(r) < unit * minWidthEm || height(r) < unit * minHeightEm) continue;
    // Independently headed algorithm panels are not measurement-table continuations.
    if (caption.identity.kind === 'table' && algorithmPanelLines(r, layout).length > 0) continue;
    const direction =
      r[1] >= caption.rect[3] - unit * 0.15
        ? above
        : r[3] <= caption.rect[1] + unit * 0.15
          ? below
          : null;
    if (!direction) continue;
    // A separately captioned object of another kind is not a continuation of this band.
    if (
      gapY(caption.rect, r) > distanceLimit &&
      captions.some(
        (other) =>
          other !== caption &&
          other.identity.kind !== caption.identity.kind &&
          sameColumn(other.rect, r, unit) &&
          !intersects(other.rect, r) &&
          gapY(other.rect, r) <= distanceLimit,
      )
    )
      continue;
    trace?.(
      'captionAssociation',
      'candidate',
      'aligned-body',
      r,
      [`graphic:${pageIndex}:${graphic.index}`],
      captionId,
    );
    const passage = corridor(caption.rect, r);
    if (
      barrierLines.some(
        (line) =>
          !graphic.labels.has(line) &&
          overlapX(line.rect, r) > width(line.rect) * 0.5 &&
          overlapY(line.rect, r) > height(line.rect) * 0.5,
      )
    ) {
      trace?.(
        'captionAssociation',
        'rejected',
        'prose-barrier',
        r,
        [`graphic:${pageIndex}:${graphic.index}`],
        captionId,
      );
      continue;
    }
    if (
      captions.some(
        (other) =>
          other !== caption && (intersects(other.rect, passage) || intersects(other.rect, r)),
      )
    ) {
      trace?.(
        'captionAssociation',
        'rejected',
        'caption-barrier',
        passage,
        [`graphic:${pageIndex}:${graphic.index}`],
        captionId,
      );
      continue;
    }
    direction.push(graphic);
  }
  // Keep complete same-kind bands until ownership resolution. Pruning a distant panel because
  // another same-kind caption is closer would split one repeated stack into unique claims.
  const bands: (readonly Graphic[])[] = [];
  let upperBands: readonly (readonly Graphic[])[] | undefined;
  for (const direction of [above, below]) {
    const directionalBands = compoundPanelBands(direction, unit, context);
    if (direction === above) upperBands = directionalBands;
    for (const connected of directionalBands) {
      const band = boundsOf(connected, (graphic) => graphic.rect);
      const nearby = connected.some((graphic) => gapY(graphic.rect, caption.rect) <= distanceLimit);
      if (nearby && !bandBlocked(band, connected, caption, layout)) {
        bands.push(connected);
        if (connected.length > 1)
          trace?.(
            'compoundPanels',
            'accepted',
            'unobstructed-panel-band',
            band,
            connected.map((graphic) => `graphic:${pageIndex}:${graphic.index}`),
            captionId,
          );
      } else
        trace?.(
          'captionAssociation',
          'rejected',
          nearby ? 'prose-or-caption-barrier' : 'outside-association-distance',
          band,
          connected.map((graphic) => `graphic:${pageIndex}:${graphic.index}`),
          captionId,
        );
    }
  }
  // Both directions, or disconnected nearby bands, are competing hypotheses. Do not guess.
  if (bands.length === 1) {
    const anchor = bands[0]!;
    // Supplement an existing claim, never replace it or change competing caption ownership.
    if (
      anchor.length === 1 &&
      upperBands &&
      upperBands.length > 1 &&
      upperBands.includes(anchor) &&
      captions.length === 1 &&
      caption.identity.kind === 'figure' &&
      context.profile.rules.compoundPanels.enabled
    ) {
      let recovered: Graphic[] | undefined;
      for (const upper of upperBands) {
        if (
          upper.some((graphic) => gapY(graphic.rect, caption.rect) <= distanceLimit) ||
          !labelledPanelTail(anchor[0]!, upper, caption.text, unit, context)
        )
          continue;
        const members = [...upper, anchor[0]!];
        const band = boundsOf(members, (graphic) => graphic.rect);
        if (
          bandBlocked(band, members, caption, layout) ||
          upperBands.some(
            (other) =>
              other !== upper && other !== anchor &&
              other.some((graphic) => intersects(graphic.rect, band)),
          )
        )
          continue;
        if (recovered) return [...anchor];
        recovered = members;
      }
      if (recovered) {
        trace?.(
          'compoundPanels',
          'accepted',
          'labelled-centered-panel-tail',
          boundsOf(recovered, (graphic) => graphic.rect),
          recovered.map((graphic) => `graphic:${pageIndex}:${graphic.index}`),
          captionId,
        );
        return recovered.sort((a, b) => a.index - b.index);
      }
    }
    return [...anchor].sort((a, b) => a.index - b.index);
  }
  trace?.(
    'captionAssociation',
    bands.length > 1 ? 'ambiguous' : 'rejected',
    bands.length > 1 ? 'competing-bands' : 'missing-uncontested-band',
    undefined,
    bands.flatMap((band) => band.map((graphic) => `graphic:${pageIndex}:${graphic.index}`)),
    captionId,
  );
  return [];
}

interface BodyEvidence {
  readonly rect: LocalRuleRect;
  readonly text: string;
}

function bodyEvidence(
  graphic: Graphic,
  caption: Caption,
  captionId: string,
  layout: PageTextLayout,
  context: RuleContext,
): BodyEvidence {
  const { lines, captionLines, barriers, unit } = layout;
  const { enabled, maxFontSizeEm, maxGapEm } = context.profile.rules.graphicLabels;
  const table = caption.identity.kind === 'table';
  const maxFontSize = unit * (table ? 1.4 : maxFontSizeEm);
  const margin = unit * (table ? 0.8 : maxGapEm);
  const ruleBounds = table ? graphic.ruleBounds : undefined;
  const labels: string[] = [];
  let rect = graphic.rect;
  for (const line of lines) {
    if (
      captionLines.has(line) ||
      ((barriers.has(line) || (!table && !enabled)) && !graphic.labels.has(line)) ||
      line.fontSize > maxFontSize ||
      !contains(graphic.rect, line.rect, margin) ||
      // The nearby-text fallback must not grow a sealed table into a footer or loose title.
      (ruleBounds && !contains(ruleBounds, line.rect) && !graphic.labels.has(line))
    )
      continue;
    const expanded = union(rect, line.rect);
    const barrier = expansionBarrier(rect, expanded, layout, graphic.labels);
    if (barrier) {
      context.trace?.(
        'captionAssociation',
        'rejected',
        `label-expansion-${barrier}`,
        expanded,
        [`graphic:${context.pageIndex}:${graphic.index}`],
        captionId,
      );
      continue;
    }
    rect = expanded;
    labels.push(line.text);
  }
  return { rect, text: labels.join('\n') };
}

export function pageFigureRegions(
  layout: PageTextLayout,
  graphics: readonly Graphic[],
  context: RuleContext,
): LocalRuleRegion[] {
  const { captions } = layout;
  const { pageIndex, trace } = context;
  if (!captions.length) return [];
  const ids = captions.map((_, index) => `local:${pageIndex}:caption:${index}`);
  const owners = new Map<Graphic, number>();
  const claims = new Map<Graphic, number>();
  // Only tracing needs provisional label evidence in every round, in event order.
  const traced: BodyEvidence[][] | undefined = trace ? [] : undefined;
  let proposals: readonly (readonly Graphic[])[];
  for (let round = 0; ; round++) {
    claims.clear();
    proposals = captions.map((caption, index) => {
      const candidates = owners.size
        ? graphics.filter((graphic) => (owners.get(graphic) ?? index) === index)
        : graphics;
      const proposal = proposeBand(caption, ids[index]!, candidates, layout, context);
      if (traced)
        traced[index] = proposal.map((graphic) =>
          bodyEvidence(graphic, caption, ids[index]!, layout, context),
        );
      for (const graphic of proposal) claims.set(graphic, (claims.get(graphic) ?? 0) + 1);
      return proposal;
    });
    if (round === captions.length || (!trace && captions.length === 1)) break;
    // Reserve only uncontested bands: two equally supported claims must remain ambiguous.
    const before = owners.size;
    proposals.forEach((proposal, index) => {
      if (proposal.every((graphic) => claims.get(graphic) === 1))
        for (const graphic of proposal) owners.set(graphic, index);
    });
    if (owners.size === before) break;
  }
  const regions: LocalRuleRegion[] = [];
  captions.forEach((caption, index) => {
    const id = ids[index]!;
    const proposed = proposals[index]!;
    const conflict = proposed.some((graphic) => claims.get(graphic)! > 1);
    const object =
      !conflict && proposed.length
        ? { id: `object:${id}`, kind: caption.identity.kind }
        : undefined;
    regions.push(region(id, pageIndex, 'caption', caption.rect, caption.text, object));
    if (conflict) {
      trace?.(
        'ownership',
        'ambiguous',
        'shared-body-ownership',
        undefined,
        proposed.map((graphic) => `graphic:${pageIndex}:${graphic.index}`),
        id,
      );
      return;
    }
    proposed.forEach((graphic, bodyIndex) => {
      const { rect, text } =
        traced?.[index]?.[bodyIndex] ?? bodyEvidence(graphic, caption, id, layout, context);
      trace?.(
        'captionAssociation',
        'accepted',
        'uncontested-body',
        rect,
        [`graphic:${pageIndex}:${graphic.index}`],
        id,
      );
      regions.push(
        region(
          `local:${pageIndex}:body:${graphic.index}`,
          pageIndex,
          caption.identity.kind === 'table' ? 'table' : 'image',
          rect,
          text,
          object,
        ),
      );
    });
  });
  return regions;
}
