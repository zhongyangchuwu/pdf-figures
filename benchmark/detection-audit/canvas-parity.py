"""Compare changing only the render source on public/synthetic pages; no blind inputs."""
import importlib.util
import io
import json
from pathlib import Path
import sys

import numpy as np
from PIL import Image

worker = Path(__file__).resolve().parents[1] / 'detection-v3/vision.py'
spec = importlib.util.spec_from_file_location('audit_vision', worker)
vision = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = vision
spec.loader.exec_module(vision)
model = vision.Detector(vision.DEFAULT_MODEL)
size = vision.SIZE


def units(array, geom):
    np.multiply(array.transpose(2, 0, 1), np.float32(1/255), out=model.input[0], dtype=np.float32)
    output, = model.session.run(['output0'], {'images': model.input})
    return model.decode(output[0], geom)


result = []
for i, case in enumerate(json.load(sys.stdin)):
    path = Path(case['path'])
    page = case['page']
    area = vision.page_geometry(path, page)[page]
    pixels = vision.poppler('pdftoppm', '-f', str(page), '-l', str(page), '-singlefile', '-cropbox',
                            '-scale-to', str(size), str(path))
    with Image.open(io.BytesIO(pixels)) as image:
        poppler = np.asarray(image.resize((size, size), Image.Resampling.BICUBIC))
    renderer = np.fromfile(case['rgba'], dtype=np.uint8).reshape(size, size, 4)[:, :, :3]
    error = np.abs(poppler.astype(np.int16) - renderer)
    native, alternate = units(poppler, area), units(renderer, area)
    remaining = list(alternate)
    matching = []
    for a in native:
        same = [p for p in remaining if p['kind'] == a['kind']]
        if not same:
            continue
        peer = max(same, key=lambda b: vision.iou(a['rect'], b['rect']))
        mutual = vision.iou(a['rect'], peer['rect'])
        if mutual >= .5:
            matching.append(round(mutual, 4))
            remaining.remove(peer)
    result.append({'case': 'synthetic-rot90' if i == 0 else f'dev-{i}', 'physicalPage': page,
                   'rotation': case['rotation'], 'mean8bitAbsError': round(float(error.mean()), 3),
                   'pixelsAnyChannelDeltaOver16': round(float((error.max(axis=2) > 16).mean()), 4),
                   'poppler': len(native), 'pdfjs': len(alternate), 'matchedSameClassIoUs': matching})
print(json.dumps({'untuned': True, 'rendererOnly': True, 'runtime': 'same Python ONNX CPU, not a JS binding parity test',
                  'probes': result}, indent=2))
