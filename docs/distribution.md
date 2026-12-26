# Distribution and local verification

GitHub carries the AGPL-3.0-only source, synthetic tests, benchmark tools and geometry-only statistics. It does not carry source PDFs, paper crops, binary models, browser release ZIPs or raw audit reports. Build and local custody outputs belong under `build/`. Do not commit PDFs or the `PaperVisualIndexV1` JSON from a real document: those results can contain excerpts.

## Get the public release inputs

Hugging Face dataset: `https://huggingface.co/datasets/<OWNER>/pdf-figures` (planned; no upload yet). Once published, run from this checkout on a machine with Bash, GNU coreutils and the `hf` CLI:

```sh
bash scripts/download-hf.sh OWNER/pdf-figures
(cd build/hf-public && sha256sum --strict --quiet -c SHA256SUMS.txt)
```

The download script refuses an existing destination. Pass a second argument to use another directory; set `HF_REVISION` to a published revision to pin it. The manifest checks the bytes received against the selected revision; it does not authenticate a publisher. The Dataset Card lists each split’s coverage and license, and `manifests/Modern-9.json` records the source, exact edition and rights for every included PDF. Other splits include permitted coordinate projections and source-only manifests, not the PDFs. An openly accessible PDF is not necessarily licensed for redistribution.

`artifacts/engine-browser.zip` is the browser runtime, without model weights. The matching source and build instructions are in this repository. Keep the engine directory intact when extracting it and check its digest before using it. The companion model record identifies the pinned XPI member and explains the difference between the upstream license declaration and the exact Q8 variant. Obtain the exact variant from the official Zotero Figure v1.0.9 release as described in the [quick start](../README.md#opt-in-detection-v430).

## Run portable checks and inspect a frozen release

```sh
npm ci
npm run build
node --test test/*.test.mjs benchmark/lab/score.test.mjs benchmark/zotero-figure/score/projection.test.mjs
node benchmark/lab/score.mjs benchmark/lab/fixture.json
```

The portable suite needs no external corpus. In the original workspace, `npm test -- 'test/*.test.mjs' 'benchmark/**/*.test.mjs'` runs every maintained test, including those that read the adjacent `figure-lab` receipts. The globs deliberately exclude `build/`, which also contains historical test sources that are kept for custody and are not runnable in place. The lab judge is independent of those receipts and accepts geometry through a separate [documented schema](lab.md).

Run the JavaScript and TypeScript lint gate with `npx --yes oxlint@1.99.0 --deny-warnings src test benchmark`. The included lint configuration limits exceptions to known legacy expressions and code loaded through Zotero entry points. It preserves the exact bytes required by frozen fingerprints.

The exact `npm run v43:verify` is an offline check with the original frozen `build/` hierarchy, adjacent lab vault and judge receipts, compiled modules, and pinned Node binary. The verifier binds some absolute paths inside the historical receipts; copying them elsewhere does not make the full check portable. The annotation projection can be regenerated separately from the unchanged local artifacts:

```sh
node benchmark/export-annotations.mjs build/annotations-export
```

Use a new output directory under an existing parent. The exporter verifies pinned JSON inputs, emits figures, tables and equation geometry with anonymous document aliases, and writes no PDF, crop, excerpt or local path. It is not a rerun of blind inference. See [benchmark verification](../benchmark/README.md#verify-frozen-local-evidence) for the read-only archive digest check and evidence boundaries.

Keep the restricted staging tree separate. A private HF repository is an access control, not a redistribution license. Do not upload uncertain material unless authorized; it can remain a local backup. Encrypted archives preserve local receipts byte-for-byte. Keep their decryption identity outside Git and the Hub.
