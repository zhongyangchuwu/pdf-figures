# Figure and table benchmark

The benchmark measures whether an extractor locates a figure or table **and associates it with the correct caption**. A text search can find a caption without finding the chart, and an image extractor can recover an embedded bitmap without the surrounding vector panels, legends, or labels.

## Run locally

Use Node.js 24 or newer. Run these commands from the repository root:

```sh
npm ci
npm run build
node benchmark/run.mjs --document d-icml10_1 --download
```

The command downloads the original PDF only when it is missing, verifies its SHA-256, scores the output, and writes a JSON report to stdout. PDFs stay in the ignored `build/benchmark/pdfs` directory. Omit `--download` for offline runs, or supply the original files as `<document-id>.pdf` in a directory passed with `--pdf-dir`. A checksum mismatch stops the run rather than accepting a publisher's revised file. To run the full benchmark, omit `--document`; to select groups, repeat `--corpus`, for example `--corpus C --corpus D --corpus E`.

## Replay previous results without running other extractors

These commands need neither the reference PDFs nor the extractors' dependencies. They can run before `npm ci`:

```sh
node benchmark/run.mjs --predictions benchmark/baselines/pdffigures2.json
node benchmark/run.mjs --predictions benchmark/baselines/figure-extractor.json
node benchmark/run.mjs --predictions benchmark/baselines/docling.json
node benchmark/run.mjs --predictions benchmark/baselines/pmo-parser.json
node benchmark/run.mjs --predictions benchmark/baselines/pdf-figures-node.json
```

The first two files preserve predictions on the annotated C/D/E pages from the [historical comparison](history/local-rules-v3-external-comparison.json). The Docling and pmo-parser files cover only four ICML papers from D (11 targets). Use the same `--document` filters on the other results for a like-for-like comparison: `d-icml10_1`, `d-icml10_6`, `d-icml13_1`, and `d-icml14_1`. pmo-parser's tested default mode did not extract captioned tables; the five table targets still count when judging it as a replacement for this project.

On those 11 targets, rescoring gives 11 pairs for the `pdf-figures` Node extractor, 9 for PDFFigures 2.0, 8 for figure-extractor, 6 for Docling, and 1 for pmo-parser. The Docling snapshot uses version 2.159.1 with its standard CPU pipeline, OCR off and table structure enabled. This slice does not replace the larger archived comparison or measure each tool's best available configuration.

To add a tool, save a JSON object with `engine`, `version`, and a `documents` array. Each document has `id`, `sha256`, and `objects`; each object has `kind`, `pageIndex`, `rect`, and `captionRect`. Use `figure` or `table`, a zero-based physical page number and unrotated PDF coordinates `[left, bottom, right, top]` in points. Set a missing rectangle to `null`, without making up a caption link. Preserve the tool's native association and include an empty `objects` array when it ran but found nothing. A `run.mjs` report already has this shape and can be rescored directly. Replays score only the supplied documents unless a filter explicitly requests more; a requested document with no prediction record is an error.

### Replay saved native geometry

If you already have native PDF.js captures (`<document-id>.json` per document), replay the rules from a Git checkout after `npm run build`:

```sh
node benchmark/replay.mjs --corpus benchmark/history/corpus-c.json \
  --geometry /path/to/captures --output build/replay.json
```

The command verifies each capture's document ID and PDF hash against the manifest, records the capture and built-module hashes, and preserves the observation format accepted by the historical Zotero Neo evaluator. Pass `--baseline` to compare region and object-group output from an earlier replay; add `--profile` to try a different rule configuration and `--diagnostics` to save rule events. This path uses saved text and drawing geometry, not the PDFs or the reference boxes. The old captures themselves are not part of this repository.

## Corpus and scoring

The [C–F manifests](history/) pin 46 public conference papers and 137 annotated figure/table pairs on 87 selected pages. They preserve the source URLs, hashes and converted coordinates from the [Conference150 v2 annotations](https://github.com/allenai/pdffigures2/tree/3d7ad46753d4a315cccd1c2bcab398380e88c534/evaluation/datasets/conference). The [dataset notes](history/figure-datasets.json) describe selection and conversion. PDF files are not redistributed; each paper retains its own terms.

- **Body** and **caption** match boxes independently. A match requires the same page and kind and intersection over union (IoU) of at least 0.5.
- **Paired** requires both boxes on a single prediction to meet the threshold for the same reference. Each metric uses maximum-cardinality one-to-one matching. Scoring does not fix or create associations.
- The report includes the assignments and counts candidates on annotated pages. Unmatched candidates are not automatically false positives: output can include real objects missing from the annotations. Passing IoU also does not guarantee that the crop includes every panel or label.

C–F have all informed revisions of this project, and Conference150 also appears in PDFFigures 2.0's evaluation. This is a regression benchmark, not independent evidence of generalization. It does not measure whole-document precision or recall, OCR, cell accuracy, rotated pages, or any task in Zotero. Fresh extraction timings include the local extractor, not download, scoring, model startup, or other tools' processing. Do not use the historical recordings to rank speed.

## What the archived comparisons show

The original C/D/E comparison scored 108 targets using the then-current Neo evaluator. It processed 34 complete PDFs per external tool but scored only the selected pages:

| Tool | Body matched | Paired |
| --- | ---: | ---: |
| Sunrich-HT/figure-extractor 0.4.0 | 89/108 | 82/108 |
| PDFFigures 2.0 `3d7ad46` | 100/108 | 94/108 |
| Neo generation 3 (historical native geometry replay) | 98/108 | 98/108 |

The original evaluator reserved overlapping regions; the standalone scorer assigns prediction objects. Keep the original scores with their protocol rather than interpreting a replay difference as a change in extraction. The [generation 4 completeness audit](history/local-rules-v4-completeness.json) separately tracked clipped labels, missing panels and captions misread from running text. Its reported 137/137 is a later result on those selected pairs, not a fresh head-to-head result. The [six-object API comparison](history/deepseek-ocr-api-comparison.json) uses approximate boxes on different PDFs and preserves earlier Docling, PDFFigures 2.0 and figure-extractor results. Do not combine the denominators.

The saved end-to-end Node run paired **122 of 137** targets: C 40/47, D 24/30, E 31/31, and F 27/29. For example, the Node run missed every annotated pair in `c-icml10_4`, while replaying the saved native geometry through the current rules passed all 47 C checks in Neo's historical scorer. These runs use different geometry inputs and scoring paths; do not substitute geometry-replay scores for CLI results.

Use PDFFigures 2.0 when a JVM is acceptable and you need an established scholarly extractor. The reason to use this project is deployment: the same TypeScript rules can run inside a PDF.js host or a local Node CLI, with no JVM, Python service, or models. For structured table cells or general document OCR, use a document parser. In a supplemental check on [OmniDocBench](https://arxiv.org/abs/2412.07626v1), `pdf-figures` found the two marked table captions but no body boxes, while Docling found both bodies. That page is not included in C–F.
