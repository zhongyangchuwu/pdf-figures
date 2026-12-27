import type { DocumentRect } from '../contracts.js';
import { gapX, gapY, height, overlapX, overlapY, readingOrder, union, valid, width } from '../local-rules/geometry.js';
import type { LocalFigureText } from '../local-rules/types.js';
import { textLines, textScale } from '../local-rules/text.js';
import { captionLead, normalizeCaptionLabel } from '../v3/caption-label.js';
import { subjectAdmission, type SubjectAdmission } from '../v3/admission.js';
import type { ExhibitKind, V3Figure, VisualDetection } from '../v3/types.js';
import { displayEquations } from './equations.js';
import { parentLabel } from './mention-syntax.js';
import { collectMentions, linkMentions, readingPaths, sortMentions, type BodyMention, type PendingMention } from './mentions.js';

type Box = [number, number, number, number];

export interface PaperVisualIndexV1 {
  schemaVersion: '1.0';
  docHash: string;
  engineVersion: string;
  pages: Array<{ page: number; width: number; height: number; rotation: number }>;
  items: Array<{
    id: string;
    kind: ExhibitKind | 'equation';
    label: string | null;
    page: number;
    subjectBox: Box;
    captionBox: Box | null;
    captionText: string;
    footnoteBoxes: Box[];
    footnoteText: string;
    subpanels: Array<{ label: string; box: Box; captionText: string }>;
    mentions: BodyMention[];
    confidence: number;
    flags: string[];
  }>;
}

/** The CropBox and all input rectangles are in unrotated, bottom-left PDF user space. */
export interface IndexPage {
  readonly pageIndex: number;
  readonly viewBox: DocumentRect;
  readonly rotation: number;
  readonly userUnit: number;
  readonly text: readonly LocalFigureText[];
  readonly visual: readonly VisualDetection[];
  readonly graphics?: readonly DocumentRect[];
}

type Item = PaperVisualIndexV1['items'][number];
interface Pair {
  readonly key: string;
  readonly fullLabel: string;
  readonly record: V3Figure;
  readonly body: DocumentRect;
}

const UNPAIRED_SCORE = 0.90;

function intersection(a: DocumentRect, b: DocumentRect): number {
  return Math.max(0, overlapX(a, b)) * Math.max(0, overlapY(a, b));
}

function area(rect: DocumentRect): number {
  return width(rect) * height(rect);
}

function sameRegion(a: DocumentRect, b: DocumentRect): boolean {
  return intersection(a, b) >= Math.min(area(a), area(b)) * 0.67;
}

/** Output is in unrotated, CropBox-relative points with a top-left origin. */
export function buildPaperIndex(
  docHash: string, engineVersion: string, pages: readonly IndexPage[], records: readonly V3Figure[],
): PaperVisualIndexV1 {
  const ordered = [...pages].sort((a, b) => a.pageIndex - b.pageIndex);
  const builder = paperIndexBuilder(docHash, engineVersion, (ordered.at(-1)?.pageIndex ?? -1) + 1);
  const byPage = new Map<number, V3Figure[]>();
  for (const record of records) {
    const group = byPage.get(record.pageIndex);
    if (group) group.push(record);
    else byPage.set(record.pageIndex, [record]);
  }
  for (const page of ordered) {
    builder.append(page, byPage.get(page.pageIndex) ?? []);
  }
  return builder.finish();
}

/** Ordered single pass. Do not close over IndexPage: it contains every text
 * run and detection on the page, neither of which is needed for final linking. */
export function paperIndexBuilder(docHash: string, engineVersion: string, pageCount?: number) {
  const index: PaperVisualIndexV1 = { schemaVersion: '1.0', docHash, engineVersion, pages: [], items: [] };
  const targets: Record<Item['kind'], Map<string, Item[]>> = { figure: new Map(), table: new Map(), equation: new Map() };
  const pending: PendingMention[] = [];
  const usedIds = new Set<string>();
  let bottomCaption: Item | undefined;
  let afterReferences = false;
  let chinese = false;

  function register(item: Item, key: string, prefix: string): void {
    const lookup = targets[item.kind];
    const items = lookup.get(key);
    const base = `${prefix}-${key}`;
    item.id = items ? `${base}-p${item.page}` : base;
    if (usedIds.has(item.id)) item.id += `-${(items?.length ?? 0) + 1}`;
    usedIds.add(item.id);
    if (items) items.push(item);
    else lookup.set(key, [item]);
  }

  function append(page: IndexPage, local: readonly V3Figure[]): Item[] {
    // Carry the document language onto formula-only leaves without retaining text runs.
    chinese ||= chineseProse(page.text);
    index.pages.push({
      page: page.pageIndex + 1, width: width(page.viewBox) * page.userUnit,
      height: height(page.viewBox) * page.userUnit, rotation: ((page.rotation % 360) + 360) % 360,
    });
    const exclusions: DocumentRect[] = [];
    const occupied: DocumentRect[] = [];
    const captions: DocumentRect[] = [];
    const families: Record<ExhibitKind, Map<string, Pair[]>> = { figure: new Map(), table: new Map() };
    for (const record of local) {
      if (record.caption.parts.length) captions.push(...record.caption.parts.map((part) => part.rect));
      else captions.push(record.caption.rect);
      for (const note of record.footnotes ?? []) captions.push(note.rect);
      if (!record.body || !valid(record.body.rect)) continue;
      occupied.push(record.body.rect);
      const lead = captionLead(record.label);
      const fullLabel = lead?.kind === record.kind ? lead.label : normalizeCaptionLabel(record.label);
      if (!/^(?:(?:extended|scheme)-)?[a-z]?\d+(?:[.-]\d+)*(?:[a-z]|\(\d{1,2}\))?$/u.test(fullLabel)) continue;
      if (!boxOnPage(record.body.rect, page)) continue;
      const key = parentLabel(fullLabel);
      const lookup = families[record.kind];
      const group = lookup.get(key);
      const pair = { key, fullLabel, body: record.body.rect, record };
      if (group) group.push(pair);
      else lookup.set(key, [pair]);
    }
    exclusions.push(...captions, ...occupied);
    const pageItems: Item[] = [];
    for (const kind of ['figure', 'table'] as const) {
      for (const pairs of families[kind].values()) {
        pairs.sort((a, b) => readingOrder(a.body, b.body) || readingOrder(a.record.caption.rect, b.record.caption.rect) ||
          a.record.caption.text.localeCompare(b.record.caption.text));
        const roots: Pair[][] = [];
        const panels: Pair[] = [];
        for (const pair of pairs) {
          if (pair.key !== pair.fullLabel) panels.push(pair);
          else {
            const duplicate = roots.find(([root]) => sameRegion(root!.body, pair.body));
            if (duplicate) duplicate.push(pair);
            else roots.push([pair]);
          }
        }
        if (!roots.length) roots.push(panels);
        else {
          for (const panel of panels) {
            let owner: Pair[] | undefined;
            let overlap = 0;
            for (const root of roots) {
              const shared = intersection(root[0]!.body, panel.body);
              if (shared > overlap) { owner = root; overlap = shared; }
            }
            if (owner && overlap >= area(panel.body) * 0.5) owner.push(panel);
          }
        }
        for (const group of roots) {
          const item = pairedItem(page, group);
          register(item, group[0]!.key, kind === 'figure' ? 'fig' : 'tab');
          pageItems.push(item);
        }
      }
    }
    const admission = subjectAdmission(page);
    const nearEnd = pageCount !== undefined && page.pageIndex >= pageCount - 2;
    const unpaired = unpairedItems(page, occupied, captions, admission, afterReferences, nearEnd);
    afterReferences ||= admission.hasBackMatter();
    for (const detection of unpaired) exclusions.push(detection.rect);
    unpaired.sort((a, b) => readingOrder(a.rect, b.rect) || a.kind.localeCompare(b.kind));
    for (const [i, detection] of unpaired.entries()) {
      const item = emptyItem(page, detection.kind, boxOnPage(detection.rect, page)!, detection.score);
      item.id = `unpaired-p${item.page}-${i + 1}`;
      item.flags.push('unpaired', 'needs-review');
      pageItems.push(item);
    }
    // An equation on the next leaf must not break a preceding figure's continued legend.
    if (bottomCaption?.page === page.pageIndex && !pageItems.length)
      continueLegend(bottomCaption, page, exclusions);
    const equations = displayEquations(page, exclusions);
    for (const [i, formula] of equations.entries()) {
      const subject = boxOnPage(formula.rect, page);
      if (!subject) continue;
      const item = emptyItem(page, 'equation', subject, formula.score);
      const { number, numberBox } = formula;
      if (number && numberBox) {
        item.captionBox = boxOnPage(numberBox, page);
        item.captionText = `(${number})`;
        item.label = `${chinese ? '式' : 'Eq.'} ${item.captionText}`;
        register(item, normalizeCaptionLabel(number), 'eq');
        exclusions.push(numberBox);
      } else {
        item.id = `eq-p${item.page}-${i + 1}`;
      }
      exclusions.push(formula.rect);
      pageItems.push(item);
    }
    pageItems.sort((a, b) => a.subjectBox[1] - b.subjectBox[1] || a.subjectBox[0] - b.subjectBox[0] ||
      a.kind.localeCompare(b.kind) || (a.label ?? '').localeCompare(b.label ?? ''));
    index.items.push(...pageItems);
    const last = pageItems.findLast(item => item.kind !== 'equation');
    const pageHeight = height(page.viewBox) * page.userUnit;
    bottomCaption = last?.captionBox && last.captionBox[1] > pageHeight * 0.7 &&
      height(last.subjectBox) > pageHeight * 0.4 && !last.captionText.includes('\n') ? last : undefined;
    collectMentions(page.pageIndex + 1, page.text, exclusions, pending, (rect) => boxOnPage(rect, page));
    return pageItems;
  }
  function finish(): PaperVisualIndexV1 {
    linkMentions(pending, targets);
    for (const lookup of Object.values(targets)) {
      for (const group of lookup.values()) {
        for (const item of group) {
          if (group.length > 1 && !item.flags.includes('needs-review')) item.flags.push('needs-review');
          sortMentions(item.mentions);
        }
      }
    }
    return index;
  }
  return { append, finish };
}

function chineseProse(text: readonly LocalFigureText[]): boolean {
  let han = 0;
  for (const run of text) {
    if (!/\p{Script=Han}/u.test(run.text)) continue;
    if (/式\s*[（(［[]\s*\d/u.test(run.text)) return true;
    for (const c of run.text) if (/\p{Script=Han}/u.test(c) && ++han >= 16) return true;
  }
  return false;
}

/** A full-page exhibit can have a one-line key and a separately typeset
 * legend. Keep the real local caption box; never union boxes across pages. */
function continueLegend(item: Item, page: IndexPage, exclusions: DocumentRect[]): void {
  const key = captionLead(item.captionText);
  if (!key || !key.punctuated || key.reference) return;
  const unit = textScale(page.text, 10);
  const columns = [...readingPaths(textLines(page.text, unit), unit)];
  const first = columns.find(path => {
    const line = path[0]!;
    if (path.length < 2 || page.viewBox[3] - line.rect[3] > height(page.viewBox) * 0.2) return false;
    const lead = captionLead(line.text);
    return lead && lead.titled && lead.punctuated && !lead.reference && lead.kind === key.kind && lead.label === key.label;
  });
  if (!first) return;
  const start = first[0]!;
  const right = columns.find(path => {
    const line = path[0]!;
    return path.length > 1 && line.rect[0] > start.rect[2] &&
      Math.abs(line.rect[3] - start.rect[3]) <= unit * 0.6 && Math.abs(line.fontSize - start.fontSize) < unit * 0.15;
  });
  const lines = right ? [...first, ...right] : first;
  if (lines.some((line, i) => i && captionLead(line.text))) return;
  const text = lines.map(line => line.text).join('\n');
  item.captionText += `\n${text}`;
  item.flags.push('caption-continues');
  for (const line of lines) exclusions.push(line.rect);
  if (item.subpanels.length) {
    const descriptions = subcaptions(text);
    for (const panel of item.subpanels) panel.captionText ||= descriptions.get(panel.label) ?? '';
  }
}

function boxOnPage(rect: DocumentRect, page: IndexPage): Box | null {
  const [left, bottom, right, top] = page.viewBox;
  const u = page.userUnit;
  const box: Box = [
    (Math.max(left, rect[0]) - left) * u, (top - Math.min(top, rect[3])) * u,
    (Math.min(right, rect[2]) - left) * u, (top - Math.max(bottom, rect[1])) * u,
  ];
  return valid(box) ? box : null;
}

function emptyItem(page: IndexPage, kind: Item['kind'], subjectBox: Box, confidence: number): Item {
  return {
    id: '', kind, label: null, page: page.pageIndex + 1, subjectBox, captionBox: null, captionText: '',
    footnoteBoxes: [], footnoteText: '', subpanels: [], mentions: [], confidence, flags: [],
  };
}

function pairedItem(page: IndexPage, pairs: readonly Pair[]): Item {
  const { key, fullLabel, record, body } = pairs[0]!;
  const root = key === fullLabel;
  const subject = root ? body : pairs.reduce((rect, pair) => union(rect, pair.body), body);
  const caption = root ? record.caption.rect : pairs.reduce((rect, pair) => union(rect, pair.record.caption.rect), record.caption.rect);
  let score = 0;
  for (const visual of page.visual) {
    if (visual.kind !== record.kind || !(visual.score > score && visual.score <= 1) || !valid(visual.rect)) continue;
    for (let i = 0; i < (root ? 1 : pairs.length); i++) {
      const measured = pairs[i]!.body;
      const shared = intersection(measured, visual.rect);
      if (shared >= area(measured) * 0.5 && shared >= area(visual.rect) * 0.5) {
        score = visual.score;
        break;
      }
    }
  }
  // No single tile covers half of a three-panel parent. Only credit the
  // aggregate when every tile has its own closely matching visual evidence.
  if (score < 0.75 && root && record.subpanels.length > 1) {
    let weakest = 1;
    for (const { rect } of record.subpanels) {
      let best = 0;
      for (const visual of page.visual) {
        if (visual.kind === record.kind && visual.score > best && visual.score <= 1 && valid(visual.rect) &&
            intersection(rect, visual.rect) >= 0.7 * Math.max(area(rect), area(visual.rect))) best = visual.score;
      }
      weakest = Math.min(weakest, best);
      if (weakest <= score) break;
    }
    score = Math.max(score, weakest);
  }
  // A strong proposal confirms the subject class, not the quality of its
  // link. Grade those pairs by PDF alignment and separation. Raw backend
  // scores remain available to diagnostics via onVisualPage.
  if (score >= 0.75) {
    const x = Math.max(0, overlapX(subject, caption)) / Math.min(width(subject), width(caption));
    const y = Math.max(0, overlapY(subject, caption)) / Math.min(height(subject), height(caption));
    const gap = Math.max(gapX(subject, caption), gapY(subject, caption)) * page.userUnit;
    score = Math.round((0.75 + 0.25 * Math.max(x, y) / (1 + gap / 36)) * 1000) / 1000;
  }
  const item = emptyItem(page, record.kind, boxOnPage(subject, page)!, score);
  const script = captionLead(record.caption.text)?.script;
  const noun = record.kind === 'figure' ? (script === 'zh' ? '图' : 'Figure') : (script === 'zh' ? '表' : 'Table');
  item.label = key.startsWith('scheme-') ? `Scheme ${key.slice('scheme-'.length)}` :
    key.startsWith('extended-') ? `Extended Data ${noun} ${key.slice('extended-'.length)}` : `${noun} ${key}`;
  item.captionBox = boxOnPage(caption, page);
  item.captionText = root ? record.caption.text : [...new Set(pairs.map((pair) => pair.record.caption.text))].join('\n');
  if (score < 0.5) item.flags.push('low-confidence', 'needs-review');
  else if (!root || !item.captionBox) item.flags.push('needs-review');
  const notes: string[] = [];
  const panelText = subcaptions(record.caption.text);
  const addPanel = (label: string, rect: DocumentRect, text: string): void => {
    const box = boxOnPage(rect, page);
    if (!box) return;
    // Two absent keys are not evidence of identity. An inset can overlap
    // most of its own area with a much larger sibling, but not vice versa.
    const existing = item.subpanels.find(panel => panel.label === label && (label
      ? sameRegion(panel.box, box)
      : intersection(panel.box, box) >= Math.max(area(panel.box), area(box)) * 0.67));
    if (!existing) item.subpanels.push({ label, box, captionText: text });
    else if (!existing.captionText) existing.captionText = text;
  };
  for (const pair of pairs) {
    for (const note of pair.record.footnotes ?? []) {
      const box = boxOnPage(note.rect, page);
      if (!box || item.footnoteBoxes.some((existing, i) => notes[i] === note.text && sameRegion(existing, box))) continue;
      item.footnoteBoxes.push(box);
      notes.push(note.text);
    }
    const suffix = pair.fullLabel.slice(key.length);
    if (suffix) {
      const label = suffix.startsWith('(') ? suffix : `(${suffix})`;
      addPanel(label, pair.body, pair.record.caption.text);
    } else {
      for (const sub of pair.record.subpanels) {
        const bare = sub.label?.normalize('NFKC').trim().replace(/^\(|\)$/gu, '').toLowerCase() ?? '';
        const label = bare ? `(${bare})` : '';
        addPanel(label, sub.rect, panelText.get(label) ?? '');
      }
    }
  }
  // A single resolved parent already has reading order, including rows
  // whose upper edges differ by a fraction of a glyph.
  if (pairs.length > 1) item.subpanels.sort((a, b) => a.box[1] - b.box[1] || a.box[0] - b.box[0]);
  item.footnoteText = notes.join('\n');
  return item;
}

function subcaptions(text: string): Map<string, string> {
  const output = new Map<string, string>();
  let label: string | undefined;
  let start = 0;
  for (const marker of text.matchAll(/(?<![\p{L}\p{N}])[(（]([a-z]|\d{1,2})[)）](?=\s|\p{Script=Han}|[:：])/giu)) {
    if (label && !output.has(label)) output.set(label, text.slice(start, marker.index).trim());
    label = `(${marker[1]!.toLowerCase()})`;
    start = marker.index + marker[0].length;
  }
  if (label && !output.has(label)) output.set(label, text.slice(start).trim());
  return output;
}

function unpairedItems(
  page: IndexPage, occupied: readonly DocumentRect[], captions: readonly DocumentRect[],
  admission: SubjectAdmission, afterReferences: boolean, nearEnd: boolean,
): Array<VisualDetection & { readonly kind: ExhibitKind }> {
  const subjects = page.visual.filter((candidate): candidate is VisualDetection & { readonly kind: ExhibitKind } => {
    if ((candidate.kind !== 'figure' && candidate.kind !== 'table') ||
      !(candidate.score >= UNPAIRED_SCORE && candidate.score <= 1) || !valid(candidate.rect)) return false;
    const box = boxOnPage(candidate.rect, page);
    if (!box || width(box) < Math.min(width(page.viewBox) * page.userUnit * 0.08, 42) ||
      height(box) < Math.min(height(page.viewBox) * page.userUnit * 0.04, 24)) return false;
    if (occupied.some((rect) => sameRegion(rect, candidate.rect)) ||
      captions.some((rect) => intersection(rect, candidate.rect) >= area(candidate.rect) * 0.6)) return false;
    return !admission.isTextSubject(candidate.rect) &&
      !(candidate.kind === 'figure' && admission.isAuthorPortrait(candidate.rect, afterReferences, nearEnd));
  });
  subjects.sort((a, b) => b.score - a.score || readingOrder(a.rect, b.rect) || a.kind.localeCompare(b.kind));
  const selected: typeof subjects = [];
  for (const candidate of subjects) {
    if (!selected.some((other) => sameRegion(other.rect, candidate.rect))) selected.push(candidate);
  }
  return selected;
}
