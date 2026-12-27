import { escape } from '../detection-audit/blind-evidence.mjs';

function position([l, t, r, b], [x, y, right, bottom]) {
  const pct = n => `${(n * 100).toFixed(4)}%`;
  return `left:${pct((l - x) / (right - x))};top:${pct((t - y) / (bottom - y))};` +
    `width:${pct((r - l) / (right - x))};height:${pct((b - t) / (bottom - y))}`;
}

function inspector({ id, frames, items }, index) {
  const overlays = new Map(frames.map(f => [f.page, []]));
  const options = [], previews = [];
  const locate = (page, token, text) => `<button type="button" class="locate" data-page="${page}" data-token="${token}">第 ${page} 页 · ${escape(text)}</button>`;
  for (const [i, item] of items.entries()) {
    const { page, subjectBox, captionBox, mentions, image } = item;
    const name = item.label ?? `无编号 · ${i + 1}`;
    const token = `f${i}`;
    options.push(`<option value="${item.id}" data-page="${page}">${escape(name)} · p.${page}</option>`);
    const mark = (p, role, token, rect, title) => overlays.get(p).push({ role, token, rect, title, id: item.id });
    mark(page, 'math', token, subjectBox, name);
    if (captionBox) mark(page, 'tag', `${token}-tag`, captionBox, `${name} · 编号`);
    const contexts = mentions.map(({ page, matchText, matchBox, contextSentence }, j) => {
      const ref = `${token}-m${j}`;
      mark(page, 'ref', ref, matchBox, `${matchText} → ${name}`);
      return `<div class="context">${locate(page, ref, matchText)}${escape(contextSentence)}</div>`;
    });
    previews.push(`<aside class="preview" data-id="${item.id}" hidden>
      <div class="label">${id} / ${item.id}</div><h3>${escape(name)}</h3>
      <a href="${image}" target="_blank" rel="noopener" class="zoom"><img loading="lazy" src="${image}" alt="${escape(name)} 高清裁图"></a>
      ${locate(page, token, '定位展示式')}<small>原文 432 dpi · 点击裁图放大 · 正文引用 ${mentions.length} 处</small>
      ${contexts.join('')}</aside>`);
  }
  const sheets = frames.map(({ page, image, width, height }) => {
    const buttons = overlays.get(page).map(({ role, token, rect, title, id }) => {
      const style = position(rect, [0, 0, width, height]);
      return `<button type="button" class="mark ${role}" data-id="${id}" data-token="${token}" style="${style}" aria-label="${escape(title)}" title="${escape(title)}"></button>`;
    });
    return `<figure class="frame" data-page="${page}" style="aspect-ratio:${width}/${height}" hidden>
      <img loading="lazy" src="${image}" alt="${id} 第 ${page} 页原文">${buttons.join('')}</figure>`;
  });
  return `<div class="inspector" data-paper="${id}"${index ? ' hidden' : ''}>
    <div class="tools"><label>原文页 <select class="page">${frames.map(f => `<option>${f.page}</option>`).join('')}</select></label>
    <label>展示式 <select class="equation">${options.join('')}</select></label></div>
    <div class="inspect">${sheets.join('')}${previews.join('')}</div></div>`;
}

export function formulas(gallery) {
  return `<div class="tools"><label>论文 <select id="paper">${gallery.map(g => `<option>${g.id}</option>`).join('')}</select></label>
    <div class="legend"><span class="math">公式主体</span><span class="tag">编号</span><span class="ref">正文引用</span></div></div>
    <p>悬停、点击或用 Tab 聚焦原文框，查看对应高清裁图。在预览中选择正文引用或“定位展示式”可双向跳转。页码从 PDF 首页算起。</p>
    ${gallery.map(inspector).join('')}`;
}

export function notePairs({ tables }) {
  return tables.map(row => {
    const { page, printedPage, label, crop, window, v42, v43 } = row;
    function side(item, prior) {
      const cls = prior ? 'prior' : 'current';
      const complete = prior ? row.before : row.after;
      const state = complete ? '完整' : item.boxes.length ? '不完整' : '无框';
      return `<figure class="${cls}"><figcaption>v4.${prior ? '2' : '3'} <span class="badge${complete ? '' : ' warn'}">${state}</span></figcaption>
        <a class="cut" href="${crop}" target="_blank" rel="noopener"><img src="${crop}" loading="lazy" alt="${label} 表底与表注原文">
        ${item.boxes.map(box => `<span class="note-box" style="${position(box, window)}"></span>`).join('')}</a></figure>`;
    }
    return `<article class="note" id="${label.replace(' ', '-')}"><h3>${label} <small>PDF 第 ${page} 页 · 印刷页 ${printedPage}</small></h3>
      <div class="pair">${side(v42, true)}${side(v43, false)}</div><details><summary>查看两版实发文本</summary>
      <p><b>v4.2</b>　${escape(v42.text || '未提取')}</p><p><b>v4.3</b>　${escape(v43.text)}</p></details></article>`;
  }).join('');
}
