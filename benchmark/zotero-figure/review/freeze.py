"""Freeze only the previously approved Adoption complete-page paper and Native evidence."""

import argparse
import csv
from hashlib import sha256
import json
from pathlib import Path

COHORT = 'b6f96e51918da1a5101d1725dcc2ef1c7a5f4c87e84788d62998542213ea7078'
PAPER = '82f59048b9de9d8e78531f19f5e1ed05896b77cb97fbc8e5028702d61599f9d9'
FINDINGS = 'a29763f51f7b0555dd820407c9a5d348cc1aa5116fcbfd4b4b735e47109edf1a'
FORMAL = 'f4c9985d4f618d801f6f0871c466db46198bfe7118d85c66eaf3403efc297e34'
FINAL = '7f6a412922083972ad37d26735aaa6220ed98c12139b49e640ff1c6ea904b58a'
ACCEPTANCE = '023fdef8b012d5b87fae483402824e655006878108117fae2a43ff5dbea3c065'
PROJECT = Path(__file__).resolve().parents[3]
LOCAL = PROJECT / 'build/zotero-figure/review'


def require(condition, message):
    if not condition:
        raise SystemExit(message)


def digest(path):
    with path.open('rb') as stream:
        result = sha256()
        for chunk in iter(lambda: stream.read(65536), b''):
            result.update(chunk)
        return result.hexdigest()


def pinned(path, expected):
    require(digest(path) == expected, f'SHA mismatch: {path}')
    return path


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def write_json(path, value):
    with path.open('x', encoding='utf-8') as stream:
        json.dump(value, stream, indent=2, ensure_ascii=False)
        stream.write('\n')


def parts_on(parts, page):
    return any(part['page'] == page for part in parts)


def project_page(doc, page):
    # Same physical-page membership as Adoption. Never open another page's image.
    status, = (row for row in doc['pages'] if row['page'] == page)
    objects = [o for o in doc['objects'] if o['page'] == page or parts_on(o['body_parts'], page)
               or any(parts_on(c['parts'], page) for c in o['captions'])]
    unpaired = [c for c in doc['unpaired_captions'] if c.get('page') == page or parts_on(c['parts'], page)]
    return {'page': status, 'objects': objects, 'unpaired': unpaired}


def freeze(original):
    protocol = LOCAL / 'PROTOCOL.md'
    slices_path = LOCAL / 'slices.tsv'
    paths = (protocol, slices_path, Path(__file__).resolve())
    digests = {path.name: digest(path) for path in paths}
    old_run = original.parent / 'Bench/runs/formal' / FORMAL
    pinned(old_run / 'final-receipt.json', FINAL)
    pinned(old_run / 'acceptance.json', ACCEPTANCE)
    cohort = load(pinned(original / 'cohort.json', COHORT))
    rows = [row for row in cohort['pages'] if row['complete']]
    page_keys = {row['key'] for row in rows}
    require(len(page_keys) == len(rows) == 33 and len({row['sha256'] for row in rows}) == 17,
            'Applies to 33 unique complete pages in 17 PDFs only')
    with pinned(original / 'paper-first.jsonl', PAPER).open(encoding='utf-8') as stream:
        notes = {row['pageKey']: row for row in map(json.loads, stream) if row['pageKey'] in page_keys}
    labels = {f'{row["sha256"][:12]}-p{row["pageIndex"]}' for row in rows}
    with pinned(original / 'visual-findings.tsv', FINDINGS).open(encoding='utf-8', newline='') as stream:
        findings = {(row['page'], row['printed']): row['native']
                    for row in csv.DictReader(stream, delimiter='\t') if row['page'] in labels}
    with slices_path.open(encoding='utf-8', newline='') as stream:
        slices = {(r['page'], r['printed'], r['tag']) for r in csv.DictReader(stream, delimiter='\t')}

    pages = []
    used = set()
    checked_docs = {}
    for i, row in enumerate(rows, 1):
        alias = f'P{i:02d}'
        page = row['pageIndex']
        key = row['key']
        label = f'{row["sha256"][:12]}-p{page}'
        base = original / 'bases' / label
        original_image = pinned(base / 'source.png', notes[key]['baseSha256'])
        base_receipt = load(base / 'source.json')
        require(base_receipt['key'] == key and base_receipt['sha256'] == notes[key]['baseSha256'],
                f'Source page identity: {alias}')
        packet = original / 'packets' / FORMAL / f'{label}.json'
        stored = load(packet)
        require(stored['pageIndex'] == page and stored['base'] == base_receipt, f'Packet base identity: {alias}')
        native = stored['lanes']['native']['cold']
        source = native['source']
        record_path = Path(source['record']).resolve(strict=True)
        require(record_path.is_relative_to(old_run / 'native/cold' / row['sha256']), f'Native receipt path: {alias}')
        if record_path not in checked_docs:
            record = load(pinned(record_path, source['recordSha256']))
            require(record['id'] == row['id'] and record['sha256'] == row['sha256'] and
                    record['engine'] == 'native' and record['mode'] == 'cold' and
                    record['status'] == source['status'] == 'ok' and record['outputs'] == source['outputs'] and
                    source['artifact'] == 'normalized.json' and not source['nativeArtifacts'],
                    f'Native cold receipt or asset mismatch: {alias}')
            outputs = record['outputs']
            pinned(record_path.parent / 'native/figures.json', outputs['native/figures.json'])
            doc = load(pinned(record_path.parent / 'normalized.json', outputs['normalized.json']))
            require(doc['id'] == row['id'] and doc['sha256'] == row['sha256'], f'Native normalized identity: {alias}')
            checked_docs[record_path] = (source, doc)
        checked_source, doc = checked_docs[record_path]
        require(source == checked_source and project_page(doc, page) == {k: native[k] for k in ('page', 'objects', 'unpaired')},
                f'Native original reviewed page differs from same cold outputs: {alias}')

        targets = []
        for target in row['items']:
            if 'complete' not in target['groups']:
                continue
            kind, number = target['id'].split('-', 1)
            printed = kind[0].upper() + number
            note, = (n for n in notes[key]['objects'] if n['printed'] == printed)
            tags = sorted(entry[2] for entry in slices if entry[:2] == (alias, printed))
            used.update((alias, printed, tag) for tag in tags)
            targets.append({'targetKey': target['key'], 'printed': printed, 'kind': target['kind'],
                            'tags': sorted(set(tags) | (set(target['groups']) & {'complex', 'rotated'})),
                            'paperObservation': note['notes'], 'nativeObservation': findings[label, printed]})
        require({t['printed'] for t in targets} == {n['printed'] for n in notes[key]['objects']},
                f'Paper inventory differs from complete target keys: {alias}')
        pages.append({'alias': alias, 'pageKey': key, 'sha256': row['sha256'], 'pageIndex': page,
                      'paperImage': str(original_image), 'paperImageSha256': base_receipt['sha256'],
                      'paperCrop': {k: base_receipt[k] for k in ('crop', 'rotate', 'points', 'pixels')},
                      'nativePageObservation': findings.get((label, 'PAGE')), 'paperUncertainty': notes[key]['uncertainty'],
                      'targets': targets, 'native': native})

    targets = [t for p in pages for t in p['targets']]
    totals = {'pdfs': len({p['sha256'] for p in pages}), 'pages': len(pages),
              'empty_pages': sum(not p['targets'] for p in pages), 'targets': len(targets),
              'figures': sum(t['kind'] == 'figure' for t in targets),
              'tables': sum(t['kind'] == 'table' for t in targets),
              'bilingual': sum(bool({'cn_en', 'en_cn'}.intersection(t['tags'])) for t in targets),
              **{tag: sum(tag in t['tags'] for t in targets)
                 for tag in ('complex', 'rotated', 'long_table_witness', 'multipanel_witness')}}
    require(used == slices and len({t['targetKey'] for t in targets}) == 47 and
            list(totals.values()) == [17, 33, 3, 47, 25, 22, 24, 22, 3, 2, 13], 'Frozen paper slice mismatch')
    write_json(LOCAL / 'baseline.json', {'digests': digests, 'adoption': {'cohort': COHORT, 'paper': PAPER,
               'findings': FINDINGS, 'formal': FORMAL, 'final': FINAL, 'acceptance': ACCEPTANCE},
               'totals': totals, 'pages': pages})
    write_json(LOCAL / 'pre-registration.json', {'baselineSha256': digest(LOCAL / 'baseline.json'), **digests})
    print(json.dumps(totals, sort_keys=True))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('adoption_review', type=Path, help='read-only original Adoption Review directory')
    freeze(parser.parse_args().adoption_review.resolve(strict=True))
