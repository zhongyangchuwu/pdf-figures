import assert from 'node:assert/strict';
import { join } from 'node:path';
import { isEntry, pinnedJson, writeJson } from '../detection-v3/custody.mjs';
import { normalizeV3 } from '../detection-v3/score.mjs';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';
import { iou } from '../../build/v41/base/dist/v3/body-geometry.js';
import { devControl, releasedControl, previousFreeze, previousReceipt, root } from './ablation.mjs';

const arms = ['v3','v4','noMargin','v3Caption'];
const width = box => box[2] - box[0];
const height = box => box[3] - box[1];
const same = (x,y) => x.replace(/\s/gu,'') === y.replace(/\s/gu,'');
const histogram = values => Object.fromEntries([...Map.groupBy(values,x=>x)].map(([tag, matches]) => [tag,matches.length]));
function match(target, records) {
  let best = null;
  for (const r of records) {
    if (r.kind !== target.kind) continue;
    const value = iou(target.captionRect,r.caption.rect);
    if (value > (best?.iou ?? 0)) best = { rect:r.caption.rect, text:r.caption.text, iou:value };
  }
  return best;
}
function geometry(row) {
  const { v3, v4, noMargin } = row.best;
  const status = row.status;
  if (!v4 || v4.iou === 0) return 'absent';
  if (!v3) return 'new';
  if (!same(v4.text,v3.text)) {
    if (v4.text.length < v3.text.length) return 'shorter-text';
    return 'different-or-longer-text';
  }
  if (status.noMargin !== status.v4) return 'post-match-margin';
  if (!noMargin) return 'raw-box-disjoint';
  const a = noMargin.rect, b = v3.rect;
  if (Math.abs(width(a)-width(b)) / width(b) > Math.abs(height(a)-height(b)) / height(b)) {
    return width(a) > width(b) ? 'wider' : 'narrower';
  }
  if (Math.abs(height(a)-height(b)) < Math.abs(a[1]+a[3]-b[1]-b[3])/2) return 'vertical-shift';
  return height(a) > height(b) ? 'taller' : 'shorter';
}

function compare(documents, receipt, layouts) {
  const scores = Object.fromEntries(arms.map(arm => [arm,[]]));
  const rows = [];
  let pages = 0, reproduced = 0;
  for (const d of documents) {
    const receiptRow = receipt.results.find(r=>r.id===d.id);
    assert.equal(receiptRow.pdf, d.doc.sha256);
    const evidence = pinnedJson(join(root,`${d.id}.json`),receiptRow.sha256);
    assert.deepEqual(evidence.map(r=>r.pageIndex),d.pages);
    pages += evidence.length;
    reproduced += evidence.filter(r=>r.reproduces).length;
    for (const arm of arms) {
      const records = evidence.flatMap(r=>r[arm]);
      const result = scorePaper(d.doc,normalizeV3(d.doc,'ok',records),layouts);
      scores[arm].push(result);
    }
    for (const [index,target] of d.doc.checks.entries()) {
      const p = evidence.find(p=>p.pageIndex===target.pageIndex);
      const status = {}, best = {}, assignment = {};
      for (const arm of arms) {
        const metric = scores[arm].at(-1);
        const c = metric.perThreshold['0.75'].cases[index];
        assert.equal(c.label.key,target.key);
        status[arm] = !!c.caption;
        best[arm] = match(target,p[arm]);
        assignment[arm] = ['0.5','0.75'].map(t=>{
          const {body,caption,pair} = metric.perThreshold[t].cases[index];
          return {body:!!body,caption:!!caption,pair:!!pair};
        });
      }
      const row = {key:target.key,id:d.id,page:target.pageIndex+1,kind:target.kind,reference:target.captionRect,
        source:target.label_kind ?? 'dev',status,best,assignment};
      row.delta = status.v3 === status.v4 ? 'same' : status.v3 ? 'loss' : 'gain';
      row.category = geometry(row);
      rows.push(row);
    }
  }
  const metrics = Object.fromEntries(arms.map(arm=>[arm, Object.values(summarize(scores[arm]).thresholds).map(t=>({
    body:t.recall.body.hits,caption:t.recall.caption.hits,pair:t.recall.pair.hits,wrong:t.wrongLinks,complex:t.slices.complex.pair.hits
  }))]));
  const changes = Object.fromEntries(['loss','gain'].map(tag=>{
    const selected = rows.filter(r=>r.delta===tag);
    return [tag,{count:selected.length,geometry:histogram(selected.map(r=>r.category)),
      rawHits:selected.filter(r=>r.status.noMargin).length,originalBuilderHits:selected.filter(r=>r.status.v3Caption).length,
      sameText:selected.filter(r=>r.best.v3&&r.best.v4&&same(r.best.v3.text,r.best.v4.text)).length,
      source:histogram(selected.map(r=>r.source))}];
  }));
  return {targets:rows.length,pages,reproduced,metrics,changes,rows};
}

export async function analyze(receiptSha) {
  const receipt = pinnedJson(join(root,'receipt.json'), receiptSha);
  assert.deepEqual([receipt.previousFreeze,receipt.previousReceipt],[previousFreeze,previousReceipt]);
  const { inputs,documents }=await devControl();
  const dev = compare(documents,receipt,inputs.layouts);
  const blind1 = compare(await releasedControl(),receipt);
  assert.deepEqual([dev.targets,blind1.targets,dev.metrics.v4[1].caption,blind1.metrics.v3[1].caption,blind1.metrics.v4[1].caption],[47,148,47,104,63]);
  return { receiptSha,dev,blind1 };
}
if (isEntry(import.meta.url)) {
  const result = await analyze(process.argv[2]);
  for (const {rows,...numbers} of [result.dev,result.blind1]) console.log(JSON.stringify(numbers));
  console.log(writeJson(join(root,'summary.json'),result));
}
