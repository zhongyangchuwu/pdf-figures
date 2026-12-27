"""After formal release, prepare offline paper/PNG views without reading matcher outcomes."""

import argparse
import csv
from html import escape
import json
import math
import os
from pathlib import Path
from urllib.parse import quote

from freeze import LOCAL, PROJECT, digest, load, pinned, project_page, require, write_json

PAGE_FIELDS = ('page', 'lane', 'review_status', 'viewed_png_ids', 'extra_real_ids', 'false_object_ids',
               'duplicate_object_ids', 'unresolved_object_ids', 'false_caption_ids', 'false_link_object_ids', 'note')
TARGET_FIELDS = ('page', 'target', 'lane', 'body', 'body_ids', 'caption_visual', 'visual_basis', 'caption_text',
                 'caption_ids', 'link', 'linked_object_id', 'linked_caption_ids', 'serious', 'issues', 'note')
LANES = ('native', 'plugin')


def inside(root, path):
    child = (root / path).resolve()
    require(child.is_relative_to(root), f'Path outside artifact root: {child}')
    return child


def source_link(path, directory):
    return escape(quote(os.path.relpath(path, directory), safe='/'))


def display_box(rect, geometry):
    if not (isinstance(rect, list) and len(rect) == 4 and
            all(type(x) in (int, float) and math.isfinite(x) for x in rect)):
        return None
    l, b, r, t = rect
    if l >= r or b >= t:
        return None
    x0, y0, x1, y1 = geometry['crop']
    angle = geometry['rotate']
    if angle == 0:
        return l - x0, y1 - t, r - l, t - b
    if angle == 90:
        return b - y0, l - x0, t - b, r - l
    if angle == 180:
        return x1 - r, b - y0, r - l, t - b
    if angle == 270:
        return y1 - t, x1 - r, t - b, r - l
    raise SystemExit(f'Unsupported page rotation: {angle}')


def asset(path, sha):
    if not path.is_file():
        return {'status': 'missing', 'path': str(path), 'expectedSha256': sha}
    actual = digest(path)
    if not sha or actual != sha:
        return {'status': 'unverified', 'path': str(path), 'sha256': actual, 'expectedSha256': sha}
    with path.open('rb') as stream:
        png = stream.read(8) == b'\x89PNG\r\n\x1a\n'
    return {'status': 'verified' if png else 'not-png', 'path': str(path), 'sha256': actual}


def page_view(row, directory):
    page = row['pageIndex']
    original = source_link(row['paperImage'], directory)
    width, height = row['paperCrop']['points']

    def svg(view=(0, 0, width, height), rectangles=''):
        x, y, w, h = view
        return (f'<svg viewBox="{x} {y} {w} {h}" width="{w}" height="{h}">'
                f'<image href="{original}" width="{width}" height="{height}" '
                f'preserveAspectRatio="none"/>{rectangles}</svg>')

    def parts(elements, color):
        out = []
        for index, part in enumerate(elements, 1):
            if part['page'] != page:
                out.append(f'<p>框 {index} 在另一物理页，未打开。</p>')
                continue
            coords = display_box(part['rect'], row['paperCrop'])
            if coords is None:
                out.append(f'<p>框 {index} 无可用映射；未重裁。</p>')
                continue
            x, y, w, h = coords
            clipped = max(x, 0), max(y, 0), min(x + w, width), min(y + h, height)
            l, t, r, b = clipped
            overlay = f'<rect x="{x}" y="{y}" width="{w}" height="{h}" fill="none" stroke="{color}" stroke-width="1.1"/>'
            crop = svg((l, t, r - l, b - t)) if r > l and b > t else '<p>框完全超出底图。</p>'
            out.append(f'<details><summary>框 {index}：{escape(str(part["rect"]))} · 原页框回画</summary>'
                       f'<div class="pair">{svg(rectangles=overlay)}{crop}</div></details>')
        return ''.join(out) or '<p>无可用的披露框。</p>'

    def caption(cap):
        text = '<p>未披露文字</p>' if cap['text'] is None else f'<pre>{escape(cap["text"])}</pre>'
        return f'<h4>题注 ID {escape(str(cap["id"]))}</h4>{text}' + parts(cap['parts'], '#d47000')

    def lane(name, payload):
        badge = escape(str(payload['page']['status']))
        results = [f'<section><h2>{name} — 页状态 {badge}</h2>']
        for obj in payload['objects']:
            results.append(f'<h3>{escape(str(obj["id"]))} · {escape(obj["kind"])}</h3>')
            if name == 'plugin':
                a = obj['reviewAsset']
                results.append(f'<p>产品 PNG：{escape(a["status"])}</p>')
                if a['status'] == 'verified':
                    link = source_link(a['path'], directory)
                    results.append(f'<a href="{link}"><img src="{link}" alt="实发 PNG（点击原尺寸）"></a>')
            results.append(parts(obj['body_parts'], '#1667b9'))
            results.extend(caption(c) for c in obj['captions'])
            if not obj['captions']:
                results.append('<p>未披露关联题注。</p>')
        if payload['unpaired']:
            results.append('<h3>已披露未配题注</h3>')
            results.extend(caption(c) for c in payload['unpaired'])
        return ''.join(results) + '</section>'

    title = row['alias']
    items = ''.join(f'<li>{escape(t["printed"])}：{escape(t["paperObservation"])} '
                    f'<br>Native 旧签：{escape(t["nativeObservation"])}</li>' for t in row['targets'])
    return (f'<!doctype html><meta charset="utf-8"><title>{title}</title>'
            '<style>body{font:16px system-ui;margin:2em}.pair,.lanes{display:grid;grid-template-columns:1fr 1fr;'
            'gap:1em}img,svg{max-width:100%;height:auto}pre{white-space:pre-wrap;overflow-wrap:anywhere}</style>'
            f'<h1>{title}</h1><h2>已封原页</h2><a href="{original}">{svg()}</a><ul>{items}</ul>'
            '<p>Native 无产品 PNG。下方「原页框回画」是按产品披露框显示同页原图；只有已核验的插件 PNG 是实发文件。</p>'
            f'<div class="lanes">{lane("native", row["native"])}'
            f'{lane("plugin", row["plugin"]) if "plugin" in row else ""}</div>')


def sheet(path, columns, rows):
    with path.open('x', newline='', encoding='utf-8') as stream:
        writer = csv.DictWriter(stream, fieldnames=columns, delimiter='\t')
        writer.writeheader()
        writer.writerows(rows)


def baseline_views():
    freeze = load(LOCAL / 'pre-registration.json')
    baseline = load(pinned(LOCAL / 'baseline.json', freeze['baselineSha256']))
    directory = LOCAL / 'native'
    directory.mkdir()
    for p in baseline['pages']:
        pinned(Path(p['paperImage']), p['paperImageSha256'])
        (directory / f'{p["alias"]}.html').write_text(page_view(p, directory), encoding='utf-8')
    print(json.dumps({'native_only_pages': len(baseline['pages'])}))


def prepare(manifest_path, formal_sha):
    require(len(formal_sha) == 64, 'Requires the SHA-256 explicitly released by Main after exclusive timing')
    descriptor = load(pinned(manifest_path, formal_sha))
    experiment = LOCAL.parent.resolve()
    receipts = inside(experiment, descriptor['formalReceipt']['path'])
    pinned(receipts, descriptor['formalReceipt']['sha256'])
    artifact_root = inside(experiment / 'run', descriptor['runDirectory'])
    require(artifact_root.is_dir() and artifact_root != experiment / 'run', 'A single formal run directory is required')
    freeze = load(LOCAL / 'pre-registration.json')
    pinned(LOCAL / 'PROTOCOL.md', freeze['PROTOCOL.md'])
    pinned(LOCAL / 'slices.tsv', freeze['slices.tsv'])
    baseline = load(pinned(LOCAL / 'baseline.json', freeze['baselineSha256']))
    native_signoff_path = LOCAL / 'native/signoff.json'
    native_signoff = load(native_signoff_path)
    require(native_signoff['preRegistration'] == digest(LOCAL / 'pre-registration.json'), 'Native signoff does not bind this preregistration')
    docs = {}
    for entry in descriptor['documents']:
        key = entry['pdfSha256']
        require(key not in docs, 'Duplicate formal document projection')
        docs[key] = entry
    require(set(docs) == {page['sha256'] for page in baseline['pages']}, 'Formal projection is not exactly the frozen 17 PDFs')

    packets = {}
    cached = {}
    seen_assets = {}
    for p in baseline['pages']:
        sha = p['sha256']
        entry = docs[sha]
        if sha not in cached:
            source = entry['projection']
            if source is None:
                require(entry['status'] not in ('ok', 'success', 'analyzed', 'succeeded'), 'Successful document has no projection')
                cached[sha] = None
            else:
                path = inside(experiment, source['path'])
                doc = load(pinned(path, source['sha256']))
                require(doc['sha256'] == sha, 'Formal projection identity mismatch')
                doc['objects'].extend(doc.get('review_only_objects', []))
                cached[sha] = doc
        doc = cached[sha]
        plugin = (project_page(doc, p['pageIndex']) if doc is not None else
                  {'page': {'page': p['pageIndex'], 'status': entry['status']}, 'objects': [], 'unpaired': []})
        reviewed_objects = []
        for obj in plugin['objects']:
            png = obj.get('png')
            if obj['page'] != p['pageIndex']:
                checked = {'status': 'not-opened-other-page'}
            elif png is None:
                checked = {'status': 'not-disclosed'}
            else:
                path = inside(artifact_root, png['path'])
                key = (path, png['sha256'])
                if key not in seen_assets:
                    seen_assets[key] = asset(path, png['sha256'])
                checked = seen_assets[key]
            reviewed_objects.append({**obj, 'reviewAsset': checked})
        plugin['objects'] = reviewed_objects
        paper = pinned(Path(p['paperImage']), p['paperImageSha256'])
        require(paper.is_file(), 'Frozen paper PNG is absent')
        packets[p['alias']] = {**p, 'plugin': plugin, 'pluginDocumentStatus': entry['status'],
                               'pluginProjection': entry['projection']}

    directory = LOCAL / formal_sha
    directory.mkdir()
    for label, packet in packets.items():
        (directory / f'{label}.html').write_text(page_view(packet, directory), encoding='utf-8')
    write_json(directory / 'packets.json', packets)
    write_json(directory / 'evidence.json', {'preRegistration': digest(LOCAL / 'pre-registration.json'),
               'formalDescriptorSha256': formal_sha, 'formalReceiptSha256': descriptor['formalReceipt']['sha256'],
               'nativeSignoffSha256': digest(native_signoff_path),
               'packetsSha256': digest(directory / 'packets.json')})
    sheet(directory / 'pages.tsv', PAGE_FIELDS,
          ({'page': label, 'lane': 'plugin'} for label in packets))
    sheet(directory / 'targets.tsv', TARGET_FIELDS,
          ({'page': label, 'lane': 'plugin', 'target': t['printed']} for label, p in packets.items() for t in p['targets']))
    print(json.dumps({'pages': len(packets), 'verified_distinct_paths': sum(a['status'] == 'verified' for a in seen_assets.values())}))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('manifest', type=Path, nargs='?', help='released artifact descriptor; no scorer decisions')
    parser.add_argument('--formal-sha256', help='published by Main after exclusive timing')
    args = parser.parse_args()
    if args.manifest is None and args.formal_sha256 is None:
        baseline_views()
    else:
        require(args.manifest is not None and args.formal_sha256 is not None, 'Formal path and SHA are both required')
        prepare(args.manifest, args.formal_sha256)
