# 主体恢复复核协议

本轮检验 Native 主体恢复是否保住纸面内容与原有正确链路。使用冻结的同一批 17 篇公开 Dev 全文（355 页），只评分原 33 个完整物理页、47 个目标及 3 个空负页。不读盲集，不重新运行插件，也不拿该集调整实现。结果仅适用于此已见子集。

## 冻结与运行

- `evidence.mjs freeze` 只读封存产物，核对同版 Adoption 冷暖原生输出、插件首次及缓存评分、纸面签字。上轮已核对 27 项源文件与配置、完整 API 输出；不再跑等价 Native 基线。插件使用既有 v1.0.9 实发证据，不以检测候选、题注文本或渲染框补缺。
- 在项目根运行 `node --test benchmark/zotero-figure/recovery/smoke.test.mjs`，只用生成的一页 PDF 验证运行入口、落盘和冷暖一致性，并验证独立双端、配对和回画。已有正常 `dist` 即可，不用重建基线。`run.mjs seal <baseline SHA> <运行 ID>` 在正式候选前锁住协议与工具。
- Main 放行后，把候选独立编译到已忽略的 `build/` 子目录。该目录的 `node.js` 应是正常的 `./node` 导出产物。`run.mjs fingerprint <编译目录>` 固定编译文件树；Main 明确放行其摘要后，按下方命令跑一轮。脚本只接收冻结输入，先校验 PDF 字节，不把标注传给提取器。运行目录独占创建；失败保留原收据，不用补跑替换首轮成绩。

```sh
# 独立编译由 Main 授权；修正候选使用新运行 ID，不覆写原 dist 或首轮收据。
RUN_ID=candidate-v2
COMPILED=build/zotero-figure/recovery/compiled-v2
SOURCE_SHA=$(node benchmark/zotero-figure/recovery/run.mjs source)
npm run build -- --outDir \"$COMPILED\"
BUILD_SHA=$(node benchmark/zotero-figure/recovery/run.mjs fingerprint \"$COMPILED\")
# 使用已存在的共享锁；锁忙不计时。以下变量为已封套、已放行的 SHA-256：
flock -n ../figure-lab/timing.lock flock -n ../figure-lab/Adoption/Bench/machine.lock \
  flock -n build/zotero-figure/run/timing.lock unshare -Urn -- \
  env CUDA_VISIBLE_DEVICES= OMP_NUM_THREADS=1 MKL_NUM_THREADS=1 OPENBLAS_NUM_THREADS=1 \
  node benchmark/zotero-figure/recovery/run.mjs run \"$PROTOCOL_SHA\" \"$COMPILED\" \"$BUILD_SHA\" \"$RUN_ID\" \"$SOURCE_SHA\"
node benchmark/zotero-figure/recovery/compare.mjs \"$CANDIDATE_RECEIPT_SHA\" \"$RUN_ID\"
```

## 验收

1. 复用 [score/](../score/PREREG.md) 的固定同页匹配：主体、题注、双端同链分别在 IoU `.50/.75` 一对一；列精度与召回分母、整页空负、复杂表 22（含 `contentRect` 敏感性）、侧转 3、双方确实观测及固定分母。几何详表逐匿名页和目标列出净增、净损、保留与重新分配；保留未命中和未观测。以冷输出作为质量主结果，暖另查字节一致及异常，不合并两次输出。
2. 对整篇 355 页按物理页、类别、印刷编号及重复出现序次比较实发题注的文本与框，另核对顺序。区分未改、丢失、修改、增发和不可观测；同一题注移到另一个主体不是题注保全的证明，仍查配对和纸面。范围外只数变化页，不评分、不打开原页。
3. 先核运行目录的 `paper/` 回画，再联查几何。只准备 33 页中有原生输出或状态变化的页，另保留 P01、P32、P04、P28、P20 和负控 P07、P10；后两页不是空负页。主体外框和部件分开画，题注框与披露文字分开看；回画不是 Native 产品 PNG。逐页看变化对象及相邻对象，登记主体完整、裁损、侵入、未发或未决，以及链路与题注。P01 查首末行、三列和独立正文，P32 查至第 17 节点、四列和邻近题注，P04 查 a–e，P28 查 a–j 和两栏题注，P20 查旧完整主体及英文同链、中文独立题注；P07 查 F5 右刻度，P10 查 F1 图内图例标题。新增裁损、吞页文、错链、旧正确题注损坏、误发或旧正确对象缺失单列，不以净收益抵消。无像素级复验，无法确证的按未决报告。
4. 计时匹配旧 Native 边界：冷从新 Node 子进程启动前到完整原生 JSON 写完的回执；暖从同一预热后驻留进程的请求到同一个落盘回执。规范转换另计；进程退出、输入 SHA、纸面渲染、打分和构建均在钟外。未清 OS 缓存；输入校验可能预热文件缓存。报干净完成的篇数、总时、P50/P95（最近秩）、最短篇时间及最慢篇页/秒，另留失败和超时。不等同历史采样器开销、不作插件速度比；插件是旧附件观察钟和批时钟，含 PNG，缓存分析也不是暖 Native。

第一轮证据与协议快照保留在原位置，见[首轮报告](RESULT.md)。修正再验复用同一个 baseline SHA，必须有新运行 ID、源文件及编译文件树摘要，并经 Main 放行；同一 ID 不得重跑或覆盖。

正式报告只引用匿名页键和汇总；PDF、真实路径、原文、框及逐页证据只留在忽略的 `build/zotero-figure/recovery/`，旧产物保持只读。
