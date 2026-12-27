import type { DocumentRect } from '../contracts.js';
import { centerY, height, overlapX, overlapY, valid, width } from '../local-rules/geometry.js';
import { lineLeading, textLines, textScale } from '../local-rules/text.js';
import type { Line, LocalFigureText } from '../local-rules/types.js';
import { exhibitReferences, rangeIncludes, type ExhibitReference } from './mention-syntax.js';

export interface BodyMention {
  page: number;
  matchText: string;
  matchBox: [number, number, number, number];
  contextSentence: string;
}

interface MentionTarget {
  readonly page: number;
  readonly mentions: BodyMention[];
}

type MentionTargets = Readonly<Record<ExhibitReference['kind'], ReadonlyMap<string, readonly MentionTarget[]>>>;
export interface PendingMention {
  reference: ExhibitReference;
  mention: BodyMention;
}

/** Retain only rendered references. The text and line graph die with this page;
 * their destinations can be on a later page or acquire ambiguous siblings. */
export function collectMentions(
  page: number, text: readonly LocalFigureText[], exclusions: readonly DocumentRect[],
  pending: PendingMention[], toBox: (rect: DocumentRect) => BodyMention['matchBox'] | null,
): void {
  const visible = text.filter((chunk) => chunk.text.trim() && valid(chunk.rect) &&
    !exclusions.some((rect) => coverage(rect, chunk.rect) >= 0.8));
  const unit = textScale(visible, 10);
  for (const path of readingPaths(inlineScripts(textLines(visible, unit), unit), unit)) {
    const { source, spans } = textSpans(path, unit);
    const normalized = searchableText(source);
    let sentenceAt: SentenceAt | undefined;
    for (const ref of exhibitReferences(normalized.text)) {
      const start = normalized.offsets?.[ref.start] ?? ref.start;
      const end = normalized.offsets?.[ref.end] ?? ref.end;
      // A single rectangle spanning a column wrap would make unrelated body
      // text hoverable. Anchor a wrapped lead to the line with the number.
      const split = ref.kind === 'equation' ? source.indexOf('\n', start) : -1;
      const anchor = split >= start && split < end && !/\p{N}/u.test(source.slice(start, split)) ? split + 1 : start;
      const box = mentionBox(spans, anchor, end, exclusions, toBox);
      if (!box) continue;
      sentenceAt ??= sentences(source);
      const matchText = source.slice(start, end).replace(/\s+/gu, ' ');
      const contextSentence = sentenceAt(start, end, ref.kind === 'equation');
      const mention: BodyMention = { page, matchText, matchBox: box, contextSentence };
      pending.push({ reference: ref, mention });
    }
  }
}

export function linkMentions(pending: readonly PendingMention[], targets: MentionTargets): void {
  for (const { reference: ref, mention } of pending) {
    const known = targets[ref.kind];
    const resolved = new Set<MentionTarget>();
    const add = (options: readonly MentionTarget[] | undefined): void => {
      if (options?.length === 1) resolved.add(options[0]!);
      else if (options) {
        const local = options.filter((target) => target.page === mention.page);
        if (local.length === 1) resolved.add(local[0]!);
      }
    };
    for (const label of ref.labels) add(known.get(label));
    if (ref.ranges.length) {
      for (const [label, options] of known) {
        if (ref.ranges.some(([first, last]) => rangeIncludes(label, first, last))) add(options);
      }
    }
    for (const { mentions } of resolved) {
      // Overprinted text runs (e.g. duplicate hidden PDF text layers) are one location.
      let duplicate = false;
      for (let i = mentions.length - 1; i >= 0 && mentions[i]!.page === mention.page; i--) {
        const previous = mentions[i]!;
        if (previous.matchText === mention.matchText && coverage(mention.matchBox, previous.matchBox) >= 0.8 &&
            coverage(previous.matchBox, mention.matchBox) >= 0.8) {
          duplicate = true;
          break;
        }
      }
      if (!duplicate) mentions.push(mention);
    }
  }
}

function coverage(outer: DocumentRect, inner: DocumentRect): number {
  return Math.max(0, overlapX(outer, inner)) * Math.max(0, overlapY(outer, inner)) / (width(inner) * height(inner));
}

// Math indices and raised citations often occupy their own text track. Only
// reattach at a measured gap, keeping the original PDF boxes for matchBox.
function inlineScripts(lines: Line[], unit: number): Line[] {
  const extras = new Map<Line, LocalFigureText[]>();
  const attached = new Set<Line>();
  for (const script of lines) {
    if (script.fontSize > unit * 0.85 || width(script.rect) > unit * 3 || height(script.rect) > unit) continue;
    let owner: Line | undefined;
    let best = unit * 0.6;
    for (const base of lines) {
      const distance = Math.abs(centerY(base.rect) - centerY(script.rect));
      if (distance >= best || base.fontSize <= unit * 0.85 || base.fontSize < script.fontSize * 1.2 ||
          overlapY(base.rect, script.rect) <= 0 || width(base.rect) < unit * 3) continue;
      if (!base.chunks.some(c => Math.abs(c.rect[2] - script.rect[0]) <= unit * 0.35) ||
          base.chunks.some(c => overlapX(c.rect, script.rect) > unit * 0.18)) continue;
      best = distance;
      owner = base;
    }
    if (!owner) continue;
    const added = extras.get(owner);
    if (added) added.push(...script.chunks);
    else extras.set(owner, [...script.chunks]);
    attached.add(script);
  }
  if (!attached.size) return lines;
  return lines.flatMap(line => {
    if (attached.has(line)) return [];
    const added = extras.get(line);
    return added ? [{ ...line, chunks: [...line.chunks, ...added].sort((a, b) => a.rect[0] - b.rect[0]) }] : [line];
  });
}

/** Follow local vertical neighbors with a common column; never join across a gutter. */
export function* readingPaths(lines: readonly Line[], unit: number): IterableIterator<Line[]> {
  const leading = lineLeading(lines, unit);
  const next = new Map<Line, Line>();
  const claimed = new Set<Line>();
  for (const [i, before] of lines.entries()) {
    let best: Line | undefined;
    let bestCost = Infinity;
    for (let j = i + 1; j < lines.length; j++) {
      const after = lines[j]!;
      // The existing order sorts around top edges, so allow one line height of slack in stopping.
      if (before.rect[3] - after.rect[3] > leading * 1.65 + unit) break;
      const vertical = centerY(before.rect) - centerY(after.rect);
      const size = Math.min(before.fontSize, after.fontSize);
      if (vertical < size * 0.65 || vertical > leading * 1.65 || claimed.has(after) ||
        Math.abs(before.fontSize - after.fontSize) > size * 0.22) continue;
      const left = Math.abs(before.rect[0] - after.rect[0]);
      const overlap = overlapX(before.rect, after.rect);
      if (left > size * 3 || overlap < Math.min(width(before.rect), width(after.rect)) * 0.55) continue;
      if (vertical > leading * 1.3 && width(before.rect) < width(after.rect) * 0.6 &&
          /^\d+(?:\.\d+)*\.?\s+\p{L}/u.test(before.text)) continue;
      const cost = vertical + left * 0.25;
      if (cost < bestCost) {
        best = after;
        bestCost = cost;
      }
    }
    if (best) {
      next.set(before, best);
      claimed.add(best);
    }
  }
  for (const start of lines) {
    if (claimed.has(start)) continue;
    const path = [start];
    for (let after = next.get(start); after; after = next.get(after)) path.push(after);
    yield path;
  }
}

interface Span {
  readonly chunk: LocalFigureText;
  readonly start: number;
  readonly end: number;
}

function textSpans(path: readonly Line[], unit: number): { source: string; spans: Span[] } {
  let source = '';
  const spans: Span[] = [];
  for (const line of path) {
    let previous: LocalFigureText | undefined;
    for (const chunk of line.chunks) {
      if (source) {
        if (!previous) source += '\n';
        else if (chunk.rect[0] - previous.rect[2] > unit * 0.12) source += ' ';
      }
      const start = source.length;
      source += chunk.text;
      spans.push({ chunk, start, end: source.length });
      previous = chunk;
    }
  }
  return { source, spans };
}

// Only join a Latin word across a visual line break, not "1a-\ne" (a panel range)
// or a hyphen authored inside a line. A discretionary U+00AD is never a word boundary.
const discretionaryBreak = String.raw`[-‐\u00ad](?<=(?<![\p{Script=Latin}\p{N}_])\p{Script=Latin}+[-‐\u00ad])[^\S\n]*\n[^\S\n]*(?=\p{Script=Latin})|\u00ad`;
const hasDiscretionaryBreak = new RegExp(discretionaryBreak, 'u');
const textUnits = new RegExp(String.raw`(${discretionaryBreak})|\P{M}\p{M}*|\p{M}+`, 'gu');

function searchableText(source: string): { text: string; offsets?: number[] } {
  const normalized = source.normalize('NFKC');
  if (normalized === source && !hasDiscretionaryBreak.test(source)) return { text: source };
  // Preserve raw text and geometry even when a compatibility glyph expands (e.g. Ⅲ).
  let text = '';
  let offsets: number[] | undefined;
  for (const { 0: chars, 1: skip, index } of source.matchAll(textUnits)) {
    const expanded = skip ? '' : chars.normalize('NFKC');
    if (!offsets && expanded.length !== chars.length) offsets = Array.from({ length: index }, (_, i) => i);
    if (offsets) {
      for (let i = 0; i < expanded.length; i++) offsets.push(index + (expanded.length === chars.length ? i : 0));
    }
    text += expanded;
  }
  offsets?.push(source.length);
  return { text, offsets };
}

function mentionBox(
  spans: readonly Span[], start: number, end: number, exclusions: readonly DocumentRect[],
  toBox: (rect: DocumentRect) => BodyMention['matchBox'] | null,
): BodyMention['matchBox'] | null {
  let first = 0;
  let last = spans.length;
  while (first < last) {
    const mid = (first + last) >>> 1;
    if (spans[mid]!.end <= start) first = mid + 1;
    else last = mid;
  }
  let box: BodyMention['matchBox'] | null = null;
  for (let i = first; i < spans.length; i++) {
    const span = spans[i]!;
    if (span.start >= end) break;
    const from = Math.max(start - span.start, 0);
    const to = Math.min(end, span.end) - span.start;
    const text = span.chunk.text.slice(from, to);
    if (!text.trim()) continue;
    const [x1, y1, x2, y2] = span.chunk.rect;
    // PDF text extraction provides an aggregate run box, not individual glyph advances.
    // Keep whole-run boxes exact and interpolate only the intersected run edges.
    const a = from + text.length - text.trimStart().length;
    const b = from + text.trimEnd().length;
    const pitch = (x2 - x1) / span.chunk.text.length;
    const partial: DocumentRect = [x1 + a * pitch, y1, x1 + b * pitch, y2];
    if (exclusions.some((excluded) => coverage(excluded, partial) >= 0.5)) return null;
    const visible = toBox(partial);
    if (!visible) return null;
    if (box) {
      box[0] = Math.min(box[0], visible[0]);
      box[1] = Math.min(box[1], visible[1]);
      box[2] = Math.max(box[2], visible[2]);
      box[3] = Math.max(box[3], visible[3]);
    } else box = visible;
  }
  return box;
}

const numberedHanHeading = /^\s*\d+(?:\.\d+)+[^\S\n]+\p{Script=Han}{2,}[^\S\n]*\n/u;
const wrapWithinHan = /(?<=\p{Script=Han})[^\S\n]*\n[^\S\n]*(?=\p{Script=Han})/gu;
const wrappedWord = new RegExp(discretionaryBreak, 'gu');

type SentenceAt = (start: number, end: number, equation: boolean) => string;

function sentences(source: string): SentenceAt {
  // Visual wraps and abbreviations are not sentence boundaries; keep their source offsets.
  const masked = source.replace(/[:：](?=\s*\n\s*[(（]\d+[)）])/gu, '.').replaceAll('\n', ' ')
    .replace(/\b(?:figs?|tabs?|refs?|eqs?|e\.g|i\.e|et\s+al|vs|cf)\./giu, (word) => word.replaceAll('.', '·'))
    .replace(/(?<![\p{Script=Latin}\p{N}_])[eｅ][qｑ][sｓ]?[.．]/giu, (word) => word.replace(/[.．]/gu, '·'))
    // A sentence can begin with a mixed-case scientific name rather than a capital.
    .replace(/([.!?]\s+)[a-z](?=[A-Z])/gu, '$1A');
  const segments = new Intl.Segmenter(undefined, { granularity: 'sentence' }).segment(masked);
  return (start, end, equation) => {
    const a = segments.containing(start);
    const b = segments.containing(end - 1);
    const context = source.slice(a?.index ?? start, b ? b.index + b.segment.length : end);
    return (equation ? context.replace(numberedHanHeading, '').replace(wrappedWord, '').replace(wrapWithinHan, '') : context)
      .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, '\ufffd').replace(/\s+/gu, ' ').trim();
  };
}

export function sortMentions(mentions: BodyMention[]): void {
  // Index boxes have a top-left origin, unlike the PDF boxes used for text assembly.
  mentions.sort((a, b) => a.page - b.page || a.matchBox[1] - b.matchBox[1] ||
    a.matchBox[0] - b.matchBox[0] || a.matchBox[3] - b.matchBox[3] || a.matchBox[2] - b.matchBox[2]);
}
