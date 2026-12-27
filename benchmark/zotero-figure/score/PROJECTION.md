# 匿名成绩重放

正式评分放行后，本目录的 `projection.json` 只保存匿名行号、状态、命中、分母和计时。三个行号层级分别为论文、完整标注页和目标；行顺序打乱。同一匿名论文行在四个模式里对应同一 PDF。文件不含论文 SHA、物理页号码、标题、原文、几何框、图片或路径。`sources` 字段是流程收据 SHA，不是论文 SHA。本机索引仅写到已忽略的构建目录，供经授权的复核使用。

有投影后，从仓库根运行 `node benchmark/zotero-figure/score/projection.mjs replay`。重放不打开 PDF、运行器、匹配器或旧档，可单独携带投影及该脚本。可重算完整页召回、实发精度、负页发出、各态覆盖和清洁计时的汇总；命中来自已完成的一对一分配，不能用这些掩码重做几何判断。

- `paperPages` 逐论文列完整文档的物理页数。`pages` 每行是 `[论文行号, 四个模式的页数据]`，页数据依 `pageColumns`，后三个图表流的分母分别是实发主体、题注、同页双框边；公式独立。页状态分别表示已分析有输出、成功空、过滤、错误、未观察。已发出的跨页题注可以给该物理页留下题注实发数而页状态仍是过滤。
- `targets` 每行是 `[完整标注页行号, 切片位图, .50 各模式命中位图, .75 各模式命中位图]`。切片位按 `tags`，命中位按 `streams`；第 `i` 位权重为 `2^i`。`alternate` 以 `[原目标行号, .50 命中位图, .75 命中位图]` 保存换成内容主体框后重匹配的复杂表敏感性，不混入主指标。
- `measurements` 依 `lanes` 排列，各模式按同一 `paperPages` 顺序。`paperColumns` 先列状态及两种秒数（Native 原生墙钟、另列规范转换；插件为逐附件实测墙钟、无同类转换钟），再列整篇原生记录数和完整标注页已分析数。Native 记录包含未配题注，插件记录包含公式及实际 PNG 对象，不当同类质量分母。干净、部分失败、失败、取消、已开跑无终态和未开跑分开；空缺数值是 `null`。异常论文的已有实测值保留但不进干净时钟汇总。两产品的冷暖边界不同，不从投影计算速度比。

预封投影代码用 `node benchmark/zotero-figure/score/projection.mjs seal <score seal SHA>`。正式评分生成本地摘要后，仅在 Main 已放行时运行 `node benchmark/zotero-figure/score/projection.mjs publish <authorization filename> <authorization SHA> <plugin summary SHA> <projection seal SHA>`。它校验成绩、逐篇同输入和原收据的绑定，再独占写出公开投影；不会重跑识别。
