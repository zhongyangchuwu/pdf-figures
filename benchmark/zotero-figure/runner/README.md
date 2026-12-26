# Zotero Figure 1.0.9 离线运行

在 WSL2 x86-64 上运行官方 Linux Zotero 9.0.3（Gecko 140.10.0），用独立 Xvfb、profile 和库导入整篇 PDF。驱动触发 Zotero Figure 的原生 `Analyze figures, tables, and formulae` 批菜单。正式使用在官方 XPI 上加入观测点的构建；[插桩脚本](../instrument/instrument.py)只改插件脚本与 MuPDF worker 脚本，模型不变。运行时没有宿主 home、桌面插槽或网络接口；独立网络命名空间仅有 loopback，IPv4/IPv6 socket 探针均被 seccomp 拒绝。同步、远程公式 OCR、自动元数据识别和更新关闭。

## 正式结果

同一批 17 篇公开 Dev123 整篇 PDF，共 355 个物理页，按冻结顺序运行。只有其中 33 个完整标注页进入[几何评分](../score/PREREG.md)。运行终态为 0，独占锁已释放；首次和缓存再分析均为 17 篇成功、268 页分析、87 页由插件跳过，无失败页或 trace 错误。首次 316 张原生 PNG，缓存态复用全部 316 张，按输出路径逐张 SHA 相同。它们是整篇的原生结果数，不是评分命中数。

| 计时边界 | 首次 | PNG 缓存再分析 |
| --- | ---: | ---: |
| 产品批窗口（菜单调用 → 原生终态） | 326.548 s | 320.057 s |
| 插件内部批事件（`batch-start` → `batch-finish`） | 326.445 s | 319.942 s |
| 插件逐篇墙钟合计 | 326.442 s | 319.934 s |

产品批窗口的 `first.json` / `cached-png-reanalysis.json` 以 `performance.now()` 记录 `startedAt`、`finishedAt`、`elapsedMs`。它包含菜单调度以及批任务，但不含 Zotero/Xvfb 启动、PDF 入库、事后复制 PNG 或评分。首次使用独立新 profile 和无插件缓存的库；未清理 OS 缓存。暖态用同一会话及附件，仍重新筛页、渲染检测输入并推理，缓存命中只免去相应 PNG 的裁切、编码和写入。

逐篇取对应 `*.trace.json` 中 `attachment-start` 至 `attachment-finish` 的 `timestampMs` 之差，以 `batchId`、`libraryID` 和 `attachmentKey` 连接 `imports.json`。终态事件另存原生 `status`、`resultCount` 和 `summary`：物理页数、分析／跳过／失败页数、创建／移除／跳过结果数及 `summary.timings`。后者包括 `totalMs`、`modelPreparationMs`、`pdfPreparationMs`、`pageDataMs`、`detectionMs`、`inferenceMs`、`workerQueueMs`、`cacheLookupMs`、`cropEncodingMs`、`imageWriteMs` 和 `manifestWriteMs`；阶段和 worker 时间可能重叠，不应相加充当墙钟。例如两态 `inferenceMs` 跨篇分别合计 600.149 和 598.639 秒，大于相应批窗口。

`resources.log` 每约一秒记录沙箱可见进程的 PID、父 PID、RSS（KiB）、累计 CPU 时间和进程名。661 次采样，峰值为同一次采样的进程 RSS 加总（含 Xvfb 和驱动）1,647,852 KiB，约 1.57 GiB。共享页可能重复计入；没有测 PSS，也没有测宿主整机内存。`pdf-figures` 的既有 Native 冷计时从新进程启动前到原生 JSON 落盘，暖计时从已预热驻留进程的请求到原生 JSON 落盘，转换单列，无 PNG 输出。Native 与插件的计时边界、输出和暖态含义不同，不计算速度比。

## 烟测与复验

独立公开暖机 PDF（1 页）在原版、插桩版的批流程都成功，但插件筛掉该页，未产出 PNG。随后仅取固定子集中最短的一篇整篇作 QA（同长度按冻结顺序），未用标注或据此调参。同一 10 页 PDF 的两个独立 profile 产生相同原生记录与 6 张逐字节相同的 PNG，覆盖 5 条图题注和 1 条表题注，未覆盖跨页题注或表脚注。正式全批只有插桩版，并非 17 篇都与原版逐张对照。

失败记录没有覆盖：最初的 Xvfb 探针遇到 NVIDIA EGL 启动崩溃，改用 Mesa 软件环境并关闭 GLX；键盘编译器通过只读包叠加提供。启动烟测先误把 loopback 本地路由当外路由，改为仅允许 `lo` 并实测拒绝双栈 socket；随后修正了 Bash 读显示号时的文件判定。另一次启动超时是 Zotero 拒绝缺少必填 `update_url` 的驱动 XPI；补本地不可访问地址后，从 UI ready 回调启动驱动。Xvfb 包签名校验也保留了初次 keyring 格式错误和下载超时日志。

以下命令在仓库根用既有本机收据复验，不启动 Zotero 或推理。二进制、逐篇 trace、PNG 和带绝对路径的本机收据都留在忽略的 `build/`。

```sh
run=build/zotero-figure/run
(cd "$run/dev123-zotero-figure-v109" && sha256sum -c records.sha256)
python3 benchmark/zotero-figure/instrument/compare_smoke.py \
  "$run/qa-stock-01" "$run/qa-trace-01"
```

正式 `seal.json` SHA-256：`40018be5f003499b8cc6c12efd5f95375039880f24346634576b774f054a7ea8`；`records.sha256` SHA-256：`c775317055226dfc5c57068a8bd46ca0dfbd2002a39a9f8edc32afd814fee6ce`。封条绑定官方与执行 XPI、内嵌模型、运行时、沙箱、输入清单和驱动 SHA；`loaded-models.local.sha256` 核对 Zotero 实际落盘模型。

## 运行依赖

[`prepare-assets.sh`](prepare-assets.sh)仅在尚无 `build/zotero-figure/run/assets/` 的工作区取固定官方资产，核对 SHA 和 Arch 软件包签名，不安装系统包。此次运行用 Xvfb 26.1.0-4、xkbcomp 1.5.0-1、xdpyinfo 1.4.0-1、Bubblewrap 0.13.1、Bash 5.3.20、GCC 16.2.1、jq 1.8.2、libarchive 3.8.11、Poppler 26.12.0、procps-ng 4.0.8 和 Info-ZIP 3.0；烟测比对用 Python 3.14.10。Xvfb 还需要本机 Arch 的兼容共享库、键盘配置和 Mesa 软件栈。已有素材时 [`run.sh`](run.sh) 不访问网络：`smoke` 只用独立暖机，`qa` 只用上述一篇，`seal` 只生成收据，`formal` 必须提供批准的封条 SHA，正式执行须另获批准。各次执行用新运行目录，不覆盖失败或成功的收据。
