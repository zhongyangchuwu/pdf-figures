import truth from "./formula-truth.json" with { type: "json" };

function numberFromLabel(label) {
  if (typeof label !== "string") return null;
  const text = label.normalize("NFKC").trim().replace(/^(?:eq(?:s?\.|uations?\b)|公式|方程|式)\s*/iu, "");
  const number = (text.startsWith("(") && text.endsWith(")") ? text.slice(1, -1) : text).trim();
  return /^\d+(?:\s*\.\s*\d+)*(?:\s*[a-z])?$/i.test(number) ? number.replace(/\s+/g, "").toLowerCase() : null;
}

function area(box) {
  if (!Array.isArray(box) || box.length !== 4 || !box.every(Number.isFinite)) return 0;
  return Math.max(0, box[2] - box[0]) * Math.max(0, box[3] - box[1]);
}

function auditRow(row) {
  return { ...row, box: row.box.slice() };
}

function overlap(a, b, mention = false) {
  const aArea = area(a);
  const bArea = area(b);
  if (!aArea || !bArea) return 0;
  const intersection = Math.min(a[2], b[2]) - Math.max(a[0], b[0]);
  const height = Math.min(a[3], b[3]) - Math.max(a[1], b[1]);
  if (intersection <= 0 || height <= 0) return 0;
  const common = intersection * height;
  const iou = common / (aArea + bArea - common);
  if (iou >= 0.5) return iou;
  // References may anchor to the numbered portion of a wrapped phrase or a range.
  if (mention && common >= 0.8 * Math.min(aArea, bArea) && common >= 0.3 * Math.max(aArea, bArea)) return iou;
  return 0;
}

// Unit-capacity min-cost flow: maximize cardinality, then total overlap.
// Stable vertex/edge order resolves equal-cost alternatives without using labels for formula matching.
function match(expected, predicted, quality) {
  const assignment = Array(expected.length).fill(-1);
  if (!expected.length || !predicted.length) return assignment;
  const source = expected.length + predicted.length;
  const sink = source + 1;
  const graph = Array.from({ length: sink + 1 }, () => []);
  const addEdge = (from, to, cost) => {
    const forward = { to, cost, open: true, reverse: graph[to].length };
    graph[to].push({ to: from, cost: -cost, open: false, reverse: graph[from].length });
    graph[from].push(forward);
  };
  for (let left = 0; left < expected.length; left++) {
    addEdge(source, left, 0);
    for (let right = 0; right < predicted.length; right++) {
      const weight = quality(expected[left], predicted[right]);
      if (weight > 0) addEdge(left, expected.length + right, -Math.round(weight * 1e6));
    }
  }
  for (let right = 0; right < predicted.length; right++) addEdge(expected.length + right, sink, 0);

  const distances = new Float64Array(graph.length);
  const parents = new Int32Array(graph.length);
  const via = new Int32Array(graph.length);
  for (;;) {
    distances.fill(Infinity);
    distances[source] = 0;
    // Residual reverse edges can displace an earlier match, so cheapest paths can have negative edges.
    for (let pass = 1; pass < graph.length; pass++) {
      let changed = false;
      for (let from = 0; from < graph.length; from++) {
        if (!Number.isFinite(distances[from])) continue;
        const edges = graph[from];
        for (let i = 0; i < edges.length; i++) {
          const { to, cost, open } = edges[i];
          const distance = distances[from] + cost;
          if (!open || distance >= distances[to]) continue;
          distances[to] = distance;
          parents[to] = from;
          via[to] = i;
          changed = true;
        }
      }
      if (!changed) break;
    }
    if (distances[sink] === Infinity) break;
    for (let to = sink; to !== source; to = parents[to]) {
      const edge = graph[parents[to]][via[to]];
      edge.open = false;
      graph[to][edge.reverse].open = true;
    }
  }
  for (let left = 0; left < expected.length; left++) {
    for (const { to, open } of graph[left]) {
      if (to < source && !open) assignment[left] = to - expected.length;
    }
  }
  return assignment;
}

function f1(expected, predicted, correct) {
  return expected + predicted === 0 ? 1 : 2 * correct / (expected + predicted);
}

/** Score body displays and explicit source-to-equation mention edges in a raw PaperVisualIndexV1. */
export function scoreFormulas(id, index) {
  const paper = truth.find((entry) => entry.id === id);
  if (!paper) throw new RangeError(`No formula truth for ${id}`);
  if (!Array.isArray(index?.items)) throw new TypeError("Expected a PaperVisualIndexV1 with items");
  if (index.docHash !== paper.sha256) throw new RangeError(`PDF hash does not match formula truth for ${id}`);

  const formulas = paper.formulas;
  const equations = index.items.filter((item) => item.kind === "equation");
  equations.sort((a, b) => a.page - b.page || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const formulaMatches = match(formulas, equations, (expected, predicted) => (
    expected.page === predicted.page ? overlap(expected.box, predicted.subjectBox) : 0
  ));
  const usedEquations = new Set();
  const verifiedNumbers = new Map();
  const missedFormulas = [];
  const numberErrors = [];
  let numbered = 0;
  let correctNumbers = 0;
  for (let i = 0; i < formulas.length; i++) {
    const formula = formulas[i];
    const { number } = formula;
    if (number !== null) numbered++;
    const target = formulaMatches[i];
    if (target < 0) {
      missedFormulas.push(auditRow(formula));
      continue;
    }
    usedEquations.add(target);
    const { id: itemId, label } = equations[target];
    if (number === null ? label !== null : number !== numberFromLabel(label)) {
      numberErrors.push({ ...auditRow(formula), itemId, label });
    } else if (number !== null) {
      correctNumbers++;
      verifiedNumbers.set(target, number);
    }
  }
  const falsePositiveFormulas = [];
  for (let i = 0; i < equations.length; i++) {
    if (!usedEquations.has(i)) {
      const { id: itemId, page, subjectBox: box, label } = equations[i];
      falsePositiveFormulas.push({ itemId, page, box, label });
    }
  }

  const edges = [];
  for (let i = 0; i < equations.length; i++) {
    const { id: itemId, label, mentions } = equations[i];
    const number = verifiedNumbers.get(i) ?? null;
    for (const { page, matchBox, matchText } of mentions) {
      edges.push({ itemId, label, number, page, box: matchBox, text: matchText });
    }
  }
  // A spatially correct reference linked to the wrong or unmatched equation is still a false edge.
  const mentionMatches = match(paper.mentions, edges, (expected, predicted) => (
    expected.page === predicted.page && expected.number === predicted.number
      ? overlap(expected.box, predicted.box, true)
      : 0
  ));
  const usedEdges = new Set();
  const missedMentions = [];
  for (let i = 0; i < paper.mentions.length; i++) {
    const target = mentionMatches[i];
    if (target < 0) missedMentions.push(auditRow(paper.mentions[i]));
    else usedEdges.add(target);
  }
  const falsePositiveMentions = edges.filter((_, i) => !usedEdges.has(i));

  return {
    id,
    expected: formulas.length,
    detected: equations.length,
    matched: usedEquations.size,
    falsePositives: falsePositiveFormulas.length,
    numbered,
    correctNumbers,
    expectedMentions: paper.mentions.length,
    predictedMentions: edges.length,
    correctMentions: usedEdges.size,
    formulaF1: f1(formulas.length, equations.length, usedEquations.size),
    mentionF1: f1(paper.mentions.length, edges.length, usedEdges.size),
    missedFormulas,
    falsePositiveFormulas,
    numberErrors,
    missedMentions,
    falsePositiveMentions,
  };
}
