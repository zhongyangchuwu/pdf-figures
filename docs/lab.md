# Portable benchmark lab

Use the lab to score existing, engine-neutral figure and table geometry. It reads one JSON file and does not run an extractor, render a PDF, compare caption text, or verify the provenance of a run. It has no connection to the extraction API or the original lab workspace.

## Score the synthetic fixture

From the `pdf-figures` root, with Node.js 24 or newer:

```sh
node benchmark/lab/score.mjs benchmark/lab/fixture.json
node --test benchmark/lab/score.test.mjs
```

No install, build, network, or model is needed. The fixture uses invented boxes and identifiers. Look for these counts in `summary.thresholds` (body, caption, pair):

| IoU cut | Recall | Complete-page precision | Wrong-link lower bound |
| --- | --- | --- | ---: |
| .50 | 4/5, 6/7, 2/5 | 3/4, 5/6, 1/3 | 2 |
| .75 | 3/5, 5/7, 1/5 | 2/4, 4/6, 0/3 | 2 |

Three of four complete pages are observed. The fourth failed; its stored geometry is withheld and its reference stays in the recall denominator. The observed negative page emits one caption from a cross-page edge but no body or pair. The fixture also exercises reassignment: at .50 a typed caption competes with a free caption and both targets can be matched; at .75 only the free caption qualifies.

## Score your own geometry

Follow [`input.schema.json`](../benchmark/lab/input.schema.json). Supply one document row per planned input, with local or synthetic IDs and every physical page state. Use `unobserved` for pages without a completed observation, `error` for failures, and `empty` for reported success with no output. The judge withholds geometry on failed or unobserved pages and reports contradictions if scored geometry is present on an `empty` page. Neither state removes reference targets. `label_kind` and `manually_reviewed` record provenance independently; neither changes matching or makes a label authoritative.

Coordinates are unrotated PDF points `[left, bottom, right, top]` with positive extents; page indices are zero-based. Preserve emitted order, the parts of each endpoint, the object's anchor `page`, and which captions it actually owns. Use `unpaired_captions` for free captions; do not assign them a kind or duplicate them as figure and table. Use `null` for unavailable reference boxes. A target counts in the recall denominator for each annotated endpoint and counts for pairs only if both boxes are annotated.

Sharing the input or detailed report also shares its geometry and identifiers. Use only material cleared for redistribution; this format does not anonymize it.

The judge encloses parts separately on each physical page. Body and caption streams are independent; the pair stream uses only an explicit edge with both boxes on its anchor page. For each stream and cut it assigns matches one-to-one, on the same page and kind, except that a free caption can compete across kinds. It maximizes match count; target order and descending IoU (sum for pairs) guide assignment, with emission order breaking ties. The lower bound on wrong links counts emitted pairs whose two boxes fit some references independently but never fit the same reference together. A missed pair, or an unmatched emission, is not necessarily such a wrong link.

Set `completePages` only where the target inventory is complete, including verified negative pages; leave it empty for positive-only annotations. Only geometry emitted on complete pages goes in the precision denominator, and `0/0` has no rate. The report includes complete-page coverage so withheld or unobserved pages cannot be mistaken for successful negatives. A detailed case lists the assigned emission, if any, for each stream; prediction indices are local to the physical page and stream. If a complete-page review uses different reference boxes from a positive-only set, score the two files separately. Do not add their counts or turn a positive-only set into a precision estimate.

## Where the lab fits

| Surface | What it establishes |
| --- | --- |
| [C–F benchmark and history](../benchmark/README.md) | Regression scores for the conference-paper corpus and saved flat predictions. Older captures and historical scorers retain their original protocols. |
| [Adoption archive](../benchmark/adoption/README.md) | Offline recomputation of already assigned Dev123 hits, timing and resource statistics, and complementarity. Its geometry projection has no source boxes, so it cannot be used to run the lab judge. |
| [Zotero Figure comparison](../benchmark/zotero-figure/README.md) | A separate same-input product comparison. Its anonymous projection is replayable; the full scorer still binds original evidence and judge files. |
| [Research record](../benchmark/research/README.md) | Experimental decisions, negative results and promotion gates. The lab does not ship the research engines, training pipelines, or model weights. |

The lab shares the original [Adoption matching code](../benchmark/lab/metrics.mjs) and [Native geometry adapter](../benchmark/lab/geometry.mjs) with the synthetic comparison tests. Its cases adapt the Adoption Judge tests. The input schema combines normalized emissions with the geometry and provenance distinctions in `figure-lab/Vault/vault.py`. It is a text-free interchange format, not a Vault release manifest. The original evaluator’s pinned inputs, receipts, authorization, custody state and splits stay at their original local paths.

The [PairLearn candidate schema](../benchmark/lab/candidate-page.schema.json) describes a different training contract. Coordinates are top-left pixels, and the candidates include constructed negatives. Do not pass these records to the PDF-point scorer. Their provenance can contain local paths and must stay private.

Keep extraction model-free by default. The experiments support testing a narrow bilingual caption repair while preserving the body parts and existing true associations. Check real crops separately for clipped rows, missing panels and intruding text. Geometry, a high structure score and an oracle over saved candidates cannot certify those properties. Freeze paper-family splits, annotation policy and thresholds before looking at results; preserve old-link losses and failed pages in evaluation. The research record owns the detailed evidence and the cold/warm measurement protocol.

The lab uses the project's [AGPL-3.0-only license](../LICENSE). It includes no third-party extractor code, original PDF, crop, model, source text or original dataset records; those materials retain their own terms.
