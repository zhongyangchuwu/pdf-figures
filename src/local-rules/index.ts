import type { DocumentRegion } from '../contracts.js';
import { pageFigureRegions } from './association.js';
import { bodyLines, captionsFromLines } from './captions.js';
import { height, intersects, valid, width } from './geometry.js';
import { figureTextExclusions, paragraphRegions } from './paragraphs.js';
import { DEFAULT_LOCAL_RULE_PROFILE, type LocalRuleProfile } from './profile.js';
import { region } from './regions.js';
import { graphicsFromPage } from './structures.js';
import { lineLeading, textLines, textScale } from './text.js';
import type {
  LocalFigurePage,
  LocalRuleObserver,
  Line,
  LocalRuleDiagnostic,
  LocalRuleRegion,
  PageTextLayout,
  RuleContext,
} from './types.js';

export { documentCaptionIdentity, type DocumentCaptionIdentity } from './caption-identity.js';
export {
  DEFAULT_LOCAL_RULE_PROFILE,
  LOCAL_RULE_ENGINE_REVISION,
  LOCAL_RULE_GEOMETRY_REVISION,
  parseLocalRuleProfile,
  resolveLocalRuleProfile,
  type LocalRuleOptions,
  type LocalRuleProfile,
} from './profile.js';
export type {
  LocalFigurePage,
  LocalFigureText,
  LocalRuleDiagnostic,
  LocalRuleObserver,
  LocalRuleRect,
  LocalRuleRegion,
} from './types.js';

/** Pure, conservative caption-to-visual association in unrotated PDF coordinates. */
export function localFigureRegions(
  pages: readonly LocalFigurePage[],
  profile: LocalRuleProfile = DEFAULT_LOCAL_RULE_PROFILE,
  observe?: LocalRuleObserver,
): readonly LocalRuleRegion[] {
  return extractRegions(pages, 'figures', profile, observe);
}

/** Complete local regions, with explicit figure/caption text exclusions for paragraphs. */
export function localDocumentRegions(
  pages: readonly LocalFigurePage[],
  profile: LocalRuleProfile = DEFAULT_LOCAL_RULE_PROFILE,
  observe?: LocalRuleObserver,
): readonly LocalRuleRegion[] {
  return extractRegions(pages, 'document', profile, observe);
}

/** Explicit body and exclusion evidence for selection, independent of missing regions. */
export function localVisibleRegions(page: LocalFigurePage): readonly DocumentRegion[] {
  return extractRegions([page], 'visible', DEFAULT_LOCAL_RULE_PROFILE);
}

function extractRegions(
  pages: readonly LocalFigurePage[],
  mode: 'figures' | 'document',
  profile: LocalRuleProfile,
  observe?: LocalRuleObserver,
): LocalRuleRegion[];
function extractRegions(
  pages: readonly LocalFigurePage[],
  mode: 'visible',
  profile: LocalRuleProfile,
): DocumentRegion[];
function extractRegions(
  pages: readonly LocalFigurePage[],
  mode: 'figures' | 'document' | 'visible',
  profile: LocalRuleProfile,
  observe?: LocalRuleObserver,
): DocumentRegion[] {
  const result: DocumentRegion[] = [];
  let order = 0;
  for (const page of pages.length > 1
    ? [...pages].sort((a, b) => a.pageIndex - b.pageIndex)
    : pages) {
    const { pageIndex } = page;
    const trace: RuleContext['trace'] =
      observe &&
      ((ruleId, outcome, reason, rect, candidateIds, captionId) => {
        const event: { -readonly [K in keyof LocalRuleDiagnostic]: LocalRuleDiagnostic[K] } = {
          pageIndex,
          ruleId,
          outcome,
          reason,
        };
        if (captionId !== undefined) event.captionId = captionId;
        if (candidateIds !== undefined) event.candidateIds = candidateIds;
        if (rect !== undefined) event.rect = rect;
        observe(event);
      });
    const context = { pageIndex, profile, trace };
    const layout = pageTextLayout(page, context, mode === 'figures');
    if (!layout) continue;
    const graphics = graphicsFromPage(page, layout, context);
    const objects = pageFigureRegions(layout, graphics, context);
    result.push(...objects);
    if (mode === 'figures') continue;

    const excluded = figureTextExclusions(layout, graphics, objects, context);
    if (mode === 'visible') markPageMargins(page, layout, excluded);
    const paragraphs = paragraphRegions(pageIndex, layout, excluded, order);
    order += paragraphs.length;
    result.push(...paragraphs);
    if (mode === 'visible') {
      let index = 0;
      for (const line of excluded) {
        result.push({
          ...region(
            `local:${pageIndex}:excluded:${index++}`,
            pageIndex,
            'text',
            line.rect,
            line.text,
          ),
          flow: 'excluded',
        });
      }
    }
  }
  return result;
}

function markPageMargins(
  page: LocalFigurePage,
  { lines, unit }: PageTextLayout,
  excluded: Set<Line>,
): void {
  const [left, bottom, right, top] = page.viewBox;
  const edge = unit * 2;
  for (const line of lines) {
    const [x1, y1, x2, y2] = line.rect;
    const folio =
      line.fontSize <= unit &&
      /^(?:\d{1,4}|[ivxlcdm]{1,7})$/iu.test(line.text) &&
      (y1 <= bottom + edge ||
        y2 >= top - edge ||
        // Only admit the lowest, isolated line on the center axis, not an in-flow number or cell.
        (y2 <= bottom + (top - bottom) / 10 &&
          Math.abs(x1 + x2 - left - right) <= unit &&
          lines.length > 1 &&
          lines.every((other) => other === line || other.rect[1] >= y2 + unit)));
    const verticalLabel =
      (x1 <= left + edge || x2 >= right - edge) &&
      width(line.rect) <= unit * 1.4 &&
      height(line.rect) >= unit * 3;
    if (folio || verticalLabel) excluded.add(line);
  }
}

function pageTextLayout(
  page: LocalFigurePage,
  context: RuleContext,
  requireCaption: boolean,
): PageTextLayout | null {
  if (!valid(page.viewBox)) return null;
  const text = page.text.filter(
    (chunk) => chunk.text.trim() && valid(chunk.rect) && intersects(page.viewBox, chunk.rect),
  );
  const unit = textScale(text, Math.min(width(page.viewBox), height(page.viewBox)) / 60);
  const lines = textLines(text, unit);
  const leading = lineLeading(lines, unit);
  const { captions, captionLines } = captionsFromLines(lines, unit, leading, page.graphics);
  const { trace, pageIndex } = context;
  if (trace) {
    captions.forEach((caption, index) =>
      trace(
        'captions',
        'accepted',
        'authored-caption',
        caption.rect,
        undefined,
        `local:${pageIndex}:caption:${index}`,
      ),
    );
    if (!captions.length) trace('captions', 'rejected', 'missing-caption-evidence');
  }
  if (requireCaption && !captions.length) return null;
  const barriers = bodyLines(lines, captionLines, unit, leading);
  return {
    unit,
    lines,
    leading,
    captions,
    captionLines,
    barriers,
    barrierLines: [...barriers],
    algorithmLeads: lines.filter((line) => /^Algorithm\s+\d+\b/iu.test(line.text)),
  };
}
