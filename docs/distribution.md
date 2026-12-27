# Distribution and local verification

GitHub carries the AGPL-3.0-only source, synthetic tests, benchmark tools and geometry-only statistics. It does not carry source PDFs, paper crops, binary models, browser release ZIPs or raw audit reports. Build and local custody outputs belong under `build/`. Do not commit PDFs or the `PaperVisualIndexV1` JSON from a real document: those results can contain excerpts.

## Local inputs

Evaluation corpora, experiment archives and raw audit reports stay local. The repository contains [anonymous statistics and scoring tools](../benchmark/README.md) and [source manifests](../benchmark/history/) for the conference-paper benchmark. An openly accessible PDF is not necessarily licensed for redistribution.

Run `npm run v43:browser` to build `build/v43/engine-browser.zip` without weights. Prepare the exact Q8 model from the official Zotero Figure v1.0.9 XPI using `npm run v4:prepare -- zotero-figure-v1.0.9.xpi`. The script checks the archive and model SHA-256. Use `--model` or `modelPath` for another local copy, or `modelUrl` for a browser-accessible copy. See the [quick start](../README.md#opt-in-detection-v430) for upstream provenance and use.

## Run portable checks and inspect a frozen release

```sh
npm ci
npm test
node benchmark/lab/score.mjs benchmark/lab/fixture.json
```

`npm test` builds the package and runs the engine and portable benchmark tests in a clean checkout. In the original workspace it also runs the receipt-bound synthetic benchmark tests. It never discovers archived test sources under `build/`. The lab judge is independent of the receipts and accepts geometry through a [documented schema](lab.md).

Run the JavaScript and TypeScript lint gate with `npx --yes oxlint@1.99.0 --deny-warnings src test benchmark`. The included lint configuration limits exceptions to known legacy expressions and code loaded through Zotero entry points. It preserves the exact bytes required by frozen fingerprints.

The exact `npm run v43:verify` is an offline check with the original frozen `build/` hierarchy, adjacent lab vault and judge receipts, compiled modules, and pinned Node binary. It uses Bubblewrap on Linux to give the sealed verifier a read-only view of the original package manifest, without changing any receipts or build files. Some receipts bind absolute paths, so copying them elsewhere does not make this check portable. To regenerate the anonymous annotation projection from the unchanged local artifacts:

```sh
node benchmark/export-annotations.mjs build/annotations-export
```

Use a new output directory under an existing parent. The exporter verifies pinned JSON inputs, emits figures, tables and equation geometry with anonymous document aliases, and writes no PDF, crop, excerpt or local path. It is not a rerun of blind inference. See [benchmark verification](../benchmark/README.md#verify-frozen-local-evidence) for the read-only archive digest check and evidence boundaries.
