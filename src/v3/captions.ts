import type { DocumentRect } from '../contracts.js';
import type { LocalFigurePage, LocalFigureText, PdfFigure } from '../index.js';
import {
  boundsOf, centerX, centerY, contains, gapX, gapY, height, overlapX, overlapY,
  readingOrder, union, valid, width,
} from '../local-rules/geometry.js';
import { lineLeading, proseLine, sameColumn, textLines, textScale } from '../local-rules/text.js';
import type { Line } from '../local-rules/types.js';
import { isUnitLine } from './body-tables.js';
import { captionLead, normalizeCaptionLabel, type CaptionLead } from './caption-label.js';
import { captionFrame, sidewaysRun, turn } from './caption-rotation.js';
import type { CaptionCandidate, CaptionPart, ExhibitKind, VisualDetection } from './types.js';

export { normalizeCaptionLabel } from './caption-label.js';

interface Seed {
  readonly line: Line;
  readonly lead: CaptionLead;
  readonly box?: VisualDetection;
  readonly native?: PdfFigure;
  readonly body?: DocumentRect;
}

interface Heading {
  readonly seed: Seed;
  readonly variants: CaptionCandidate[];
}

interface CaptionLayout {
  readonly lines: readonly Line[];
  readonly leads: ReadonlyMap<Line, CaptionLead>;
  readonly blockers: readonly DocumentRect[];
  readonly visualBodies: readonly DocumentRect[];
  readonly figureBodies: readonly DocumentRect[];
  readonly footnotes: readonly VisualDetection[];
  readonly detections: readonly VisualDetection[];
  readonly sideways: boolean;
  readonly unit: number;
  readonly leading: number;
}

const NOTE = /^(?:notes?\s*[:.：]|sources?\s*[:.：]|copyright\b|doi\s*:|(?:数据来源|资料来源|来源)\s*[:：]|[附备說说]?注\s*(?:[:：.]|\d+[.、)]))/iu;
const PANEL = /^\s*[（(](?:[a-z]|\d{1,2})[)）](?:\s|$|\p{Script=Han})/iu;
const STOP = /[.!?。！？；;]\s*$/u;
const LETTER = /\p{L}/u;
const NUMBER_TAIL = /^[.,]?\d[\d.,]*(?:\s*[%‰°])?[.!?。！？)]?$/u;
const OPEN_OPERATOR = /[<=>≤≥±]\s*$/u;

function coverage(outer: DocumentRect, inner: DocumentRect): number {
  return Math.max(0, overlapX(outer, inner)) * Math.max(0, overlapY(outer, inner)) /
    (width(inner) * height(inner));
}

/** Some PDFs split one word into overlapping runs, painting the boundary
 * glyph twice. Only fuse a measured overlap with the same printed suffix. */
function captionRuns(text: readonly LocalFigureText[], visual: readonly VisualDetection[]): readonly LocalFigureText[] {
  let fixed: Map<LocalFigureText, LocalFigureText | null> | undefined;
  for (const box of visual) {
    if (!box.kind.endsWith('-caption') || box.score < 0.2) continue;
    const local = text.filter(r => coverage(box.rect, r.rect) >= 0.65 && !fixed?.has(r))
      .sort((a, b) => a.rect[0] - b.rect[0]);
    for (const [i, start] of local.entries()) {
      if (fixed?.has(start)) continue;
      let run = start;
      for (let j = i + 1; j < local.length; j++) {
        const next = local[j]!;
        const overlap = run.rect[2] - next.rect[0];
        const em = run.fontSize;
        if (overlap < -em * 0.6) break;
        if (fixed?.has(next) || next.rect[2] <= run.rect[2] ||
            Math.abs(em - next.fontSize) > em * 0.1 ||
            Math.abs(run.rect[1] - next.rect[1]) > em * 0.14) continue;
        // A font with a missing ascent can leave a label only descent-high.
        // A normally sized neighbor on its baseline supplies the line height.
        const flat = height(run.rect) < em * 0.5 && height(next.rect) >= em * 0.7;
        if (!flat && (overlap < em * 0.2 || overlap > em * 2)) continue;
        let repeated = 0;
        if (!flat) {
          const pitch = width(next.rect) / next.text.length;
          for (let k = 1; k < next.text.length && k * pitch < overlap + em * 0.35; k++) {
            if (run.text.endsWith(next.text.slice(0, k)) && Math.abs(k * pitch - overlap) < em * 0.35) repeated = k;
          }
          if (!repeated) continue;
        }
        run = { ...next, text: run.text + (overlap < -em * 0.12 ? ' ' : '') + next.text.slice(repeated),
          rect: union(run.rect, next.rect) };
        fixed ??= new Map();
        fixed.set(start, run);
        fixed.set(next, null);
      }
    }
  }
  if (!fixed) return text;
  const repaired: LocalFigureText[] = [];
  for (const run of text) {
    const replacement = fixed.get(run);
    if (replacement !== null) repaired.push(replacement ?? run);
  }
  return repaired;
}

function captionRows(page: LocalFigurePage, unit: number, visual: readonly VisualDetection[]): Line[] {
  const rows: Line[] = [];
  for (const line of textLines(captionRuns(page.text, visual), unit)) {
    const first = captionLead(line.text);
    if (!first || first.reference || line.chunks.length < 2) {
      rows.push(line);
      continue;
    }
    // A shared baseline can contain two authored headings with a small gap, not a wrap.
    // Split only at a PDF chunk boundary and only at the same kind/number in the other language.
    let text = line.chunks[0]!.text;
    let split = false;
    for (let i = 1; i < line.chunks.length; i++) {
      const chunk = line.chunks[i]!;
      const gap = chunk.rect[0] - line.chunks[i - 1]!.rect[2];
      const second = gap > unit * 0.12 ? captionLead(chunk.text) : null;
      if (second && !second.reference && second.kind === first.kind && second.label === first.label &&
        second.script !== first.script && captionLead(text)?.titled) {
        const left = line.chunks.slice(0, i);
        const right = line.chunks.slice(i);
        let title = chunk.text;
        for (let j = i + 1; j < line.chunks.length; j++) {
          const next = line.chunks[j]!;
          title += (next.rect[0] - line.chunks[j - 1]!.rect[2] > unit * 0.12 ? ' ' : '') + next.text;
        }
        const rightLead = captionLead(title);
        if (rightLead?.titled && !rightLead.reference) {
          rows.push(
            { chunks: left, text: text.replace(/\s+/gu, ' ').trim(), rect: boundsOf(left, (item) => item.rect), fontSize: textScale(left, unit) },
            { chunks: right, text: title.replace(/\s+/gu, ' ').trim(), rect: boundsOf(right, (item) => item.rect), fontSize: textScale(right, unit) },
          );
          split = true;
          break;
        }
      }
      text += (gap > unit * 0.12 ? ' ' : '') + chunk.text;
    }
    if (!split) rows.push(line);
  }
  return rows.sort((a, b) => readingOrder(a.rect, b.rect));
}

function visualCaption(line: Line, kind: ExhibitKind, visual: readonly VisualDetection[]): VisualDetection | undefined {
  let best: VisualDetection | undefined;
  let merit = 0;
  for (const box of visual) {
    if (box.kind !== `${kind}-caption`) continue;
    const covered = coverage(box.rect, line.rect);
    if (covered < 0.48) continue;
    const value = covered * (0.65 + 0.35 * box.score);
    if (value > merit) {
      best = box;
      merit = value;
    }
  }
  return best;
}

function nearBody(caption: DocumentRect, body: DocumentRect, unit: number): boolean {
  return height(body) >= 2 * unit && width(body) >= 4 * unit &&
    overlapX(caption, body) >= Math.min(width(caption), width(body)) * 0.42 &&
    overlapY(caption, body) <= height(caption) * 0.55 && gapY(caption, body) <= unit * 4.5;
}

function closestBody(caption: DocumentRect, boxes: readonly DocumentRect[], unit: number): DocumentRect | undefined {
  let best: DocumentRect | undefined;
  for (const box of boxes) {
    if (nearBody(caption, box, unit) && (!best || gapY(caption, box) < gapY(caption, best))) best = box;
  }
  return best;
}

function paragraphContinuation(before: Line, after: Line, unit: number, leading: number): boolean {
  const distance = centerY(before.rect) - centerY(after.rect);
  return distance >= unit * 0.65 && distance <= leading * 1.34 &&
    Math.abs(before.fontSize - after.fontSize) <= unit * 0.075 &&
    Math.abs(before.rect[0] - after.rect[0]) <= unit * 1.15 &&
    sameColumn(before.rect, after.rect, unit) && proseLine(before, unit) && proseLine(after, unit);
}

function followsProse(seed: Seed, lines: readonly Line[], leads: ReadonlyMap<Line, CaptionLead>, unit: number, leading: number): boolean {
  const witnessed = seed.box || seed.body;
  if (witnessed && seed.lead.punctuated) return false;
  for (const line of lines) {
    if (centerY(line.rect) <= centerY(seed.line.rect)) break;
    if (leads.has(line) || STOP.test(line.text) || !paragraphContinuation(line, seed.line, unit, leading)) continue;
    if (!witnessed || lines.some(next => next !== seed.line && !leads.has(next) &&
      paragraphContinuation(seed.line, next, unit, leading))) return true;
  }
  return false;
}

function crossesBoundary(seed: Seed, last: Line, next: Line, blockers: readonly DocumentRect[], unit: number): boolean {
  for (const box of blockers) {
    if (overlapX(box, next.rect) < Math.min(width(next.rect), width(box)) * 0.54) continue;
    if (height(box) <= unit * 0.32 && width(box) >= unit * 6 &&
      box[1] >= next.rect[3] - unit * 0.15 && box[3] <= last.rect[1] + unit * 0.15) return true;
    if (height(box) > unit * 1.6 && !contains(box, seed.line.rect, unit * 0.15) &&
      coverage(box, next.rect) >= 0.64) return true;
  }
  return false;
}

/** A bare label can introduce a new text track, but only on the caption side of a witnessed body. */
function bareTitle(seed: Seed, line: Line, layout: CaptionLayout, gap: number, distance: number): boolean {
  const { unit, sideways, detections, blockers, leading } = layout;
  if (seed.lead.titled) return false;
  const fontChange = Math.abs(line.fontSize - seed.line.fontSize);
  const detached = sideways && seed.native && gapX(seed.line.rect, line.rect) <= seed.line.fontSize * 14;
  if (detached && gap <= unit * 0.88 && fontChange <= Math.min(unit, seed.line.fontSize) * 0.19 &&
      visualCaption(line, seed.lead.kind, detections)) return true;
  if (!proseLine(line, unit) || gap > seed.line.fontSize * 0.62 ||
      distance > Math.min(leading * 1.5, seed.line.fontSize * 1.65) || fontChange > seed.line.fontSize * 0.18) return false;
  if (detached) {
    // Rotated table labels can be centered over a left-aligned description. A
    // spanning detection and the drawn table edge corroborate the detached line.
    if (seed.lead.kind === 'table' &&
        detections.some(({ kind, rect }) => (kind === 'table' || kind === 'figure') &&
          rect[3] <= line.rect[1] && line.rect[1] - rect[3] <= unit * 2.5 &&
          overlapX(rect, line.rect) >= width(line.rect) * 0.8 &&
          overlapX(rect, seed.line.rect) >= width(seed.line.rect) * 0.8) &&
        blockers.some((rect) => height(rect) <= unit * 0.32 && width(rect) >= unit * 4 &&
          rect[3] <= line.rect[1] && line.rect[1] - rect[3] <= unit * 2.5 &&
          overlapX(rect, line.rect) >= unit * 4)) return true;
  }
  const { body } = seed;
  return seed.lead.punctuated && body !== undefined &&
    Math.abs(line.rect[0] - seed.line.rect[0]) <= unit * 0.65 &&
    overlapX(body, line.rect) >= width(line.rect) * 0.75 &&
    (seed.lead.kind === 'figure' ? body[1] >= seed.line.rect[3] - unit * 0.3 : body[3] <= line.rect[1]);
}

function continuation(seed: Seed, layout: CaptionLayout, columnWidth?: number): Line[] {
  const { lines, leads, blockers, visualBodies, footnotes, unit, leading } = layout;
  const selected = [seed.line];
  let last = seed.line;
  let anchor = last;
  let step = 0;
  let trackWidth = width(last.rect);
  for (const line of lines) {
    const distance = centerY(last.rect) - centerY(line.rect);
    if (distance <= Math.min(height(line.rect), height(last.rect)) * 0.55) continue;
    if (distance > Math.max(leading * 1.75, anchor.fontSize * 1.85)) break;
    const gap = last.rect[1] - line.rect[3];
    const introduction = selected.length === 1 && bareTitle(seed, line, layout, gap, distance);
    const native = seed.native !== undefined && coverage(seed.native.caption.rect, line.rect) >= 0.72;
    const supported = (seed.box !== undefined && coverage(seed.box.rect, line.rect) >= 0.55) || native;
    // A raised exponent belongs to its baseline; it must not end the paragraph.
    if (supported && line.fontSize < anchor.fontSize * 0.8 && width(line.rect) < unit * 3) continue;
    const indent = line.rect[0] - anchor.rect[0];
    const center = Math.abs(centerX(line.rect) - centerX(anchor.rect));
    const aligns = sameColumn(anchor.rect, line.rect, unit) &&
      (Math.abs(indent) <= unit * 2.8 || center <= unit * 1.8);
    if (columnWidth !== undefined && line.rect[0] < anchor.rect[0] - unit * 0.55) continue;
    if (!aligns && !supported && !introduction) continue;
    // Native text and a non-overlapping Native body can disambiguate an
    // oversized visual body box; actual table rules remain hard boundaries.
    const outsideNativeBody = native && seed.native?.body &&
      overlapY(seed.native.body.rect, line.rect) <= height(line.rect) * 0.15;
    if (leads.has(line) || NOTE.test(line.text) || seed.lead.kind === 'table' && isUnitLine(line.text) ||
        footnotes.some((box) => coverage(box.rect, line.rect) >= 0.60 && coverage(box.rect, seed.line.rect) < 0.7) ||
        crossesBoundary(seed, last, line, blockers, unit) ||
        (!outsideNativeBody && crossesBoundary(seed, last, line, visualBodies, unit))) break;
    if (gap < -unit * 0.33 || gap > unit * (supported || introduction ? 0.88 : 0.62)) continue;
    if (!LETTER.test(line.text) && !(OPEN_OPERATOR.test(last.text) && NUMBER_TAIL.test(line.text))) continue;
    if (!introduction) {
      if (Math.abs(line.fontSize - anchor.fontSize) > Math.min(unit, anchor.fontSize) * (supported ? 0.19 : 0.10)) break;
      const end = STOP.test(last.text);
      const short = width(last.rect) < (columnWidth ?? trackWidth) * 0.75;
      // A large visual region can contain the start of the article. A change
      // to larger body type after a complete sentence is not a caption wrap.
      if (end && !native && line.fontSize > last.fontSize * 1.08 &&
          gap > last.fontSize * (seed.native ? 0.25 : 0.4) && !PANEL.test(line.text)) break;
      if (columnWidth !== undefined) {
        if (Math.abs(indent) > unit * 0.8 || line.rect[2] > anchor.rect[0] + columnWidth * 1.2 + unit ||
            distance > leading * 1.34 || end && (short || Math.abs(indent) > unit * 0.4)) break;
      } else if (!supported) {
        // A full prior line, regular leading and the same margin can carry
        // another sentence. A short final line or a paragraph indent cannot.
        const continuous = seed.body && step > 0 && !short && Math.abs(indent) <= unit * 0.4 &&
          Math.abs(distance - step) <= unit * 0.27;
        if (PANEL.test(line.text) || end && !continuous || indent > unit * 1.6 && center > unit * 0.8 ||
            selected.length >= 2 && short && width(line.rect) > width(last.rect) * 1.6) break;
      } else if (end && short && indent > unit * 0.8 && !PANEL.test(line.text)) break;
    }
    selected.push(line);
    last = line;
    step = distance;
    if (introduction) {
      anchor = line;
      trackWidth = width(line.rect);
    } else trackWidth = Math.max(trackWidth, width(line.rect));
  }
  return selected;
}

function partFromLines(lines: readonly Line[]): CaptionPart {
  return { rect: boundsOf(lines, (line) => line.rect), text: lines.map((line) => line.text).join('\n') };
}

/** A text track can end mid-line when the PDF switches font or text object. */
function authoredPart(
  lines: readonly Line[], text: LocalFigurePage['text'], box: DocumentRect | undefined, unit: number,
): CaptionPart {
  const part = partFromLines(lines);
  const envelope = box && coverage(box, part.rect) >= 0.55 &&
    width(box) <= width(part.rect) + unit * 10 && height(box) <= height(part.rect) + unit * 2.2
    ? union(part.rect, box) : part.rect;
  const known = new Set(lines.flatMap((line) => line.chunks));
  const extra = new Map<number, LocalFigurePage['text'][number][]>();
  for (const run of text) {
    if (known.has(run) || !run.text.trim() || height(run.rect) > run.fontSize * 2.6 ||
        coverage(envelope, run.rect) < 0.62 || captionLead(run.text) || NOTE.test(run.text) || PANEL.test(run.text)) continue;
    const dy = centerY(run.rect);
    let best = -1;
    let closest = Infinity;
    for (const [i, line] of lines.entries()) {
      const vertical = Math.abs(centerY(line.rect) - dy);
      if (vertical >= closest || vertical > unit * (run.fontSize < line.fontSize * 0.8 ? 0.6 : 0.43) ||
          run.fontSize < line.fontSize * 0.65 || run.fontSize > line.fontSize * 1.25 ||
          line.chunks.some(({ rect }) => {
            // Italic overhang can cover much of the next narrow glyph. Keep
            // edge continuations, not a second copy printed inside a run.
            const shared = overlapX(rect, run.rect);
            const narrow = Math.min(width(rect), width(run.rect));
            return shared >= narrow || shared > Math.max(narrow * 0.42, unit / 3);
          })) continue;
      closest = vertical;
      best = i;
    }
    if (best < 0) continue;
    const group = extra.get(best);
    if (group) group.push(run);
    else extra.set(best, [run]);
  }
  if (!extra.size) return part;
  let rect = part.rect;
  const content = lines.map((line, i) => {
    const added = extra.get(i);
    if (!added) return line.text;
    const ordered = [...line.chunks, ...added].sort((a, b) => a.rect[0] - b.rect[0]);
    const chunks = [];
    for (let start = 0; start < ordered.length;) {
      let stop = start + 1;
      let right = ordered[start]!.rect[2];
      let anchored = known.has(ordered[start]!);
      while (stop < ordered.length && ordered[stop]!.rect[0] - right <= unit * 0.67) {
        const chunk = ordered[stop++]!;
        right = Math.max(right, chunk.rect[2]);
        anchored ||= known.has(chunk);
      }
      if (anchored) for (let j = start; j < stop; j++) chunks.push(ordered[j]!);
      start = stop;
    }
    if (chunks.length === line.chunks.length) return line.text;
    let value = chunks[0]!.text;
    for (let j = 1; j < chunks.length; j++) {
      const chunk = chunks[j]!;
      if (chunk.rect[0] - chunks[j - 1]!.rect[2] > unit * 0.12) value += ' ';
      value += chunk.text;
    }
    for (const chunk of chunks) if (!known.has(chunk)) rect = union(rect, chunk.rect);
    return value.replace(/\s+/gu, ' ').trim();
  });
  return { rect, text: content.join('\n') };
}

/** A spanning body and two aligned text tracks witness a possible column reset. */
function nextColumn(
  seed: Seed, first: CaptionCandidate, left: readonly Line[], layout: CaptionLayout,
): CaptionCandidate | undefined {
  const { lines, detections, figureBodies, unit } = layout;
  if (seed.lead.kind !== 'figure' || !seed.lead.titled) return;
  const start = seed.line.rect;
  const lane = boundsOf(left, ({ rect }) => rect);
  const tail = left[left.length - 1]!;
  const trackLeading = lineLeading(left, unit);
  const laneWidth = width(lane);
  for (const line of lines) {
    const { rect } = line;
    if (centerY(start) - centerY(rect) > unit * 0.55) break;
    if (Math.abs(centerY(start) - centerY(rect)) > unit * 0.55 ||
        rect[0] < lane[2] - unit * 0.25 || gapX(lane, rect) > unit * 4 ||
        width(rect) < laneWidth * 0.72 || width(rect) > laneWidth * 1.2 ||
        Math.abs(line.fontSize - tail.fontSize) > Math.min(tail.fontSize, unit) * 0.12 ||
        layout.leads.has(line) || NOTE.test(line.text) || !proseLine(line, unit)) continue;
    if (!figureBodies.some((body) => body[1] >= start[3] - unit && body[1] - start[3] <= unit * 3 &&
        overlapX(body, lane) >= laneWidth * 0.8 && overlapX(body, rect) >= width(rect) * 0.8)) continue;
    const box = visualCaption(line, 'figure', detections);
    // Without visual support for the new column, require an unfinished left
    // track and a prose continuation rather than an independent paragraph.
    const unfinished = !STOP.test(tail.text);
    if (!box && (!unfinished || !/^\p{Ll}/u.test(line.text)) || !unfinished && width(tail.rect) < laneWidth * 0.82) continue;
    const used = continuation({ line, lead: seed.lead, box }, { ...layout, leading: trackLeading }, laneWidth);
    if (used.length < 2 || !proseLine(used[1]!, unit)) continue;
    const second = authoredPart(used, layout.lines.flatMap(row => row.chunks), box?.rect, unit);
    const parts = [first.parts[0]!, second];
    return { ...first, parts, rect: union(parts[0]!.rect, second.rect),
      text: `${first.text}\n${second.text}`, confidence: Math.max(first.confidence, 0.98) };
  }
}

function addVariant(variants: CaptionCandidate[], candidate: CaptionCandidate): void {
  const existing = variants.findIndex((other) => other.kind === candidate.kind && other.label === candidate.label &&
    other.parts.length === candidate.parts.length && other.parts.every((part, i) => {
      const next = candidate.parts[i]!;
      return part.text === next.text && part.rect.every((coord, j) => Math.abs(coord - next.rect[j]!) <= 0.25);
    }));
  if (existing < 0) variants.push(candidate);
  else if (variants[existing]!.confidence < candidate.confidence) variants[existing] = candidate;
}

function pairedLayout(a: Heading, b: Heading, all: readonly Heading[], bodies: readonly DocumentRect[], unit: number): boolean {
  const first = a.seed.line.rect;
  const second = b.seed.line.rect;
  const probe = union(first, second);
  const sideBySide = gapX(first, second) <= unit * 9 && Math.abs(centerY(first) - centerY(second)) <= unit * 0.65;
  const nearby = sameColumn(first, second, unit) && gapY(first, second) <= unit * 3.4;
  const commonBody = a.seed.body !== undefined && a.seed.body === b.seed.body ||
    bodies.some((body) => nearBody(first, body, unit) && nearBody(second, body, unit));
  const commonCaption = (a.seed.box && coverage(a.seed.box.rect, second) >= 0.55) ||
    (b.seed.box && coverage(b.seed.box.rect, first) >= 0.55);
  if (!sideBySide && !nearby && !commonBody && !commonCaption) return false;
  for (const other of all) {
    if (other === a || other === b) continue;
    const r = other.seed.line.rect;
    if (other.seed.lead.kind === a.seed.lead.kind && other.seed.lead.label === a.seed.lead.label) {
      const expected = other.seed.lead.script === a.seed.lead.script ? first : second;
      if (coverage(expected, r) >= 0.75) continue;
    }
    if (centerY(r) > Math.min(centerY(first), centerY(second)) &&
      centerY(r) < Math.max(centerY(first), centerY(second)) &&
      overlapX(probe, r) >= Math.min(width(probe), width(r)) * 0.55) return false;
    if (sideBySide && gapX(r, probe) === 0 && centerX(r) > Math.min(centerX(first), centerX(second)) &&
      centerX(r) < Math.max(centerX(first), centerX(second)) &&
      Math.abs(centerY(r) - centerY(first)) <= unit * 0.6) return false;
  }
  return true;
}

function captionsInFrame(
  page: LocalFigurePage,
  visual: readonly VisualDetection[],
  native: readonly PdfFigure[],
  sideways = false,
  sourceText = page.text,
): CaptionCandidate[] {
  if (!page.text.length) return [];
  const unit = textScale(page.text, 10);
  const lines = captionRows(page, unit, visual);
  const leading = lineLeading(lines, unit);
  const leads = new Map<Line, CaptionLead>();
  for (const line of lines) {
    const lead = captionLead(line.text);
    if (lead) leads.set(line, lead);
  }
  const detections = visual.filter((item) => item.score >= 0.2 && valid(item.rect));
  const menu = native.filter((item) => item.pageIndex === page.pageIndex && valid(item.caption.rect));
  const bodies: Record<ExhibitKind, DocumentRect[]> = { figure: [], table: [] };
  for (const box of detections) {
    if (box.kind === 'figure' || box.kind === 'table') bodies[box.kind].push(box.rect);
  }
  for (const item of menu) if (item.body) bodies[item.kind].push(item.body.rect);
  const paint = page.graphics.filter((box) => valid(box) &&
    width(box) < width(page.viewBox) * 0.96 && height(box) < height(page.viewBox) * 0.91);
  // A footnote proposal can coincide with a complete caption of the other
  // kind. Only a body in the same lane *above* it establishes note ownership.
  // Authored note prefixes remain boundaries even without a visual owner.
  const footnotes = detections.filter((box) => {
    if (box.score < 0.45 || (box.kind !== 'table-footnote' && box.kind !== 'figure-footnote')) return false;
    const owners = box.kind === 'table-footnote' ? bodies.table : bodies.figure;
    return owners.some(body => body[1] >= box.rect[3] - unit * 0.5 && nearBody(box.rect, body, unit));
  });
  const layout: CaptionLayout = {
    lines, leads, blockers: [...paint, ...menu.flatMap(({ body }) => body ? [body.rect] : [])],
    visualBodies: detections.flatMap(({ kind, rect }) => kind === 'figure' || kind === 'table' ? [rect] : []),
    figureBodies: bodies.figure, footnotes, detections, sideways, unit, leading,
  };
  const output: CaptionCandidate[] = [];
  const headings = new Map<string, Heading[]>();
  for (const [line, lead] of leads) {
    if (lead.reference) continue;
    const old = menu.find((item) => item.kind === lead.kind && normalizeCaptionLabel(item.label) === lead.label &&
      coverage(item.caption.rect, line.rect) >= 0.62);
    const box = visualCaption(line, lead.kind, detections);
    const body = closestBody(line.rect, bodies[lead.kind], unit) ?? closestBody(line.rect, paint, unit);
    // A caption below a table is frequently classified as a footnote as
    // well. A real numbered heading next to its own table outranks that role.
    if (footnotes.some(note => coverage(note.rect, line.rect) >= 0.70) &&
        !(lead.kind === 'table' && lead.punctuated && lead.titled && (old?.body || body && box))) continue;
    // A nearby raster body alone does not prove ownership of an unpunctuated panel lead.
    // A local sibling heading can supply independent evidence even without a caption detection.
    if (lead.panel) {
      if (!body || !lead.titled) continue;
      if (!box && !lead.punctuated) {
        const family = lead.label.replace(/(?:[a-z]|\(\d{1,2}\))$/u, '');
        let corroborated = false;
        for (const [other, sibling] of leads) {
          if (other === line || sibling.kind !== lead.kind || !sibling.titled ||
            sibling.label === lead.label && sibling.script === lead.script ||
            (sibling.panel ? sibling.label.replace(/(?:[a-z]|\(\d{1,2}\))$/u, '') : sibling.label) !== family ||
            sibling.reference) continue;
          if (!nearBody(other.rect, body, unit)) {
            if (!sibling.panel || Math.abs(centerY(other.rect) - centerY(line.rect)) > unit * 1.1) continue;
            const neighbor = closestBody(other.rect, bodies[lead.kind], unit);
            if (!neighbor || gapX(body, neighbor) > unit * 7 ||
              overlapY(body, neighbor) < Math.min(height(body), height(neighbor)) * 0.6) continue;
          }
          corroborated = true;
          break;
        }
        if (!corroborated) continue;
      }
    }
    const seed: Seed = { line, lead, box, native: old, body };
    if (followsProse(seed, lines, leads, unit, leading)) continue;
    if (!box && !old && !body && !lead.punctuated &&
      Math.min(line.rect[1] - page.viewBox[1], page.viewBox[3] - line.rect[3]) < unit * 2) continue;
    const selected = continuation(seed, layout);
    if (!lead.titled && selected.length === 1 && !((box && body || old?.body) && !lead.panel)) continue;
    const titleBox = box ?? (sideways && selected.length > 1 ? visualCaption(selected[1]!, lead.kind, detections) : undefined);
    const confidence = Math.min(0.94, 0.49 + (lead.punctuated ? 0.07 : 0.03) +
      (body ? 0.11 : 0) + (old ? 0.13 : 0) + (titleBox ? 0.13 + titleBox.score * 0.06 : 0));
    const part = authoredPart(selected, sourceText, titleBox?.rect, unit);
    const candidate = { kind: lead.kind, label: lead.label, ...part, parts: [part], confidence };
    const variants: CaptionCandidate[] = [];
    addVariant(variants, candidate);
    if (selected.length > 1 && lead.titled) {
      // The seed can still be the full caption when the next line was an ambiguous wrap.
      const first = { text: line.text, rect: line.rect };
      addVariant(variants, { ...candidate, ...first, parts: [first], confidence: confidence - (box || old ? 0.10 : 0.04) });
    }
    if (!sideways && selected.length >= 3) {
      const extended = nextColumn(seed, candidate, selected, layout);
      if (extended) addVariant(output, extended);
    }
    for (const variant of variants) addVariant(output, variant);
    const key = `${lead.kind}:${lead.label}`;
    const siblings = headings.get(key);
    const heading = { seed, variants };
    if (siblings) siblings.push(heading);
    else headings.set(key, [heading]);
  }
  const all = [...headings.values()].flat();
  for (const siblings of headings.values()) {
    const witnessedBodies = bodies[siblings[0]!.seed.lead.kind];
    const pairs = siblings.flatMap((a, i) => siblings.slice(i + 1).flatMap((b) => a.seed.lead.script !== b.seed.lead.script &&
      pairedLayout(a, b, all, witnessedBodies, unit) ? [[a, b] as const] : []));
    for (const [a, b] of pairs) {
      const unique = pairs.every(([x, y]) => x === a && y === b || x !== a && x !== b && y !== a && y !== b);
      const first = a.variants[0]!, second = b.variants[0]!;
      const parts = [first.parts[0]!, second.parts[0]!].sort((x, y) =>
        Math.abs(centerY(x.rect) - centerY(y.rect)) <= unit * 0.65 ? x.rect[0] - y.rect[0] : readingOrder(x.rect, y.rect));
      addVariant(output, {
        kind: first.kind, label: first.label, parts, rect: union(parts[0]!.rect, parts[1]!.rect),
        text: parts.map((part) => part.text).join('\n'),
        confidence: Math.min(0.99, Math.max(0.75, (first.confidence + second.confidence) / 2 + 0.24) - (unique ? 0 : 0.14)),
      });
    }
  }
  return output;
}

/** PDF text defines identity and wording. Geometry provides independent, ranked extents. */
export function captionCandidates(page: LocalFigurePage, visual: readonly VisualDetection[], native: readonly PdfFigure[]): CaptionCandidate[] {
  const rotated = page.text.filter(sidewaysRun);
  const upright = rotated.length ? { ...page, text: page.text.filter((run) => !sidewaysRun(run)) } : page;
  const output = captionsInFrame(upright, visual, native, false, page.text);
  if (rotated.length) {
    for (const clockwise of [true, false]) {
      const frame = captionFrame(page, rotated, visual, native, clockwise);
      for (const candidate of captionsInFrame(frame.page, frame.visual, frame.native, true)) {
        addVariant(output, {
          ...candidate,
          rect: turn(candidate.rect, !clockwise),
          parts: candidate.parts.map((part) => ({ ...part, rect: turn(part.rect, !clockwise) })),
        });
      }
    }
  }
  return output.sort((a, b) => readingOrder(a.rect, b.rect) || b.confidence - a.confidence);
}
