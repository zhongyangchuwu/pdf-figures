# Detection v3 视觉审查

## 输入和产物

只在主控发布正式运行 ID、收据 SHA-256 和评分索引 SHA-256 后构建。脚本读取该运行的 `review-index.local.json` 和它所绑定的原样 CLI JSON，不运行模型，不把旧预测、插件框、真值或同编号补进 v3。正式对照是冻结插件 1.0.9 首轮真实发出的原生 PNG：按封存对象 ID 取文件，校验 SHA-256 后逐字节复制。若没有实发文件，只写未披露；几何回画不能代替它。插件纸签来自同一冻结签核账本；这次不复审旧原生或 v2 的实物。

33 页共 47 个目标、3 张空负页；所有页均入包，并标出相对冻结插件、旧原生及 v2 的主体、题注、同链分数变动。重点审查这些变动、24 个双语目标、22 个复杂表和子图见证。额外的关键改动页须由主控单独给出有摘要的 JSON 数组 `[{"sha256":"…","pageIndex":0,"reason":"…"}]`，只允许同一批 17 份公开 PDF，页号零基，不重复进入评分集。额外页只做定性审查。

计分页原图采用已保存且逐页校验的 `source.png`，点击定位图可查看无框原图。蓝框、橙框只定位真值，不作为输出证据。v3 用封存 PDF 的物理页、CropBox 和 `/Rotate` 将未旋转的 PDF pt 变换为 144 DPI 显示坐标，直接栅格化正式发出的主体总框、题注总框、分框及子图。它们是审查裁图，不是 CLI 自带 PNG。总框和分框分别展示；总框内被分框遗漏的内容不能当作发出。显示框越界会明确标注；无有效裁图保留原因。额外页如果没有冻结原图，展示明确标记的原页实栅格。索引及每页所有图片均用包内相对路径，可离线打开 `index.html`。

## 复现

在 `pdf-figures/` 下执行，使用本机 `pdftoppm` 和 `pdfinfo`，不安装依赖。以主控发布的摘要设置变量：

```sh
node benchmark/detection-v3/visual.mjs "$RUN_ID" "$RECEIPT_SHA" "$REVIEW_INDEX_SHA"
```

新目录 `build/v3-visual-audit/` 内包含索引、逐页 HTML、相对 `assets/`、资产清单和两份空审查模板。命令返回 `manifestSha`，不会覆盖已有目录。复验时可追加 `--out v3-visual-audit-<短名>` 保留两批；补充页需追加 `--extra "$EXTRA_JSON" "$EXTRA_SHA"`。

## 手工核验

复制 `targets.template.tsv`、`pages.template.tsv` 为新的手工记录。逐页先看无框原页、冻结真值及源文，再看实际图像（必要时点开原尺寸）和 CLI 原样文字。最后看几何分派。表行要写明确的图、题注及内容证据，例如缺的是哪一行表尾、哪一语的末句，或是否把正文引文当成题注。不要从 IoU、编号、框重叠或旧审查结论自动填入实物判定。

- `body`、`captionVisual`、`captionText`、`link`：`pass` 完整或正确，`fail` 可审且错误，`missing` 确认真正没有该端点，`unjudged` 有证据缺失、不可读或未看。`bodyId` 与 `captionId` 分别填写手工确认的原 CLI 零基记录编号（可不同）。同链通过必须是同一发出记录，原页也须证实主体与题注互相属于；独立题注可通过题注维度，但不能通过同链。
- `hierarchy` 针对 `multiPanelWitness`，须核对子图范围和标签、是否重复、是否裁切及是否仍归正确主体。未见证的行写 `na`。`pluginPngIds` 用逗号列出实际查看的冻结 PNG 对象 ID；未看不填。
- `issues` 使用逗号：`cut,prose,body-caption,bilingual-tail,caption-cut,caption-prose,caption-text-loss,wrong-link,duplicate,panel-missing,panel-duplicate,panel-label,panel-cut,clipped-page,split,merged,no-body,no-caption,unclear`。正文、张冠李戴、双语截尾、重复题注、子图误拆分都应指出，证据需有部位、对应编号或文字短语。`note` 一行，不含制表符。
- 页记录 `review` 为 `reviewed` 或 `unjudged`，`outputs` 用 `编号:类别`（逗号分隔）逐条核对：`target,extra-real,false-body,false-caption,false-link,duplicate,unjudged`。有多个问题时这里写主因，其他问题落在页注或目标。打 `reviewed` 前要看原页和所有发出记录，空输出也要手工确认；额外非计分页不能当空负页。没有可审图的目标可记录 `unjudged` 并说明原因。

同链实物要求主体、题注裁图、披露题注文字都无实质问题，且归属到同一发出记录，不强制有子框。严格完整额外要求子图见证的层级核查通过。双语完整单列，要求实际题注裁图和文字两种语言均无实质缺失，顺序与原文相同。独立记录可通过双语审查，不等于同链合格。空负通过要求成功观测、没有发出并且已实际审查。未判保留在分母，不作合格。几何表仍独立显示 0.50/0.75 的主体、题注、同链三项，不被人工结论覆盖。

保存手工 TSV 后发布，输入摘要可用 `sha256sum` 取得；允许从保留的账本恢复，也允许发布部分审查，未覆盖行自动计未判：

```sh
node benchmark/detection-v3/visual-report.mjs "$MANIFEST_SHA" "$TARGETS_TSV" "$TARGETS_SHA" "$PAGES_TSV" "$PAGES_SHA"
```

命令重新校验资产，生成 `audit-summary.local.json` 并在 HTML 上附手工状态。同一参数 `--out v3-visual-audit-<短名>` 指向独立包。

比较两次已授权运行、保留证据未变的手工判断：

```sh
node benchmark/detection-v3/visual-migrate.mjs \
  "$OLD_DIRNAME" "$OLD_MANIFEST_SHA" "$OLD_TARGETS" "$OLD_TARGETS_SHA" "$OLD_PAGES" "$OLD_PAGES_SHA" \
  "$NEW_DIRNAME" "$NEW_MANIFEST_SHA"
```

命令在新包写入 `targets.migrated.tsv`、`pages.migrated.tsv` 和 `migration.local.json`。只复用封存原页、插件对照、不变真值及逐记录图片与文字等价的证据，按新 CLI ID 重绑。改变或无法唯一绑定的记录、出现同编号新分支的目标和相关整页结论保持未判；只从迁移文件续审，不把旧账本直接作为新运行的纸签。跨渲染器版本不沿用旧裁图或手工结论。
