import assert from 'node:assert/strict';
import { test } from 'node:test';
import { pdfFigureGeometry } from '../dist/pdf-figure-geometry.js';

function captionRect(style) {
  const { text } = pdfFigureGeometry({
    items: [{ str: 'Figure 1. Example result.', transform: [10, 0, 0, 10, 20, 40], width: 100, fontName: 'F1' }],
    styles: { F1: style },
  }, { fnArray: [], argsArray: [] }, {});
  return text.map(({ rect }) => rect);
}

for (const [name, style, rect] of [
  ['both metrics are NaN', { ascent: NaN, descent: NaN }, [20, 38, 120, 48]],
  ['only descent is non-finite', { ascent: 0.9, descent: -Infinity }, [20, 38, 120, 49]],
  ['only ascent is non-finite', { ascent: Infinity, descent: -0.3 }, [20, 37, 120, 48]],
  ['zero descent is valid', { ascent: 0.9, descent: 0 }, [20, 40, 120, 49]],
  ['zero ascent is valid', { ascent: 0, descent: -0.3 }, [20, 37, 120, 40]],
  ['both metrics are zero', { ascent: 0, descent: 0 }, [20, 38, 120, 48]],
  ['nonzero metrics are equal', { ascent: 0.4, descent: 0.4 }, [20, 38, 120, 48]],
  ['the metrics are inverted', { ascent: -0.3, descent: 0.1 }, [20, 38, 120, 48]],
  ['only descent is missing', { ascent: 0.9 }, [20, 38, 120, 49]],
  ['only ascent is missing', { descent: -0.3 }, [20, 37, 120, 48]],
  ['the font style is missing', undefined, [20, 38, 120, 48]],
]) {
  test(`projects the caption when ${name}`, () => {
    assert.deepEqual(captionRect(style), [rect]);
  });
}
