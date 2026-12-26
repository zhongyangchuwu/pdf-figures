import type { DocumentRect } from '../contracts.js';

export type ExhibitKind = 'figure' | 'table';

export interface VisualDetection {
  readonly kind: ExhibitKind | 'figure-caption' | 'table-caption' | 'figure-footnote' | 'table-footnote'
    | 'isolate_formula' | 'formula_caption';
  readonly rect: DocumentRect;
  readonly score: number;
}

export interface CaptionPart {
  readonly rect: DocumentRect;
  readonly text: string;
}

export interface CaptionCandidate {
  readonly kind: ExhibitKind;
  readonly label: string;
  readonly rect: DocumentRect;
  readonly text: string;
  readonly parts: readonly CaptionPart[];
  /** Evidence strength in [0, 1], not a calibrated probability. */
  readonly confidence: number;
}

export interface Subpanel {
  readonly label?: string;
  readonly rect: DocumentRect;
}

export interface BodyCandidate {
  readonly rect: DocumentRect;
  readonly rects: readonly DocumentRect[];
  readonly subpanels: readonly Subpanel[];
  /** Evidence strength in [0, 1], not a calibrated probability. */
  readonly confidence: number;
}

export interface V3Figure {
  readonly kind: ExhibitKind;
  readonly label: string;
  readonly pageIndex: number;
  readonly caption: CaptionPart & { readonly parts: readonly CaptionPart[] };
  readonly body: { readonly rect: DocumentRect; readonly rects: readonly DocumentRect[] } | null;
  readonly footnotes?: readonly CaptionPart[];
  readonly subpanels: readonly Subpanel[];
}
