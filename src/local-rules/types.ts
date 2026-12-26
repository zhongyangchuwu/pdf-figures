import type { DocumentRect, DocumentRegion } from '../contracts.js';
import type { DocumentCaptionIdentity } from './caption-identity.js';
import type { LocalRuleProfile } from './profile.js';

export type LocalRuleRect = DocumentRect;

export interface LocalRuleRegion extends DocumentRegion {
  readonly kind: 'caption' | 'image' | 'table' | 'text' | 'heading';
  readonly format: 'text';
  readonly flow: 'body' | 'auxiliary';
}

export interface LocalRuleDiagnostic {
  readonly pageIndex: number;
  readonly ruleId: string;
  readonly outcome: 'candidate' | 'accepted' | 'rejected' | 'ambiguous';
  readonly reason: string;
  readonly captionId?: string;
  readonly candidateIds?: readonly string[];
  readonly rect?: LocalRuleRect;
}
export type LocalRuleObserver = (event: LocalRuleDiagnostic) => void;

/** One immutable, already-resolved configuration for the whole extraction. */
export interface RuleContext {
  readonly pageIndex: number;
  readonly profile: LocalRuleProfile;
  readonly trace?: (
    ruleId: string,
    outcome: LocalRuleDiagnostic['outcome'],
    reason: string,
    rect?: LocalRuleRect,
    candidateIds?: readonly string[],
    captionId?: string,
  ) => void;
}

export interface LocalFigureText {
  readonly text: string;
  readonly rect: LocalRuleRect;
  readonly fontSize: number;
  readonly hasEOL?: boolean;
}

export interface LocalFigurePage {
  readonly pageIndex: number;
  readonly viewBox: LocalRuleRect;
  readonly text: readonly LocalFigureText[];
  readonly graphics: readonly LocalRuleRect[];
}

export interface Line {
  readonly rect: LocalRuleRect;
  readonly text: string;
  readonly fontSize: number;
  readonly chunks: readonly LocalFigureText[];
}
export interface TextRow {
  rect: LocalRuleRect;
  readonly chunks: LocalFigureText[];
}
export interface Caption {
  readonly identity: DocumentCaptionIdentity;
  readonly rect: LocalRuleRect;
  readonly text: string;
}
export interface Graphic {
  readonly index: number;
  readonly rect: LocalRuleRect;
  /** Painted table boundary; it limits inferred text membership, not the native body parts. */
  readonly ruleBounds?: LocalRuleRect;
  /** Text membership proved by local adjacency or repeated caption-bounded cells. */
  readonly labels: ReadonlySet<Line>;
}

export interface PageTextLayout {
  readonly unit: number;
  readonly leading: number;
  readonly lines: readonly Line[];
  readonly captions: readonly Caption[];
  readonly captionLines: ReadonlySet<Line>;
  readonly barriers: ReadonlySet<Line>;
  readonly barrierLines: readonly Line[];
  readonly algorithmLeads: readonly Line[];
}

export interface TextEvidence {
  readonly rect: LocalRuleRect;
  readonly labels: ReadonlySet<Line>;
}

export interface PaintedComponent {
  readonly members: readonly LocalRuleRect[];
  readonly rect: LocalRuleRect;
}

export interface ComponentLink {
  readonly from: number;
  readonly to: number;
}
