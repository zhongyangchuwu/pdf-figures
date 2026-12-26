# Figure and table extraction research

Keep the shipped extractor model-free. The most useful next experiments are a local bilingual caption repair that keeps the body intact, and a crop audit that checks what is missing or intruding at the edges. The 21 research rounds did not validate a replacement pipeline. The [Adoption comparison](../adoption/README.md) records what current Native and the external tools actually emitted; it is separate from the [C–F regression benchmark](../README.md).

## What the historical runs established

**B** is the frozen experimental baseline (PP-DocLayout-S with the learned Sequence and Relation stages). **Native** is the current model-free PDF.js/TypeScript extractor measured by Adoption. B is not a Native score. Early trials established why these stages must be measured separately: a detector can recover a table body and still miss its title; learning where a caption ends can recover long captions without solving complex layouts. Neither the tested detector replacements (tiny fine-tuning, distillation, or Heron as a wholesale replacement) nor free reconstruction of both endpoints qualified for production.

The table uses saved, emitted pairs. For each threshold, both boxes of the **same** prediction must reach that IoU on the same physical page and kind, in one-to-one matching. Entries are counts at `.50 / .75`. The 123 public Dev papers contain 1,575 physical pages; 384 mixed silver/proxy targets are scored. The separate completeness slice is 33 Dev pages with 47 targets, including three empty negative pages. Its 22 complex tables and three locally rotated tables are overlapping slices, not extra targets to add. Estimate pair precision only from fully annotated pages, using all emitted pairs there as the denominator.

| Saved output | 384 targets | 47 on complete pages | 22 complex tables | 3 locally rotated tables |
| --- | ---: | ---: | ---: | ---: |
| B | 319 / 285 | 31 / 10 | 12 / 4 | 0 / 0 |
| Round 11 (J11) | 326 / 293 | 37 / 16 | 17 / 8 | 2 / 1 |
| Round 17 (J17) | 255 / 236 | 24 / 9 | 8 / 5 | 0 / 0 |
| Round 18 (R18) | 323 / 288 | 34 / 12 | 13 / 5 | 0 / 0 |
| Round 19b | 322 / 287 | 34 / 13 | 13 / 5 | 0 / 0 |
| Round 21 | 296 / 261 | 29 / 11 | 10 / 5 | 0 / 0 |

- **Round 11: useful discovery evidence, unsafe crops and assignments.** Both rotated-table matches appeared before the final crop stage. One table remained usable with its last row against the edge and the bottom rule missing; the other cleared `.50` while losing its header and first and last data. The third was not recovered. The review also found a lost panel group and a caption transferred between neighboring tables, dropping the second table. Reject J11 as a package; use its recoveries to test body discovery, not to justify a global crop or assignment rule.
- **Round 17: recover captions without replacing bodies.** Its body-to-caption route found `17 / 21` public Dev targets no other saved route paired, despite its much worse single-route score and failures in body selection. This is evidence for complementary caption proposals, not for switching the whole extractor or rewriting a body on a caption score.
- **Rounds 18 and 19b: keeping a body does not keep its caption correct.** R18 kept 924 original body slots, changed 49 captions and added three links. Review found 15 full restorations, 19 partial, three marker-only changes and 12 damaging edits (11 prose or table-content intrusions and one lost continuation marker). In 19b all 11 intrusions persisted, reverting to B restored the continuation marker, and six new damaging edits brought the total to 17 among 61 changed old links. All three table-side proposals were withheld and added no links. Keep the conservative ownership principle; reject the automatic expansions and the stacked pipeline.
- **Round 20: offline oracle, not an extractor.** The union of targets matched by saved outputs was `351 / 321`; choosing one whole saved output per page with labels was only `347 / 317`. With the original B body slots fixed and only recorded, demonstrably same-source captions available, the ceiling was `330 / 297`. Allowing previously unpaired B detection slots raised it to `349 / 318`, a different constraint. The label-aware choices are upper bounds for those saved inputs, not achievable scores or evidence of clean crops.
- **Round 21: investigate ranking before growing the candidate pool.** Of 384 targets, `350 / 321` had a compatible scored edge, `333 / 306` had a positive edge, and only `296 / 261` were emitted and matched. An offline label-aware assignment could realize all the positive-edge targets under the saved resource constraints. Under the actual assignment, the unselected positive edges for `37 / 45` targets were blocked by links already occupying their resources. B lost `30 / 32` matches, of which `22 / 27` still had a qualifying positive edge. Freezing body geometry and solving the stated optimization correctly did not protect old links; the quality gate rejected this joint assignment.

## What to try in Native

Adoption's two bilingual witnesses were selected from first-cold output on complete Dev pages. They show a repair opportunity, not its frequency. In both, Native linked the Chinese caption to the body and left the English caption separate; neither caption alone cleared `.50` against the combined reference.

| Witness | Native body IoU | Peer body / combined caption IoU | What the example warrants |
| --- | ---: | ---: | --- |
| A1: English above Chinese, table | .8912 | .8993 / .6680, [PDFFigures 2.0](https://github.com/allenai/pdffigures2/tree/3d7ad46753d4a315cccd1c2bcab398380e88c534) | Equivalent body localization for this purpose; joining both captions cleared `.50`, not `.75`. The native peer output is consistent with extending an English seed, not proof that its search or full-page assignment is better. |
| A2: Chinese above English, figure | .9809 | .7671 / .7576, [figure-extractor](https://github.com/Sunrich-HT/figure-extractor/tree/dc0f41a04986011faadb6a8e81046041d87d5806) | The peer kept both languages and cleared `.75`, but its actual crop included preceding prose despite an `ok` flag. Its block-level caption is a clue, not evidence to adopt padding or multipart reconstruction. |

The current caption rules recognize numbered lines as seeds and do not append another seed as ordinary continuation. Explicit `sourceObject` groups are kept separate from proximity-based grouping; the latter cannot use a nearby translation to extend an explicit group. Native exposes the original body member rectangles in `body.rects`, their union in `body.rect`, and `body: null` for an unassociated caption. Do not treat an unchanged union as proof that the same parts survived.

1. **Test caption-only repair first.** Consider only adjacent same-column translations on the same page with the same kind and number, different languages, and one unambiguous owner; stop at prose, a separator, or a competing caption. Keep the existing body identity, every member rectangle and the old true relationship; fall back to the original on ambiguity. Test both language orders, separately numbered neighbors, distinct objects that reuse a number, continuations and nearby prose. Compare both original language spans, their order, original symbols and the resulting box. This is a proposal, not current behavior.
2. **Audit real crops independently of IoU.** Compare the returned body parts and actual downstream crop against the full source page. Start with the known clipped table and a usable table with only a lost rule. Check table headers, edge columns, first and last data rows, panels, axes, labels, rules and neighbor/prose intrusion. Separate page rotation, locally rotated content, physical page-edge truncation and cross-page continuation; a crop alone cannot distinguish them. Test whether a fix preserves an already correct body before considering wider or new body proposals.
3. **Settle the pseudocode contract before changing detection.** Two archived whole-paper zero-output cases have printed Figure numbers on typeset pseudocode; one caption sits inside the algorithm box, and its reference transcription contains algorithm text. Decide in advance whether out-of-scope visual figures and numbered algorithms are reported separately, and verify numbered pseudocode, ordinary figures and prose references on distinct cases. Keep both targets in the historical denominator and report a separately defined sensitivity slice rather than deleting misses after seeing the results.

## Signals that do not clear the quality gate

- [SLANet_plus ONNX](https://huggingface.co/PaddlePaddle/SLANet_plus_onnx/tree/7dbe640e127602bf506815e822c09758de73c482) described some grids inside supplied crops. On the public Dev diagnostic it returned cell boxes for 22/22 caption-only inputs and all three blank negatives; none of 109 crops with actual ink loss dropped below a `.90` structure score. A high score or closed structure cannot reveal content outside the crop or certify ownership. Do not use it as a table finder, OCR, or completeness gate.
- [Indra Tiny](https://huggingface.co/datalab-to/indra-tiny/tree/3ad0f39b22b21028792139f257a80986b51ea51b) was tested only as an order model over existing native lines. On a six-page Dev double-column diagnostic it reduced measured inversions, but the first-line block recovered none of three previously dropped bilingual caption spans. Keep reading order as a possible signal, not as a caption stop rule, OCR result, or association.
- [Tagged PDF captions](https://taggedpdfschool.pdfa.org/tags/Caption) can corroborate a localized, explicitly attached and unambiguous object. Of 123 Dev PDFs, 24 had a marked structure tree. There were 16 standard Caption nodes, all table descendants, and no standard Figure–Caption relationship. The diagnostic matched `4 / 2` of 47 complete-page targets; partial or absent structural evidence does not imply a negative page. Do not guess a relationship from a role name, an MCID, or proximity alone.

## Node-only startup finding

Round 18's opt-in Node worker skipped the installed Canvas module's system-font scan before its first import. In the fit parity check, 133/133 document responses were byte-identical after removing only timing, including 242/242 selected pages. A separate small paired run cut median first cold reply from 584.0 to 362.8 ms, with no warm speedup. On the tested Linux/WSL2 CLI, `--help` median wall time went from 377.2 to 131.1 ms (five per arm); three public one-page excerpts also had byte-identical output and lower cold time and RSS. These were startup or selected-page checks, not a complete-document or cross-platform result. Only consider this in a dedicated Node extraction process, before loading the module. Do not change the library's default or global environment, and do not apply the finding to Zotero Reader's host PDF.js path. It is not a shipped optimization.

To check startup parity with the tested dependency versions (`pdfjs-dist` 5.7.284, `@napi-rs/canvas` 0.1.100), build the CLI and run these separately on Linux:

```sh
mkdir -p build
env -u DISABLE_SYSTEM_FONTS_LOAD node dist/cli.js --help > build/help-default.txt
DISABLE_SYSTEM_FONTS_LOAD=1 node dist/cli.js --help > build/help-no-font-scan.txt
cmp build/help-default.txt build/help-no-font-scan.txt
```

Identical help output only checks startup behavior; separately compare extraction output on the PDFs and platforms you intend to support.

## Zotero Figure as a product and detection baseline

[Zotero Figure v1.0.9](https://github.com/MuiseDestiny/zotero-figure/releases/tag/v1.0.9) is a direct competitor to Zotero Neo's Reader figure workflow, not a drop-in replacement for the `pdf-figures` library. The release declares Zotero 9–11 support, uses AGPL-3.0-or-later for the plugin, and ships a 23.19 MB XPI with a [19.51 MB Q8 DocLayout-YOLO model](https://github.com/MuiseDestiny/zotero-figure/blob/v1.0.9/model-manifest.json). Its [architecture](https://github.com/MuiseDestiny/zotero-figure/blob/v1.0.9/docs/ARCHITECTURE.md) uses MuPDF WASM and two bounded ONNX workers. It can analyze images on pages with no text layer, but cannot recover their caption text through the local layout detector alone. Optional formula OCR sends formula crops to a configured remote service; layout detection and local image storage do not need one.

The [association code](https://github.com/MuiseDestiny/zotero-figure/blob/v1.0.9/src/domain/layout.ts#L185-L242) assigns each subject its nearest unused, horizontally overlapping same-kind caption, subject to direction and distance. Figure captions usually go below and table captions above. There is a narrow exception for a large figure and a single numbered caption on the next page. Tables can extend their crop to include a footnote. The persisted [result](https://github.com/MuiseDestiny/zotero-figure/blob/v1.0.9/src/domain/figureResults.ts#L11-L23) keeps a crop rectangle, page and caption string, but not a separate caption rectangle. In contrast, `pdf-figures` emits separate endpoints, multipart body bounds, and caption-only results for downstream navigation. Neither the detector classes nor the crop rectangle establish correct bilingual ownership or complete table rows.

The strongest ideas to borrow belong in Neo's Reader layer: editable crops tied to the original PDF page, manual corrections retained across reanalysis, direct region rendering, and local results separate from opt-in annotation mirrors. The gallery, cross-document comparisons, notes and batch workflows show why the plugin is useful on its own. Do not add that storage or UI to the extraction API. Before adopting any of its engine code or assets, check the plugin, model and runtime licenses separately.

The [author's published comparison](https://github.com/MuiseDestiny/zotero-figure/blob/v1.0.9/docs/model-comparison/bilal-2015/results.json) compares two detectors on one 17-page PDF using subject IoU `.30`: the older Q8 build reports 13 subjects, Zotero reports five, and four overlap. This is agreement, not annotated recall or pair accuracy. The [published 2.303 s/page](https://github.com/MuiseDestiny/zotero-figure/blob/v1.0.9/docs/PERFORMANCE.md) is single-thread WASM inference on 15 preprocessed inputs, not Reader time.

Our [same-input Zotero run](../zotero-figure/README.md) covers 17 complete Dev123 PDFs and scores the original 33 fully annotated pages. It records geometry before conversion to gallery records; the gallery records alone do not contain a caption box and cannot support dual-box scoring.

## Evidence and experiment policy

Keep reusable experiment code and small, cleared derived results here. Put large local artifacts under the ignored [`build/`](../../.gitignore) tree (for example `build/research/`), and keep a small receipt with input, code, configuration, environment and output fingerprints. Do not add PDFs, crops, model weights, native caption text, machine-specific paths or annotations without confirmed redistribution rights. Keep unaccepted algorithms out of `src/`, package exports and runtime dependencies.

Freeze corpus and paper-family deduplication, split, scoring, output and acceptance rules before looking at scores. Keep Dev, reused review slices and the regression corpus labeled as seen; none is a fresh blind test. Keep held-out material sealed until separately authorized and keep label-derived choices out of training, threshold selection, candidate generation and scoring inputs other than the evaluator. Count missing, failed and zero-output cases against the planned coverage; never swap a subset, clock or denominator after looking at results. Preserve emitted, compatible, positive-edge and oracle counts as separate observations.

Before promotion, compare against current Native on the same inputs. Report body, caption and same-link IoU at both thresholds, complete-page precision and negative outputs, and new and lost targets by same physical identity. Review changed and withdrawn links for actual crop contents, caption text and ownership; confirm positives on the same emitted pair. Do not trade a correct old link, intact body part or complete caption for aggregate gains. Freeze a cold/warm local CPU end-to-end run: same document order, new process per cold document, stated warmup and output boundary, separate conversion/scoring, and no claim of a cold OS cache. Report failures, throughput, slowest paper, latency P50/P95 and sampled process-tree RSS/PSS. Adoption v1 used at least 2 physical pages/s on every paper, at most 10 seconds for each 10–15 page paper, and sampled peak tree PSS at most 1 GiB; missing memory evidence is not a pass. Verify relevant host and platform behavior separately before adopting a startup or packaging change.

The identifiers below fingerprint frozen evidence outside this checkout; they are neither redistributions nor runnable inputs here. The [Adoption summary](../adoption/README.md) documents in-repo aggregation of already-matched results, not new matching, inference or extraction. The historical notes above likewise cite recorded results; their original artifacts stay in their existing archive.

| Evidence | SHA-256 |
| --- | --- |
| R18 public Dev geometry summary | `119a70673beba793e84b98b48652493814a301eea5102aba6305ab174ef6b3bf` |
| 19b public Dev geometry summary | `d04c75fc4446b811d9a21ed62520470eac09a6c5edebb2e7051143f2f5951fe7` |
| Round 20 public Dev oracle, including B/J11/J17 emitted-pair comparisons | `8ee1d2567c800c15ee370c30e49e8ff17f2063b8317576c7b3bda4451b4bed50` |
| Round 21 public Dev verdict | `7ad7b9e0bbf272f136496e02c3eac39d5286380171aea1806372d9e3dd829f76` |
| Round 21 public Dev candidate diagnostic | `41538144dd1d74c597bb3f8080d56137ba6fa5b9517066ba1169397e89dd90f5` |
| Adoption v1 sealed protocol/run identifier | `f4c9985d4f618d801f6f0871c466db46198bfe7118d85c66eaf3403efc297e34` |
| Round 18 Node equivalence summary / Node host startup report | `55b2c06a1f04d271a3b4e8540b0f5d66c298851ecb47e7b606ca1b5c62ea8c46` / `9eb730ccb1ba5fa20edad5c32b0f77be187c7664bf6afd87fc239d79e8447e0c` |
