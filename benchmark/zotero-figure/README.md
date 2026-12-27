# Zotero Figure on the Dev123 complete-page slice

Zotero Figure v1.0.9 emitted more geometrically correct pairs than `pdf-figures` on this difficult slice: 28 vs. 9 at IoU .50, and 18 vs. 0 at .75. Neither paired the three locally rotated tables. This compares both systems on the same seen development documents; it is not a generalization estimate.

## Inputs and measurement

Both tools received the same 17 complete PDFs (355 physical pages) from [Adoption Dev123](../adoption/README.md). Only the original 33 fully annotated pages (47 targets and three negative pages) count toward accuracy. Native is the unmodified `pdf-figures` 0.1.0 Node output from the frozen Adoption run; the retained outputs and sources were verified, not regenerated. Zotero Figure ran its normal batch menu in a fresh, network-blocked profile under Linux Zotero 9.0.3. Its pinned v1.0.9 XPI was instrumented to record the native decisions and bind them to the actual PNGs without adding or reassigning pairs. In a separate 10-page QA comparison, all six PNGs and their original records agreed with the stock XPI. That comparison did not cover every paper or the cross-page and footnote paths. See the [runner](runner/README.md) and [frozen scoring protocol](score/PREREG.md).

## Geometry

Each pair of numbers below gives counts at IoU `.50 / .75`. Body and caption hits are one-to-one assignments in separate streams; a paired hit requires both endpoints on the same native link. The 47 reference targets are the recall denominator. The emitted counts are the precision denominators. The observed Zotero Figure body box excludes attached footnotes, which can extend the actual PNG crop.

| Engine | Body hits (emitted) | Caption hits (emitted) | Paired hits (emitted) | Pair precision .50 / .75 |
| --- | ---: | ---: | ---: | ---: |
| `pdf-figures` Native | 27 / 26 (32) | 14 / 0 (53) | 9 / 0 (32) | 28.1% / 0.0% |
| Zotero Figure | 44 / 44 (49) | 30 / 20 (49) | 28 / 18 (49) | 57.1% / 36.7% |

All nine Native `.50` pairs also matched with Zotero Figure. Zotero Figure added 19 targets at `.50` and 18 at `.75`. It emitted nothing on the three negative pages; Native emitted one unpaired reference in running text. Zotero Figure emitted 26 formula objects on the annotated pages (separate from figure/table scoring) and no cross-page links in the 17 papers. This run does not measure formula accuracy or cross-page recall.

| Slice | Targets | Native pairs | Zotero Figure pairs |
| --- | ---: | ---: | ---: |
| Figures | 25 | 3 / 0 | 15 / 13 |
| Complex tables | 22 | 6 / 0 | 13 / 5 |
| Locally rotated tables (subset) | 3 | 0 / 0 | 0 / 0 |
| Bilingual reference caption | 24 | 1 / 0 | 9 / 8 |
| Multi-panel witnesses | 7 | 0 / 0 | 3 / 3 |
| Cross-/multi-column witnesses | 3 | 0 / 0 | 0 / 0 |

Slices overlap; the bilingual row is geometric, not a count of complete bilingual transcriptions.

## Paper review

The review checked all 47 targets and opened all 75 actual Zotero Figure PNGs from the 33 scored pages (49 figure/table crops and 26 formulas). It inspected Native by drawing its emitted boxes on the source page, not by treating those drawings as native PNGs. Both routes' caption regions were reviewed as page overlays.

| Reviewed outcome | Native | Zotero Figure |
| --- | ---: | ---: |
| Body retained all key ink / 47 | 23 | 42 |
| Assessed single output had the correct link, intact body, visible caption and text with no substantive loss / 47 | 0 | 23 |
| Bilingual references with both language spans covered on one linked caption / 24 | 0 | 8 |
| Bilingual references with no substantive loss in both disclosed text spans / 24 | 0 | 7 |

Keeping the key body ink does not preclude intrusion. Zotero Figure preserved all 24 data rows of one previously clipped table but pulled in three lines of prose below it. It also clipped the rightmost scale on a six-panel figure and an in-figure legend title that Native had retained. Five figure/table PNGs were duplicate crops of individual panels. Of Zotero Figure's geometric pair hits, five at `.50` and four at `.75` still had a serious paper-level defect. Native's zero assessed complete outputs does not establish that none are usable: 14 caption transcriptions remained unresolved. See the [anonymous paper counts](review/paper-counts.json).

These results favor Zotero Figure on this slice, especially for recovering bodies, but not as a drop-in replacement. Use its recoveries to test Native body proposals, and retain content checks for panels, table boundaries and captions. Keep this seen slice separate from any future unseen evaluation.

The [Native body-recovery follow-up](recovery/RESULT-v2.md) reruns this same slice with bounded table and panel changes. The table above remains the frozen comparison; the follow-up reports the new results and the rejected first attempt separately.

## Local cost

| Path (same 17 PDFs) | Batch or summed time | Per-paper P50 / P95 |
| --- | ---: | ---: |
| Native, new Node process through JSON write | 23.529 s summed | 1.049 / 3.663 s |
| Native, warmed Node process through JSON write | 11.269 s summed | 0.393 / 2.118 s |
| Zotero Figure, first analysis produces PNGs | 326.548 s batch | 12.112 / 62.989 s |
| Zotero Figure, cached PNGs but runs detection again | 320.057 s batch | 11.738 / 62.263 s |

Zotero Figure analyzed 268 of 355 pages per run and filtered out 87; all 33 scored pages were observed. It wrote 316 PNGs on the first run and reused all of them on reanalysis, with identical hashes. The process-group RSS sum peaked at about 1.57 GiB, including the isolated display and driver; shared pages can be counted more than once and PSS was not measured. Native does not render or write PNGs. Zotero Figure's clock excludes starting Zotero and importing the PDFs. Do not treat these times as a same-work speed ratio or interpret the cached run as opening the gallery without reanalysis.

## Recompute without running either extractor

```sh
node benchmark/zotero-figure/score/projection.mjs replay
```

The [public projection](score/projection.json) contains anonymous matched-target and timing counts; it needs no PDFs, images, models, Zotero installation or neighboring archive. Replay checks aggregation, not the original matching or pixel review. See [projection format](score/PROJECTION.md) and [runner receipts](runner/README.md#烟测与复验) for the distinction. Large or source-bearing artifacts remain under ignored `build/` paths.
