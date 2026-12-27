import type { ExhibitKind } from './types.js';

const CHINESE_DIGITS = '零一二三四五六七八九';
const CHINESE_NUMBER = '[零〇一二两三四五六七八九十百千万亿]+';
const CHINESE_NUMBERS = new RegExp(CHINESE_NUMBER, 'gu');
const ROMAN = /^(?=[IVXLCDM]+$)M{0,3}(?:CM|CD|D?C{0,3})(?:XC|XL|L?X{0,3})(?:IX|IV|V?I{0,3})$/u;
const TOKEN = String.raw`[0-9]+|${CHINESE_NUMBER}`;
const LABEL = new RegExp(
  String.raw`^((?:[A-Za-z]\.?\s*(?=\d))?(?:${TOKEN})(?:\s*[.-]\s*(?:${TOKEN}))*|[IVXLCDM]+)(?:\s*\(([A-Za-z]|\d{1,2})\)|([a-zA-Z]))?`,
  'u',
);

const ENGLISH_REFERENCE = /^(?:(?:also|clearly|directly|further|in turn|similarly|typically)\s+)*(?:agrees?|appears?|are|can|compares?|confirms?|contains?|corresponds?|could|demonstrates?|depicts?|describes?|details?|differs?|displays?|gives?|has|have|highlights?|illustrates?|includes?|indicates?|is|lists|list(?!\s+of\b)|may|must|offers?|presents?|provides?|reports?|represents?|reproduces?|reveals?|should|shows?|summari[sz]es?|supports?|was|were|will|would)\b|^(?:above|below|and|or|respectively|whereas|which|for example|however|in contrast|in particular|in this (?:study|paper)|as (?:shown|seen|noted|expected|discussed)|of\s+(?:this|the)\s+(?:paper|study|article)|in\s+(?:section|chapter|appendix)|\(see\b)/iu;
const CHINESE_REFERENCE = /^(?:所(?:示|列|述)|可(?:见|見|知|以)|(?:中|内)(?:[的所，,。；;还還可有]|给出|显示|表明|可以|可见|可知|使用|记录|描[述绘]|提[及出]|列|采用|採用)|(?:[和与與及、,]\s*)[图圖表]?\s*[0-9零〇一二三四五六七八九十]|(?:也|还|還|则|則|均|分别|分別|清楚地)?(?:给出[了的]?|显示[了出]?|顯示|表明|证明|證明|说明了?|說明|列出[了]?|示出[了]?|描绘了|示意了|展示了|对比了|對比了|可见|可見|可以看[到出]|为本文|是本文)|[与與和][图圖])/u;

/** A comma can introduce a real title, a discourse phrase or an appositive. */
function referenceTail(end: string, title: string, script: CaptionLead['script']): boolean {
  if (/^\s*[.:|、]/u.test(end)) return false;
  if (script === 'zh') return CHINESE_REFERENCE.test(title);
  if (ENGLISH_REFERENCE.test(title)) return true;
  const clause = /^\s*,[^,.;]{1,65},\s*(.+)$/u.exec(end);
  return clause !== null && ENGLISH_REFERENCE.test(clause[1]!);
}

function chineseNumber(token: string): string {
  const digit = (char: string): number => CHINESE_DIGITS.indexOf(char === '〇' ? '零' : char === '两' ? '二' : char);
  if (!/[十百千万亿]/u.test(token)) return token.replace(/./gu, (char) => String(digit(char))).replace(/^0+(?=\d)/u, '');
  let total = 0;
  let group = 0;
  let pending = 0;
  for (const char of token) {
    switch (char) {
      case '十': group += (pending || 1) * 10; break;
      case '百': group += (pending || 1) * 100; break;
      case '千': group += (pending || 1) * 1000; break;
      case '万': total += (group + pending || 1) * 10_000; group = 0; break;
      case '亿': total = (total + group + pending || 1) * 100_000_000; group = 0; break;
      default: pending = digit(char); continue;
    }
    pending = 0;
  }
  return String(total + group + pending);
}

function numeral(token: string): string {
  if (/^\d+$/u.test(token)) return token.replace(/^0+(?=\d)/u, '');
  const roman = token.toUpperCase();
  if (!ROMAN.test(roman)) return token;
  const value: Record<string, number> = { I: 1, V: 5, X: 10, L: 50, C: 100, D: 500, M: 1000 };
  let n = 0;
  for (let i = 0; i < roman.length; i++) {
    const a = value[roman[i]!]!;
    n += a < (value[roman[i + 1]!] ?? 0) ? -a : a;
  }
  return String(n);
}

/** Canonical identity only. Never use this spelling as the caption's displayed text. */
export function normalizeCaptionLabel(label: string): string {
  const raw = label.normalize('NFKC').replace(/[‐‑‒–—−⁃]/gu, '-').trim();
  const match = LABEL.exec(raw);
  if (!match || match[0].length !== raw.length) return numeral(raw).toLowerCase();
  const number = match[1]!.replace(/^([A-Za-z])\.?\s*(?=\d)/u, (_, prefix: string) => prefix.toLowerCase());
  return number
    .replace(/\s+/gu, '')
    .replace(CHINESE_NUMBERS, chineseNumber)
    .replace(/[0-9]+|^[IVXLCDM]+$/gu, numeral) +
    (match[2] && /^\d/u.test(match[2]) ? `(${numeral(match[2])})` : (match[2] ?? match[3] ?? '').toLowerCase());
}

export type ExhibitSeries = 'main' | 'supplemental' | 'extended' | 'scheme';

/** Qualified labels live in their own namespace, even when the number is also in the main text. */
export function seriesLabel(label: string, series: ExhibitSeries): string {
  if (series === 'scheme') return `scheme-${label}`;
  if (series === 'extended') return `extended-${label}`;
  if (series === 'supplemental' && !/^[a-z]/u.test(label)) return `s${label}`;
  return label;
}

export interface CaptionLead {
  readonly kind: ExhibitKind;
  readonly label: string;
  readonly script: 'zh' | 'en';
  readonly titled: boolean;
  readonly panel: boolean;
  readonly punctuated: boolean;
  readonly reference: boolean;
}

/** Only authored line leads supply a label; matching normalization is not OCR or text repair. */
export function captionLead(text: string): CaptionLead | null {
  const raw = text.normalize('NFKC').replace(/[‐‑‒–—−⁃]/gu, '-').trimStart();
  const marker = /^(?:(附?[图圖表])|(?:(extended\s+data|supplementary|supplemental)\s+)?(figure|fig|table|tab|scheme)\.?)(?=$|[^a-z])/iu.exec(raw);
  if (!marker) return null;
  const tail = raw.slice(marker[0].length).trimStart();
  const match = LABEL.exec(tail);
  if (!match) return null;
  if (/^[IVXLCDM]+$/u.test(match[1]!) && !ROMAN.test(match[1]!)) return null;
  const end = tail.slice(match[0].length);
  // A numbered prefix in an English word, or another coordinate/range, isn't a caption lead.
  if (/^[A-Za-z0-9]|^\s*(?:-\s*[0-9一二三四五六七八九十]|[〜~\/]|[,、]\s*(?:[图圖表]\s*)?[0-9零〇一二三四五六七八九十])/u.test(end)) return null;
  const punctuated = /^\s*[:.、,|]/u.test(end);
  const title = end.replace(/^\s*(?:[:.、,|]|-\s)?\s*/u, '');
  const script = marker[1] ? 'zh' : 'en';
  const kind = /^(?:附?表|tab(?:le)?)$/iu.test(marker[1] ?? marker[3]!) ? 'table' : 'figure';
  const series = marker[2] && /^extended/iu.test(marker[2]) ? 'extended' :
    marker[2] || marker[1]?.startsWith('附') ? 'supplemental' : /^scheme$/iu.test(marker[3] ?? '') ? 'scheme' : 'main';
  const label = seriesLabel(normalizeCaptionLabel(match[0]), series);
  return {
    kind,
    label,
    script,
    titled: /\p{L}|\p{N}/u.test(title),
    panel: !!(match[2] || match[3]),
    punctuated,
    reference: referenceTail(end, title, script),
  };
}
