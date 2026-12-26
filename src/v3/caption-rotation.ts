import type { DocumentRect } from '../contracts.js';
import type { LocalFigurePage, LocalFigureText, PdfFigure } from '../index.js';
import { height, width } from '../local-rules/geometry.js';
import type { VisualDetection } from './types.js';

/** A text run whose advance, rather than its font's height, is along PDF y. */
export function sidewaysRun(run: LocalFigureText): boolean {
  return height(run.rect) >= Math.max(width(run.rect) * 1.65, run.fontSize * 2.1) &&
    width(run.rect) <= run.fontSize * 1.65 && /\S/u.test(run.text);
}

export function turn(rect: DocumentRect, clockwise: boolean): DocumentRect {
  const [x0, y0, x1, y1] = rect;
  return clockwise ? [y0, -x1, y1, -x0] : [-y1, x0, -y0, x1];
}

export function captionFrame(
  page: LocalFigurePage,
  text: readonly LocalFigureText[],
  visual: readonly VisualDetection[],
  native: readonly PdfFigure[],
  clockwise: boolean,
): { page: LocalFigurePage; visual: VisualDetection[]; native: PdfFigure[] } {
  return {
    page: {
      pageIndex: page.pageIndex,
      viewBox: turn(page.viewBox, clockwise),
      text: text.map((run) => ({ ...run, rect: turn(run.rect, clockwise) })),
      graphics: page.graphics.map((rect) => turn(rect, clockwise)),
    },
    visual: visual.map((box) => ({ ...box, rect: turn(box.rect, clockwise) })),
    native: native.map((item) => ({
      ...item,
      caption: { ...item.caption, rect: turn(item.caption.rect, clockwise) },
      body: item.body && {
        ...item.body, rect: turn(item.body.rect, clockwise), rects: item.body.rects.map((rect) => turn(rect, clockwise)),
      },
    })),
  };
}
