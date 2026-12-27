// Second pass: manually compared all 14 emitted records (body, caption parts and
// CLI text) to the 30 already inventoried source pages. IDs index original CLI JSON.
export const reviewedEvidenceSha256 = 'd7384f89f05abaec42b1701f8e140f6692a74536a374a18e37d0349491a846b1';
const object = (id, note, ...issues) => ({ id, note, issues });
const page = (note, objects = {}, captionOnly = {}) => ({ note, objects, captionOnly, falseRecords: {} });

export const judgments = {
  'paper-11-p022': page('v3 零记录。页首有真图注但无本页图体，不记母图漏检，也不当作纯负页。', {}, {
    'Extended Data Fig. 3': object(null, '两栏说明至 (G) 均未输出；未打开或判断母图所在页。', 'standalone-caption-miss'),
  }),
  'paper-04-p004': page('实发两条，罗马编号 I/II 在 CLI label 为 1/2，均对应正确。', {
    'Table I': object(0, '表格全部至 WBC，表题完整；下方 Mann–Whitney U、p 含义及 BMI–WBC 缩写说明不在主体或题注框。', 'table-note'),
    'Table II': object(1, '表格全部至 WBC，表题两行完整；下方 p* / p** 分组含义及缩写说明不在主体或题注框。', 'table-note'),
  }),
  'paper-00-p008': page('实发一条，对应页中央表；不带上方访谈或下方 Discussion。', {
    'Table 3': object(2, '列头至 IPAQ 行和表题都全；表外 a–d 统计解释及 BMI、IPAQ 缩写未发出。', 'table-note'),
  }),
  'paper-07-p002': page('v3 零记录；双语摘要页。'),
  'paper-13-p005': page('v3 零记录；正文没有研究图表。'),
  'paper-13-p011': page('v3 零记录；正文没有研究图表。'),
  'paper-13-p029': page('v3 零记录；编号参考文献没有误发。'),
  'paper-00-p004': page('v3 零记录；行内 Table 1 未误当作表题。'),
  'paper-13-p024': page('v3 零记录；行内 Table 6 和 Table 2 未误当作表题。'),
  'paper-06-p003': page('v3 零记录；底部虚线引文格式框没有误发。'),
  'paper-13-p016': page('v3 零记录；行内 Figure 8/9 没有误发。'),
  'paper-09-p004': page('v3 零记录；编号公式没有误发。'),
  'paper-13-p027': page('v3 零记录；Biography 也只有文字。'),
  'paper-12-p036': page('实发一条，对应上方红线图。', {
    'Figure 19': object(18, '主体从标题至轴名均完整；图注裁块和文字都仅有 FIGURE 19.，下方两行正文式说明（Mean computation time 至 Figures 16–18）遗漏。', 'caption-tail'),
  }),
  'paper-12-p033': page('实发一条，对应页面 5×3 热图。', {
    'Figure 16': object(15, '15 面板、双轴和色标都在，顶边却漏 “Spike Direct Stochastic PN, Population Scalar=1”；图注 PNG 与文字仅编号，原页其下的 RRMSE 段全缺。', 'body-edge-title', 'caption-tail'),
  }),
  'paper-13-p036': page('v3 零记录；编号参考文献没有误发。'),
  'paper-15-p014': page('实发一条，A–L 均有；无子框不扣，未评价不在本页的图注续文。', {
    'Fig. 2': object(1, '母图及本页可见题注裁图完整，PNG 有 (I)，原始 CLI 文字对应处变成空括号 “() Quantification…”。另有非实质性的词间空格粘连。', 'caption-text-only'),
  }),
  'paper-12-p034': page('实发一条，对应页面 5×3 热图。', {
    'Figure 17': object(16, '15 面板、双轴和色标都在，顶边却漏 “Spike Direct Stochastic PN, Population Scalar=10”；图注 PNG 与文字仅编号，原页其下的 RRMSE 段全缺。', 'body-edge-title', 'caption-tail'),
  }),
  'paper-04-p009': page('v3 零记录；双栏讨论没有误发。'),
  'paper-13-p064': page('v3 零记录；与纯公式正文不同，此页有独立横排题注、列头和数据行。', {
    'Table 6': object(null, 'Metric/Equation 横排表从 PR 到 MSD/HD，表及标题均无对应输出。', 'miss'),
  }),
  'paper-06-p010': page('实发四条，均配对正确；不带栏目正文或相邻图表。', {
    'Fig. 4': object(6, '左栏散点图、轴刻度及中英图注裁块和文字均完整。'),
    'Fig. 5': object(5, '右栏对数横轴图、轴刻度及中英图注裁块和文字均完整。'),
    'Table 3': object(7, '左下表七数据行和符号全；图注裁块和文字只有中文，英文 smooth-wall 题注两行全缺。', 'caption-tail'),
    'Table 4': object(8, '右下表六数据行和符号全；图注裁块和文字只有中文，英文 rough-wall 题注两行全缺。', 'caption-tail'),
  }),
  'paper-12-p023': page('实发一条，对应页面 5×3 热图。', {
    'Figure 6': object(5, '15 面板、双轴和色标都在，顶边漏含 τ=1 的 “1 GPenSIM Time Step Per ODE Time Unit” 大标题；图注 PNG 与文字仅编号，原页其下含时间步及色标阈值的说明全缺。', 'body-edge-title', 'caption-tail'),
  }),
  'paper-16-p001': page('v3 零记录；HHMI 标志和署名页没有误发。'),
  'paper-15-p009': page('v3 零记录；参考文献没有误发。'),
  'paper-04-p010': page('v3 零记录；双栏结论、致谢及声明没有误发。'),
  'paper-14-p030': page('v3 零记录；表体矩阵和独立题注在原页可确认。', {
    'Table 5': object(null, 'ResNet18/EfficientNet 横排 MAPE 比较矩阵及标题均无输出。', 'miss'),
  }),
  'paper-00-p002': page('v3 零记录；连续引言没有误发。'),
  'paper-16-p014': page('实发一条；A–G 可见，不把未独立发出的位图子框计为缺陷。', {
    'Fig. 3': object(2, '全母图含右侧曲线和图例；题注裁块和文字至显著性说明完整。'),
  }),
  'paper-16-p011': page('v3 零记录；编号参考文献没有误发。'),
  'paper-11-p007': page('实发一条；两栏图注均发出，未圈进图注下方正文。', {
    'Fig. 4': object(3, '母图 a–r、色阶、图例齐；上缘带很细的版眉横线（不扣，无正文或邻图）；两栏图注裁块与文字到 across treatments。'),
  }),
};
