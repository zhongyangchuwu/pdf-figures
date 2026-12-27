# Adoption benchmark archive

This is a same-input comparison on public development material, separate from the [C–F benchmark](../README.md). It compares the measured `pdf-figures` Node API (Native), PDFFigures2, Sunrich's figure-extractor and Docling with a fifth, **historical** route (J11). The four current routes were measured cold and warm. J11's existing predictions were reused; its old timings had different boundaries and are excluded. This archive records evidence for local improvements, not an integration of the other extractors or a release claim.

## Recompute without the extractors

Use Node.js 24 or newer. From the repository root:

```sh
node benchmark/adoption/recompute.mjs
```

The directory also runs on its own: run `node recompute.mjs` inside it. No install, network, build, PDF, model, or neighboring checkout is needed. The script rolls up **already assigned** hits and per-paper measurements. It checks denominators and selected frozen totals, and ends with `Adoption denominators and frozen regression totals verified. No matching or models run.` It cannot reproduce the original matching, inspect crops, rerun the text review, or authenticate the source files that were left in place.

## Scopes and geometric results

All four current routes received the same 123 papers and 1,575 physical pages. The main score has **384 annotated positive targets** (273 figures, 111 tables). Its sources include [Conference150 v2](https://github.com/allenai/pdffigures2/tree/3d7ad46753d4a315cccd1c2bcab398380e88c534/evaluation/datasets/conference) (109 targets), [SCI-3000 v1.2](https://zenodo.org/records/8357124) (165), [PDFigCapX PMC200](https://github.com/pengyuanli/PDFigCapX) (73), and journal selections (37). The results are not evidence of performance on an independent test set.

A separate **33-page complete-annotation scope** spans 17 of those papers and contains **47 targets** (25 figures, 22 complex tables) and 3 empty negative pages. The three locally sideways tables are among the 22, not additional targets. The 47 are scored against their own annotations and are not added to the 384. Main-set splits include 20 bilingual targets, 4 multi-column targets and 6 multi-panel targets. Some splits overlap.

The original judge matched same-page, same-kind boxes one-to-one at intersection-over-union (IoU) ≥ .50 or .75. Body and caption were scored independently, including emitted unpaired endpoints (an untyped caption could compete in its own endpoint stream). A paired hit required both boxes on one **actually emitted** edge for the same target. It did not join independent detections or fix the engine's associations. J11's paired assignments come from the frozen historical scoring; independent endpoint checks used only ends it actually emitted. Cold is the primary score. The archived cold and warm assignments produce the same geometric results; their terminal outcomes differ.

Each cell with two values below is ordered IoU .50/.75. Complete-page precision counts emitted entities **on all 33 pages**, with independent denominators for body, caption and emitted two-box pairs. Only the complete pages support a precision calculation; unmatched output on the positive-only main set is not necessarily false positive output.

| Route | Main body / 384 | Main caption / 384 | Main pair / 384 | Complete pair / 47 | Complete body precision | Complete caption precision | Complete pair precision |
| --- | ---: | ---: | ---: | ---: | --- | --- | --- |
| Native | 308/296 | 328/308 | 271/247 | 9/0 | 27/32, 26/32 | 14/53, 0/53 | 9/32, 0/32 |
| PDFFigures2 | 259/248 | 299/198 | 232/147 | 4/0 | 17/20, 14/20 | 11/29, 1/29 | 4/20, 0/20 |
| Sunrich | 286/220 | 316/279 | 258/179 | 18/5 | 38/50, 25/50 | 19/57, 7/57 | 18/50, 5/50 |
| Docling | 361/349 | 330/308 | 291/272 | 18/6 | 44/46, 44/46 | 20/59, 6/59 | 18/40, 6/40 |
| J11 (historical) | 347/331 | 344/323 | 326/293 | 37/16 | 44/45, 42/45 | 37/45, 17/45 | 37/45, 16/45 |

On the 36 papers with earlier peer outputs, PDFFigures2's full native JSON and Sunrich's geometry manifest and caption anchors matched the corresponding earlier output in both modes. That check excluded output paths, PNG bytes and old timing comparisons.

### Why the complete-page scores are low

The complete-page set contains 24 targets from Chinese papers and 22 complex tables, versus 20 Chinese targets and 111 tables in the main 384. Only 13 target keys occur in both annotation sets. All 13 caption boxes and 12 body boxes differ there. Native emits the same geometry under both scoring scopes: at .75, 6 of the 13 shared bodies match under either annotation, but caption hits drop from 2 to 0. On all 47 complete-page targets, Native has 26 body hits and no caption hits at .75 (caption precision 0/53). The drop is not a consequence of the emitted-output denominator alone. A historical parity check agreed on ordered kind, physical page, enclosing body box, caption box and caption text for 123/123 Native papers in each mode. Together with the two checked witnesses below, that check did not show a global offset; it cannot rule out individual geometry or crop errors.

The three empty pages emitted no body or paired edge from any route. Native emitted one false, unpaired caption endpoint on one of them. The replay distinguishes a complete-page **unmatched emission** from the stricter **wrong-link lower bound**: a two-box edge with each end compatible with some reference but not both with the same reference.

### Complementarity and best-case selection

| Routes | Scope | Per-target union | One route per page | One route per paper |
| --- | --- | --- | --- | --- |
| Four current | Main | 353/331 | 351/324 | 344/319 |
| Four current | Complete pages | 24/8 | 24/31, 7/19 | 24/43, 7/20 |
| Including J11 | Main | 372/353 | 370/347 | 365/342 |
| Including J11 | Complete pages | 42/22 | 42/44, 21/36 | 41/44, 21/39 |

The complete-page selection columns show hits/emissions for each threshold. Selection uses the number of hits, then availability, then fewer emissions on complete pages, then the fixed route order. All 33 pages were observable in the primary scoring. These are hindsight bounds on this Dev set, not routable gains. The union counts targets hit by at least one route. It has no emitted-edge denominator, and it never creates a new pair from two routes' endpoints. The replay also prints route-exclusive hits and Native gains/losses. For example, on the 47 targets, PDFFigures2 and Sunrich together add 11/5 hits relative to Native and miss none of Native's hits, but that is a target-set comparison, not a way to select their safe outputs.

Using content-only body boxes instead of the complete-page bounds for the 22 complex tables did not change the paired totals. All four current routes had 0/0 pairs on the three locally rotated targets. Docling independently found two of those bodies at .75, so the rotation results do not reduce to missing bodies. J11's 2/1 pairs do not establish complete captions and usable crops.

### Bilingual-caption erratum and paper review

The original check looked only at the start of each line and missed combined headings flattened onto one line. The manual correction rechecked only the original matched caption on each of the 20 frozen bilingual targets. It checked the kind and printed number in both languages and distinguished actual second headings from in-text references. The correction leaves the match, threshold and denominator unchanged.

| Route | Geometrically paired / 20 | Original line-start check | Independently reviewed |
| --- | ---: | ---: | ---: |
| Native | 1/0 | 0/0 | 0/0 |
| PDFFigures2 | 1/1 | 0/0 | 1/1 |
| Sunrich | 4/1 | 0/0 | 4/1 |
| Docling | 3/3 | 0/0 | 3/3 |
| J11 (historical) | 20/19 | 20/19 | 20/19 |

Two reviewed witnesses (zero-based row IDs in `geometry.json`):

| Main / complete row | Route and heading order | Main body/caption IoU | Complete body/caption IoU | Finding |
| --- | --- | --- | --- | --- |
| 97 / 28 | PDFFigures2, English then Chinese | .899/.764 | .899/.668 | Same emitted caption box; the complete-page reference box is larger. Only .50 passes there. |
| 92 / 20 | Sunrich, Chinese then English, no separator | .792/.827 | .767/.758 | Both thresholds pass in both scopes, but the actual PNG includes running text. |

Both Native counterparts located the body but kept the two languages on separate caption endpoints. Another matched Sunrich output kept both heading numbers but truncated the English segment. A number check is not a text-completeness check.

The original manual review inspected 40 distinct physical pages: the complete 33 pages, the bilingual targets and four additional hard-witness pages, with overlaps counted once. Its ledger had 200 page-by-route and 315 object-by-route observations (60 registered target keys and 3 additional printed objects). Reviewers inspected contact sheets of **70 distinct Sunrich native PNGs** and magnified selected details. For the other four routes this round used disclosed boxes drawn back on the source page, **not** independent per-object native crops. None of the images is redistributed. Native passed 0/4 hard witnesses and each other route only 1/4 under the page-specific conditions. The checks found clipped table rows and missing panels, misassigned captions, extra body text inside crops and split or duplicate bodies. They were not exhaustive pixel, cell, OCR, or verbatim caption audits and should not be extrapolated beyond the reviewed pages. The evidence favors fixing crop completeness and verified caption association in place, not replacing a whole route.

## Cold and warm measurements

| Measured route | Version and entry point |
| --- | --- |
| Native | `@zotero-neo/pdf-figures` 0.1.0, full Node API; Node 26.15.1, PDF.js 5.7.284, canvas 0.1.100. Recorded tree identity `084327a8f02e36eff40ce0cf67707754cb10ef4c+patch:588d797a785e5d94e54327bfb11ec65202d71126b9fd26ae245cf8e20f169c43`. |
| [PDFFigures2](https://github.com/allenai/pdffigures2/tree/3d7ad46753d4a315cccd1c2bcab398380e88c534) | 0.1.0 assembly at `3d7ad46753d4a315cccd1c2bcab398380e88c534`; author's batch CLI, one thread, Temurin 17.0.21.1+2. JAR SHA-256 `101e9dc074fa6da5bfc26a8c3e115558c9f0a428d7fb9c8585cff7a260d6e714`. |
| [Sunrich figure-extractor](https://github.com/Sunrich-HT/figure-extractor/tree/dc0f41a04986011faadb6a8e81046041d87d5806) | 0.4.0 at `dc0f41a04986011faadb6a8e81046041d87d5806`; author's `extract` CLI, PyMuPDF 2.3, native 300-DPI PNGs and manifest. |
| [Docling](https://github.com/docling-project/docling) | 2.159.1, standard PDF pipeline, Heron PyTorch layout and TableFormer accurate, CPU only, four threads, OCR off, no native image-crop output. |
| J11 | Historical JointPick round 11, frozen emitted pairs and endpoint outputs. No timings in the current measurement window. |

These are CPU-only measurements on a Ryzen 7 7840H under WSL2, with affinity 0–13 and with networking isolated. Cold means a new process for each paper, **not** a cleared OS cache; the clock runs from before launch through completion of the engine's native output. Warm means a ready resident process after a separate warmup paper, with each clock running from request to completion of the native output. Warmup itself, post-run checks and geometry conversion are outside those clocks. Geometry conversion is separately timed from the native receipt to the normalized output receipt. The timing window ends after each route writes its own products: Native and PDFFigures2 mostly write structured data, while Sunrich also produces PNGs. The reported throughput is not a comparison of producing equivalent crops. The historical comparisons, preflight runs and clocks with older boundaries are not blended into these measurements.

Throughput divides total pages by total native wall time. P50/P95 use nearest rank over paper measurements, not averages of paper rates or page-weighted percentiles. The section below uses all 123 native-output receipts per arm and mode, including the three Docling cold receipts with failed exits. The replay also gives the slowest paper rate, the 37 typical papers (10–15 pages), conversion seconds converted to milliseconds, and sampled CPU time. CPU time is a sampler estimate and excludes missing samples; for PDFFigures2 warm, only 119/123 papers have a CPU estimate.

| Route | Pages/s cold / warm | Paper wall P50/P95 seconds, cold → warm | RSS maxima KiB cold / warm | PSS maxima KiB cold / warm | Papers with RSS cold / warm | Papers with complete PSS cold / warm |
| --- | --- | --- | --- | --- | --- | --- |
| Native | 12.589 / 34.234 | .839/1.729 → .236/1.044 | 684228 / 910512 | 642390 / 906155 | 123 / 123 | 123 / 92 |
| PDFFigures2 | 3.608 / 70.161 | 4.126/5.569 → .107/.428 | 3146192 / 4499812 | 3121087 / 4478712 | 123 / 121 | 123 / 58 |
| Sunrich | 5.102 / 6.904 | 2.127/5.565 → 1.467/4.058 | 756908 / 872176 | 719317 / 869311 | 123 / 123 | 123 / 121 |
| Docling | .419 / .639 | 24.625/60.463 → 14.581/44.214 | 2934476 / 3569780 | 2930476 / 3566268 | 123 / 123 | 123 / 123 |

RSS and CPU were sampled every 60 ms over the worker process group and descendant tree; PSS was requested every fifth tick. Each peak is the largest measured sum from a single snapshot, not a sum of per-process peaks or a guaranteed upper bound. Coverage counts papers with a recorded RSS value and with at least one complete PSS snapshot, respectively. All coverage denominators are 123 papers, including failed exits. The speed gate requires clean paper outcomes, at least 2 pages/s on every paper and no typical paper over 10 s: Native passes both modes; PDFFigures2 passes warm only. The PSS gate is 1 GiB: Native and Sunrich pass cold, but lack full warm coverage. PDFFigures2 and Docling exceeded it in both modes, even without complete PSS coverage for warm PDFFigures2.

### Docling exit sensitivity

All **984 paper-level terminal receipts** exist (4 × 2 × 123). The run envelope ended `interrupted` with exit code 1: the warm Docling worker did not shut down within the 2-second grace period after its last receipt and exited on SIGTERM (`-15`). All 123 warm paper outcomes were `ok`. Three cold workers (paper rows **3, 87, 120** in `measurements.json`; 61 pages total) exited `-15` after `native` and `done` succeeded, with no page errors. They emitted real output; their cold and warm normalized files agreed, as did both modes' normalized files for all 123 papers on each route. The archive keeps the three cold failures as failures while retaining their valid output in the primary geometry score. With only the 120 clean cold exits (1,514 pages), Docling's throughput is .416 pages/s and its wall P50/P95 is 24.253/60.463 s.

Those three cold receipts contribute 8/7 paired hits among 10 main-set targets. Withhold their outputs without dropping any of the **384** targets and Docling falls to **283/265**, with complete-page paired precision **18/39, 6/39**. Restrict instead to the same 120 clean papers on all eight route/mode arms and there are **374 main targets**, **31 complete pages**, and **46 complete-page targets**. Main paired hits on that intersection are Native 265/242, PDFFigures2 226/142, Sunrich 250/173 and Docling 283/265. These sensitivity views do not replace the primary denominators.

## Projection format and provenance

The files retain numbers and synthetic row IDs only. IDs are zero-based array positions within this archive. They are not source paper IDs, physical page numbers or annotation IDs. There is no lookup to original identities here. No PDF, crop, model, original caption text, annotation box, or local resource path is included.

- [`geometry.json`](geometry.json) stores page rows `[paper, emittedOrNull]`. The 33 complete pages have five route rows of `[body, caption, pair]` emissions; other pages have `null`, not a zero denominator. The `main` and `full` target rows begin `[page, kind, sourceGroup, tags, lo, hi]`. Each threshold array has a mask for each route in table order: bit 1 = body, bit 2 = caption, bit 4 = paired. These are frozen assignments, so per-target assignments may differ between thresholds even when the total decreases. Complete-target rows append `null` or a link `[mainRow, differentBodyBox, differentCaptionBox]`. `content` rows are `[fullRow, lo, hi]` under the alternate body-box policy. `bilingual` rows are `[mainRow, lo, hi]`: the low two bits encode no match, match without both numbers, confirmed on separate lines, or confirmed with a flattened heading (0–3); bit 4 records the original line-start check. `historicalWrongLinks` stores J11's main/complete lower-bound counts at .50, then at .75.
- [`measurements.json`](measurements.json) stores `paperPages` once and one row per paper for each of four routes in each mode. The `columns` array names the numeric fields in order, with explicit seconds and KiB. `exitAfterReceipt` marks the three cold failures; otherwise all native, conversion, and paper terminal receipts succeeded. `null` means no measurement, not zero. `rssSamples` counts sampler ticks, which can include a tick without a usable RSS value; `completePssSamples` counts complete tree samples. Scorable pairs have two boxes on the same page; native edges can exist even when they are not scorable. Wrong-link lower bounds are already classified by the original matcher.

Frozen source digests below are SHA-256 provenance for the measurements; the source artifacts were not copied. The projection was checked against the frozen cases, aggregation summary and SHA-bound terminal receipts; the public recomputation works only from the two JSON files above.

| Frozen source artifact | SHA-256 |
| --- | --- |
| Dev benchmark manifest | `e897af09418d7e0d85879414b4d8e844448e5c041a55124af79a788c97c17f49` |
| Execution seal | `f4c9985d4f618d801f6f0871c466db46198bfe7118d85c66eaf3403efc297e34` |
| Independent judge freeze | `a09ee91ca506098e0ca007568324fb41ad52490e89c4387d808a480d534745b0` |
| Assigned cases | `4d36902c75ae3a03c15dc97dd61e28166eeac5fea20e655eb32d763f3c0b0dad` |
| Judge aggregation | `69a6676ac7eb54affedebcf5240eca9fd971bb34aa62379854a0637c91f56af9` |
| Retained J11 / Native history receipt | `004c273cb13114e11ef01cc2f892b0646fa783269a856d11bb59a3065f0da2f2` |
| Bilingual review | `7f1efbce427230dd21ff3f48d1be6f69494ea9f1953cb7a30570eb8a4fbabfc5` |
| Benchmark terminal closure receipt | `7f6a412922083972ad37d26735aaa6220ed98c12139b49e640ff1c6ea904b58a` |
| Benchmark terminal summary (binds the 984 records) | `ae1b703e973b7bd98935268adb393bd755828d92322f85442b07b36735e165dc` |
| Performance and resource acceptance | `023fdef8b012d5b87fae483402824e655006878108117fae2a43ff5dbea3c065` |
| Docling all-native-output timing companion | `5a3fe81c8ec6808df5506cf65621d20de28f55e8def8d3fa690982a482152ca6` |
