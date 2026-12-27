# Visual index reference

The opt-in v4.3.0 pipeline produces `PaperVisualIndexV1` for reader navigation. See the [README](../README.md) for model preparation, the CLI, Node integration and the browser `indexPdf` example. The default model-free CLI instead returns extraction records; it does not produce this index.

## Coordinates and fields

Index pages are **one-based**. Every box is `[left, top, right, bottom]` in points from the **unrotated CropBox's top-left corner**, including `UserUnit`. Apply each page's `rotation` separately when displaying it. This differs from extraction records, whose `pageIndex` is zero-based and whose rectangles use unrotated, bottom-left PDF user-space coordinates.

The index has `schemaVersion: "1.0"`, `docHash` (SHA-256 of the original PDF bytes), `engineVersion`, `pages` and `items`. Page entries contain `page`, `width`, `height` and `rotation`. Each item has:

- `id`, `kind` (`figure`, `table` or `equation`), `label` and one-based `page`;
- `subjectBox`, nullable `captionBox`, `captionText`, `footnoteBoxes` and `footnoteText`;
- `subpanels`, each with `label`, `box` and `captionText`;
- `mentions`, each with one-based `page`, `matchText`, `matchBox` and `contextSentence`;
- `confidence`, an evidence score rather than a probability, and `flags`.

A standalone subject has a null caption box. A caption with no located subject appears in extraction records but not as an index item. For a display equation, `subjectBox` excludes the printed number and `captionBox` locates that tag. Numbered examples have labels such as `Eq. (2.3)` or `式 (2.3)`; an unnumbered display has a null label and no linked references.

Use a mention's `matchBox` as the hover target and the destination item's `subjectBox` on its page for a preview. References to panels and numbered ranges link to parent items; multiple targets can share a range such as `Eqs. (1)–(3)`. Schemes, Extended Data and supplementary exhibits retain distinct identities. Missing or ambiguous targets are not linked. A match box uses text-run bounds, interpolated for a match inside a run. For a full-page figure with a repeated legend on the next page, `caption-continues` flags the added text while `captionBox` remains on the subject page.

The gallery filters uncaptioned author portraits beside wrapped biographies and avoids treating text-only equations as figures. Detection may downsample large embedded images in memory; it does not alter the input PDF or the resolution available to a separate crop operation. Extraction does not perform OCR or return table cells.

## Lifecycle and privacy

The Node `DetectionEngineV4.index(path)` caches versioned JSON in `build/v4/cache/` by default, keyed to the original PDF bytes. Replacing the bytes invalidates the entry even if the path is unchanged. Set `cacheDir: false` or use the CLI's `--pipeline v4 --index --no-cache` to skip cache reads and writes. The cache contains PDF text excerpts, not page images; keep it private. `analyze(path)` runs a fresh scan and returns both records and the index. Reuse an engine for successive documents and close it after scans finish.

Browser `indexPdf` makes a fresh index from a `Uint8Array` and preserves the caller's bytes. Its page callback supplies `{ page, totalPages, partialItems }`, including for empty pages. Append the page snapshots while scanning and replace them with the returned index: cross-page mentions, repeated labels and continued legends are finalized at the end. Pass an `AbortSignal` to cancel; the browser entry releases its workers even when interrupted during synchronous WASM inference.
