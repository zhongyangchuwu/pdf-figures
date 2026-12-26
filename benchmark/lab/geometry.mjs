import assert from 'node:assert/strict';

export function normalize({ id, sha256, page_count }, rows, flags, error = null) {
  const pages = Array.from({ length: page_count }, (_, page) =>
    error ? { page, status: 'error', error } : { page, status: 'empty' });
  const objects = [];
  const unpaired_captions = [];
  const part = (page, rect) => {
    assert.ok(Array.isArray(rect) && rect.length === 4 && rect.every(Number.isFinite) &&
      rect[2] > rect[0] && rect[3] > rect[1], `${id}: invalid box on page ${page}`);
    return { page, rect };
  };
  for (const [i, { pageIndex: page, kind, bodyRects, captionRect, text, captionSourceIndex }] of rows.entries()) {
    assert.ok(Number.isInteger(page) && page >= 0 && page < page_count, `${id}: invalid page ${page}`);
    assert.ok(kind === 'figure' || kind === 'table', `${id}: invalid kind ${kind}`);
    assert.ok(text === null || typeof text === 'string', `${id}: invalid caption text`);
    const captions = captionRect === null ? [] : [{
      id: `caption:${captionSourceIndex ?? i}`,
      text,
      parts: [part(page, captionRect)],
    }];
    if (bodyRects.length) {
      objects.push({ id: `object:${i}`, kind, page, body_parts: bodyRects.map(rect => part(page, rect)), captions });
    } else {
      unpaired_captions.push(...captions);
    }
    pages[page].status = 'ok';
  }
  return { id, sha256, pages, objects, unpaired_captions, error, flags };
}

export const archiveRows = rows => rows.map(({ rect, ...o }) => ({ ...o, bodyRects: rect === null ? [] : [rect] }));

export const liveRows = figures => figures.map(({ kind, pageIndex, body, caption }) => ({
  kind, pageIndex, bodyRects: body?.rects ?? [], captionRect: caption.rect, text: caption.text,
}));
