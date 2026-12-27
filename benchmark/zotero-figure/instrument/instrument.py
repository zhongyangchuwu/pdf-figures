#!/usr/bin/env python3
"""Instrument only the released Zotero Figure 1.0.9 XPI; never rebuild it from TS."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile

XPI_SHA = "14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9"
SOURCE_COMMIT = "fbe584191491ee6a79e753312d31e1a0d1b7af2a"
BUNDLE = "chrome/content/scripts/zoterofigure.js"
WORKER = "chrome/content/mupdf-worker.js"
MODEL = (
    "chrome/content/models/darknoah99/DocLayout-YOLO-DocStructBench-onnx/"
    "doclayout-yolo-docstructbench-q8-6c25a56c.onnx"
)
MEMBER_SHA = {
    BUNDLE: "5852c3ea31c1ebcbd06de3f27f09321b6130891821a4fb331344b86f3f99ad3b",
    WORKER: "3afc05a6eb1b12b832b97fde436b6e2d5edfbf81218587b3cf4cef6580d7e023",
    MODEL: "6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac",
}


def sha(data):
    return hashlib.sha256(data).hexdigest()


def edit(source, hook, before, after):
    count = source.count(before)
    if count != 1:
        raise ValueError(f"{hook}: expected one pinned anchor, found {count}")
    return source.replace(before, after, 1)


def bundle(source, observer):
    operations = [
        ("observer",
         "  // src/features/library/figureBatchController.ts",
         observer + "\n  // src/features/library/figureBatchController.ts"),
        ("export observer",
         "    registry[config.addonInstance] = addon;",
         "    registry[config.addonInstance] = addon;\n"
         '    addon.api.benchmarkTrace = Object.freeze({ schemaVersion: 1, drain: () => zfEvents.splice(0) });'),
        ("batch start",
         "      try {\n        const selectedItems = getSelectedItems();",
         "      try {\n        zfObserve('batch start', () => zfStartBatch(action));\n"
         "        const selectedItems = getSelectedItems();"),
        ("batch no PDF",
         "        if (attachments.length === 0) {\n          popup.changeLine({",
         "        if (attachments.length === 0) {\n"
         "          zfObserve('batch no PDF', () => zfEmit('batch-outcome', { status: 'no-pdf' }));\n"
         "          popup.changeLine({"),
        ("batch analysis start",
         "          try {\n            const summary = await this.layoutAnalyzer.analyzeAttachment(",
         "          try {\n"
         "            zfObserve('attachment start', () => zfEmit('attachment-start', zfAttachment(attachment)));\n"
         "            const summary = await this.layoutAnalyzer.analyzeAttachment("),
        ("batch analysis success",
         "            totals.succeeded++;\n          } catch (error) {",
         "            totals.succeeded++;\n"
         "            zfObserve('attachment success', () => zfEmit('attachment-finish', { ...zfAttachment(attachment),\n"
         "              status: 'completed', summary, resultCount: results.length }));\n"
         "          } catch (error) {\n"
         "            zfObserve('attachment failure', () => zfEmit('attachment-finish', { ...zfAttachment(attachment),\n"
         "              status: controller.signal.aborted || isCancellationError(error) ? 'aborted' : 'failed', error: String(error) }));"),
        ("batch completion totals",
         '        popup.changeLine({\n          progress: 100,\n          text: getString("batch-progress-done", {',
         "        zfObserve('batch outcome', () => zfEmit('batch-outcome', { status: 'completed', totals }));\n"
         '        popup.changeLine({\n          progress: 100,\n          text: getString("batch-progress-done", {'),
        ("batch finalization",
         "      } finally {\n        if (this.runController === controller)",
         "      } finally {\n        zfObserve('batch finish', () => zfFinishBatch(action));\n"
         "        if (this.runController === controller)"),
        ("layout start",
         "  function matchPageLayout(page) {",
         "  function matchPageLayout(page) {\n    zfObserve('layout start', () => zfBeginLayout(page));"),
        ("caption proposal provenance",
         "      return number ? [{ ...caption2, comment, number }] : [];",
         "      if (!number) return [];\n"
         "      const proposal = { ...caption2, comment, number };\n"
         "      zfObserve('caption proposal', () => zfCopyRegion(caption2, proposal));\n"
         "      return [proposal];"),
        ("native layout result",
         "    return { candidates, figureForNextCaption, captionForPreviousFigure };",
         "    const matches = { candidates, figureForNextCaption, captionForPreviousFigure };\n"
         "    zfObserve('layout provenance', () => {\n"
         "      if (figureForNextCaption) zfCopyRegion(figure, figureForNextCaption);\n"
         "      if (captionForPreviousFigure) zfCopyRegion(caption, captionForPreviousFigure);\n"
         "      zfEndLayout(page, matches);\n"
         "    });\n    return matches;"),
        ("cross-page selection",
         '    return {\n      comment: caption.comment,\n      pageIndex,\n      rect: figure.rect,\n      tag: `Figure ${caption.number}`\n    };',
         '    const selection = {\n      comment: caption.comment,\n      pageIndex,\n      rect: figure.rect,\n      tag: `Figure ${caption.number}`\n    };\n'
         "    zfObserve('cross-page selection', () => zfSelected(selection, 'figure', figure, caption));\n"
         "    return selection;"),
        ("subject geometry",
         "      const captionIndex = findClosestCaption(",
         "      zfObserve('subject region', () => zfSubject(page, element, subject));\n"
         "      const captionIndex = findClosestCaption("),
        ("no native caption",
         "      if (captionIndex === void 0)\n        continue;\n      const caption = captions[captionIndex];",
         "      if (captionIndex === void 0) {\n"
         "        zfObserve('no caption', () => zfRejected(page, 'no-local-caption', subjectType, element));\n"
         "        continue;\n      }\n      const caption = captions[captionIndex];"),
        ("footnote provenance",
         '      let comment = caption.text;\n      if (subjectType === "table") {',
         '      let comment = caption.text;\n      let observedFootnote;\n      if (subjectType === "table") {'),
        ("chosen footnote",
         "          const footnote = footnotes[footnoteIndex];",
         "          const footnote = footnotes[footnoteIndex];\n          observedFootnote = footnote;"),
        ("small empty candidate",
         "      if (!comment && rect[2] - rect[0] < 30)\n        continue;",
         "      if (!comment && rect[2] - rect[0] < 30) {\n"
         "        zfObserve('small empty candidate', () => zfRejected(page, 'empty-comment-small-crop',\n"
         "          subjectType, element, caption, observedFootnote));\n        continue;\n      }"),
        ("same-page selection",
         '        tag: `${capitalize(subjectType)} ${caption.number}`.trim()\n      });',
         '        tag: `${capitalize(subjectType)} ${caption.number}`.trim()\n      });\n'
         "      zfObserve('same-page selection', () => zfSelected(candidates[candidates.length - 1],\n"
         "        subjectType, element, caption, observedFootnote));"),
        ("formula subject",
         "      const captionIndex = findClosestFormulaCaption(",
         "      zfObserve('formula region', () => zfSubject(page, element, subject));\n"
         "      const captionIndex = findClosestFormulaCaption("),
        ("formula selection",
         '        tag: `Formula ${caption?.number ?? ""}`.trim()\n      });',
         '        tag: `Formula ${caption?.number ?? ""}`.trim()\n      });\n'
         "      zfObserve('formula selection', () => zfSelected(candidates[candidates.length - 1], 'formula', element, caption));"),
        ("text detector geometry",
         '      return {\n        bottom,\n        left,\n        number: text2.match(/\\d+/)?.[0] ?? "",\n        right,\n        text: text2,\n        top\n      };',
         '      const region = {\n        bottom,\n        left,\n        number: text2.match(/\\d+/)?.[0] ?? "",\n        right,\n        text: text2,\n        top\n      };\n'
         "      zfObserve('text region', () => zfTextRegion(page, element, [left, bottom, right, top], region));\n"
         "      return region;"),
        ("opened document",
         "      telemetry.setTotalPages(totalPages);",
         "      telemetry.setTotalPages(totalPages);\n"
         "      zfObserve('opened document', () => zfEmit('attachment-open', { ...zfAttachment(attachment), pageCount: totalPages }));"),
        ("page data failure",
         "            const page = await pdfDocument.getPageData(\n              pageIndex,\n              operationSignal\n            );",
         "            let page;\n            try {\n"
         "              page = await pdfDocument.getPageData(pageIndex, operationSignal);\n"
         "            } catch (error) {\n"
         "              zfObserve('page data failure', () => zfEmit('page', { ...zfAttachment(attachment), pageIndex,\n"
         "                status: isCancellationError(error) ? 'aborted' : 'failed', reason: 'page-data',\n"
         "                error: String(error), pdfViewBox: null, detectionRan: false, decisions: [], regions: [], localRejections: [] }));\n"
         "              throw error;\n            }"),
        ("page observation start",
         "      try {\n        const admitted = pageMayContainFigures(page.chars);",
         "      const tracePage = { pageIndex: page.pageIndex, pdfViewBox: [...page.viewBox],\n"
         "        pageBounds: [...page.pageBounds], pageToPdf: [...page.pageToPdf], status: 'failed',\n"
         "        reason: null, admitted: null, detectionRan: false, decisions: [], regions: [],\n"
         "        localRejections: [], unboundResultIds: [], cache: null };\n"
         "      try {\n        const admitted = pageMayContainFigures(page.chars);\n"
         "        tracePage.admitted = admitted;"),
        ("native page admission",
         "        publishCaption(matches?.captionForPreviousFigure);",
         "        if (matches) zfObserve('admitted layout', () => zfUseMatches(tracePage, matches));\n"
         "        publishCaption(matches?.captionForPreviousFigure);"),
        ("unavailable adjacent page",
         "          if (caption === CAPTION_PAGE_UNAVAILABLE)\n            return telemetry.fail();",
         "          if (caption === CAPTION_PAGE_UNAVAILABLE) {\n"
         "            tracePage.reason = 'adjacent-caption-page-unavailable';\n"
         "            return telemetry.fail();\n          }"),
        ("adjacent association input",
         "            paired = matchAdjacentFigureCaption(",
         "            zfObserve('adjacent layout', () => zfUseMatches(tracePage, matches));\n"
         "            paired = matchAdjacentFigureCaption("),
        ("actual chosen candidates",
         "          if (!admitted && !paired)\n            return void 0;\n        }",
         "          if (!admitted && !paired) {\n"
         "            tracePage.status = 'skipped';\n            tracePage.reason = 'page-text-admission';\n"
         "            return void 0;\n          }\n        }\n"
         "        zfObserve('selected candidates', () => zfPlan(tracePage, candidates));"),
        ("actual cache decision",
         "        timings.cacheLookupMs = Date.now() - cacheLookupStartedAt;",
         "        timings.cacheLookupMs = Date.now() - cacheLookupStartedAt;\n"
         "        tracePage.cache = reusableResults ? (reusableResults.length ? 'png-hit' : 'empty-hit') : 'miss';"),
        ("actual render plan",
         "            const rendered = await this.renderResultImages(",
         "            zfObserve('before region render', () => zfRenderPlan(tracePage, renderCandidates));\n"
         "            const rendered = await this.renderResultImages("),
        ("raster receipt",
         "            resultImages = rendered.images;",
         "            resultImages = rendered.images;\n"
         "            zfObserve('region raster', () => zfRendered(tracePage, resultImages));"),
        ("worker receipt handoff",
         "      if (rendered.images.length !== rects.length) {",
         "      zfObserve('MuPDF raster receipt', () => zfRenderTrace.set(rendered.images, rendered.benchmarkTraceRaster));\n"
         "      if (rendered.images.length !== rects.length) {"),
        ("PNG file write association",
         "          await this.writeImage(item, result, image);\n        } finally {\n          timings.imageWriteMs",
         "          await this.writeImage(item, result, image);\n"
         "          zfObserve('PNG write', () => zfWritten(result, image));\n"
         "        } finally {\n          timings.imageWriteMs"),
        ("committed image bindings",
         "        resultImages = [];\n        if (syncAnnotations) {",
         "        zfObserve('stored PNGs', () => zfStored(tracePage, stored, reusableResults));\n"
         "        resultImages = [];\n        if (syncAnnotations) {"),
        ("analyzed page exit",
         "        return telemetry.succeed(",
         "        tracePage.status = 'analyzed';\n        return telemetry.succeed("),
        ("failed page exit",
         "      } catch (error) {\n        if (isCancellationError(error))\n          throw error;\n        if (workerPool.isDisposed)",
         "      } catch (error) {\n"
         "        zfObserve('analysis page error', () => {\n"
         "          tracePage.status = isCancellationError(error) ? 'aborted' : 'failed';\n"
         "          tracePage.reason = 'page-exception';\n          tracePage.error = String(error);\n        });\n"
         "        if (isCancellationError(error))\n          throw error;\n        if (workerPool.isDisposed)"),
        ("page observation emission",
         "        return telemetry.fail();\n      }\n    }\n    async detectPageLayout(",
         "        return telemetry.fail();\n      } finally {\n"
         "        zfObserve('page receipt', () => zfEmit('page', { ...zfAttachment(attachment), ...tracePage }));\n"
         "      }\n    }\n    async detectPageLayout("),
    ]
    for hook, before, after in operations:
        source = edit(source, hook, before, after)
    return source


def worker(source):
    operations = [
        ("raster list", "  const images = [];", "  const images = [];\n  const benchmarkTraceRaster = [];"),
        ("raster actual geometry", "        images.push(image);",
         "        images.push(image);\n"
         "        benchmarkTraceRaster.push({\n"
         "          clippedPdfRect: transformRect(pageRect, geometry.pageToPdf),\n"
         "          pixelBounds: [...bbox], scale,\n"
         "        });"),
        ("raster response", "result: { encodeMs, images, maxScale, pixelCount, renderMs },",
         "result: { encodeMs, images, maxScale, pixelCount, renderMs, benchmarkTraceRaster },"),
    ]
    for hook, before, after in operations:
        source = edit(source, hook, before, after)
    return source


def instrument(source, output):
    source_bytes = source.read_bytes()
    if sha(source_bytes) != XPI_SHA:
        raise ValueError("input is not the official pinned Zotero Figure 1.0.9 XPI")
    observer = Path(__file__).with_name("observe.js").read_text(encoding="utf-8")
    with ZipFile(source) as original:
        members = original.infolist()
        names = [member.filename for member in members]
        if len(names) != len(set(names)):
            raise ValueError("duplicate XPI entry")
        manifest = json.loads(original.read("manifest.json"))
        if manifest["version"] != "1.0.9":
            raise ValueError("unexpected XPI manifest version")
        replacements = {}
        for name, expected in MEMBER_SHA.items():
            original_bytes = original.read(name)
            if sha(original_bytes) != expected:
                raise ValueError(f"unexpected XPI member: {name}")
            if name == BUNDLE:
                replacements[name] = bundle(original_bytes.decode(), observer).encode()
            if name == WORKER:
                replacements[name] = worker(original_bytes.decode()).encode()
        with ZipFile(output, "x") as instrumented:
            instrumented.comment = original.comment
            for member in members:
                name = member.filename
                payload = replacements[name] if name in replacements else original.read(member)
                instrumented.writestr(member, payload)
    return {
        "upstreamVersion": "1.0.9",
        "sourceCommit": SOURCE_COMMIT,
        "upstreamPackageSha256": XPI_SHA,
        "instrumentedPackageSha256": sha(output.read_bytes()),
        "modelSha256": MEMBER_SHA[MODEL],
        "changedMembers": {
            name: {"before": MEMBER_SHA[name], "after": sha(payload)}
            for name, payload in replacements.items()
        },
    }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("official_xpi", type=Path)
    parser.add_argument("instrumented_xpi", type=Path)
    args = parser.parse_args()
    receipt = instrument(args.official_xpi, args.instrumented_xpi)
    print(json.dumps(receipt, indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
