import type { DocumentRect } from '../contracts.js';
import { centerX, centerY, height, overlapX, overlapY, valid, width } from '../local-rules/geometry.js';
import { proseLine, textLines, textScale } from '../local-rules/text.js';
import type { Line, LocalFigurePage } from '../local-rules/types.js';
import { area, covered } from './body-geometry.js';

type EvidencePage = Pick<LocalFigurePage, 'viewBox' | 'text'> & Partial<Pick<LocalFigurePage, 'graphics'>>;

export interface SubjectAdmission {
  isTextSubject(rect: DocumentRect): boolean;
  hasBackMatter(): boolean;
  isAuthorPortrait(rect: DocumentRect, afterReferences: boolean, nearEnd: boolean): boolean;
}

const SECTION_NUMBER = /^(?:(?:[IVXLCDM]+|[A-Z]|\d+(?:\.\d+)*)[.)]\s*|\d+(?:\.\d+)+\s+)(?=\p{L})|^(?:(?:[一二三四五六七八九十]+|\d+)[、.]\s*(?=\p{Script=Han})|第[一二三四五六七八九十\d]+[章节節]\s*)/u;
const SECTION_TITLE = /^(?:abstract|introduction|(?:materials and )?methods|methodology|(?:experimental )?results|discussion|conclusions?|(?:related|future) work|acknowledg(?:e)?ments?|摘要|引言|绪论|緒論|实验(?:方法|结果)|實驗(?:方法|結果)|讨论|討論|结论|結論|致谢|致謝)$/iu;
const REFERENCES = /^(?:references|bibliography|works cited|literature cited|参考文献|參考文獻)$/iu;
const BIOGRAPHIES = /^(?:author (?:biogra(?:phy|phies)|profiles?)|about the authors?|biogra(?:phy|phies)|作者(?:简介|簡介|介绍|介紹))$/iu;
const EQUATION_NUMBER = /\(\s*\d{1,4}(?:[a-z]|[.-]\d{1,3})?\s*\)\s*$/iu;
const MATH_RELATION = /[=≈≃≡≠≤≥∼<>∝∈∑∏∫√∂∇]/u;
const HAN_PROSE = /^(?:[^\p{Script=Han}]*\p{Script=Han}){10}/u;
const PERSON = /^(?:(?:\p{Lu}[\p{L}.'’\-]*\s+){1,5}\p{Lu}\p{L}|\p{Script=Han}{2,4}\s*[（(，,：:])/u;
const PERSON_WITH_CONNECTORS = /^(?:\p{Lu}[\p{L}.'’\-]*\s+){1,5}(?:\p{Ll}[\p{L}.'’\-]*\s+){1,2}\p{Lu}\p{L}/u;
const EDUCATION = /\b(?:received|earned|obtained|holds?)\b.{0,85}\b(?:bachelor|master|doctorate|doctoral|ph\s*\.?\s*d|[bm]\s*\.?\s*s(?:c|e)?|[bm]\s*\.?\s*eng)\b|(?:获得|獲得|获|獲|毕业于|畢業於).{0,35}(?:学[士位]|學[士位]|硕士|碩士|博士)/iu;
const CAREER = /\b(?:is|was|works?|serves?|joined)\b.{0,52}\b(?:professor|research(?:er| fellow)|lecturer|faculty|engineer|department)\b|(?:现任|現任|曾任|教授|研究员|研究員|博士生导师|博士生導師)/iu;
const BIO_DETAIL = /\b(?:was born|(?:his|her|their) research interests?|member,? IEEE|fellow,? IEEE)\b|(?:\d{4}\s*年\s*生|研究方向|主要从事|主要從事)/iu;

function headingText(text: string): string {
  return text.normalize('NFKC').trim().replace(SECTION_NUMBER, '').replace(/[:.]$/u, '').trim();
}

function proseRow(line: Line, unit: number): boolean {
  return proseLine(line, unit) || (width(line.rect) >= unit * 9 && HAN_PROSE.test(line.text));
}

function compactParagraph(rect: DocumentRect, rows: readonly Line[], unit: number): boolean {
  for (let i = 0; i + 2 < rows.length; i++) {
    const first = rows[i]!;
    if (width(first.rect) < width(rect) * 0.62 || !proseRow(first, unit)) continue;
    let lines = 1;
    let ink = area(first.rect) * covered(first.rect, rect);
    let last = first;
    for (let j = i + 1; j < rows.length; j++) {
      const next = rows[j]!;
      const step = centerY(last.rect) - centerY(next.rect);
      if (last.rect[3] - next.rect[3] > unit * 2.5) break;
      if (step < unit * 0.68 || step > unit * 1.95 || Math.abs(next.rect[0] - first.rect[0]) > unit ||
        Math.abs(next.fontSize - first.fontSize) > unit * 0.16 ||
        width(next.rect) < width(rect) * 0.62 || !proseRow(next, unit)) continue;
      lines++;
      ink += area(next.rect) * covered(next.rect, rect);
      if (lines >= 3 && ink >= area(rect) * 0.36) return true;
      last = next;
    }
  }
  return false;
}

function sectionHeading(rect: DocumentRect, rows: readonly Line[], unit: number): boolean {
  if (!rows.length || rows.length > 2 || height(rect) > unit * 4.6) return false;
  const first = rows[0]!;
  if (first.fontSize < unit * 0.9 || width(first.rect) < width(rect) * 0.38 ||
    first.text.length > 100 || /[.!?。！？；;=]$/u.test(first.text)) return false;
  const normalized = first.text.normalize('NFKC');
  const title = headingText(normalized);
  return REFERENCES.test(title) || BIOGRAPHIES.test(title) || SECTION_TITLE.test(title) ||
    (SECTION_NUMBER.test(normalized) && !/[=+−∫]/u.test(title) && title.split(/\s+/u).length <= 12);
}

function displayEquation(
  rect: DocumentRect, rows: readonly Line[], lines: readonly Line[], view: DocumentRect, unit: number,
): boolean {
  if (height(rect) > unit * 4.6 || !rows.length || rows.length > 6 || rows.some(row => proseRow(row, unit))) return false;
  const rightLimit = Math.min(unit * 10, width(view) * 0.16);
  for (const row of rows) {
    const text = row.text.normalize('NFKC');
    if (!MATH_RELATION.test(text) || !/[\p{L}\p{N}]/u.test(text)) continue;
    if (EQUATION_NUMBER.test(text)) return true;
    for (const tag of lines) {
      if (Math.abs(centerY(tag.rect) - centerY(row.rect)) > unit * 0.88) continue;
      if (tag.rect[0] < row.rect[2] + unit * 0.7 || tag.rect[0] < rect[0] + width(rect) * 0.68 ||
        tag.rect[0] > rect[2] + rightLimit || width(tag.rect) > unit * 3.5) continue;
      const number = tag.text.normalize('NFKC');
      if (number.startsWith('(') && EQUATION_NUMBER.test(number)) return true;
    }
  }
  return false;
}

/** Painted extents and repeated rules protect real exhibits, but a page background or equation underline does not. */
function exhibitPaint(rect: DocumentRect, page: EvidencePage, unit: number): boolean {
  let horizontal: number | undefined;
  let vertical: number | undefined;
  let marks = 0;
  let ink = 0;
  for (const paint of page.graphics ?? []) {
    if (!valid(paint) || width(paint) >= width(page.viewBox) * 0.96 && height(paint) >= height(page.viewBox) * 0.92) continue;
    const w = overlapX(paint, rect);
    const h = overlapY(paint, rect);
    const shared = w * h;
    if (w <= 0 || h <= 0 || shared < area(paint) * 0.48) continue;
    if (w >= unit * 1.5 && h >= unit * 1.5 && shared >= area(rect) * 0.18) return true;
    if (w >= width(rect) * 0.52 && h <= unit * 0.32) {
      const y = centerY(paint);
      if (vertical !== undefined || horizontal !== undefined && Math.abs(y - horizontal) >= unit * 0.7) return true;
      horizontal ??= y;
    } else if (h >= height(rect) * 0.52 && w <= unit * 0.32) {
      const x = centerX(paint);
      if (horizontal !== undefined || vertical !== undefined && Math.abs(x - vertical) >= unit * 0.7) return true;
      vertical ??= x;
    } else if (w >= unit * 0.65 && h >= unit * 0.65) {
      marks++;
      ink += shared;
      if (marks >= 3 && ink >= area(rect) * 0.14) return true;
    }
  }
  return false;
}

function comesBefore(line: Line, rect: DocumentRect, view: DocumentRect, unit: number): boolean {
  const mid = centerX(view);
  // On two-column back matter the right column follows the left even when its biography starts higher.
  if (line.rect[2] < mid - unit * 0.3 && rect[0] >= mid) return true;
  if (line.rect[0] >= mid && rect[2] < mid - unit * 0.3) return false;
  return centerY(line.rect) >= rect[3] - unit;
}

// The resolver and streaming index see the same immutable PDF text runs.
const layouts = new WeakMap<EvidencePage['text'], { unit: number; lines: Line[] }>();

/** Lazy, page-local evidence, shared by the proposal guard and the index-only candidate pass. */
export function subjectAdmission(page: EvidencePage): SubjectAdmission {
  function getLayout() {
    const existing = layouts.get(page.text);
    if (existing) return existing;
    const unit = textScale(page.text, 10);
    const layout = { unit, lines: textLines(page.text, unit) };
    layouts.set(page.text, layout);
    return layout;
  }
  let headings: { references: Line[]; biographies: Line[] } | undefined;
  function backMatterHeadings() {
    if (headings) return headings;
    headings = { references: [], biographies: [] };
    if (!page.text.some(({ text }) => /references|bibliography|cited|参考|參考|author|biograph|作者/iu.test(text))) return headings;
    for (const line of getLayout().lines) {
      const title = headingText(line.text);
      if (REFERENCES.test(title)) headings.references.push(line);
      else if (BIOGRAPHIES.test(title)) headings.biographies.push(line);
    }
    return headings;
  }
  return {
    isTextSubject(rect: DocumentRect): boolean {
      if (!page.text.length) return false;
      const { unit, lines } = getLayout();
      const rows = lines.filter(line => covered(line.rect, rect) >= 0.7);
      if (!rows.length) return false;
      return (sectionHeading(rect, rows, unit) || displayEquation(rect, rows, lines, page.viewBox, unit) ||
        compactParagraph(rect, rows, unit)) && !exhibitPaint(rect, page, unit);
    },
    hasBackMatter(): boolean {
      const { references, biographies } = backMatterHeadings();
      return references.length > 0 || biographies.length > 0;
    },
    isAuthorPortrait(rect: DocumentRect, afterReferences: boolean, nearEnd: boolean): boolean {
      if (!page.text.length) return false;
      const { unit, lines } = getLayout();
      const w = width(rect);
      const h = height(rect);
      if (w < unit * 3 || w > Math.min(unit * 12, width(page.viewBox) * 0.23) ||
        h < unit * 4 || h > Math.min(unit * 16, height(page.viewBox) * 0.22) || w / h < 0.54 || w / h > 1.24) return false;
      const { references, biographies } = backMatterHeadings();
      const before = (line: Line) => comesBefore(line, rect, page.viewBox, unit);
      const backMatter = afterReferences || references.some(before) || biographies.some(before);
      if (!backMatter && !nearEnd) return false;
      const localWrap = (photo: DocumentRect, right: boolean) => {
        const beside = lines.filter(line => {
          const gap = right ? line.rect[0] - photo[2] : photo[0] - line.rect[2];
          const atTop = !backMatter && line.rect[3] >= photo[3] && line.rect[1] - photo[3] <= unit * 1.5;
          return gap >= -unit * 0.3 && gap <= unit * 2.2 && width(line.rect) >= unit * 2 &&
            (atTop || overlapY(line.rect, photo) >= height(line.rect) * 0.4);
        });
        const start = beside[0];
        if (!start || beside.length < 2 || Math.abs(photo[3] - start.rect[3]) > unit * 2) return;
        const text = beside.slice(0, 8).map(line => line.text).join(' ').replace(/-\s+(?=\p{Ll})/gu, '');
        const wrapped = beside.length >= 4 && beside.filter(line =>
          Math.abs(line.rect[right ? 0 : 2] - start.rect[right ? 0 : 2]) < unit &&
          width(line.rect) >= width(photo) * 1.25).length >= 3;
        return { text, wrapped };
      };
      // A bio wraps beside its portrait; a caption or a bio elsewhere on the page is not evidence.
      for (const right of [true, false]) {
        const local = localWrap(rect, right);
        if (!local) continue;
        const { text, wrapped } = local;
        const repeated = wrapped && page.graphics?.some(other => Math.abs(width(other) - w) < unit &&
          Math.abs(height(other) - h) < unit && covered(other, rect) < 0.1);
        if (backMatter && wrapped && (repeated || biographies.some(before))) return true;
        if (!PERSON.test(text) && !wrapped) continue;
        const education = EDUCATION.test(text);
        const career = CAREER.test(text);
        const detail = BIO_DETAIL.test(text);
        // A dropped references heading leaves only end-of-document context. Require
        // another locally evidenced biography, rather than treating similar images
        // or a single scientific portrait as author photos.
        if (!backMatter && nearEnd && wrapped && (PERSON.test(text) || PERSON_WITH_CONNECTORS.test(text)) && (education || career || detail) &&
          page.graphics?.some(other => {
            const ow = width(other);
            const oh = height(other);
            if (ow < w * 0.72 || ow > w * 1.38 || oh < h * 0.65 || oh > h * 1.5 ||
              covered(other, rect) >= 0.1) return false;
            return [true, false].some(side => {
              const neighbor = localWrap(other, side);
              return neighbor?.wrapped && (PERSON.test(neighbor.text) || PERSON_WITH_CONNECTORS.test(neighbor.text)) &&
                (EDUCATION.test(neighbor.text) || CAREER.test(neighbor.text) || BIO_DETAIL.test(neighbor.text));
            });
          })) return true;
        if (backMatter ? education || career || detail && wrapped : education && (career || detail) || career && detail) return true;
      }
      return false;
    },
  };
}
