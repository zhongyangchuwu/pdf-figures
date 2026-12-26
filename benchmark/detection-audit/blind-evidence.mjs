import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { copyFileSync, cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { blindDocuments, work } from './blind-run.mjs';
import { contained, digest, pinnedJson, readJson, repo, sha, writeJson } from '../detection-v3/custody.mjs';
import { normalizeV3 } from '../detection-v3/score.mjs';
import { displayBox } from '../detection-v3/visual.mjs';
import { normalizePlugin } from '../zotero-figure/score/plugin.mjs';
import { scorePaper, summarize } from '../zotero-figure/score/score.mjs';

const referenceRoot=join(work,'reference');
const out=join(repo,'build/v3-blind1-audit');
const dpi=112;
const stream=['body','caption','pair'];
const cutoffs=['0.5','0.75'];
export const key=(id,page)=>`${id}-p${String(page+1).padStart(3,'0')}`;
const plot=(...args)=>execFileSync(args[0],args.slice(1),{env:{...process.env,LC_ALL:'C'},timeout:10000,stdio:['ignore','pipe','pipe']});
const pngMagic=Buffer.from('89504e470d0a1a0a','hex');
const escape=(value)=>String(value??'').replace(/[&<>"']/gu,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
export const trusted = c=>['public','human'].includes(c.label_kind)&&c.rect&&c.captionRect;
const refkey=(doc,c)=>`${doc.id}/${c.id}`;

function geometry(path,page){
  const raw=plot('pdfinfo','-f',page+1,'-l',page+1,'-box',path).toString();
  const xy=/^Page\s+(?:\d+\s+)?CropBox:\s+([^\n]+)/mu.exec(raw);
  const angle=/^Page\s+(?:\d+\s+)?rot:\s+(-?\d+)/mu.exec(raw);
  assert(xy&&angle,'missing PDF geometry');
  const crop=xy[1].trim().split(/\s+/u).map(Number),rotate=(+angle[1]%360+360)%360;
  assert.equal(crop.length,4);
  return {crop,rotate,extent:displayBox(crop,{crop,rotate})};
}

function paint(path,page,name,geom=null,rect=null,d=dpi){
  const area=rect&&displayBox(rect,geom);
  const prefix=name.slice(0,-4);
  assert(name.endsWith('.png'));
  const flags=[];
  if(area){
    const [l,t,r,b]=area, [,,w,h]=geom.extent;
    const x=Math.floor(Math.max(0,l)*d/72), y=Math.floor(Math.max(0,t)*d/72);
    const x2=Math.ceil(Math.min(w,r)*d/72), y2=Math.ceil(Math.min(h,b)*d/72);
    if(x2<=x||y2<=y)return null;
    flags.push('-x',x,'-y',y,'-W',x2-x,'-H',y2-y);
  }
  plot('pdftoppm','-f',page+1,'-l',page+1,'-r',d,'-cropbox','-png','-singlefile',...flags,path,prefix);
  assert(readFileSync(name).subarray(0,8).equals(pngMagic));
  return name;
}

const tableFile=(n)=>`t${String(n+1).padStart(3,'0')}.png`;
async function reference(){
  const docs=await blindDocuments();
  mkdirSync(referenceRoot,{mode:0o700});
  const tables=docs.flatMap(d=>d.checks.filter(c=>trusted(c)&&c.kind==='table').map(c=>({doc:d,c})));
  const map=[];
  for (const [i,{doc,c}] of tables.entries()) {
    const g=geometry(doc.path,c.pageIndex);
    const f=tableFile(i);
    paint(doc.path,c.pageIndex,join(referenceRoot,f),g,c.rect);
    map.push({id:refkey(doc,c),page:key(doc.id,c.pageIndex),file:f,sha:digest(readFileSync(join(referenceRoot,f)))});
  }
  const candidates=docs.flatMap(doc=>{
    const labeled=new Set(doc.checks.map(c=>c.pageIndex));
    return Array.from({length:doc.page_count},(_,page)=>({doc,page,
      rank:digest(`blind1-negative-v1:${doc.sha256}:${page}`)})).filter(item=>!labeled.has(item.page));
  }).sort((a,b)=>a.rank.localeCompare(b.rank)).slice(0,30);
  const negatives=[];
  for(const [i,{doc,page,rank}] of candidates.entries()){
    const file=`n${String(i+1).padStart(2,'0')}.png`;
    paint(doc.path,page,join(referenceRoot,file),null,null,90);
    negatives.push({id:key(doc.id,page),doc:doc.id,page,rank,file,sha:digest(readFileSync(join(referenceRoot,file)))});
  }
  const result=writeJson(join(referenceRoot,'inventory.json'),{tables:map,negatives});
  console.log(JSON.stringify({tables:map.length,negativeCandidates:negatives.length,inventorySha:result}));
}

function analysis(reference, rows){
  assert(Array.isArray(rows.tables)&&Array.isArray(rows.negatives));
  const attest=(wanted, found, names, imageDir)=>{
    const map=new Map(found.map(x=>[x.id,x]));
    assert.equal(map.size,wanted.length);
    assert.equal(found.length,wanted.length);
    for(const r of wanted){
      const row=map.get(r.id);
      assert(row&&names.includes(row.status)&&typeof row.note==='string'&&row.note.trim(),`invalid review for ${r.id}`);
      assert.equal(row.sha,r.sha);
      assert.equal(digest(readFileSync(join(imageDir,r.file))),r.sha);
    }
    return map;
  };
  return {tables:attest(reference.tables,rows.tables,['yes','no','uncertain'],referenceRoot),
    negatives:attest(reference.negatives,rows.negatives,['empty','positive','uncertain'],referenceRoot)};
}

export function pluginRun(docs,root=join(work,'plugin')){
  assert(contained(join(repo,'build'),root)&&realpathSync(root)===root);
  const entries=new Map();
  for(const line of readFileSync(join(root,'records.sha256'),'utf8').trimEnd().split('\n')){
    const match=/^([a-f\d]{64}) [ *](?:\.\/)?([^\n]+)$/u.exec(line);
    assert(match);
    assert(!entries.has(match[2]));
    entries.set(match[2],match[1]);
  }
  const file=(rel)=>{
    assert(typeof rel==='string'&&!rel.split('/').includes('..'));
    const path=join(root,rel);
    assert(contained(root,path)&&realpathSync(path)===path);
    const bytes=readFileSync(path);
    assert.equal(digest(bytes),entries.get(rel),rel);
    return bytes;
  };
  const json=rel=>JSON.parse(file(rel));
  const imports=json('imports.json');
  const batch=json('first.json');
  assert.deepEqual([imports.zoteroVersion,imports.pluginVersion,batch.phase],["9.0.3","1.0.9","first"]);
  assert.equal(batch.succeeded+batch.failed,docs.length);
  assert.equal(file('exit.status').toString().trim(),'0');
  const tuple=r=>[r.id,r.sha256,r.page_count];
  assert.deepEqual(imports.documents.map(tuple),docs.map(tuple));
  assert.deepEqual(batch.outputs.map(tuple),docs.map(tuple));
  const identity=r=>`${r.libraryID}/${r.attachmentKey}`;
  const ids=new Set(imports.documents.map(identity));
  const events=new Map();
  let sequence=0;
  const batches=new Set();
  for (const row of json('first.trace.json')) {
    assert(row.schemaVersion===1&&Number.isInteger(row.sequence)&&row.sequence>sequence&&Number.isFinite(row.timestampMs));
    sequence=row.sequence;
    assert(row.type!=='trace-error');
    if(row.batchId!==null)batches.add(row.batchId);
    if(row.type!=='page'&&!row.type.startsWith('attachment-'))continue;
    const k=identity(row);
    assert(ids.has(k),'trace contains an out-of-scope attachment');
    const list=events.get(k);
    if(list)list.push(row);else events.set(k,[row]);
  }
  assert(batches.size<=1);
  return docs.map((doc,i)=>{
    const d=imports.documents[i], b=batch.outputs[i], rel=b.manifest;
    assert.equal(identity(d),identity(b));
    const manifest=rel?json(rel):{results:[]};
    if(rel){
      assert.equal(rel,`outputs/first/${doc.id}/manifest.json`);
      assert.equal(identity(manifest),identity(d));
    }
    return normalizePlugin(doc,events.get(identity(d))??[],manifest.results,(stored,decision)=>{
      assert(typeof stored.id==='string'&&!/[\/\\]/u.test(stored.id)&&stored.imageFile===`images/${stored.id}.png`);
      if(decision)assert.equal(decision.result.imagePath,`/run/data/zotero-figure/results/${identity(d)}/${stored.imageFile}`);
      const name=`${dirname(rel)}/${stored.imageFile}`, bytes=file(name);
      assert(bytes.subarray(0,8).equals(pngMagic));
      if(decision?.writtenImage)assert.deepEqual(decision.writtenImage,{resultId:stored.id,imageFile:stored.imageFile,byteLength:bytes.length});
      return {path:join(root,name),sha256:entries.get(name)};
    });
  });
}

function v3Run(docs){
  const root=join(work,'v3');
  const receipt=readJson(join(root,'receipt.json'));
  assert.equal(receipt.protocol,digest(readFileSync(join(work,'protocol.json'))));
  assert.deepEqual(receipt.results.map(r=>[r.id,r.sha256,r.pages]),docs.map(d=>[d.id,d.sha256,d.page_count]));
  return docs.map((d,i)=>{
    const row=receipt.results[i];
    const raw=readFileSync(join(root,`${d.id}.json`));
    assert.equal(digest(raw),row.stdout);
    assert.equal(digest(readFileSync(join(root,`${d.id}.stderr`))),row.stderr);
    const records=row.status==='ok'?JSON.parse(raw):[];
    return {records, normalized:normalizeV3(d,row.status,records,row.error), receipt:row};
  });
}

function adjudicate(doc,negative,tables){
  const checks=doc.checks.filter(trusted).map(c=>({ ...c,key:refkey(doc,c),complex:tables.get(refkey(doc,c))?.status==='yes' }));
  const completePages=[...new Set([...checks.map(c=>c.pageIndex),...negative.filter(n=>n.doc===doc.id).map(n=>n.page)])].sort((a,b)=>a-b);
  return {...doc,checks,completePages};
}

const iou=(a,b)=>{
  const area=([l,y,r,t])=>(r-l)*(t-y);
  const shared=Math.max(0, Math.min(a[2],b[2])-Math.max(a[0],b[0]))*Math.max(0,Math.min(a[3],b[3])-Math.max(a[1],b[1]));
  return shared/(area(a)+area(b)-shared);
};

function actual(page, v3, plugin){
  const a=v3.records.flatMap((r,id)=>r.pageIndex===page?[{...r,id}]:[]);
  const b=[...plugin.objects,...plugin.review_only_objects].filter(o=>o.page===page&&o.kind!=='formula');
  return {a,b};
}

async function calculate(assessSha){
  const docs=await blindDocuments();
  const source=readJson(join(referenceRoot,'inventory.json'));
  const review=analysis(source,pinnedJson(join(referenceRoot,'assessed.json'),assessSha));
  const negatives=source.negatives.filter(n=>review.negatives.get(n.id).status==='empty');
  const specs=docs.map(d=>adjudicate(d,negatives,review.tables));
  const a=v3Run(docs),b=pluginRun(docs);
  const arms={v3:specs.map((d,i)=>scorePaper(d,a[i].normalized)),plugin:specs.map((d,i)=>scorePaper(d,b[i]))};
  const summaries=Object.fromEntries(Object.entries(arms).map(([arm,papers])=>[arm,summarize(papers)]));
  const neg=negatives.map(n=>{const i=docs.findIndex(d=>d.id===n.doc), {a:arr,b:peer}=actual(n.page,a[i],b[i]);
    const pluginCaps=b[i].unpaired_captions.filter(c=>c.page===n.page||c.parts.some(p=>p.page===n.page));
    return {...n,v3:arr.length,plugin:peer.length+pluginCaps.length,
      v3State:a[i].normalized.pages[n.page].status,pluginState:b[i].pages[n.page].status};});
  const books={};
  for(const id of cutoffs){
    let v3Only=0,pluginOnly=0,both=0,neither=0;
    for(const [i,v] of arms.v3.entries())for(const [j,c] of v.perThreshold[id].cases.entries()){
      const p=arms.plugin[i].perThreshold[id].cases[j];
      assert.equal(c.label.key,p.label.key);
      if(c.pair&&p.pair)both++;else if(c.pair)v3Only++;else if(p.pair)pluginOnly++;else neither++;
    }
    books[id]={v3Only,pluginOnly,both,neither};
  }
  const booksFor=docs.map((d,i)=>({id:d.id,v3:a[i].receipt.status,plugin:b[i].terminal,
    pluginPages:Object.fromEntries([...Map.groupBy(b[i].pages,p=>p.status)].map(([k,ps])=>[k,ps.length]))}));
  const inventory=digest(readFileSync(join(referenceRoot,'inventory.json')));
  const result={assessSha, inventory, protocol:digest(readFileSync(join(work,'protocol.json'))),
    peerRecords:digest(readFileSync(join(work,'plugin/records.sha256'))),
    v3Receipt:digest(readFileSync(join(work,'v3/receipt.json'))),geos:summaries,
    papers:docs.length,pages:docs.reduce((n,d)=>n+d.page_count,0),
    freshV3Pages:a.reduce((n,r)=>n+(r.receipt.timing?.inferredPages??0),0),
    scope:{referencePages:specs.reduce((n,d)=>n+new Set(d.checks.map(c=>c.pageIndex)).size,0),
      targetDocs:specs.filter(d=>d.checks.length).length, targets:specs.reduce((n,d)=>n+d.checks.length,0),
      checkedNegatives:negatives.length, negativeCandidates:source.negatives.length,
      exclusions:Object.fromEntries([...Map.groupBy(docs.flatMap(d=>d.checks).filter(c=>!trusted(c)),c=>c.label_kind)].map(([k,v])=>[k,v.length]))},
    strictDeltas:books, negative:neg, receipts:booksFor,
    visualControl:specs.flatMap(d=>d.checks.map(c=>({id:c.key,alias:key(d.id,c.pageIndex),label:c.id,
      rank:digest(`v3-blind1-visual-control-v1:${d.sha256}:${c.pageIndex}:${c.id}`)})))
      .sort((l,r)=>l.rank.localeCompare(r.rank)).slice(0,12)};
  return {result,specs,arms,a,b};
}

function html(title,content){return `<!doctype html><html lang="zh-CN"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escape(title)}</title><style>
:root{color-scheme:light dark}body{font:16px/1.55 system-ui;margin:1.2rem auto;max-width:95rem;padding:0 1em}article,.tile{padding:0.7rem;border:1px solid #8886;margin:0.7rem 0;border-radius:0.35rem}h2{margin-top:1.2rem}.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(25rem,100%),1fr));gap:.7em}img{width:100%;max-height:68vh;object-fit:contain;background:#fff}table{border-collapse:collapse}th,td{padding:.35em .75em;border:1px solid #8886}code,pre{white-space:pre-wrap;overflow-wrap:anywhere}.quick{font-size:.93em}.danger{font-weight:bold;color:#c64}details>summary{cursor:pointer}span.meta{font-family:monospace}</style><body>${content}</body></html>`;}
const link=(rel,text)=>`<a href="${escape(rel)}">${escape(text)}</a>`;
const img=(rel,alt)=>`<a href="${escape(rel)}"><img loading="lazy" src="${escape(rel)}" alt="${escape(alt)}"></a>`;
const fmt=(r)=>r?`${r.hits}/${r.total}${r.total?` (${(r.rate*100).toFixed(1)}%)`:''}`:'无标签';

function scoreTable(geos){
  const titles={plugin:'Zotero Figure 1.0.9',v3:'Detection v3 (Python)',v4:'Detection v4 (TS)'};
  const arms=Object.keys(titles).filter(name=>geos[name]);
  const rows=[];
  for(const name of stream)for(const t of cutoffs)for(const metric of ['recall','precision'])
    rows.push([`${name} ${metric} @ ${t}`,...arms.map(a=>fmt(geos[a].thresholds[t][metric][name]))]);
  for(const t of cutoffs)rows.push([`复杂表严格同链 @ ${t}`,...arms.map(a=>fmt(geos[a].thresholds[t].slices.complex?.pair))]);
  return `<table><thead><tr><th>口径</th>${arms.map(a=>`<th>${titles[a]}</th>`).join('')}</tr></thead><tbody>${rows.map(r=>`<tr>${r.map(v=>`<td>${escape(v)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
}

function assignment(scores, label){
  return Object.fromEntries(cutoffs.map(t=>[t,scores.perThreshold[t].cases.find(c=>c.label.key===label)]));
}
const summaryView=(stats)=>cutoffs.map(t=>`${t} ${stream.map(s=>stats[t]?.[s]?'✓':'–').join('/')}`).join(' · ');

function overlay(geom,source,groups){
  const [,,w,h]=geom.extent;
  const box=(r,color,dash)=>{
    const [x,y,right,bottom]=displayBox(r,geom);
    return `<rect x="${x}" y="${y}" width="${right-x}" height="${bottom-y}" fill="none" stroke="${color}" stroke-width="2"${dash?' stroke-dasharray="5 4"':''}/>`;
  };
  return `<svg style="max-width:100%;max-height:85vh" viewBox="0 0 ${w} ${h}" role="img" aria-label="真实边界定位图">
    <image width="${w}" height="${h}" href="${escape(source)}"/>${groups.map(([rects,color,dash])=>rects.map(r=>box(r,color,dash)).join('')).join('')}</svg>`;
}

function pageEvidence(dir,d,page,v3,plugin,targets){
  const folder=join(dir,'assets',key(d.id,page));
  mkdirSync(folder,{recursive:true,mode:0o700});
  const geom=geometry(d.path,page);
  const rel=n=>`assets/${key(d.id,page)}/${n}`;
  const crop=(name,rect)=>{if(!rect)return null;try{return paint(d.path,page,join(folder,name),geom,rect)?rel(name):null;}catch{return null;}};
  paint(d.path,page,join(folder,'page.png'),null,null,90);
  const {a,b}=actual(page,v3,plugin);
  const v3tile=(r)=>{const body=crop(`v3-${r.id}-b.png`,r.body?.rect);const cap=crop(`v3-${r.id}-c.png`,r.caption.rect);
    return `<div class="tile"><b>v3 #${r.id} ${escape(r.kind)} ${escape(r.label)}</b>${body?img(body,'v3 实发主体裁框'):'<p>无主体实裁</p>'}${cap?img(cap,'v3 实发题注裁框'):'<p>无题注实裁</p>'}<details><summary>题注原样</summary><pre>${escape(r.caption.text)}</pre></details></div>`;};
  const peerTile=(r,i)=>{
    let url=null;
    if(r.png){const blob=readFileSync(r.png.path);assert.equal(digest(blob),r.png.sha256);const name=`peer-${i}.png`;writeFileSync(join(folder,name),blob);url=rel(name);}
    const cap=r.captions?.map((c,j)=>{const sources=c.parts?.map((p,k)=>p.page===page?crop(`peer-${i}-c${j}-${k}.png`,p.rect):null).filter(Boolean)??[];
      return `${sources.map(file=>img(file,'插件实发题注几何回裁')).join('')}<details><summary>插件披露题注</summary><pre>${escape(c.text)}</pre></details>`;}).join('')??'';
    return `<div class="tile"><b>插件 ${escape(r.kind)} #${escape(r.id)}</b>${url?img(url,'封存插件原生输出 PNG'):'<p>未披露 PNG</p>'}${cap}</div>`;
  };
  const targetTiles=targets.map((t,i)=>{const body=crop(`ref-${i}-b.png`,t.ref.rect),cap=crop(`ref-${i}-c.png`,t.ref.captionRect);
    return `<div class="tile"><b>${escape(t.ref.id)} ${escape(t.ref.kind)}</b><div>插件 ${summaryView(t.plugin)} ｜ v3 ${summaryView(t.v3)}</div>
      <div class="quick">最佳单端 IoU（供定位，非分派）：v3 ${t.best[0].join(' / ')}；插件 ${t.best[1].join(' / ')}</div>${body?img(body,'参考主体'):'无参考裁图'}${cap?img(cap,'参考题注'):'无参考题注裁图'}</div>`;}).join('');
  let standalones='';
  for(const [i,r] of plugin.unpaired_captions.filter(c=>c.page===page||c.parts.some(p=>p.page===page)).entries()){
    const file=crop(`peer-unpaired-${i}.png`,r.parts.find(p=>p.page===page)?.rect);
    standalones+=`<div class="tile"><b>插件独立题注</b>${file?img(file,'插件独立题注实发框'):''}<p>${escape(r.text)}</p></div>`;
  }
  const layout=overlay(geom,rel('page.png'),[
    [targets.flatMap(t=>[t.ref.rect,t.ref.captionRect]),'#1273d4',true],
    [a.flatMap(r=>[...(r.body?[r.body.rect]:[]),r.caption.rect]),'#14855d',false],
    [b.flatMap(r=>[...r.body_parts,...r.captions.flatMap(c=>c.parts)]).filter(p=>p.page===page).map(p=>p.rect),'#a44299',true],
  ]);
  return `<p>${link(rel('page.png'),'原页 PNG（新窗口可放大）')}；${link('index.html','回索引')}。同序：主体 / 题注 / 同链。</p>
  <details><summary>打开原页</summary>${img(rel('page.png'),'冻结物理原页')}</details>
  <details><summary>查看定位图（蓝虚线真值、绿实线 v3、紫虚线插件）</summary>${layout}</details>
  <h2>封存真值裁框</h2><div class="grid">${targetTiles||'<p>本页无授权真值端点。</p>'}</div>
  <div class="grid"><section><h2>Detection v3 实发</h2>${a.map(v3tile).join('')||'<p>无输出</p>'}</section>
  <section><h2>Zotero Figure 原生 PNG</h2>${b.map(peerTile).join('')+standalones||'<p>无输出</p>'}</section></div>`;
}

function bestGeometry(page, refs, raw, plugin){
  const {a,b}=actual(page,raw,plugin);
  return refs.map(t=>{
    const compatible=a.filter(r=>r.kind===t.ref.kind), peer=b.filter(r=>r.kind===t.ref.kind);
    const best=(boxes,ref)=>Math.max(0,...boxes.map(box=>iou(box,ref))).toFixed(3);
    return [[best(compatible.flatMap(r=>r.body?[r.body.rect]:[]),t.ref.rect),best(compatible.map(r=>r.caption.rect),t.ref.captionRect)],
      [best(peer.flatMap(r=>r.body_parts.filter(p=>p.page===page).map(p=>p.rect)),t.ref.rect),best(peer.flatMap(r=>r.captions.flatMap(c=>c.parts.filter(p=>p.page===page).map(p=>p.rect))),t.ref.captionRect)]];
  });
}

async function report(assessSha, publish){
  const all=await calculate(assessSha);
  if (!publish) {
    const bytes=`${JSON.stringify(all.result,null,2)}\n`;
    if(existsSync(join(out,'summary.json')))assert.equal(digest(bytes),digest(readFileSync(join(out,'summary.json'))),'saved blind summary differs');
    console.log(JSON.stringify(all.result));
    return;
  }
  assert(!existsSync(out),'published report already exists');
  const stage=mkdtempSync(join(repo,'build/.v3-blind1-audit-'));
  writeJson(join(stage,'summary.json'),all.result);
  const pageList=[];
  for(const [i,d] of all.specs.entries())for(const page of d.completePages){
    const scores=[all.arms.v3[i],all.arms.plugin[i]];
    const target=d.checks.filter(c=>c.pageIndex===page).map(c=>({ref:c,v3:assignment(scores[0],c.key),plugin:assignment(scores[1],c.key)}));
    const {a,b}=actual(page,all.a[i],all.b[i]);
    const reasons=[];
    const neg=all.result.negative.find(n=>n.doc===d.id&&n.page===page);
    if(neg&&(neg.v3||neg.plugin))reasons.push('确认空负页上发图表或题注');
    if(target.some(t=>Boolean(t.v3['0.5'].pair)!==Boolean(t.plugin['0.5'].pair)))reasons.push('.50 同链分歧');
    if(target.some(t=>Boolean(t.v3['0.75'].pair)!==Boolean(t.plugin['0.75'].pair)))reasons.push('.75 同链分歧');
    if(target.some(t=>cutoffs.some(n=>stream.some(s=>!t.v3[n][s]||!t.plugin[n][s]))))reasons.push('失败或低 IoU');
    if(scores.some(s=>stream.some(n=>s.perThreshold['0.5'].unmatched[n].some(u=>u.pageIndex===page))))reasons.push('未匹配实发端点');
    if(neg&&(neg.pluginState!=='empty'&&neg.pluginState!=='ok'))reasons.push(`插件空负页状态：${neg.pluginState}`);
    const gt=bestGeometry(page,target,all.a[i],all.b[i]);
    for(const [j,t] of target.entries())t.best=gt[j];
    pageList.push({d,i,page,target,reasons,neg,records:[a.length,b.length]});
  }
  pageList.sort((a,b)=>b.reasons.length-a.reasons.length||Number(Boolean(b.neg?.v3||b.neg?.plugin))-Number(Boolean(a.neg?.v3||a.neg?.plugin))||b.target.length-a.target.length||a.d.id.localeCompare(b.d.id)||a.page-b.page);
  const cards=[];
  for(const p of pageList){
    const alias=key(p.d.id,p.page);
    const body=pageEvidence(stage,p.d,p.page,all.a[p.i],all.b[p.i],p.target);
    writeFileSync(join(stage,`${alias}.html`),html(alias,`<h1>${alias} · 物理第 ${p.page+1} 页</h1><p>${escape(p.reasons.join(' / '))}</p>${body}`));
    cards.push(`<li>${link(`${alias}.html`,alias)} — ${escape(p.reasons.join(' / ')||'对照通过')} · ${p.target.length} 目标 · v3 ${p.records[0]} / 插件 ${p.records[1]} 实发</li>`);
  }
  const n=all.result.negative;
  const devHome=join(repo,'build/v3-dev30-audit');
  const dev=existsSync(join(devHome,'index.html'))?link('dev30/index.html','未评分 30 页：全部问题和实裁'):'未评分 DEV30 另表';
  if(existsSync(join(devHome,'index.html')))cpSync(devHome,join(stage,'dev30'),{recursive:true});
  for(const name of ['report.md','source-evidence.md'])copyFileSync(join(repo,'build/v3-blind1-static',name),join(stage,name));
  copyFileSync(join(repo,'build/v3-renderer-study/summary.json'),join(stage,'renderer-study.json'));
  copyFileSync(join(referenceRoot,'assessed.json'),join(stage,'reference-review.json'));
  const quick=pageList.filter(p=>p.reasons.length&&p.target.length).slice(0,4).map(({d,page,reasons})=>{
    const name=key(d.id,page);
    return `<div class="tile">${link(`${name}.html`,name)} — ${escape(reasons.join(' / '))}
      ${img(`assets/${name}/page.png`,'原页缩略图')}</div>`;
  }).join('');
  const stats=all.result.scope;
  const header=`<h1>Detection v3 · 首批盲集验真</h1><p>仅限本机：遮掩论文身份但页面包含原文。${stats.targetDocs}/${all.result.papers} 篇有可信配对，${stats.referencePages}/${all.result.pages} 物理页有冻结可信双框，共 ${stats.targets} 项。只在这些页和原图人工证实的 ${n.length} 张空负页算参考匹配精度，标签外不直接判假阳性。</p>
  <p>空负：v3 ${n.reduce((sum,r)=>sum+r.v3,0)} 条，插件 ${n.reduce((sum,r)=>sum+r.plugin,0)} 条（实发；被过滤单列）。${dev} · ${link('summary.json','冻结指标与观察覆盖')} · ${link('report.md','静态风险清单')} · ${link('renderer-study.json','渲染差异探针')}</p>`;
  writeFileSync(join(stage,'index.html'),html('首批盲集实裁对照',`${header}<h2>两分钟抽查</h2><div class="grid">${quick}</div>
    <h2>所有判定页（问题优先）</h2><p>按风险项数排序；各页含原页、真值、v3 发出真实裁图与插件原发 PNG。</p><ol>${cards.join('')}</ol><h2>同口径几何指标</h2>${scoreTable(all.result.geos)}`));
  renameSync(stage,out);
  console.log(JSON.stringify({report:join(out,'index.html'),pages:pageList.length,priority:pageList.filter(p=>p.reasons.length).length}));
}

// Reuse the original frozen references, scorer and physical-page renderer for later arms.
export { calculate, geometry, paint, escape, html, link, img, scoreTable };

if(process.argv[1]&&resolve(process.argv[1])===new URL(import.meta.url).pathname){
  const [mode, assessSha]=process.argv.slice(2);
  if(mode==='reference')await reference();
  else {assert(['replay','report'].includes(mode)&&sha(assessSha),'usage: blind-evidence.mjs reference|report <assessed SHA>|replay <assessed SHA>');await report(assessSha,mode==='report');}
}
