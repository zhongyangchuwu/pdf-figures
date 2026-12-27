# PDF Figures

Extract captioned figures and tables from scholarly PDFs on your machine. The TypeScript extraction engine is shared with [Zotero Neo](https://github.com/zhongyangchuwu/Zotero-Neo), but the Node CLI does not require Zotero.

A bitmap embedded in a PDF may be only one panel of a figure. This extractor pairs the caption with the surrounding figure or table and returns both bounds, including when the body is drawn with vectors or text. Use it for in-reader navigation or to crop the source page yourself. In Zotero Neo it reuses the application's PDF.js. The default Node CLI runs locally without Python or model weights.

When native horizontal rules and repeated rows identify a table, the extractor uses the outer rules to keep nearby prose out of the body. It can also include a centered final panel when the panel labels and caption identify one complete figure. It leaves uncertain continuations separate.

The default TypeScript pipeline is model-free. The opt-in v4.3.0 pipeline adds local ONNX detection and a reader-oriented index. See the [benchmark](benchmark/README.md), [visual index reference](docs/visual-index.md), [figure lab](docs/lab.md), and [distribution guide](docs/distribution.md).

## Run the CLI

Use Node.js 24 or newer:

```bash
git clone --branch release/pdf-figures-v4.3 https://github.com/zhongyangchuwu/pdf-figures.git
cd pdf-figures
npm ci
npm run build
node dist/cli.js paper.pdf > figures.json
```

The CLI writes a JSON array to stdout. Each item has a `kind` (`figure` or `table`), a `label`, a zero-based `pageIndex`, a `caption` with `text` and `rect`, and a `body`. A body has an enclosing `rect`, the separate member rectangles in `rects`, and any associated `text`. If only the caption can be located, `body` is `null`. Rectangles use unrotated PDF user-space coordinates `[left, bottom, right, top]`.

Input is a local PDF with an extractable text layer. The extractor does not run OCR, render image crops, or return table cells.

### Opt-in detection v4.3.0

The v4 CPU engine uses PDF.js Canvas and ONNX Runtime locally. It does not run Python, Poppler, or a remote service. After building, obtain the unmodified [Zotero Figure v1.0.9 XPI](https://github.com/MuiseDestiny/zotero-figure/releases/tag/v1.0.9) and prepare its pinned DocLayout-YOLO Q8 weights:

```bash
npm run v4:prepare -- zotero-figure-v1.0.9.xpi
node dist/cli.js --pipeline v4 paper.pdf > figures.json
node dist/cli.js --pipeline v4 --index paper.pdf > index.json
```

Preparation verifies the XPI SHA-256 `14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9` and the extracted Q8 model SHA-256 `6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac`, then writes `build/v4/vision/model.onnx`. `--model model.onnx` selects another copy of those exact weights. The default CLI does not load a model. The earlier Python detector is a historical benchmark, not a CLI mode.

The [DocLayout-YOLO ONNX model card](https://huggingface.co/darknoah99/DocLayout-YOLO-DocStructBench-onnx) declares Apache-2.0; the [upstream DocLayout-YOLO code](https://github.com/opendatalab/DocLayout-YOLO) is AGPL-3.0. Neither statement establishes an explicit grant for this exact quantized XPI variant. Keep the weights private or obtain them from the official Zotero Figure v1.0.9 distribution; do not assume they may be redistributed.

The opt-in output adds `caption.parts` for grouped captions and `subpanels` for figures. Aligned panels with one caption share a parent crop. A panel without a printed key has no inferred letter. Tables include a unit printed directly above the top rule; `footnotes` keeps notes below the table separate from `body`.

`--index` returns `PaperVisualIndexV1` instead of evaluation records. Its pages, boxes, references, equations, caching and privacy considerations are described in the [visual index reference](docs/visual-index.md).

## Use it from JavaScript

- `@zotero-neo/pdf-figures`: `extractPageFigures(page)` accepts a page whose text and graphic bounds are already available.
- `@zotero-neo/pdf-figures/node`: `extractPdfFigures(path, { signal })` reads the PDF and supports cancellation. The options argument is optional.
- `@zotero-neo/pdf-figures/v4/node`: create `new DetectionEngineV4({ modelPath, cacheDir })`, call `await engine.index(path)` for a cached index or `await engine.analyze(path)` for fresh `{ records, index }`. Reuse one engine for successive papers and `await engine.close()` in `finally`.
- `@zotero-neo/pdf-figures/v4`: in a reader, call `await createWasmDetector(modelBytes, localWasmDirectoryURL)` with the local WASM asset directory ending in `/`. Pass that detector, the host's PDF.js document, its `OPS`, and the lowercase hex SHA-256 of the PDF to `await analyzeDocument(pdf, OPS, detector, docHash)`. The host retains the document. Call `await detector.release()` after the last scan. Use a secure context allowing WebAssembly and local module loading; keep the ONNX Runtime JS and WASM versions together. No Node bindings are used by this entry.

For example, after installing the packed archive and preparing the model:

```js
import { DetectionEngineV4 } from '@zotero-neo/pdf-figures/v4/node';

const engine = new DetectionEngineV4({ modelPath: 'build/v4/vision/model.onnx' });
try {
  const index = await engine.index('paper.pdf');
  console.log(index.items);
} finally {
  await engine.close();
}
```

The v4 CLI uses packaged font outlines without registering the system font library. For the same memory profile in a dedicated Node process, set `DISABLE_SYSTEM_FONTS_LOAD=1` **before** importing PDF.js or the engine. The library does not change the host process's font settings.

### Reader package (no Node at runtime)

Run `npm run v43:browser`. Extract `build/v43/engine-browser.zip` into the reader's local resources, keeping the `engine-browser/` directory intact. Supply the pinned `.onnx` file separately. In a secure document that allows local `fetch`, ES modules, module workers and WebAssembly:

```js
import { indexPdf } from './engine-browser/v4/browser.js';

export function scan(bytes, signal, onProgress) {
  return indexPdf(bytes, {
    modelUrl: new URL('./model.onnx', import.meta.url),
    wasmUrl: new URL('./engine-browser/ort/ort-wasm-simd-threaded.wasm', import.meta.url),
    concurrency: 2, warmUp: true,
    signal, onProgress,
  });
}
```

`modelUrl` can point to the model beside your application or to a custom URL accessible to its worker. If it is cross-origin, the server must permit that fetch. The browser checks the same pinned model SHA-256 as the Node engine.

Pass a `Uint8Array`; the caller keeps its bytes. Each page, even an empty one, produces `{ page, totalPages, partialItems }`. Append these per-page snapshots, then replace them with the returned index for final mentions, repeated labels and continued legends. Abort the associated `AbortController` to stop the scan. `indexPdf` owns the PDF and inference workers, rejects with the caller's abort reason and releases the workers even during a synchronous WASM run.

`concurrency` sets the maximum number of threads in a single ONNX session, not the number of sessions or pages. The default is `1`; `2` requires cross-origin isolation and shared memory, otherwise the engine uses one thread. `warmUp` defaults to `true` and opens the model alongside the PDF, without a dummy forward. Set it to `false` to wait for the PDF to open first. The bundled loader caps linear memory at 2,141 WASM pages (133.8125 MiB). An external `wasmModuleUrl` replaces that loader.

For Zotero-Neo-reader, run `npm run engine:replace -- ../pdf-figures/build/v43/engine-browser.zip <verified-sha256>` in the reader checkout, then rebuild the add-on. A host supplying its own detector to `analyzeDocument` controls its own session and prefetch. Replacing the engine ZIP alone does not change the host's thread setting.

For the original local release workspace, `npm run v43:verify` re-scores frozen results and checks archives and audit artifacts without re-running blind inference. It needs the original pinned Node 26.15.1 binary, compiled tree and local evidence; a fresh checkout is not enough. See [benchmark verification](benchmark/README.md#verify-frozen-local-evidence).

| Dataset | Frozen result | Scope |
| --- | --- | --- |
| Dev47 | 47/47 and 39/47 pairs at IoU .50/.75 | 33 complete pages across 17 development papers |
| Dev30 | 16/16 substantive crops usable | 30 sampled pages; crop audit, not IoU |
| Blind-1 | 143/148 and 131/148 pairs at .50/.75 | 62 papers, 2,672 pages; frozen regression |
| Blind-2 | v4.1 only: primary N/A; auxiliary 6/6; independent 37/42 and 30/42 pairs at .50/.75 | 3 papers, 38 pages; agent labels without human review |
| Modern-9 | 27/27 multi-panel parents, 87/87 components covered, 0/11 portraits emitted | 9 papers, 184 pages; selected regional controls |

The [benchmark protocol](benchmark/README.md#v430-results-and-scope) gives the denominators, evidence boundaries and verification commands.

The package is not published to npm. To use it in another project, build it, run `npm pack`, and install the archive. Evaluation corpora and experiment archives stay local. The repository provides [anonymous results, evaluation tools and source manifests](benchmark/README.md).

## License

[AGPL-3.0-only](LICENSE). The initial source came from [Zotero Neo at `121c94c4`](https://github.com/zhongyangchuwu/Zotero-Neo/tree/121c94c4afd14a3ddb06635d6664883a9e3b4b7f/packages/pdf-figures), where the original history and attribution are recorded.
