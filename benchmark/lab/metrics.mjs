import assert from 'node:assert/strict';

export const thresholds = [.5, .75];
export const streams = ['body', 'caption', 'pair'];
export const targetKey = (sha256, {pageIndex, id}) => JSON.stringify([sha256, pageIndex, id]);
export const pageKey = (sha256, pageIndex) => JSON.stringify([sha256, pageIndex]);
const kinds = ['figure', 'table'];
const pageStates = ['ok', 'empty', 'error'];
const idOk = id => typeof id === 'string' || Number.isInteger(id);
const area = ([l,b,r,t]) => Math.max(0, r-l) * Math.max(0, t-b);
export function iou(a, b) {
  if (!a || !b) return 0;
  const intersection = area([Math.max(a[0],b[0]), Math.max(a[1],b[1]), Math.min(a[2],b[2]), Math.min(a[3],b[3])]);
  return intersection / (area(a) + area(b) - intersection);
}

export function validate(doc, row, archive = false) {
  assert.deepEqual([row.id, row.sha256], [doc.id, doc.sha256]);
  const validPage = n => Number.isInteger(n) && n >= 0 && n < doc.page_count;
  assert(row.pages.length === doc.page_count && new Set(row.pages.map(p => p.page)).size === doc.page_count);
  assert(row.pages.every(p => validPage(p.page) && pageStates.includes(p.status)));
  assert(Object.hasOwn(row, 'error') && Object.hasOwn(row, 'flags'));
  const parts = list => {
    assert(Array.isArray(list));
    for (const {page, rect} of list) assert(validPage(page) && Array.isArray(rect) && rect.length === 4 &&
      rect.every(Number.isFinite) && rect[0] < rect[2] && rect[1] < rect[3]);
  };
  const captions = list => {
    assert(Array.isArray(list));
    for (const cap of list) {
      assert(idOk(cap.id) && (typeof cap.text === 'string' || (archive && cap.text === null)));
      parts(cap.parts);
    }
  };
  assert(Array.isArray(row.objects));
  for (const o of row.objects) {
    assert(idOk(o.id) && kinds.includes(o.kind));
    parts(o.body_parts);
    assert(validPage(o.page), `invalid object page: ${o.page}`);
  }
  captions(row.unpaired_captions);
  return row;
}

function bounds(parts) {
  const out = new Map();
  for (const {page, rect: [l,b,r,t]} of parts) {
    const a = out.get(page);
    if (!a) out.set(page, [l,b,r,t]);
    else {
      a[0] = Math.min(a[0], l); a[1] = Math.min(a[1], b);
      a[2] = Math.max(a[2], r); a[3] = Math.max(a[3], t);
    }
  }
  return out;
}

export function project(row) {
  const status = new Map(row.pages.map(p => [p.page, p.status]));
  const outputs = {body:[], caption:[], pair:[]};
  const diagnostics = {bodyWithoutBox:[], captionWithoutBox:[], nativeEdges:[], nativeCrossPage:[], nativeEdgesWithoutScorablePair:[], withheldOnErrorPages:[], emptyWithGeometry:[]};
  const emit = (stream, value) => {
    if (status.get(value.pageIndex) === 'error') diagnostics.withheldOnErrorPages.push({stream, ...value});
    else {
      outputs[stream].push(value);
      if (status.get(value.pageIndex) === 'empty') diagnostics.emptyWithGeometry.push({stream, ...value});
    }
  };
  const caption = (cap, kind, object) => {
    const parts = bounds(cap.parts);
    if (!parts.size) diagnostics.captionWithoutBox.push({caption:cap.id, object});
    for (const [pageIndex, captionRect] of parts) emit('caption', {pageIndex, kind, object, caption:cap.id, text:cap.text, captionRect});
    return parts;
  };
  for (const o of row.objects) {
    const {id:object, kind, page:pageIndex} = o;
    const body = bounds(o.body_parts);
    if (!body.size) diagnostics.bodyWithoutBox.push(object);
    for (const [p, rect] of body) emit('body', {pageIndex:p, kind, object, rect});
    for (const cap of o.captions) {
      const caps = caption(cap, kind, object);
      const edge = {pageIndex, kind, object, caption:cap.id, bodyPages:[...body.keys()], captionPages:[...caps.keys()]};
      diagnostics.nativeEdges.push(edge);
      if (body.size && caps.size && new Set([...edge.bodyPages, ...edge.captionPages]).size > 1) diagnostics.nativeCrossPage.push(edge);
      const rect = body.get(pageIndex), captionRect = caps.get(pageIndex);
      if (rect && captionRect) emit('pair', {pageIndex, kind, object, caption:cap.id, text:cap.text, rect, captionRect});
      else diagnostics.nativeEdgesWithoutScorablePair.push(edge);
    }
  }
  for (const cap of row.unpaired_captions) caption(cap, null, null);
  return {outputs, diagnostics};
}

// Pilot's maximum cardinality, including stable ties, with a separate caption stream.
function match(rows, quality) {
  const owners = new Map();
  for (const edges of rows) edges.sort((a,b) => quality(b) - quality(a));
  function assign(target, seen) {
    for (const edge of rows[target]) {
      const p = edge.prediction;
      if (seen.has(p)) continue;
      seen.add(p);
      const prev = owners.get(p);
      if (prev === undefined || assign(prev.target, seen)) {
        owners.set(p, {target, edge});
        return true;
      }
    }
    return false;
  }
  for (let i = 0; i < rows.length; ++i) assign(i, new Set());
  return new Map([...owners.values()].map(({target, edge}) => [target, edge]));
}

export function scoreChecks(checks, outputs, threshold, historicalPair = null) {
  const scored = {};
  const indexed = {};
  for (const stream of streams) {
    const byPage = Map.groupBy(outputs[stream].keys(), i => outputs[stream][i].pageIndex);
    indexed[stream] = byPage;
    if (stream === 'pair' && historicalPair) {
      scored[stream] = historicalPair;
      continue;
    }
    scored[stream] = match(checks.map(t => (byPage.get(t.pageIndex) ?? []).flatMap(prediction => {
      const p = outputs[stream][prediction];
      if (p.kind !== t.kind && !(stream === 'caption' && p.kind === null)) return [];
      const bodyIoU = iou(t.rect, p.rect), captionIoU = iou(t.captionRect, p.captionRect);
      if ((stream !== 'caption' && bodyIoU < threshold) || (stream !== 'body' && captionIoU < threshold)) return [];
      return [{prediction, bodyIoU, captionIoU}];
    })), x => x.bodyIoU + x.captionIoU);
  }
  const checksByPage = Map.groupBy(checks, c => c.pageIndex);
  const wrongLinks = outputs.pair.flatMap((p, prediction) => {
    const labels = (checksByPage.get(p.pageIndex) ?? []).filter(t => t.kind === p.kind);
    const body = labels.filter(t => iou(t.rect, p.rect) >= threshold);
    const caption = labels.filter(t => iou(t.captionRect, p.captionRect) >= threshold);
    if (!body.length || !caption.length || body.some(t => caption.includes(t))) return [];
    return [{prediction, ...p, bodyLabels:body.map(t => t.id), captionLabels:caption.map(t => t.id)}];
  });
  const cases = checks.map((t,i) => {
    const matches = {};
    for (const stream of streams) {
      const edge = scored[stream].get(i);
      if (!edge) matches[stream] = null;
      else {
        const output = outputs[stream][edge.prediction];
        assert(output && output.pageIndex === t.pageIndex && (output.kind === t.kind || (stream === 'caption' && output.kind === null)),
          `historical/projected output identity mismatch: ${t.id}/${stream}/${edge.prediction}`);
        matches[stream] = {...edge, output};
      }
    }
    return {label:t, ...matches,
      failure: matches.pair || !t.rect || !t.captionRect ? null : matches.body && matches.caption ? 'bothMatchedUnpaired' :
        matches.body ? 'captionOnlyMissing' : matches.caption ? 'bodyOnlyMissing' : 'bothMissing'};
  });
  return {cases, wrongLinks, assigned:scored, byPage:indexed};
}

const ordered = values => values.map(x => JSON.stringify(x)).sort();
export function semantic(row) {
  const parts = a => ordered(a.map(p => [p.page, p.rect]));
  const caption = c => [c.text, parts(c.parts)];
  return [ordered(row.pages.map(p => [p.page, p.status])),
    ordered(row.objects.map(o => [o.kind,o.page,parts(o.body_parts),ordered(o.captions.map(caption))])),
    ordered(row.unpaired_captions.map(caption))];
}
export const projectedSemantics = ({outputs}) => Object.fromEntries(streams.map(s => [s, ordered(outputs[s].map(p =>
  [p.pageIndex,p.kind,p.rect ?? null,p.captionRect ?? null,p.text ?? null,p.object === null]))]));

export function complement(cases, lanes, stream, costs = null) {
  const names = Object.keys(lanes);
  const got = (name, key) => lanes[name].has(key);
  const byTarget = cases.map(o => ({...o, hitBy:names.filter(n => got(n, o.key))}));
  const single = Object.fromEntries(names.map(n => [n, byTarget.filter(o => got(n,o.key)).map(o => o.key)]));
  const exclusive = Object.fromEntries(names.map(n => [n, byTarget.filter(o => o.hitBy.length === 1 && o.hitBy[0] === n).map(o => o.key)]));
  const pairwise = names.flatMap((a,i) => names.slice(i+1).map(b => ({a,b,
    union:byTarget.filter(o => got(a,o.key) || got(b,o.key)).length,
    intersection:byTarget.filter(o => got(a,o.key) && got(b,o.key)).length})));
  const choose = (field, cost) => {
    const assigned = [];
    const groups = Map.groupBy(cases, o => o[field]);
    for (const scope of cost?.keys() ?? groups.keys()) {
      const group = groups.get(scope) ?? [];
      const ranked = names.map(lane => {
        const row = cost?.get(scope)?.[lane];
        return {lane, hits:group.filter(o => got(lane,o.key)).length, emitted:row?.[stream] ?? null, unavailable:row?.unavailable ?? 0};
      });
      ranked.sort((a,b) => b.hits - a.hits || a.unavailable - b.unavailable || (a.emitted ?? 0) - (b.emitted ?? 0));
      if (ranked.length) assigned.push({scope, ...ranked[0]});
    }
    return {hits:assigned.reduce((a,b) => a+b.hits,0), emitted:cost ? assigned.reduce((a,b) => a+b.emitted,0) : null, assigned};
  };
  return {single, exclusive, pairwise, allLanes:byTarget.filter(o => o.hitBy.length === names.length).map(o => o.key),
    union:byTarget.filter(o => o.hitBy.length).map(o => o.key), missed:byTarget.filter(o => !o.hitBy.length).map(o => o.key),
    byPage:choose('pageKey',costs?.page), byPaper:choose('sha256',costs?.paper)};
}
