"""CPU-only visual candidates from the pinned Zotero Figure v1.0.9 weights."""

import argparse
from dataclasses import dataclass
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
from time import perf_counter
from zipfile import ZipFile


PROJECT = Path(__file__).resolve().parents[2]
BUILD = PROJECT / "build/v3/vision"
DEFAULT_XPI = PROJECT / "build/zotero-figure/run/assets/zotero-figure-v1.0.9.xpi"
DEFAULT_MODEL = BUILD / "model.onnx"
XPI_SHA = "14a1f9b2bc6ac9aae6038b3707b3c51fdea08e757ce91f2160fd26cce68f58f9"
MODEL_SHA = "6c25a56caf796a074e26def15eea9018686836155fd9e15e5e0950e9c08a4cac"
MODEL_MEMBER = ("chrome/content/models/darknoah99/DocLayout-YOLO-DocStructBench-onnx/"
                "doclayout-yolo-docstructbench-q8-6c25a56c.onnx")
REVISION = "poppler640-square-bicubic-rgb-v1"
SIZE = 640
# The remaining graph classes compete in argmax, but do not emit exhibit candidates.
CLASSES = {3: ("figure", 0.10), 4: ("figure-caption", 0.10), 5: ("table", 0.25),
           6: ("table-caption", 0.10), 7: ("table-footnote", 0.10)}
BOX_LINE = re.compile(r"^Page\s+(\d+)\s+CropBox:\s+(.+)$", re.MULTILINE)
ROT_LINE = re.compile(r"^Page\s+(\d+)\s+rot:\s+(\d+)\s*$", re.MULTILINE)


def file_sha(path):
    with path.open("rb") as source:
        return hashlib.file_digest(source, "sha256").hexdigest()


def install_model(xpi):
    if file_sha(xpi) != XPI_SHA:
        raise ValueError("Expected the unmodified official Zotero Figure v1.0.9 XPI")
    BUILD.mkdir(parents=True, exist_ok=True)
    with ZipFile(xpi) as archive, archive.open(MODEL_MEMBER) as source:
        atomic_write(DEFAULT_MODEL, lambda stream: shutil.copyfileobj(source, stream), MODEL_SHA)
    return {"model": str(DEFAULT_MODEL), "sha256": MODEL_SHA, "bytes": DEFAULT_MODEL.stat().st_size}


def atomic_write(path, write, expected_sha=None):
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=f".{path.name}.", delete=False) as stream:
        temporary = Path(stream.name)
        try:
            write(stream)
            stream.close()
            if expected_sha is not None and file_sha(temporary) != expected_sha:
                raise ValueError("Extracted model does not match the pinned SHA-256")
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def poppler(*args):
    result = subprocess.run(args, env={**os.environ, "LC_ALL": "C"}, capture_output=True, check=False)
    if result.returncode:
        raise RuntimeError(f"{args[0]} exited {result.returncode}: {result.stderr.decode(errors='replace').strip()}")
    return result.stdout


@dataclass(frozen=True)
class PageGeometry:
    box: tuple[float, float, float, float]
    rotation: int

    def from_pixels(self, box):
        # The displayed raster starts at top left. PDF.js exposes the absolute,
        # unrotated CropBox with its bottom-left origin, not a zero-based viewport.
        x0, y0, x1, y1 = (min(1.0, max(0.0, value / SIZE)) for value in box)
        match self.rotation:
            case 0:
                u0, v0, u1, v1 = x0, 1 - y1, x1, 1 - y0
            case 90:
                u0, v0, u1, v1 = y0, x0, y1, x1
            case 180:
                u0, v0, u1, v1 = 1 - x1, y0, 1 - x0, y1
            case 270:
                u0, v0, u1, v1 = 1 - y1, 1 - x1, 1 - y0, 1 - x0
            case _:
                raise ValueError(f"Unsupported PDF page rotation: {self.rotation}")
        left, bottom, right, top = self.box
        return [left + u0 * (right - left), bottom + v0 * (top - bottom),
                left + u1 * (right - left), bottom + v1 * (top - bottom)]


def page_geometry(pdf, only_page=None):
    first, last = (1, 2147483647) if only_page is None else (only_page, only_page)
    text = poppler("pdfinfo", "-box", "-f", str(first), "-l", str(last), str(pdf)).decode(errors="replace")
    total = re.search(r"^Pages:\s+(\d+)$", text, re.MULTILINE)
    if not total or not 1 <= first <= int(total[1]):
        raise ValueError(f"Invalid page count or page selection for {pdf}")
    boxes = {int(page): tuple(map(float, coordinates.split())) for page, coordinates in BOX_LINE.findall(text)}
    rotations = {int(page): int(rotation) % 360 for page, rotation in ROT_LINE.findall(text)}
    pages = {}
    for page in range(first, min(int(total[1]), last) + 1):
        box, rotation = boxes.get(page), rotations.get(page)
        if box is None or len(box) != 4 or not all(map(math.isfinite, box)) or not (
            box[0] < box[2] and box[1] < box[3] and rotation in (0, 90, 180, 270)
        ):
            raise ValueError(f"Invalid Poppler page geometry: {pdf}, page {page}")
        pages[page] = PageGeometry(box, rotation)
    return pages


def iou(left, right):
    overlap = (max(0, min(left[2], right[2]) - max(left[0], right[0])) *
               max(0, min(left[3], right[3]) - max(left[1], right[1])))
    return overlap / ((left[2] - left[0]) * (left[3] - left[1]) +
                      (right[2] - right[0]) * (right[3] - right[1]) - overlap)


class Detector:
    def __init__(self, model):
        from PIL import Image
        import numpy as np
        import onnxruntime as ort

        options = ort.SessionOptions()
        options.log_severity_level = 3
        options.intra_op_num_threads = 2
        options.add_session_config_entry("session.intra_op.allow_spinning", "0")
        self.session = ort.InferenceSession(str(model), options, providers=["CPUExecutionProvider"])
        self.image = Image
        self.np = np
        self.input = np.empty((1, 3, SIZE, SIZE), dtype=np.float32)

    def detect_page(self, pdf, number, geometry):
        ppm = poppler("pdftoppm", "-f", str(number), "-l", str(number), "-singlefile", "-cropbox",
                      "-scale-to", str(SIZE), str(pdf))
        with self.image.open(io.BytesIO(ppm)) as image:
            # The v1.0.9 worker sets explicit height and width, not a letterbox.
            square = image.resize((SIZE, SIZE), self.image.Resampling.BICUBIC)
            self.np.multiply(self.np.asarray(square).transpose(2, 0, 1),
                             self.np.float32(1 / 255), out=self.input[0], dtype=self.np.float32)
        [output] = self.session.run(["output0"], {"images": self.input})
        if output.shape != (1, 14, 8400):
            raise ValueError(f"Unexpected Q8 output shape: {output.shape}")
        return self.decode(output[0], geometry)

    def decode(self, output, geometry):
        winning_classes = output[4:].argmax(axis=0)
        scores = output[4 + winning_classes, self.np.arange(winning_classes.size)]
        indices = self.np.flatnonzero(scores > 0.10)
        kept = {}
        result = []
        for index in indices[self.np.argsort(-scores[indices], kind="stable")]:
            entry = CLASSES.get(winning_classes[index])
            if entry is None:
                continue
            kind, threshold = entry
            score = float(scores[index])
            if not threshold < score <= 1:
                continue
            x, y, w, h = map(float, output[:4, index])
            if w <= 0 or h <= 0 or not all(map(math.isfinite, (x, y, w, h))):
                continue
            box = (x - w / 2, y - h / 2, x + w / 2, y + h / 2)
            rect = geometry.from_pixels(box)
            if rect[0] >= rect[2] or rect[1] >= rect[3]:
                continue
            previous = kept.setdefault(kind, [])
            if any(iou(box, other) > 0.45 for other in previous):
                continue
            previous.append(box)
            result.append({"kind": kind, "rect": rect, "score": score})
        return result


def cached_pages(path, key):
    try:
        data = json.loads(path.read_bytes())
        pages = data["pages"]
        if (data["key"] == key and type(data["pageCount"]) is int and
                data["pageCount"] == len(pages) > 0 and isinstance(pages, list) and
                all(isinstance(page, list) and all(valid_detection(d) for d in page) for page in pages)):
            return pages
    except FileNotFoundError:
        return None
    except (KeyError, TypeError, ValueError):
        pass
    print(f"Invalid vision cache entry; recomputing {path.name}", file=sys.stderr)
    return None


def valid_detection(detection):
    rect = detection["rect"]
    score = detection["score"]
    return (detection["kind"] in DETECTION_KINDS and len(rect) == 4 and
            all(map(math.isfinite, rect)) and rect[0] < rect[2] and rect[1] < rect[3] and 0 < score <= 1)


DETECTION_KINDS = frozenset(kind for kind, _ in CLASSES.values())


class Run:
    def __init__(self, model):
        self.model = model
        if not model.is_file():
            raise ValueError(f"Missing historical model at {model}; run: python3 benchmark/detection-v3/vision.py prepare")
        if file_sha(model) != MODEL_SHA:
            raise ValueError(f"Model SHA-256 does not match the pinned Zotero Figure v1.0.9 Q8: {model}")
        self.detector = None

    def scan(self, pdf, *, cache=False, only_page=None, pdf_sha=None):
        started = perf_counter()
        if cache:
            pdf_sha = pdf_sha or file_sha(pdf)
            key = [pdf_sha, MODEL_SHA, REVISION]
            directory = BUILD / "cache" / REVISION / MODEL_SHA
            cache_path = directory / f"{pdf_sha}.json"
            pages = cached_pages(cache_path, key)
            if pages is not None:
                return pages, {"cache": "hit", "pages": len(pages), "inferredPages": 0,
                               "elapsedSeconds": perf_counter() - started}

        geometries = page_geometry(pdf, only_page)
        model_started = perf_counter()
        if self.detector is None:
            self.detector = Detector(self.model)
        infer_started = perf_counter()
        pages = [self.detector.detect_page(pdf, page, geometry) for page, geometry in geometries.items()]
        inference_time = perf_counter() - infer_started
        if cache:
            directory.mkdir(parents=True, exist_ok=True)
            payload = json.dumps({"key": key, "pageCount": len(pages), "pages": pages},
                                 separators=(",", ":"), allow_nan=False).encode()
            atomic_write(cache_path, lambda stream: stream.write(payload))
        return pages, {"cache": "miss" if cache else "off", "pages": len(pages), "inferredPages": len(pages),
                       "modelInitSeconds": infer_started - model_started, "pageSeconds": inference_time,
                       "elapsedSeconds": perf_counter() - started}


def batch(run_args):
    import fcntl

    BUILD.mkdir(parents=True, exist_ok=True)
    with (BUILD / "timing.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        started = perf_counter()
        sealed = run_args.manifest.read_bytes()
        manifest_sha = hashlib.sha256(sealed).hexdigest()
        if manifest_sha != run_args.manifest_sha:
            raise ValueError("Public input manifest does not match the approved SHA-256")
        records = [(doc["id"], Path(doc["path"]).resolve(), doc["sha256"], doc["page_count"])
                   for doc in json.loads(sealed)["documents"]]
        for _, pdf, pdf_sha, _ in records:
            if file_sha(pdf) != pdf_sha:
                raise ValueError(f"Public input SHA-256 mismatch: {pdf}")
        run = Run(run_args.model)
        emit({"event": "start", "manifestSha256": manifest_sha, "modelSha256": MODEL_SHA,
              "revision": REVISION, "cache": "read-write", "documents": len(records),
              "pages": sum(doc[3] for doc in records)})
        total = 0
        for ident, pdf, pdf_sha, count in records:
            pages, timing = run.scan(pdf, cache=True, pdf_sha=pdf_sha)
            if len(pages) != count:
                raise ValueError(f"Public input page count mismatch: {ident}")
            total += timing["inferredPages"]
            emit({"event": "document", "id": ident, "pdfSha256": pdf_sha, **timing})
        emit({"event": "finish", "inferredPages": total, "elapsedSeconds": perf_counter() - started})


def emit(value, *, file=sys.stdout):
    print(json.dumps(value, separators=(",", ":"), allow_nan=False), file=file, flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    actions = parser.add_subparsers(dest="action", required=True)
    prepare = actions.add_parser("prepare", help="extract and verify the model from the local official XPI")
    prepare.add_argument("xpi", type=Path, nargs="?", default=DEFAULT_XPI)
    detect = actions.add_parser("detect", help="print a zero-based list of visual candidates by physical page")
    detect.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    detect.add_argument("--cache", action="store_true")
    detect.add_argument("--smoke-page", type=int, help="one-based original page; never cached")
    detect.add_argument("pdf", type=Path)
    precompute = actions.add_parser("batch", help="local diagnostic cache from an approved public manifest")
    precompute.add_argument("--model", type=Path, default=DEFAULT_MODEL)
    precompute.add_argument("manifest", type=Path)
    precompute.add_argument("manifest_sha")
    args = parser.parse_args()
    try:
        if args.action == "prepare":
            emit(install_model(args.xpi))
        elif args.action == "batch":
            batch(args)
        else:
            if args.cache and args.smoke_page is not None:
                parser.error("--smoke-page cannot be cached")
            started = perf_counter()
            results, timing = Run(args.model).scan(args.pdf.resolve(), cache=args.cache, only_page=args.smoke_page)
            emit(results)
            emit({"vision": {**timing, "totalSeconds": perf_counter() - started}}, file=sys.stderr)
    except (OSError, RuntimeError, ValueError, ImportError) as error:
        parser.exit(1, f"vision: {error}\n")


if __name__ == "__main__":
    main()
