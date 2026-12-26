// Source-first manual inventory. [left, top, right, bottom] measured approximately
// in 0–1000 displayed page units, for evidence crops only (never matching/IoU).
// Targets require a page-local substantive parent figure or data table. An actual
// caption with no parent body on this page is recorded separately, not a false hit.
const fig = (label, note, body, caption) => ({ kind: 'figure', label, note, body, caption });
const tab = (label, note, body, caption, notes) => ({ kind: 'table', label, note, body, caption, ...(notes && { notes }) });
const page = (type, note, objects = [], captionOnly = []) => ({ type, note, objects, captionOnly });

export const truth = {
  'paper-11-p022': page('caption-only', '页首双栏是真图注，余页空白；本页没有任何图体。', [], [
    { kind: 'figure', label: 'Extended Data Fig. 3', note: '左栏标题至右栏 (G) 的最后一行。', caption: [63, 59, 944, 184] },
  ]),
  'paper-04-p004': page('objects', '印刷页 184；两张全宽数据表上下排列，均有表下统计及缩写说明。', [
    tab('Table I', '上方格线从 Parameter/Healthy Controls 开始到 WBC；下接五行表注。', [73, 124, 927, 433], [73, 105, 928, 120], [72, 436, 928, 495]),
    tab('Table II', '下方格线含男女分组、p*/p**，到 WBC；下接五行表注。', [73, 556, 927, 881], [73, 527, 928, 551], [72, 882, 928, 943]),
  ]),
  'paper-00-p008': page('objects', '页中央一张表；上为访谈正文，下为 4. Discussion。', [
    tab('Table 3', '从 Pre-Intervention 列头到 Physical Activity/IPAQ，另有 a–d 解释及 BMI、IPAQ 缩写说明。', [132, 332, 865, 643], [215, 312, 782, 326], [161, 643, 841, 679]),
  ]),
  'paper-07-p002': page('front-matter', '中英文题名、署名、摘要、页脚投稿信息；横线与页眉不是图表。'),
  'paper-13-p005': page('prose', '数据集讨论、Synthetic Data Generation、Basic Image Manipulations；左侧为运行页标。'),
  'paper-13-p011': page('prose', 'Multi-Scale Feature Fusion 和 Attention Mechanisms 章节文字，无图表。'),
  'paper-13-p029': page('references', '纯编号参考文献 [6]–[25]。'),
  'paper-00-p004': page('prose', 'Process Measures / Intervention 正文；行内提及 Table 1，本页无表。'),
  'paper-13-p024': page('prose', 'Discussion / Challenges and Limitations；行内提及 Table 6 和 Table 2，本页无表。'),
  'paper-06-p003': page('front-matter', '中英文题名、摘要及页底虚线框引文格式；页底框不是数据表。'),
  'paper-13-p016': page('prose', 'SAM/适配策略的正文；行内提到 Figure 8/9，本页无图。'),
  'paper-09-p004': page('prose', '印刷页 190；正文及编号公式 (6)–(15)，含图 1(b) 的行内引用，无图表。'),
  'paper-13-p027': page('prose', 'Conclusion、Acknowledgments 和 Biography 文字，没有作者照片或图表。'),
  'paper-12-p036': page('objects', '上部是一幅红线图和图注；下部空白。', [
    fig('Figure 19', '标题、双轴和图例均属图体；图注末尾有 Figures 16–18 的引用。', [194, 75, 906, 392], [242, 405, 852, 451]),
  ]),
  'paper-12-p033': page('objects', '上半页一幅热图母图，无独立子图对象。', [
    fig('Figure 16', '5×3 热图，含上方标题、共用轴名和右侧色标；图注末尾 .1%。', [198, 75, 905, 468], [242, 480, 842, 600]),
  ]),
  'paper-13-p036': page('references', '纯编号参考文献 [140]–[158]。'),
  'paper-15-p014': page('objects', '页上为一个 12 面板母图；同一图注在本页底部止于 (J) 的句首。', [
    fig('Fig. 2', 'A–L 多栏面板均属于母图；仅评价原页上实际可见的图注部分。', [290, 76, 811, 534], [242, 548, 852, 864]),
  ]),
  'paper-12-p034': page('objects', '上半页一幅热图母图，无独立子图对象。', [
    fig('Figure 17', '5×3 热图，含上方标题、共用轴名和右侧色标。', [192, 75, 904, 468], [242, 480, 842, 565]),
  ]),
  'paper-04-p009': page('prose', '印刷页 189；双栏讨论连续段落，无图表。'),
  'paper-13-p064': page('objects', '90° 横排对象，外层页眉与页脚仍为竖页。', [
    tab('Table 6', 'Metric/Equation 表，从 PR 到 MSD/HD，公式 (10)–(23) 属表体。', [144, 117, 802, 859], [91, 439, 128, 858]),
  ]),
  'paper-06-p010': page('multicolumn', '印刷页 50；双栏正文间错排两图两表，四组中英图表注应各自配对。', [
    fig('Fig. 4', '左栏中下散点图，图注是符号见 Table 2 的中英两部分。', [137, 439, 442, 625], [110, 634, 470, 677]),
    fig('Fig. 5', '右栏上部对数横轴散点图，图注是符号见 Table 3 的中英两部分。', [556, 110, 864, 295], [531, 302, 887, 347]),
    tab('Table 3', '左栏底部 smooth-wall 表，七数据行至 Morrill-Winter；标题中英两部分。', [92, 742, 488, 925], [97, 690, 472, 742]),
    tab('Table 4', '右栏底部 rough-wall 表，六数据行至 Mehdi；标题中英两部分。', [511, 772, 907, 925], [520, 722, 895, 772]),
  ]),
  'paper-12-p023': page('objects', '上半页一幅热图母图，正文空白。', [
    fig('Figure 6', '5×3 热图，标题 τ=1，含共用轴名和右侧色标。', [193, 75, 907, 486], [242, 496, 851, 618]),
  ]),
  'paper-16-p001': page('front-matter', 'HHMI 标志、题名署名、单位及许可文字；标志不是研究图。'),
  'paper-15-p009': page('references', '上一条参考文献续行后为编号 5–23；无图表。'),
  'paper-04-p010': page('prose', '印刷页 190；双栏讨论、结论、致谢与利益声明，无图表。'),
  'paper-14-p030': page('objects', '90° 横排矩阵表，页面大部分空白。', [
    tab('Table 5', '从 ResNet18 到 EfficientNet 的比较矩阵；有行名、列名、数值和 NA。', [144, 273, 384, 859], [91, 439, 128, 858]),
  ]),
  'paper-00-p002': page('prose', '贯穿整页的引言正文和行内引文，无图表。'),
  'paper-16-p014': page('objects', '上方 A–G 多栏面板与下方长图注只组成一幅图。', [
    fig('Fig. 3', '母图含 A–G、C 面板右側小折线图及 G 最右侧图例；长图注结束于显著性说明。', [142, 79, 959, 410], [242, 426, 850, 668]),
  ]),
  'paper-16-p011': page('references', '纯编号参考文献 34–45。'),
  'paper-11-p007': page('objects', '印刷页 487；上方为 a–r 多栏母图，下为跨两栏图注，其后恢复双栏正文。', [
    fig('Fig. 4', '从 a 的时间线至 r 的棒图；p 的色阶、n/q 的图例属图体；图注两栏，右栏末句 across treatments。', [66, 59, 945, 675], [64, 685, 940, 861]),
  ]),
};
