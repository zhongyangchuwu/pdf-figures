import { normalizeCaptionLabel, seriesLabel, type ExhibitSeries } from '../v3/caption-label.js';
import type { ExhibitKind } from '../v3/types.js';

const hanNumber = '[零〇一二两三四五六七八九十百千万亿]+';
const decimal = String.raw`\d+(?:\.\d+)*|${hanNumber}(?:\.${hanNumber})*`;
const roman = '[IVXLCDM]+';
// The bare Chinese marker can follow math terms like 表达式, but not common
// non-math compounds such as 方式, 形式, 模式 or 格式.
const marker = /(?<![\p{Script=Latin}\p{N}_])(?:(extended\s+data|supplementary|supplemental)\s+)?((?:figures?|figs?|tables?|tabs?|schemes?|equations?|eqs?)(?![\p{Script=Latin}_])\.?)|附?[图圖表]|公\s*式|方\s*程|(?<![方形模格样樣范範款版仪儀程图圖])式/giu;
const repeatedMarker = new RegExp(marker.source, 'iuy');
const panel = /\s*\(([a-zA-Z]|\d{1,2})\)/uy;
const panelDash = /\s*[-‐‑‒–—−]\s*/uy;
const barePanel = /[a-z](?=\p{Script=Han}|[^\p{L}\p{N}_]|$)/iuy;
const separator = /\s*(?:[,，、]\s*(?:(?:and|or)\b\s*)?|&\s*|(?:and|or)\b\s*|[和及与與或]\s*)/iuy;
const range = /\s*(?:[-‐‑‒–—−~～〜]|(?:to|through)\b|[至到])\s*/iuy;

export function parentLabel(label: string): string {
  return label.replace(/(?<=\d)(?:[a-z]|\(\d{1,2}\))$/u, '');
}

export interface ExhibitReference {
  readonly kind: ExhibitKind | 'equation';
  readonly start: number;
  readonly end: number;
  readonly labels: readonly string[];
  readonly ranges: readonly (readonly [string, string])[];
}

function consume(pattern: RegExp, text: string, offset: number): RegExpExecArray | null {
  pattern.lastIndex = offset;
  return pattern.exec(text);
}

function markerKind(spelling: string): ExhibitReference['kind'] {
  if (/^(?:eq(?:uation)?s?\.?|(?:公\s*)?式|方\s*程)$/iu.test(spelling)) return 'equation';
  return /表|^tab/iu.test(spelling) ? 'table' : 'figure';
}

function markerSeries(lead: RegExpExecArray): ExhibitSeries {
  if (lead[1]) return /^extended/iu.test(lead[1]) ? 'extended' : 'supplemental';
  if (/^scheme/iu.test(lead[2] ?? '')) return 'scheme';
  return lead[0].startsWith('附') ? 'supplemental' : 'main';
}

const number = new RegExp(String.raw`\s*((?:[a-zA-Z]\.?\s*(?=\d))?(?:${decimal})|${roman})`, 'uy');
const compoundTail = new RegExp(String.raw`[-‐‑](?:${decimal})`, 'uy');
const boundary = /[\p{L}\p{N}_]/u;
const cjk = /\p{Script=Han}/u;

interface ReferenceLabel {
  label: string;
  end: number;
  bracketed?: boolean;
}

// Unlike panels, a suffix is part of an equation's identity: (2a) is not (2).
// Brackets here are delimiters, not part of the key used for linking.
const equationTag = String.raw`\d+(?:\.\d+)*[a-zA-Z]?`;
const wrappedEquationTag = new RegExp(String.raw`\s*\(\s*(${equationTag})\s*\)`, 'uy');
const bareEquationTag = new RegExp(String.raw`\s*(${equationTag})(?![\p{Script=Latin}\p{N}_]|[./]\d)`, 'uy');

function equationLabelAt(text: string, offset: number): ReferenceLabel | null {
  const wrapped = consume(wrappedEquationTag, text, offset);
  const match = wrapped ?? consume(bareEquationTag, text, offset);
  if (!match) return null;
  return { label: normalizeCaptionLabel(match[1]!), end: offset + match[0].length, bracketed: !!wrapped };
}

function labelAt(
  text: string, offset: number, compound: boolean, series: ExhibitSeries,
): ReferenceLabel | null {
  const head = consume(number, text, offset);
  if (!head) return null;
  let raw = head[1]!;
  let end = number.lastIndex;
  if (compound) {
    let component;
    while ((component = consume(compoundTail, text, end))) {
      end = compoundTail.lastIndex;
      raw += component[0];
    }
  }
  const suffix = consume(panel, text, end) ?? (/\d$/u.test(raw) ? consume(barePanel, text, end) : null);
  if (suffix) end += suffix[0].length;
  const next = text[end] ?? '';
  if (boundary.test(next) && !cjk.test(next)) return null;
  const label = normalizeCaptionLabel(raw);
  if (!/\d/u.test(label)) return null;
  if (suffix) end = panelChain(text, end);
  return { label: seriesLabel(label, series), end };
}

function panelChain(text: string, start: number): number {
  let end = start;
  while (true) {
    const dash = consume(panelDash, text, end);
    const joint = dash ?? consume(separator, text, end);
    if (!joint) return end;
    const offset = end + joint[0].length;
    const next = consume(panel, text, offset) ??
      (dash || /^[,，、]$/u.test(joint[0]) ? consume(barePanel, text, offset) : null);
    if (!next) return end;
    end = next.index + next[0].length;
  }
}

/** A range only spans comparable exhibit numbers, never panels or another series. */
export function rangeIncludes(label: string, first: string, last: string): boolean {
  const parts = /^((?:(?:extended|scheme)-)?[a-z]?(?:\d+[.-])*)(\d+)$/u;
  const start = parts.exec(first);
  if (!start) return false;
  const end = parts.exec(last);
  const candidate = parts.exec(label);
  if (!end || !candidate || start[1] !== end[1] || start[1] !== candidate[1]) return false;
  const a = Number(start[2]);
  const b = Number(end[2]);
  const c = Number(candidate[2]);
  return Number.isSafeInteger(a) && Number.isSafeInteger(b) && a <= c && c <= b;
}

export function* exhibitReferences(text: string): IterableIterator<ExhibitReference> {
  // Each iterator owns its cursor, even if callers interleave iteration.
  const markers = new RegExp(marker);
  let lead;
  while ((lead = markers.exec(text))) {
    const series = markerSeries(lead);
    const spelling = lead[2] ?? lead[0];
    const kind = markerKind(spelling);
    const equation = kind === 'equation';
    // Equation items have no series qualifier in their key. Do not alias a
    // reference to a supplemental equation onto an ordinary equation.
    if (equation && series !== 'main') continue;
    const plural = /s\.?$/iu.test(spelling);
    const readLabel = equation ? equationLabelAt : labelAt;
    let label = readLabel(text, markers.lastIndex, !plural, series);
    if (!label) continue;
    // A bare 式 can also be a word ending, and lowercase eq can mean equivalents.
    if (equation && !label.bracketed && (spelling === '式' || /^eqs?$/u.test(spelling) ||
        (/[a-z]$/iu.test(spelling) && !/\s/u.test(text[markers.lastIndex] ?? '')))) continue;
    const labels: string[] = [];
    const ranges: Array<readonly [string, string]> = [];
    let end: number;
    while (true) {
      labels.push(label.label);
      end = label.end;
      const dash = consume(range, text, end);
      if (dash) {
        let endpoint = range.lastIndex;
        const repeated = consume(repeatedMarker, text, endpoint);
        const endpointSeries = repeated ? markerSeries(repeated) : 'main';
        if (!repeated || (markerKind(repeated[2] ?? repeated[0]) === kind &&
          (endpointSeries === 'main' || endpointSeries === series))) {
          if (repeated) endpoint = repeatedMarker.lastIndex;
          const last = readLabel(text, endpoint, false, series);
          if (last && (!equation || repeated || (label.bracketed === last.bracketed && (plural || label.bracketed))) &&
              rangeIncludes(last.label, label.label, last.label)) {
            ranges.push([label.label, last.label]);
            end = last.end;
          }
        }
      }
      const joint = consume(separator, text, end);
      if (!joint) break;
      const next = readLabel(text, separator.lastIndex, !plural, series);
      if (!next || (equation && !next.bracketed && (label.bracketed || !plural))) break;
      label = next;
    }
    markers.lastIndex = end;
    yield { kind, start: lead.index, end, labels, ranges };
  }
}
