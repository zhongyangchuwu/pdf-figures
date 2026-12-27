#!/usr/bin/env python3
"""Compare one cold official run with one cold observed run from the native-menu runner."""

import argparse
import hashlib
import json
import math
from pathlib import Path, PurePosixPath

RESULT_FIELDS = ("id", "imageFile", "rect", "pageIndex", "kind", "tag", "comment")


def require(condition, message):
    if not condition:
        raise ValueError(message)


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def single_cold_output(run):
    receipt = read_json(run / "first.json")
    require(receipt["phase"] == "first" and receipt["status"] == "ok", "unsuccessful first phase")
    output, = receipt["outputs"]
    manifest_path = run / output["manifest"]
    manifest = read_json(manifest_path)
    require(manifest["attachmentKey"] == output["attachmentKey"] and
            manifest["libraryID"] == output["libraryID"], "incorrect native manifest owner")
    records = {record["id"]: record for record in manifest["results"]}
    require(len(records) == len(manifest["results"]) == receipt["results"] and records,
            "the smoke requires at least one distinct native PNG and an exact result count")
    return output, manifest_path.parent, manifest["analysisIdentity"], records


def png(directory, filename):
    data = (directory / filename).read_bytes()
    require(data.startswith(b"\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR") and len(data) > 33,
            f"missing valid PNG header: {filename}")
    width = int.from_bytes(data[16:20], "big")
    height = int.from_bytes(data[20:24], "big")
    require(width > 0 and height > 0, f"invalid dimensions: {filename}")
    return hashlib.sha256(data).hexdigest(), len(data), (width, height)


def valid_rect(rect):
    return (len(rect) == 4 and all(math.isfinite(x) for x in rect) and
            rect[0] < rect[2] and rect[1] < rect[3])


def compare(reference_run, traced_run):
    ref, ref_dir, ref_identity, ref_records = single_cold_output(reference_run)
    traced, traced_dir, traced_identity, traced_records = single_cold_output(traced_run)
    require((ref["id"], ref["sha256"], ref["page_count"]) ==
            (traced["id"], traced["sha256"], traced["page_count"]), "different input PDF")
    require(ref_identity == traced_identity, "different model/analysis/preview identity")
    require(ref_records == traced_records, "native results differ between official and observed runs")

    events = read_json(traced_run / "first.trace.json")
    require(events and all(e["schemaVersion"] == 1 for e in events), "invalid trace schema")
    require(not any(e["type"] == "trace-error" for e in events), "observer reported a trace error")
    require(events[0]["type"] == "batch-start" and events[-1]["type"] == "batch-finish" and
            events[0]["action"] == events[-1]["action"] == "analyze" and
            events[0]["batchId"] is not None and
            all(e["batchId"] == events[0]["batchId"] for e in events), "trace does not enclose one batch")
    pages = [e for e in events if e["type"] == "page"]
    page_count = traced["page_count"]
    require(sorted(p["pageIndex"] for p in pages) == list(range(page_count)), "incomplete trace page coverage")
    require(all(p["status"] in ("analyzed", "skipped") and
                p["attachmentKey"] == traced["attachmentKey"] and p["libraryID"] == traced["libraryID"]
                and not p["unboundResultIds"] for p in pages), "failed page or trace manifest binding")
    region_by_id = {r["id"]: r for page in pages for r in page["regions"]}

    counts = {"selectedFigureCaptions": 0, "selectedTableCaptions": 0, "crossPageCaptions": 0, "tableFootnotes": 0}
    png_hashes = {}
    for page in pages:
        require(valid_rect(page["pdfViewBox"]), "invalid native PDF view box")
        for decision in page["decisions"]:
            result = decision["result"]
            if result is None:
                require(decision["status"] == "duplicate", "cold selection without native PNG or duplicate evidence")
                continue
            require(decision["status"] == "committed", "cold native result did not write its render buffer")
            result_id = result["id"]
            require(result_id not in png_hashes and result_id == decision["nativeId"], "ambiguous native result identity")
            expected = traced_records[result_id]
            require(all(expected[field] == result[field] for field in RESULT_FIELDS), "trace result differs from native manifest")
            require(result["pageIndex"] == page["pageIndex"] and result["kind"] == decision["kind"],
                    "trace page or kind differs from native manifest")
            image_file = f"images/{result_id}.png"
            runtime_path = PurePosixPath("/run/data/zotero-figure/results", str(traced["libraryID"]),
                                         traced["attachmentKey"], image_file)
            require(image_file == result["imageFile"] and PurePosixPath(result["imagePath"]) == runtime_path,
                    "trace did not use the native PNG path")
            traced_png = png(traced_dir, image_file)
            require(traced_png == png(ref_dir, image_file), f"PNG bytes differ: {result_id}")
            png_hashes[result_id] = traced_png[0]
            require(decision["writtenImage"] ==
                    {"resultId": result_id, "imageFile": image_file, "byteLength": traced_png[1]}, "wrong PNG write receipt")

            subject = decision["subject"]
            caption = decision["caption"]
            footnote = decision["footnote"]
            for region in (subject, caption, footnote):
                if region is not None:
                    require(valid_rect(region["rect"]) and region_by_id[region["id"]] == region,
                            "selected endpoint differs from native detection region")
            require(subject["pageIndex"] == page["pageIndex"], "wrong native subject page")
            require(decision["detectedCrop"] == decision["renderCrop"] ==
                    {"pageIndex": page["pageIndex"], "rect": result["rect"]}, "clean run crop differs from native crop")
            raster = decision["raster"]
            x0, y0, x1, y1 = raster["pixelBounds"]
            require(valid_rect(raster["clippedPdfRect"]) and (x1 - x0, y1 - y0) == traced_png[2],
                    "PNG raster bounds differ from the native render receipt")
            if caption:
                if caption["pageIndex"] != page["pageIndex"]:
                    require(caption["pageIndex"] == page["pageIndex"] + 1 and decision["kind"] == "figure",
                            "unexpected cross-page association")
                    counts["crossPageCaptions"] += 1
                if decision["kind"] in ("figure", "table"):
                    counts["selected" + decision["kind"].capitalize() + "Captions"] += 1
            if footnote:
                require(decision["kind"] == "table" and footnote["pageIndex"] == page["pageIndex"],
                        "unexpected native footnote attachment")
                counts["tableFootnotes"] += 1

    require(png_hashes.keys() == traced_records.keys(), "some native PNGs have no traced endpoints")
    require(counts["selectedFigureCaptions"] + counts["selectedTableCaptions"] > 0,
            "the smoke exercised no actual figure/table and caption output")
    return {"status": "matched", "pages": page_count, "pngSha256": png_hashes, **counts}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("official_run", type=Path)
    parser.add_argument("observed_run", type=Path)
    args = parser.parse_args()
    print(json.dumps(compare(args.official_run, args.observed_run), indent=2, sort_keys=True))


if __name__ == "__main__":
    main()
