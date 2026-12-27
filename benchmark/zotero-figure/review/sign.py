"""Sign manual paper findings and emit only anonymous aggregate counts."""

import argparse
from collections import Counter
import csv
from datetime import datetime, timezone
import json
from pathlib import Path

from freeze import LOCAL, PROJECT, digest, load, pinned, require, write_json
from views import LANES, PAGE_FIELDS, TARGET_FIELDS, display_box

GOOD_TERMINAL = {'ok', 'empty'}
PAGE_STATES = {'reviewed', 'incomplete', 'failed', 'not_run'}
SCORE_STATES = {
    'body': ('intact', 'loss', 'no_body', 'unresolved'),
    'caption_visual': ('complete', 'loss', 'not_emitted', 'unavailable', 'unresolved'),
    'caption_text': ('no_substantive_loss', 'exact', 'loss', 'not_disclosed', 'unresolved'),
    'link': ('correct', 'wrong_link', 'wrong_type', 'unpaired', 'not_emitted', 'duplicate', 'uncertain'),
    'serious': ('yes', 'no', 'unresolved'),
}
ISSUES = ('missing_panels', 'missing_rows', 'missing_columns', 'missing_legend_axis', 'sideways_unreadable',
          'caption_missing_language', 'caption_wrong_order', 'caption_truncated', 'caption_text_corruption',
          'body_intrusion', 'caption_intrusion', 'wrong_link', 'wrong_type', 'merged', 'split', 'duplicate',
          'missing_title', 'independent_note_in_body',
          'white_margin_only', 'asset_missing', 'no_geometry', 'no_text')
GOOD = {'body': {'intact'}, 'caption_visual': {'complete'}, 'caption_text': {'no_substantive_loss', 'exact'},
        'link': {'correct'}}
UNKNOWN = {'unavailable', 'unresolved', 'uncertain'}


def rows(path, fields, key_fields):
    result = {}
    with path.open(newline='', encoding='utf-8') as stream:
        reader = csv.DictReader(stream, delimiter='\t')
        require(tuple(reader.fieldnames or ()) == fields, f'Unexpected review columns: {path.name}')
        for row in reader:
            key = tuple(row[k] for k in key_fields)
            require(None not in row and all(v is not None for v in row.values()) and key not in result,
                    f'Invalid or duplicate row: {path.name}: {key}')
            result[key] = row
    return result


def tokens(cell):
    parts = [x.strip() for x in cell.split('|')] if cell else []
    require(all(parts) and len(set(parts)) == len(parts), 'ID/issue lists must contain unique nonempty values')
    return set(parts)


def codes(row, field, allowed):
    values = tokens(row[field])
    require(values <= allowed, f'Unrecognized {field}: {row["page"]}/{row["lane"]}')
    return values


def targets_seen(packet, lane):
    group = packet[lane]
    on_page = [o for o in group['objects'] if o['page'] == packet['pageIndex']]
    require(len({str(o['id']) for o in on_page}) == len(on_page), 'Duplicate emitted object identity')
    objects = {str(o['id']): o for o in on_page}
    captions = {str(c['id']): c for o in on_page for c in o['captions']}
    captions.update({str(c['id']): c for c in group['unpaired']})
    return group, objects, captions


def adjudications(packets, pages, targets, lanes=LANES):
    require(set(pages) == {(p, l) for p in packets for l in lanes}, 'Missing or unexpected page/lane rows')
    require(set(targets) == {(p, t['printed'], l) for p, packet in packets.items()
                             for t in packet['targets'] for l in lanes}, 'Missing or unexpected target/lane rows')
    page_counts = {lane: Counter() for lane in lanes}
    checked_assets = set()
    for (page, lane), row in pages.items():
        packet = packets[page]
        group, objects, caps = targets_seen(packet, lane)
        object_ids = set(objects)
        eligible = {key for key, o in objects.items() if o.get('reviewAsset', {}).get('status') == 'verified'}
        seen = codes(row, 'viewed_png_ids', eligible)
        for key in seen:
            a = objects[key]['reviewAsset']
            identity = (a['path'], a['sha256'])
            if identity not in checked_assets:
                pinned(Path(identity[0]), identity[1])
                checked_assets.add(identity)
        outcome = row['review_status']
        require(outcome in PAGE_STATES and row['note'].strip(), f'Page status and note required: {page}/{lane}')
        if outcome == 'reviewed':
            require(seen == eligible and (lane != 'plugin' or seen == object_ids) and
                    group['page']['status'] in GOOD_TERMINAL,
                    f'Full page review requires terminal success and every product PNG verified and examined: {page}/{lane}')
        groups = [codes(row, field, object_ids) for field in ('extra_real_ids', 'false_object_ids',
                   'duplicate_object_ids', 'unresolved_object_ids')]
        require(sum(map(len, groups)) == len(set().union(*groups)), f'Overlapping extra classifications: {page}/{lane}')
        false_captions = codes(row, 'false_caption_ids', caps.keys())
        false_links = codes(row, 'false_link_object_ids', object_ids)
        assigned = set()
        assigned_captions = set(false_captions)
        extras = set().union(*groups)
        assigned_captions.update(str(c['id']) for key in extras for c in objects[key]['captions'])

        def on_paper(parts):
            return any(part['page'] == packet['pageIndex'] and
                       display_box(part['rect'], packet['paperCrop']) is not None for part in parts)

        for target in packet['targets']:
            record = targets[(page, target['printed'], lane)]
            require(record['note'].strip() and all(record[name] in choices for name, choices in SCORE_STATES.items()),
                    f'Missing target judgment or evidence note: {page}/{target["printed"]}/{lane}')
            codes(record, 'issues', set(ISSUES))
            bodies = codes(record, 'body_ids', object_ids)
            captions = codes(record, 'caption_ids', caps.keys())
            links = codes(record, 'linked_object_id', object_ids)
            attached = codes(record, 'linked_caption_ids', captions)
            require(len(links) <= 1 and (not attached or links), 'An association must name one emitted object')
            if links:
                owner = objects[next(iter(links))]
                require(attached <= {str(cap['id']) for cap in owner['captions']}, 'Caption is not from the claimed same output')
            if record['link'] == 'correct':
                require(links and attached and links <= bodies, 'A correct link requires a single output and associated caption IDs')
            if record['body'] in ('intact', 'loss'):
                require((lane == 'plugin' and bool(bodies & seen)) or
                        (lane == 'native' and any(on_paper(objects[key]['body_parts']) for key in bodies)),
                        f'Positive visual body assertion lacks approved evidence: {page}/{target["printed"]}/{lane}')
            basis = record['visual_basis']
            require(basis in ('none', 'box', 'png') and (basis != 'png' or lane == 'plugin' and bool(links & seen))
                    and (basis != 'box' or any(on_paper(caps[key]['parts']) for key in captions)),
                    'Inconsistent caption visual evidence basis')
            if record['caption_visual'] in ('complete', 'loss'):
                require(basis != 'none', 'Caption visual judgment requires a disclosed frame or a viewed product PNG')
            if record['caption_text'] in ('exact', 'no_substantive_loss', 'loss'):
                require(any(caps[key]['text'] is not None for key in captions),
                        'Caption text judgment requires the actual disclosed text')
            assigned.update(bodies | links)
            assigned_captions.update(captions)
        if outcome == 'reviewed':
            require(assigned | extras == object_ids and assigned_captions == caps.keys(),
                    f'Unaccounted emitted objects or captions: {page}/{lane}')
        empty = not packet['targets']
        counts = page_counts[lane]
        counts.update({'total': 1, outcome: 1, 'emitted_objects': len(objects), 'verified_pngs': len(eligible),
                       'viewed_pngs': len(seen), 'extra_real': len(groups[0]), 'false_objects': len(groups[1]),
                       'duplicates': len(groups[2]), 'unresolved_objects': len(groups[3]),
                       'false_captions': len(false_captions), 'false_links': len(false_links)})
        counts['formula_pngs'] += sum(o['kind'] == 'formula' for o in objects.values())
        counts['duplicate_figures_tables'] += sum(objects[key]['kind'] in ('figure', 'table') for key in groups[2])
        if empty:
            counts.update({'negative_pages': 1, 'negative_reviewed': int(outcome == 'reviewed'),
                           'negative_object_emission': int(bool(objects)), 'negative_false_objects': len(groups[1]),
                           'negative_false_captions': len(false_captions), 'negative_false_links': len(false_links),
                           'negative_no_output': int(outcome == 'reviewed' and not objects and not caps)})
    return page_counts


def summarize(packets, targets):
    scopes = {name: [] for name in ('all', 'figure', 'table', 'complex', 'rotated', 'bilingual', 'cn_en', 'en_cn',
                                    'long_table_witness', 'multipanel_witness')}
    for page, packet in packets.items():
        for t in packet['targets']:
            tags = ['all', t['kind'], *t['tags']]
            if 'cn_en' in tags or 'en_cn' in tags:
                tags.append('bilingual')
            for name in tags:
                scopes[name].append((page, t['printed']))
    summary = {}
    for name, keys in scopes.items():
        by_lane = {lane: [targets[(*key, lane)] for key in keys] for lane in LANES}
        counts = {'targets': len(keys)}
        for lane, lane_rows in by_lane.items():
            counts[lane] = {}
            for dim, options in SCORE_STATES.items():
                observed = Counter(row[dim] for row in lane_rows)
                counts[lane][dim] = {code: observed[code] for code in options}
            counts[lane]['issues'] = dict(Counter(issue for row in lane_rows for issue in tokens(row['issues'])))
            counts[lane]['caption_visual_basis'] = dict(Counter(row['visual_basis'] for row in lane_rows))
            counts[lane]['complete_same_output'] = sum(row['serious'] == 'no' and row['link'] == 'correct' and
                                                       len(tokens(row['body_ids'])) == 1 and
                                                       all(row[dim] in good for dim, good in GOOD.items())
                                                       for row in lane_rows)
        for dim, good in GOOD.items():
            transitions = Counter()
            for old, new in zip(by_lane['native'], by_lane['plugin'], strict=True):
                a, b = old[dim], new[dim]
                if a in UNKNOWN or b in UNKNOWN:
                    transitions['unresolved'] += 1
                elif a in good:
                    transitions['retained' if b in good else 'lost'] += 1
                else:
                    transitions['recovered' if b in good else 'both_below'] += 1
            counts[dim] = {k: transitions[k] for k in ('retained', 'lost', 'recovered', 'both_below', 'unresolved')}
        summary[name] = counts
    return summary


def language_counts(path, packets):
    spec = {(p, t['printed']): order for p, packet in packets.items() for t in packet['targets']
            for order in t['tags'] if order in ('cn_en', 'en_cn')}
    columns = ('page', 'target', 'lane', 'cn_visual', 'en_visual', 'cn_text', 'en_text', 'visual_order', 'text_order')
    observed = rows(path, columns, ('page', 'target', 'lane'))
    require(set(observed) == {(*key, lane) for key in spec for lane in LANES}, 'Incomplete bilingual coverage')
    result = {}
    fields = columns[3:]
    states = {
        'visual': ('ok', 'truncated', 'missing', 'off_link', 'unresolved'),
        'text': ('ok', 'truncated', 'corrupt', 'missing', 'off_link', 'unresolved'),
        'order': ('cn_en', 'en_cn', 'not_both', 'unresolved'),
    }
    for lane in LANES:
        picked = [row for row in observed.values() if row['lane'] == lane]
        report = {}
        for field in fields:
            options = states[field.split('_')[1]]
            measured = Counter(row[field] for row in picked)
            require(measured.keys() <= set(options), f'Invalid bilingual result for {field}')
            report[field] = {key: measured[key] for key in options}
        for dim in ('visual', 'text'):
            report[f'both_{dim}_complete_in_paper_order'] = sum(
                row[f'cn_{dim}'] == row[f'en_{dim}'] == 'ok' and
                row[f'{dim}_order'] == spec[(row['page'], row['target'])]
                for row in picked)
        result[lane] = report
    return result


def timestamp():
    return datetime.now(timezone.utc).isoformat()


def native_sign(reviewer):
    require(reviewer.strip(), 'Reviewer required')
    path = LOCAL / 'native'
    prereg = LOCAL / 'pre-registration.json'
    baseline = load(pinned(LOCAL / 'baseline.json', load(prereg)['baselineSha256']))
    pages = rows(path / 'pages.tsv', PAGE_FIELDS, ('page', 'lane'))
    targets = rows(path / 'targets.tsv', TARGET_FIELDS, ('page', 'target', 'lane'))
    counts = adjudications({p['alias']: p for p in baseline['pages']}, pages, targets, ('native',))
    write_json(path / 'signoff.json', {'reviewer': reviewer, 'utc': timestamp(), 'preRegistration': digest(prereg),
               'pagesSha256': digest(path / 'pages.tsv'), 'targetsSha256': digest(path / 'targets.tsv'),
               'claim': 'adoption_paper_review_reused; native_geometry_repaint_not_native_png', 'counts': counts})
    print(json.dumps(counts, sort_keys=True))


def sign(formal_sha, reviewer, publish):
    directory = LOCAL / formal_sha
    require(len(formal_sha) == 64 and directory.resolve().parent == LOCAL.resolve(), 'Invalid formal view SHA')
    evidence = load(directory / 'evidence.json')
    require(evidence['formalDescriptorSha256'] == formal_sha and reviewer.strip(), 'Formal identity and reviewer required')
    pinned(LOCAL / 'pre-registration.json', evidence['preRegistration'])
    packets = load(pinned(directory / 'packets.json', evidence['packetsSha256']))
    pages = rows(directory / 'pages.tsv', PAGE_FIELDS, ('page', 'lane'))
    targets = rows(directory / 'targets.tsv', TARGET_FIELDS, ('page', 'target', 'lane'))
    native = LOCAL / 'native'
    prior = load(pinned(native / 'signoff.json', evidence['nativeSignoffSha256']))
    require(prior['preRegistration'] == evidence['preRegistration'] and
            all(row['lane'] == 'plugin' for row in (*pages.values(), *targets.values())), 'Invalid comparison lane source')
    pages.update(rows(pinned(native / 'pages.tsv', prior['pagesSha256']), PAGE_FIELDS, ('page', 'lane')))
    targets.update(rows(pinned(native / 'targets.tsv', prior['targetsSha256']), TARGET_FIELDS, ('page', 'target', 'lane')))
    language = directory / 'languages.tsv'
    counts = {'pages': adjudications(packets, pages, targets), 'targets': summarize(packets, targets),
              'bilingual_segments': language_counts(language, packets)}
    local = directory / 'anonymous-counts.json'
    write_json(local, counts)
    write_json(directory / 'signoff.json', {'reviewer': reviewer, 'utc': timestamp(),
               'evidenceSha256': digest(directory / 'evidence.json'), 'pagesSha256': digest(directory / 'pages.tsv'),
               'targetsSha256': digest(directory / 'targets.tsv'), 'languagesSha256': digest(language),
               'anonymousCountsSha256': digest(local),
               'claim': 'paper_review_at_readable_scale_only; native_geometry_repaint_not_native_png'})
    if publish:
        write_json(PROJECT / 'benchmark/zotero-figure/review/paper-counts.json', counts)
    print(json.dumps(counts['pages'], sort_keys=True))


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('--formal-sha256')
    parser.add_argument('--reviewer', required=True, help='local signature label, excluded from public counts')
    parser.add_argument('--publish', action='store_true', help='write anonymous aggregate counts to benchmark')
    args = parser.parse_args()
    if args.formal_sha256 is None:
        require(not args.publish, 'Native-only signoff stays local')
        native_sign(args.reviewer)
    else:
        sign(args.formal_sha256, args.reviewer, args.publish)
