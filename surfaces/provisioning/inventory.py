#!/usr/bin/env python3
"""Print the build-input inventory, and check it against Git.

    python3 inventory.py            # table
    python3 inventory.py --check    # also: every "tracked" path is in Git, no other one is,
                                    # and no "safe after sanitizing" input is left out of Git

Reads build-inputs.json and asks Git which paths it tracks. Changes nothing. An input marked
untracked-safe-after-sanitizing is work still to do, so --check fails while one exists.
"""
import json
import subprocess
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
CLASSES = ('tracked', 'untracked-safe-after-sanitizing', 'never-tracked')
REASONS = ('private', 'per-device', 'generated', 'redistribution-unresolved')
LOCATIONS = ('repo', 'main-checkout', 'work', 'external', 'staging', 'device')


def load(path=HERE / 'build-inputs.json'):
    data = json.loads(Path(path).read_text(encoding='utf-8'))
    if data.get('format') != 'rupert-surface-build-inputs/1' or not isinstance(data.get('inputs'), list):
        raise ValueError('not a build-input inventory')
    return data


def problems(data, tracked):
    """tracked(path) -> True when Git tracks the path or something under it."""
    out, seen = [], set()
    for entry in data['inputs']:
        path = entry.get('path')
        if not isinstance(path, str) or not path or path in seen:
            out.append(f'{path!r}: missing or repeated path')
            continue
        seen.add(path)
        if entry.get('class') not in CLASSES:
            out.append(f'{path}: unknown class')
            continue
        if entry.get('location') not in LOCATIONS or not isinstance(entry.get('note'), str) \
                or not isinstance(entry.get('needed_for'), list):
            out.append(f'{path}: location, note and needed_for are required')
        if entry['class'] == 'untracked-safe-after-sanitizing' and not entry.get('sanitize'):
            out.append(f'{path}: says safe after sanitizing but not what to sanitize')
        if entry['class'] == 'never-tracked' and entry.get('reason') not in REASONS:
            out.append(f'{path}: never-tracked needs a reason from {REASONS}')
        if ':' in path:
            if entry['class'] != 'never-tracked':
                out.append(f'{path}: an input outside the repository cannot be tracked')
            continue
        if entry['class'] == 'tracked' and not tracked(path):
            out.append(f'{path}: marked tracked but Git does not track it')
        if entry['class'] == 'untracked-safe-after-sanitizing' and not tracked(path):
            out.append(f'{path}: safe after sanitizing but still missing from Git; '
                       'sanitize it, commit it and mark it tracked')
        if entry['class'] != 'tracked' and tracked(path):
            out.append(f'{path}: marked {entry["class"]} but Git tracks it')
    return out


def git_tracked(path):
    listed = subprocess.run(['git', '-C', str(HERE.parent), 'ls-files', '--', path],
                            check=True, capture_output=True, text=True).stdout
    return bool(listed.strip())


def main(argv):
    data = load()
    for name in CLASSES:
        rows = [e for e in data['inputs'] if e['class'] == name]
        print(f'\n{name} ({len(rows)}): {data["classes"][name]}')
        for e in rows:
            extra = f' [{e["reason"]}]' if 'reason' in e else ''
            print(f'  {e["path"]}{extra} ({e["board"]}; {", ".join(e["needed_for"]) or "not needed"})')
            if 'sanitize' in e:
                print(f'      sanitize: {e["sanitize"]}')
            if 'sanitized' in e:
                print(f'      sanitized: {e["sanitized"]}')
    if '--check' in argv[1:]:
        found = problems(data, git_tracked)
        for line in found:
            print('PROBLEM: ' + line, file=sys.stderr)
        return 1 if found else 0
    return 0


if __name__ == '__main__':
    sys.exit(main(sys.argv))
