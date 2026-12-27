// Original paper-04, PDF pages 4–8 (printed pp. 184–188). Transcribed from
// the PDF text layer; bounds and line midpoints independently measured in
// top-left CropBox points. The truth includes the detached glossary on p. 6.
const shortGlossary = 'BMI, body mass index; HbA1c, hemoglobin A1c; MPV, mean platelet volume; RBC, red blood cells; MCV, mean corpuscular volume; MCH, mean corpuscular hemoglobin; MCHC, mean corpuscular hemoglobin concentration; RDW, red blood cell distribution width; WBC, white blood cells.';
const longGlossary = 'BMI (kg/m²), body mass index; HbA1c (%), hemoglobin A1c; PLT (10⁹/L), platelets; MPV (fL), mean platelet volume; GLU (mmol/L), glucose; RBC (10¹²/L), red blood cells; HGB (g/L), hemoglobin; HCT (%), hematocrit; MCV (fL), mean corpuscular volume; MCH (pg), mean corpuscular hemoglobin; MCHC (g/L), mean corpuscular hemoglobin concentration; RDW (%CV), red blood cell distribution width; WBC (10¹²/L), white blood cells.';
const medians = 'Values represent medians (lower-upper quartile),';
const significance = '»**« correlation is significant at the 0.01 level, »*« correlation is significant at the 0.05 level.';

// Each line lists [midpoint Y, rightmost ink X]. The lines share the left margin.
const truth = [
  [4, [42.48, 347.39, 524.34, 393.53], [[351.5, 523.8], [360.9, 220.9], [370.4, 524.3], [379.9, 524.3], [389.5, 103.8]],
    `${medians} p – significance between healthy controls and children with type 1 diabetes. All differences were tested using the Mann-Whitney U test. ${shortGlossary}`],
  [4, [42.47, 703.35, 524.33, 749.53], [[707.4, 524.3], [716.9, 502], [726.4, 524.3], [735.9, 524.3], [745.5, 103.8]],
    `${medians} p* – significance between males and females in the group of healthy controls. p** – significance between males and females in children with type 1 diabetes. All differences were tested using the Mann-Whitney U test. ${shortGlossary}`],
  [5, [42.47, 556.19, 524.36, 602.37], [[560.3, 524.4], [569.8, 397], [579.3, 524.3], [588.8, 524.3], [598.3, 103.8]],
    `${medians} p* – significance between age groups in healthy controls. p** – significance between age groups in children with type 1 diabetes. All differences were tested using the Kruskal-Wallis test. ${shortGlossary}`],
  [6, [42.47, 181.18, 469.85, 189.80], [[185.5, 469.8]],
    'Values represent frequency, number of children in each group determined by values of HbA1c (hemoglobin A1c).'],
  [6, [42.47, 554.09, 524.36, 608.37], [[558.4, 524.4], [568.4, 194.8], [584.0, 524.2], [594.0, 524.3], [604.0, 156.9]],
    `${medians} p – significance between HbA1c level groups in diabetic children. All differences were tested using the Kruskal-Wallis test. ${shortGlossary}`],
  [7, [42.42, 657.38, 524.36, 722.56], [[661.5, 524.3], [671.0, 524.1], [680.5, 145.7], [689.4, 524.3], [698.9, 524.3], [708.8, 524.4], [717.9, 159]],
    `All correlations were tested using Spearman test. Spearman r (rho), value of Spearman’s rank correlation coefficient, where »-« represents negative correlation, ${significance} p – significance of correlation between parameters. ${longGlossary}`],
  [8, [42.42, 596.51, 524.43, 655.17], [[600.8, 524.4], [610.8, 524.4], [620.8, 524.4], [630.7, 524.4], [640.7, 524.4], [650.8, 444.9]],
    `All correlations were tested using the Spearman test. Spearman (rho), the value of Spearman’s rank correlation coefficient, where »-« represents negative correlation, ${significance} p – the significance of correlation between parameters. ${longGlossary}`],
];

function normalizeText(value) {
  return value.normalize('NFKC').replace(/(?<=\p{L})-\r?\n(?=\p{Ll})/gu, '')
    .replace(/[‐‑–−]/gu, '-').replace(/[‘’]/gu, "'").replace(/\s+/gu, ' ').trim();
}

function grade(index, label, page, sourceBox, lines, sourceText) {
  const matches = index.items.filter(item => item.kind === 'table' && item.label === label && item.page === page);
  const item = matches.length === 1 ? matches[0] : undefined;
  const text = typeof item?.footnoteText === 'string' && normalizeText(item.footnoteText) === normalizeText(sourceText);
  const boxes = item?.footnoteBoxes;
  const [left, top, right, bottom] = sourceBox;
  // Allow font-metric differences, but not a crop that runs into the prose or
  // that has the right outer extremes while missing ink in the middle.
  const slop = 1.5;
  const geometry = Array.isArray(boxes) && boxes.length > 0 && boxes.every(box =>
    Array.isArray(box) && box.length === 4 && box.every(Number.isFinite) && box[0] < box[2] && box[1] < box[3] &&
    box[0] >= left - slop && box[1] >= top - slop && box[2] <= right + slop && box[3] <= bottom + slop) &&
    Math.min(...boxes.map(box => box[1])) <= top + slop && Math.max(...boxes.map(box => box[3])) >= bottom - slop &&
    lines.every(([y, x]) => boxes.some(box => box[1] <= y && box[3] >= y && box[0] <= left + slop && box[2] >= x - slop));
  return { text, geometry };
}

export function scoreNotes(before, after) {
  const tables = truth.map(([page, sourceBox, lines, sourceText], i) => {
    const label = `Table ${i + 1}`;
    const a = grade(before, label, page, sourceBox, lines, sourceText);
    const b = grade(after, label, page, sourceBox, lines, sourceText);
    return { label, page, printedPage: page + 180, sourceBox: [...sourceBox], before: a.text && a.geometry, after: b.text && b.geometry,
      checks: { before: a, after: b } };
  });
  return { before: tables.filter(row => row.before).length, after: tables.filter(row => row.after).length, tables };
}
