import type { DocumentRect } from './contracts.js';
import { localFigureRegions, type LocalFigurePage } from './local-rules/index.js';
import { bounds, boundsOf } from './local-rules/geometry.js';
import { documentObjectGroups } from './object-groups.js';

export type { DocumentRect } from './contracts.js';
export type { LocalFigurePage, LocalFigureText } from './local-rules/types.js';

export interface PdfFigure {
  readonly kind: 'figure' | 'table';
  readonly label: string;
  readonly pageIndex: number;
  readonly caption: { readonly text: string; readonly rect: DocumentRect };
  readonly body: {
    readonly rect: DocumentRect;
    readonly rects: readonly DocumentRect[];
    readonly text: string;
  } | null;
}

/** Find captioned figures and tables in caption order, using unrotated PDF user-space geometry. */
export function extractPageFigures(page: LocalFigurePage): readonly PdfFigure[] {
  const regions = localFigureRegions([page]);
  if (!regions.length) return [];
  const byId = new Map(regions.map((region) => [region.id, region]));
  const byFirstCaption = new Map(
    documentObjectGroups(regions).map((group) => [group.captionRegionIds[0], group]),
  );
  const figures: PdfFigure[] = [];
  for (const { id } of regions) {
    const group = byFirstCaption.get(id);
    if (!group) continue;
    const captions = group.captionRegionIds.map((id) => byId.get(id)!);
    let body: PdfFigure['body'] = null;
    if (group.association === 'backend' || group.association === 'geometry') {
      const rects: DocumentRect[] = [];
      const text: string[] = [];
      for (const member of group.memberRegionIds) {
        const region = byId.get(member)!;
        if (region.kind === 'caption') continue;
        rects.push(region.rect);
        if (region.text) text.push(region.text);
      }
      if (rects.length) body = { rect: bounds(rects), rects, text: text.join('\n') };
    }
    figures.push({
      kind: group.kind,
      label: group.label,
      pageIndex: page.pageIndex,
      caption: {
        text: captions.map((caption) => caption.text).join('\n'),
        rect: boundsOf(captions, (caption) => caption.rect),
      },
      body,
    });
  }
  return figures;
}
