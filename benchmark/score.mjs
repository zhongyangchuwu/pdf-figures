export const iouThreshold = 0.5;

function area([l, b, r, t]) {
  return Math.max(0, r - l) * Math.max(0, t - b);
}

function iou(a, b) {
  if (!b) return 0;
  const intersection = area([
    Math.max(a[0], b[0]), Math.max(a[1], b[1]), Math.min(a[2], b[2]), Math.min(a[3], b[3]),
  ]);
  return intersection / (area(a) + area(b) - intersection);
}

// An augmenting path can reassign a prediction to avoid a greedy miss.
function match(rows, accepts, quality) {
  const candidates = rows.map((edges) => edges.filter(accepts).sort((a, b) => quality(b) - quality(a)));
  const owners = new Map();
  function assign(index, seen) {
    for (const edge of candidates[index]) {
      if (seen.has(edge.prediction)) continue;
      seen.add(edge.prediction);
      const previous = owners.get(edge.prediction);
      if (!previous || assign(previous.index, seen)) {
        owners.set(edge.prediction, { index, edge });
        return true;
      }
    }
    return false;
  }
  for (const index of candidates.keys()) assign(index, new Set());
  return new Map([...owners.values()].map(({ index, edge }) => [index, edge]));
}

export function scoreDocument(expected, predictions) {
  const rows = expected.map((target) => {
    const edges = [];
    for (const [prediction, object] of predictions.entries()) {
      if (object.kind !== target.kind || object.pageIndex !== target.pageIndex) continue;
      edges.push({
        prediction,
        bodyIoU: iou(target.rect, object.rect),
        captionIoU: iou(target.captionRect, object.captionRect),
      });
    }
    return edges;
  });
  const body = match(rows, (e) => e.bodyIoU >= iouThreshold, (e) => e.bodyIoU);
  const caption = match(rows, (e) => e.captionIoU >= iouThreshold, (e) => e.captionIoU);
  const pair = match(
    rows,
    (e) => e.bodyIoU >= iouThreshold && e.captionIoU >= iouThreshold,
    (e) => e.bodyIoU + e.captionIoU,
  );
  const pages = new Set(expected.map(({ pageIndex }) => pageIndex));
  return {
    expected: expected.length,
    body: body.size,
    caption: caption.size,
    paired: pair.size,
    predictionsOnSelectedPages: predictions.filter(({ pageIndex }) => pages.has(pageIndex)).length,
    checks: expected.map(({ id, pageIndex }, index) => ({
      id, pageIndex,
      body: body.get(index) ?? null,
      caption: caption.get(index) ?? null,
      pair: pair.get(index) ?? null,
    })),
  };
}
