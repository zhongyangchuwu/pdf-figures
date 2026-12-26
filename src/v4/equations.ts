import type { DocumentRect } from '../contracts.js';
import {
  boundsOf, centerX, centerY, gapX, height, overlapX, overlapY, readingOrder, union, valid, width,
} from '../local-rules/geometry.js';
import { textScale } from '../local-rules/text.js';
import type { LocalFigureText } from '../local-rules/types.js';
import { turn } from '../v3/caption-rotation.js';
import type { VisualDetection } from '../v3/types.js';
import type { IndexPage } from './paper-index.js';

type Rect = DocumentRect;
interface Equation { rect: Rect; numberBox?: Rect; number?: string; score: number }
interface Tag { rect: Rect; number: string; score: number; parts: LocalFigureText[] }
interface Candidate {
  rect: Rect;
  proposalScore: number;
  unnumbered: boolean;
  nativeText: boolean;
  multipleNumberRows: boolean;
  tags: Array<{ tag: Tag; rank: number }>;
}
interface Bands {
  runs: readonly LocalFigureText[];
  across(bottom: number, top: number): IterableIterator<LocalFigureText>;
}
interface PageEvidence {
  page: IndexPage;
  bands: Bands;
  tags: readonly Tag[];
  byPart: ReadonlyMap<LocalFigureText, Tag>;
  occupied: readonly Rect[];
  referenceHeadings: readonly Rect[];
  unit: number;
  reach: number;
  divider: number | undefined;
}

const OPEN: Readonly<Record<string, string>> = { '(': ')', '[': ']', '【': '】', '〔': '〕', '〈': '〉', '「': '」' };
const DIGITS = /^\d{1,4}(?:\.\d{1,4})*(?:[a-z])?$/iu;
const TAG_START = /^[([【〔〈「]/u;
const IS_LIST = /^\s*(?:\d+[.)]|[•●])\s*(?:when|if|then|where|for|[A-Z][a-z]{3,})\b/iu;
const MATH_WORDS = /^(?:arg|max|min|lim|sup|inf|mod|exp|log|ln|sin|cos|tan|cot|sinh|cosh|tanh|det|ker|gcd|diag|rank|tr|Pr|if|otherwise)$/iu;
const RELATION = /[=≈≃≅≡≠≔≤≥≪≫<>∝∈∉∋⊆⊂∼→←↦⇒⇔]/u;
const CONDITION = /^(?:if|when|for|otherwise)\b|^(?:当|當|若|否则|否則)/iu;
const REFERENCE_HEADING = /^(?:references|bibliography|works cited|literature cited|参考文献|參考文獻)\s*[:：]?$/iu;
const OPERATOR = /[+−×÷*/^±∓∑∏∫√∂∇⊕·]/u;
const ATOM = /[\p{L}\p{N}]/gu;

const area = (r: Rect): number => width(r) * height(r);
const shared = (a: Rect, b: Rect): number => Math.max(0, overlapX(a, b)) * Math.max(0, overlapY(a, b));

function tagNumber(text: string): string | undefined {
  const s = text.normalize('NFKC').replace(/\s+/gu, '');
  const close = OPEN[s[0]!];
  const digits = s.slice(1, -1);
  return close === s.at(-1) && DIGITS.test(digits) ? digits.toLowerCase() : undefined;
}

function isProse(text: string): boolean {
  if (IS_LIST.test(text) || /\b(?:doi|https?):|\bet\s+al\.|\b(?:fig|table|eq|equation|ref)\.?\s*[([]/iu.test(text)) return true;
  if (/(?:[^\p{Script=Han}]*\p{Script=Han}){5}/u.test(text)) return true;
  const words = text.match(/[a-z]{2,}/giu);
  return !!words && words.filter(word => !MATH_WORDS.test(word)).length >= 4;
}

function sameLine(a: Rect, b: Rect, unit: number): boolean {
  return Math.abs(centerY(a) - centerY(b)) <= unit * 0.46;
}

/** Keep a single page-local y index. Formula-free pages don't even visit their text runs. */
function textBands(text: readonly LocalFigureText[]): Bands {
  const runs = text.filter(t => valid(t.rect)).sort((a, b) => centerY(a.rect) - centerY(b.rect));
  function* across(bottom: number, top: number): IterableIterator<LocalFigureText> {
    let lo = 0;
    let hi = runs.length;
    while (lo < hi) {
      const mid = (lo + hi) >>> 1;
      if (centerY(runs[mid]!.rect) < bottom) lo = mid + 1;
      else hi = mid;
    }
    for (let i = lo; i < runs.length && centerY(runs[i]!.rect) <= top; i++) yield runs[i]!;
  }
  return { runs, across };
}

/** Let a number be split across font runs, but not across unrelated words on its row. */
function nativeTags(bands: Bands, captions: readonly VisualDetection[], unit: number): Tag[] {
  const tags: Tag[] = [];
  function add(parts: LocalFigureText[], rect: Rect, number: string, source?: LocalFigureText, requireCaption = false) {
    if (width(rect) > unit * 7 || height(rect) > unit * 3) return;
    let score = 0;
    for (const caption of captions) {
      if (shared(caption.rect, rect) >= area(rect) * 0.45 &&
          width(caption.rect) <= width(rect) + unit * 2)
        score = Math.max(score, caption.score);
    }
    const separation = unit * (score ? 0.17 : 0.55);
    // Fullwidth punctuation can inherit a much taller font ascent than its
    // printed ink. Only accept that excess when the tag head corroborates it.
    if ((requireCaption || height(rect) > unit * 2.1) && score < 0.4) return;
    const y = centerY(rect);
    for (const run of bands.across(y - unit * 0.44, y + unit * 0.44)) {
      if (run === source || parts.includes(run) || gapX(run.rect, rect) >= separation) continue;
      // The same authored number can be present in parallel PDF text layers.
      if (shared(run.rect, rect) >= area(rect) * 0.85 && tagNumber(run.text) === number) continue;
      // A full-width display can leave just a word space after its closing comma.
      // Do not give the same concession to an adjacent variable or citation lead.
      const before = rect[0] - run.rect[2];
      if (before >= unit * 0.28 && /^[.,;，；]$/u.test(run.text.trim())) continue;
      return;
    }
    const previous = tags.find(tag => tag.number === number && shared(tag.rect, rect) > area(rect) * 0.75);
    if (!previous) tags.push({ rect, number, score, parts });
    else previous.parts.push(...parts);
  }
  for (const run of bands.runs) {
    const text = run.text.normalize('NFKC').trim();
    if (TAG_START.test(text)) {
      const number = tagNumber(text);
      if (number) {
        add([run], run.rect, number);
        continue;
      }
      if (text.length <= 12 && /^[([【〔〈「]\s*[\d.]*\s*$/u.test(text)) {
        const y = centerY(run.rect);
        const next = [...bands.across(y - unit * 0.48, y + unit * 0.48)]
          .filter(part => part.rect[0] >= run.rect[2] - unit * 0.12 &&
            part.rect[0] <= run.rect[0] + unit * 7)
          .sort((a, b) => a.rect[0] - b.rect[0]);
        const parts = [run];
        let joined = text;
        let rect = run.rect;
        for (const part of next) {
          const s = part.text.normalize('NFKC').trim();
          if (part.rect[0] - rect[2] > unit * 0.65 || !/^[\d\s.a-z)\]】〕〉」]{1,12}$/iu.test(s)) break;
          parts.push(part);
          joined += s;
          rect = union(rect, part.rect);
          const split = tagNumber(joined);
          if (split) { add(parts, rect, split); break; }
        }
      }
    }
    // A tag on the edge of a mixed PDF.js run needs geometric separation.
    // With only ordinary inter-word spacing, corroborate it with the number class.
    const trailing = /^(.*\S)(\s+)([([【〔〈「][\d.\sa-z]+[)\]】〕〉」])$/iu.exec(text);
    const leading = /^([([【〔〈「][\d.\sa-z]+[)\]】〕〉」])(\s+)(\S.*)$/iu.exec(text);
    const edge = trailing && tagNumber(trailing[3]!) ? trailing : leading;
    if (!edge) continue;
    const onRight = edge === trailing;
    const number = tagNumber(edge[onRight ? 3 : 1]!);
    if (!number) continue;
    const bodyText = edge[onRight ? 1 : 3]!;
    if (isProse(bodyText)) continue;
    const [x, y, right, top] = run.rect;
    const advance = width(run.rect) / text.length;
    const tagWidth = edge[onRight ? 3 : 1]!.length * advance;
    add([run], onRight ? [right - tagWidth, y, right, top] : [x, y, x + tagWidth, top], number, run,
      edge[2]!.length === 1);
  }
  return tags;
}

function clippedBody(run: LocalFigureText, tag: Tag): LocalFigureText | undefined {
  if (shared(run.rect, tag.rect) >= area(run.rect) * 0.85) return undefined;
  // For a split number each constituent vanishes; for a mixed run only its
  // separated edge is removed, estimating span advances from the PDF.js run.
  const text = run.text.normalize('NFKC').trim();
  const onRight = centerX(tag.rect) > centerX(run.rect);
  const gap = onRight ? /\s+[([【〔〈「][\d.\sa-z]+[)\]】〕〉」]$/iu.exec(text) :
    /^[([【〔〈「][\d.\sa-z]+[)\]】〕〉」]\s+/iu.exec(text);
  if (!gap) return undefined;
  const advance = width(run.rect) / text.length;
  const [x, y, r, t] = run.rect;
  return onRight
    ? { ...run, text: text.slice(0, gap.index), rect: [x, y, r - gap[0].length * advance, t] }
    : { ...run, text: text.slice(gap[0].length), rect: [x + gap[0].length * advance, y, r, t] };
}

function columnDivider(page: IndexPage, runs: readonly LocalFigureText[], unit: number): number | undefined {
  const middle = centerX(page.viewBox);
  let left = 0;
  let right = 0;
  let crossing = 0;
  for (const run of runs) {
    if (width(run.rect) < width(page.viewBox) * 0.15 || !isProse(run.text)) continue;
    // Punctuation and font switches split single-column prose into apparent
    // left/right runs. A gutter cannot repeatedly contain continuous prose.
    if (run.rect[0] < middle - unit * 0.5 && run.rect[2] > middle + unit * 0.5 && ++crossing >= 3) return;
    if (run.rect[2] <= middle + unit * 0.25) left++;
    if (run.rect[0] >= middle - unit * 0.25) right++;
  }
  if (left >= 3 && right >= 3) return middle;
  return undefined;
}

function acrossColumns(a: Rect, b: Rect, divider: number | undefined): boolean {
  return divider !== undefined && (a[2] <= divider && b[0] >= divider || b[2] <= divider && a[0] >= divider);
}

function bodyInk(rect: Rect, seed: Rect, graphics: readonly Rect[], unit: number): { rect: Rect; fraction: boolean } {
  let fraction = false;
  let result = rect;
  for (const mark of graphics) {
    // A short horizontal rule within the detection is usually a fraction bar or
    // an accent; a long rule, tall path or page image cannot extend native math.
    if (!valid(mark) || height(mark) > unit * 0.24 || width(mark) < unit * 0.26 ||
        width(mark) > width(rect) + unit * 0.5 || centerY(mark) < seed[1] || centerY(mark) > seed[3] ||
        overlapX(mark, rect) < width(mark) * 0.65 ||
        centerY(mark) < rect[1] - unit * 0.22 || centerY(mark) > rect[3] + unit * 0.22) continue;
    result = union(result, mark);
    if (centerY(mark) > rect[1] + unit * 0.38 && centerY(mark) < rect[3] - unit * 0.38) fraction = true;
  }
  return { rect: result, fraction };
}

function matchesMath(text: string, fraction: boolean, permitFunction: boolean): boolean {
  const atoms = text.match(ATOM)?.length ?? 0;
  return (atoms >= 2 && (RELATION.test(text) || fraction || OPERATOR.test(text) && /\p{L}/u.test(text) ||
    permitFunction && /^(?:\p{L}|\b(?:ln|exp|sin|cos|tan))\s*\([^()]+\)\s*[,.]?$/u.test(text.trim()))) ||
    (atoms >= 1 && /[∑∏∫√]/u.test(text));
}

/** Display proposals may be padded with complete rows above and below. A prose
 * fragment on the math's own baseline, by contrast, usually means inline math. */
function inlineProse(parts: readonly LocalFigureText[], nearby: readonly LocalFigureText[], unit: number): boolean {
  for (const run of nearby) {
    if (parts.includes(run) || !isProse(run.text)) continue;
    if (parts.some(part => sameLine(run.rect, part.rect, unit) && gapX(run.rect, part.rect) < unit * 0.85)) return true;
  }
  return false;
}

function associatedTags(
  rect: Rect, parts: readonly LocalFigureText[], tags: readonly Tag[], bands: Bands,
  reach: number, unit: number, divider: number | undefined, view: Rect,
): Candidate['tags'] {
  const matches: Candidate['tags'] = [];
  for (const tag of tags) {
    const gap = gapX(tag.rect, rect);
    // A short, left-justified display in a single column can have almost a
    // page of white space before its right-justified number (or vice versa).
    const margin = Math.min(tag.rect[0] - view[0], view[2] - tag.rect[2]);
    const longTrack = divider === undefined && tag.score >= 0.45 && margin < width(view) * 0.14;
    if (overlapX(tag.rect, rect) > 0 || gap > reach && !longTrack || acrossColumns(tag.rect, rect, divider)) continue;
    const y = centerY(tag.rect);
    const offset = Math.abs(y - centerY(rect));
    let aligned = parts.length ? Infinity : offset;
    for (const part of parts) aligned = Math.min(aligned, Math.abs(y - centerY(part.rect)));
    if (aligned > unit * 0.52) {
      // A centred tag may sit in the whitespace between two math baselines.
      if (tag.score < 0.4) continue;
      if (offset > unit * 0.55 &&
          !(parts.some(p => centerY(p.rect) < y && y - centerY(p.rect) <= unit * 1.6) &&
            parts.some(p => centerY(p.rect) > y && centerY(p.rect) - y <= unit * 1.6))) continue;
    }
    const [left, right] = tag.rect[2] <= rect[0] ? [tag.rect[2], rect[0]] : [rect[2], tag.rect[0]];
    let blocked = false;
    for (const run of bands.across(y - unit * 0.45, y + unit * 0.45)) {
      if (run.rect[0] < right && run.rect[2] > left && !tag.parts.includes(run) &&
          (isProse(run.text) || run.rect[0] >= left && run.rect[2] <= right)) { blocked = true; break; }
    }
    if (blocked) continue;
    matches.push({ tag, rank: tag.score * 2 - gap / (unit * 10) - Math.min(aligned, offset + unit * 0.15) / unit });
  }
  return matches.sort((a, b) => b.rank - a.rank);
}

function refine(seed: VisualDetection, evidence: PageEvidence): Candidate | undefined {
  const { page, bands, tags, byPart, occupied, referenceHeadings, unit, reach, divider } = evidence;
  const r = seed.rect;
  if (referenceHeadings.some(h => h[1] > r[3] && !acrossColumns(h, r, divider) && gapX(h, r) < reach)) return;
  const near = [...bands.across(r[1] - unit, r[3] + unit)]
    .filter(run => run.rect[0] < r[2] + unit && run.rect[2] > r[0] - unit);
  const parts: LocalFigureText[] = [];
  const multiline = height(r) >= unit * 1.8;
  for (let run of near) {
    const tag = byPart.get(run);
    if (tag) {
      const body = clippedBody(run, tag);
      if (!body) continue;
      run = body;
    }
    const y = centerY(run.rect);
    if (y < r[1] - unit * 0.16 || y > r[3] + unit * 0.16 ||
        isProse(run.text) && !(multiline && CONDITION.test(run.text.trim())) ||
        overlapX(run.rect, r) < width(run.rect) * 0.55 &&
        !(width(run.rect) <= unit * 0.85 && gapX(run.rect, r) < unit * 0.24)) continue;
    parts.push(run);
  }
  let rect: Rect;
  let fraction = false;
  if (parts.length) {
    if (inlineProse(parts, near, unit)) return;
    ({ rect, fraction } = bodyInk(boundsOf(parts, part => part.rect), r, page.graphics ?? [], unit));
  } else {
    // A native image/path is usable only with corroboration from the number class.
    // Without text, don't turn a figure fragment or background into an equation.
    if (seed.kind !== 'isolate_formula' || seed.score < 0.7 || height(r) > unit * 6 ||
        near.some(run => centerY(run.rect) >= r[1] && centerY(run.rect) <= r[3] &&
          overlapX(run.rect, r) > 0 && !byPart.has(run))) return;
    const mark = page.graphics?.find(g => valid(g) && shared(g, r) >= area(g) * 0.8 && shared(g, r) >= area(r) * 0.55);
    if (!mark) return;
    rect = mark;
  }
  if (occupied.some(other => shared(rect, other) >= area(rect) * 0.3)) return;
  if (page.visual.some(v => (v.kind === 'figure' || v.kind === 'table') && v.score >= 0.65 &&
      shared(rect, v.rect) >= area(rect) * 0.8)) return;
  let matches = associatedTags(rect, parts, tags, bands, reach, unit, divider, page.viewBox);
  if (!parts.length) {
    matches = matches.filter(({ tag }) => tag.score >= 0.5);
    if (!matches.length) return;
  }
  const text = parts.map(part => part.text).join(' ').normalize('NFKC');
  const unnumbered = parts.length > 0 && seed.kind === 'isolate_formula' && seed.score >= 0.35 &&
    matchesMath(text, fraction, seed.score >= 0.58);
  if (parts.length && !unnumbered && (!matches.length || !matchesMath(text, fraction, true))) return;
  const first = matches[0]?.tag;
  const multipleNumberRows = first !== undefined &&
    matches.some(({ tag }) => Math.abs(centerY(tag.rect) - centerY(first.rect)) > unit);
  return { rect, proposalScore: seed.score, nativeText: parts.length > 0, unnumbered, multipleNumberRows, tags: matches };
}

/** Recover only a compact native math track beside a detected number, not a
 * full-width strip that can run across prose or into another column. */
function captionSeeds(tag: Tag, bands: Bands, unit: number, reach: number, divider: number | undefined): Rect[] {
  const y = centerY(tag.rect);
  const row = [...bands.across(y - unit * 0.46, y + unit * 0.46)];
  const boxes: Rect[] = [];
  for (const right of [false, true]) {
    const start = tag.rect[right ? 2 : 0];
    const direction = right ? 1 : -1;
    const side = row.filter(run => (run.rect[right ? 0 : 2] - start) * direction >= -unit * 0.1 &&
      gapX(run.rect, tag.rect) <= reach && !tag.parts.includes(run) && !acrossColumns(run.rect, tag.rect, divider));
    side.sort((a, b) => (a.rect[right ? 0 : 2] - b.rect[right ? 0 : 2]) * direction);
    let rect: Rect | undefined;
    for (const run of side) {
      if (isProse(run.text) || tagNumber(run.text) || rect && gapX(rect, run.rect) > unit * 1.55) break;
      rect = rect ? union(rect, run.rect) : run.rect;
    }
    if (rect) boxes.push([rect[0], rect[1] - unit * 0.45, rect[2], rect[3] + unit * 0.45]);
  }
  return boxes;
}

function inReadingFrame(page: IndexPage, occupied: readonly Rect[]): Equation[] {
  const seeds: VisualDetection[] = [];
  const captions: VisualDetection[] = [];
  for (const v of page.visual) {
    if (v.kind === 'isolate_formula' && valid(v.rect)) seeds.push(v);
    if (v.kind === 'formula_caption' && valid(v.rect)) captions.push(v);
  }
  if (!seeds.length && !captions.length) return [];
  const bands = textBands(page.text);
  const unit = textScale(bands.runs, 10);
  const tags = nativeTags(bands, captions, unit);
  const byPart = new Map<LocalFigureText, Tag>();
  for (const tag of tags) for (const part of tag.parts) byPart.set(part, tag);
  const divider = columnDivider(page, bands.runs, unit);
  const reach = Math.min(unit * 26, width(page.viewBox) * 0.43);
  const referenceHeadings = bands.runs.filter(run => REFERENCE_HEADING.test(run.text.trim())).map(run => run.rect);
  const evidence: PageEvidence = { page, bands, tags, byPart, occupied, referenceHeadings, unit, reach, divider };
  const candidates: Candidate[] = [];
  for (const seed of seeds) {
    const candidate = refine(seed, evidence);
    if (!candidate) continue;
    if (candidate.multipleNumberRows) {
      // One coarse proposal can contain consecutive systems, each with its
      // own brace and number. Keep every line on its side of the halfway cut.
      const rows = candidate.tags.filter(t => t.tag.score >= 0.45)
        .sort((a, b) => centerY(a.tag.rect) - centerY(b.tag.rect));
      const [l, bottom, r, top] = seed.rect;
      const divided: Candidate[] = [];
      let y = bottom;
      for (const [i, { tag }] of rows.entries()) {
        const next = rows[i + 1]?.tag;
        const cut = next ? (centerY(tag.rect) + centerY(next.rect)) / 2 : top;
        const part = refine({ ...seed, rect: [l, y, r, cut] }, evidence);
        if (part?.tags[0]?.tag === tag && !part.multipleNumberRows) divided.push(part);
        y = cut;
      }
      if (divided.length > 1 && divided.length === rows.length) {
        candidates.push(...divided);
        continue;
      }
    }
    candidates.push(candidate);
  }
  for (const tag of tags) {
    if (tag.score < 0.45 || candidates.some(c => !c.multipleNumberRows && c.tags.some(t => t.tag === tag))) continue;
    for (const rect of captionSeeds(tag, bands, unit, reach, divider)) {
      const candidate = refine({ kind: 'formula_caption', rect, score: tag.score * 0.8 }, evidence);
      if (candidate?.tags.some(t => t.tag === tag)) candidates.push(candidate);
    }
  }
  // Prefer a complete multiline body over fragments, unless separately
  // numbered rows have their own independently supported body candidates.
  candidates.sort((a, b) => Number(a.multipleNumberRows) - Number(b.multipleNumberRows) ||
    area(b.rect) - area(a.rect) || b.proposalScore - a.proposalScore);
  const bodies: Candidate[] = [];
  for (const c of candidates) {
    if (!bodies.some(b => shared(b.rect, c.rect) >= Math.min(area(b.rect), area(c.rect)) * 0.72)) bodies.push(c);
  }
  const links = bodies.flatMap(body => body.tags.map(({ tag, rank }) => ({ body, tag, rank })));
  links.sort((a, b) => b.rank - a.rank || b.body.proposalScore - a.body.proposalScore);
  const assigned = new Map<Candidate, Tag>();
  const used = new Set<Tag>();
  for (const { body, tag } of links) {
    if (assigned.has(body) || used.has(tag)) continue;
    assigned.set(body, tag);
    used.add(tag);
  }
  const result: Equation[] = [];
  for (const body of bodies) {
    const tag = assigned.get(body);
    // Evidence grades are stable across rasterizers; raw model floats only
    // rank/gate proposals and are not a probability for the final rectangle.
    if (tag) result.push({ rect: body.rect, number: tag.number, numberBox: tag.rect, score: body.nativeText ? 0.92 : 0.72 });
    else if (body.unnumbered) result.push({ rect: body.rect, score: 0.84 });
  }
  return result.sort((a, b) => readingOrder(a.rect, b.rect));
}

/** Refine page-local display proposals in native PDF user space; no raster work. */
export function displayEquations(page: IndexPage, occupied: readonly DocumentRect[]): Equation[] {
  const rotation = ((page.rotation % 360) + 360) % 360;
  if (!rotation || !page.visual.some(v => v.kind === 'isolate_formula' || v.kind === 'formula_caption'))
    return inReadingFrame(page, occupied);
  const flip = ([x, y, r, t]: Rect): Rect => [-r, -t, -x, -y];
  const rotate = rotation === 180 ? flip : (r: Rect) => turn(r, rotation === 90);
  const unrotate = rotation === 180 ? flip : (r: Rect) => turn(r, rotation === 270);
  return inReadingFrame({
    ...page, viewBox: rotate(page.viewBox),
    text: page.text.map(run => ({ ...run, rect: rotate(run.rect) })),
    visual: page.visual.map(v => ({ ...v, rect: rotate(v.rect) })),
    graphics: page.graphics?.map(rotate),
  }, occupied.map(rotate)).map(result => result.numberBox
    ? { ...result, rect: unrotate(result.rect), numberBox: unrotate(result.numberBox) }
    : { ...result, rect: unrotate(result.rect) });
}
