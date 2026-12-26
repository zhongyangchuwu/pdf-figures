import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { escape as h, geometry, link, paint } from '../detection-audit/blind-evidence.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { documentHtml, table } from './report.mjs';

const pass = values => values.map(hit => hit ? '中' : '失').join(' / ');
const captionSize = rect => `${(rect[2] - rect[0]).toFixed(1)} × ${(rect[3] - rect[1]).toFixed(1)} pt`;
const laneNames = { targets: '冻结参考', v4: 'v4', v41: 'v4.1' };

function overlay(geom, records, lane) {
  const [, , w, ht] = geom.extent;
  const marks = records.flatMap((r, i) => ['body', 'caption'].flatMap(part => {
    if (!r[part]) return [];
    const [l, t, x, y] = displayBox(r[part], geom);
    const style = `left:${100*l/w}%;top:${100*t/ht}%;width:${100*(x-l)/w}%;height:${100*(y-t)/ht}%`;
    return [`<span class="box ${part}" style="${style}"><b>${lane === 'targets' ? i + 1 : `#${r.id}`}</b></span>`];
  })).join('');
  return `<figure><figcaption>${laneNames[lane]} · ${records.length}</figcaption><a class="page" href="original.png"><img src="original.png" alt="${laneNames[lane]}原页位置">${marks}</a></figure>`;
}

function errors(page) {
  const rows = [];
  for (const [arm, errs] of [['v4', page.priorWrong], ['v4.1', page.wrong]]) {
    for (const [k, entries] of errs.entries()) for (const e of entries) {
      rows.push([arm, k ? '.75' : '.50', `#${e.object}`, h(e.bodyLabels.join(', ')), h(e.captionLabels.join(', '))]);
    }
  }
  return rows.length ? `<h2>几何错链</h2>${table(['版本','阈值','实发序号','主体匹配','题注匹配'], rows)}` : '';
}

function pageEvidence(folder, path, page, id) {
  const dir = join(folder, 'comparison', id);
  mkdirSync(dir, { recursive: true });
  const geom = geometry(path, page.page);
  paint(path, page.page, join(dir, 'original.png'), null, null, 108);
  const examples = [];
  const detail = page.targets.map((target, i) => {
    const images = [];
    const stages = Object.keys(laneNames).map(lane => {
      const current = lane !== 'targets' && target[lane];
      const record = current ? page[lane].find(r => r.id === current.crop) : target;
      const name = `${i}-${lane}.png`;
      const available = !!record && paint(path, page.page, join(dir, name), geom, record.caption, 144);
      images.push(available ? `comparison/${id}/${name}` : null);
      const note = current ? ` · IoU ${current.overlap.toFixed(3)}${record ? ` · #${record.id}` : ''}` : '';
      return `<figure><figcaption>${laneNames[lane]}${note}</figcaption>${available ?
        `<a href="${name}"><img class="crop" src="${name}" loading="lazy" alt="${laneNames[lane]}题注实裁"></a><small>${captionSize(record.caption)}${current && !current.assigned ? ' · 未指派，仅展示最大重叠' : ''}</small>` : '<p>没有同类重叠题注</p>'}
        ${record?.text ? `<details><summary>实发文字</summary><pre>${h(record.text)}</pre></details>` : ''}</figure>`;
    }).join('');
    if (target.recovered) examples.push({ id, i, images, target });
    const tags = [target.complex && '复杂表', target.recovered && '题注赢回', target.lost && '题注失分'].filter(Boolean);
    return `<article id="target-${i}"><h2>${i + 1} · ${h(target.id)} ${tags.map(t => `<small>${t}</small>`).join(' ')}</h2>
      <div class="three">${stages}</div>${table(['版本', '主体 .50 / .75', '题注 .50 / .75', '同链 .50 / .75', '未同链原因 .50 / .75'],
      ['v4','v41'].map(lane => { const r = target[lane]; return [laneNames[lane], pass(r.body), pass(r.caption), pass(r.pair), h(r.failures.map(f => f ?? '—').join(' / '))]; }))}</article>`;
  }).join('');
  const empty = !page.targets.length ? `<h2>空负页</h2><p>v4.1 实发 ${page.v41.length} 条，索引 ${page.negativeItems.length} 项。</p>` : '';
  const title = `${id} · 物理页 ${page.page + 1}`;
  const html = documentHtml(title, `<nav>${link('../../index.html#cases', '返回审计目录')} ${link('original.png','无标记原页')}</nav>
    <h1>${title}</h1><p>青框：主体。橙框：题注。同一组 # 编号来自一条实发记录，左图为页内参考次序。点击图像查看原始像素。</p>
    <div class="three">${Object.keys(laneNames).map(k => overlay(geom, page[k], k)).join('')}</div>
    ${errors(page)}${empty}${detail}<details><summary>实发框、表注与匹配明细</summary><pre>${h(JSON.stringify(page, null, 2))}</pre></details>`);
  writeFileSync(join(dir, 'index.html'), html, { flag: 'wx' });
  return examples;
}

export function renderGallery(root, { documents, pages }, blind) {
  const examples = [], rows = [];
  for (const [i, p] of pages.entries()) {
    const id = blind ? p.id : `dev-${String(i + 1).padStart(2, '0')}`;
    assert.match(id, /^(?:b\d{3}-p\d+|dev-\d+)$/u);
    examples.push(...pageEvidence(root, documents[p.paper].path, p, id));
    const count = predicate => p.targets.filter(predicate).length;
    const wrong = p.wrong[0].length, prior = p.priorWrong[0].length;
    const lost = count(t => t.lost), residual = count(t => !t.v41.pair[1]);
    const win = count(t => t.recovered);
    const group = wrong || prior ? '错链变化' : !p.targets.length ? '空负页' : win ? '题注赢回' : lost ? '题注失分' : residual ? '其余未过 .75' : '其余命中';
    const name = link(`comparison/${id}/index.html`, id);
    rows.push({ group, name, counts: [p.targets.length, win, lost, residual, `${prior} → ${wrong}`] });
  }
  const groups = Map.groupBy(rows, row => row.group);
  const catalogue = ['错链变化','题注赢回','题注失分','其余未过 .75','空负页','其余命中'].map(group => {
    const items = groups.get(group);
    return items ? `<details ${group === '错链变化' ? 'open' : ''}><summary>${group} · ${items.length} 页</summary>${table(
      ['物理页','目标','题注赢回','题注失分','v4.1 未同链','错链 .50'], items.map(item => [item.name, ...item.counts]))}</details>` : '';
  }).join('');
  const previews = examples.filter(e => e.images.every(Boolean)).sort((a,b) => (b.target.v41.overlap - b.target.v4.overlap) - (a.target.v41.overlap - a.target.v4.overlap)).slice(0,4);
  const cards = previews.map(({ id, i, images, target }) => `<article><h3>${link(`comparison/${id}/index.html#target-${i}`, `${id} · ${target.id}`)} <small>IoU ${target.v4.overlap.toFixed(3)} → ${target.v41.overlap.toFixed(3)}</small></h3>
    <div class="three">${images.map((src,j) => `<figure><figcaption>${Object.values(laneNames)[j]}</figcaption><a href="${src}"><img loading="lazy" class="crop" src="${src}" alt="题注裁片"></a></figure>`).join('')}</div></article>`).join('');
  return `<section id="cases"><h2>${blind ? 'Blind-1' : 'Dev47'} · 逐页实裁</h2>
    ${cards ? `<p>同一目标的题注由未达 .75 到命中。三框齐全的样本按 IoU 增幅排序，展示前四项。点击页码查看配对与原页位置。</p>${cards}` : ''}
    <p>下列 ${pages.length} 页按错链、赢回、失分、残余依次归组，每页只列一次。除错链外均按 .75 统计。裁片使用原 PDF 和实发坐标，未指派的重叠框只作展示。</p>${catalogue}</section>`;
}
