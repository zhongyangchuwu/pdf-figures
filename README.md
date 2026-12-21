# PDF Figures

Extract captioned figures and tables from scholarly PDFs on your machine. The TypeScript extraction engine is shared with [Zotero Neo](https://github.com/zhongyangchuwu/Zotero-Neo), but the Node CLI does not require Zotero.

A bitmap embedded in a PDF may be only one panel of a figure. This extractor pairs the caption with the surrounding figure or table and returns both bounds, including when the body is drawn with vectors or text. Use it for in-reader navigation or to crop the source page yourself. In Zotero Neo it reuses the application's PDF.js; the Node CLI runs locally without a JVM, Python service, or model downloads.

See the [figure and table benchmark](benchmark/README.md) for reproducible comparisons, known failure cases, and archived results from other extractors.

## Run the CLI

Use Node.js 24 or newer:

```bash
git clone https://github.com/zhongyangchuwu/pdf-figures.git
cd pdf-figures
npm ci
npm run build
node dist/cli.js paper.pdf > figures.json
```

The CLI writes a JSON array to stdout. Each item has a `kind` (`figure` or `table`), a `label`, a zero-based `pageIndex`, a `caption` with `text` and `rect`, and a `body`. A body has an enclosing `rect`, the separate member rectangles in `rects`, and any associated `text`. If only the caption can be located, `body` is `null`. Rectangles use unrotated PDF user-space coordinates `[left, bottom, right, top]`.

Input is a local PDF with an extractable text layer. The extractor does not run OCR, render image crops, or return table cells.

## Use it from JavaScript

- `@zotero-neo/pdf-figures`: `extractPageFigures(page)` accepts a page whose text and graphic bounds are already available.
- `@zotero-neo/pdf-figures/node`: `extractPdfFigures(path, { signal })` reads the PDF and supports cancellation. The options argument is optional.

The package is not published to npm. To use it in another project, build it, run `npm pack`, and install the resulting archive. Run `npm test` to build and exercise the CLI against a generated PDF.

## License

[AGPL-3.0-only](LICENSE). The initial source came from [Zotero Neo at `121c94c4`](https://github.com/zhongyangchuwu/Zotero-Neo/tree/121c94c4afd14a3ddb06635d6664883a9e3b4b7f/packages/pdf-figures), where the original history and attribution are recorded.
