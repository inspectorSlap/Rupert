#!/usr/bin/env python3
"""Fail when a file that is published points to a file that is not.

    python3 tools/checks/references.py          # every tracked file that the public copy has
    python3 tools/checks/references.py --all    # every tracked file, against everything here

What counts as a reference: a link in a Markdown or HTML page, and a path in any text that begins with
one of this repository's own folders and names a file (`docs/build/README.md`, `gateway/tv.py`) or a
folder (`docs/build/`). In the repository the public copy is worked out from private-paths.json, so a
reference to something private fails here and not only in the copy; in the copy, which has no such list,
every file is looked at.

A path that is right although no such file is in Git (one a build makes, an example's name) is in
references-allow.json with its reason. Exit status: 0 clean, 1 findings, 2 usage error.
"""
import json
import posixpath
import re
import subprocess
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
HERE = 'tools/checks/'
PATHS = HERE + 'private-paths.json'
INSTEAD = HERE + 'public-files/'
ALLOW = HERE + 'references-allow.json'
# Data, not prose: names in them are fixtures or upstream's own.
SKIP = ('hardware/sm-t385/build/overlay/', 'protocol/schemas/frames/', ALLOW, HERE + 'pictures.json', HERE + 'private-data-allow.json',
        HERE + 'test_', 'tools/ops/test_run_shell_tests.py')
LINK = re.compile(r'\]\(<?([^)>\s]+)>?(?:\s+"[^"]*")?\)|\b(?:href|src)="([^"]+)"')


def tracked():
    out = subprocess.run(['git', '-C', str(ROOT), 'ls-files', '-z'], capture_output=True)
    if out.returncode or not out.stdout:
        return [p.relative_to(ROOT).as_posix() for p in ROOT.rglob('*') if p.is_file() and '.git' not in p.relative_to(ROOT).parts]
    return [f for f in out.stdout.decode().split('\0') if f and (ROOT / f).is_file()]


def is_private(rel, paths):
    return any(rel.startswith(p) if p.endswith('/') else rel == p for p in paths)


def published(files, paths):
    """{path in the public copy: the file here that becomes it}"""
    kept = {f: f for f in files if not is_private(f, paths)}
    kept.update({f[len(INSTEAD):]: f for f in files if f.startswith(INSTEAD)})
    return kept


def folders(names):
    out = set()
    for f in names:
        while '/' in f:
            f = f.rsplit('/', 1)[0]
            out.add(f)
    return out


def mentions(text, tops):
    """(position, path) for each path in the text that begins with one of the folders `tops`."""
    word = re.compile(r'(?<![\w./$}{*~-])((?:\.\./)*(?:%s)/[A-Za-z0-9_@+./-]*[A-Za-z0-9_/])(?![*{$<}A-Za-z0-9_])' % '|'.join(map(re.escape, sorted(tops))))
    for m in word.finditer(text):
        path = re.sub(r'^(?:\.\./)+', '', m.group(1))
        last = path.rstrip('/').rsplit('/', 1)[-1]
        if path.endswith('/') or re.search(r'\.[a-z][a-z0-9]{0,11}$', last):
            yield m.start(), path


def beside():
    """Says whether a path that leaves this folder (one that begins with ../) is there: in Git, when this folder is part of a
    larger repository. None when only this folder is here, so that nothing can be said about what is beside it."""
    out = subprocess.run(['git', '-C', str(ROOT), 'rev-parse', '--show-prefix'], capture_output=True, text=True)
    inside = out.stdout.strip().rstrip('/')
    if out.returncode or not inside:
        return None
    listed = subprocess.run(['git', '-C', str(ROOT), 'ls-files', '-z', '--full-name', ':/'], capture_output=True).stdout.decode()
    there = {f for f in listed.split('\0') if f and not f.startswith(inside + '/')}
    if not any('/' in f for f in there):
        return None
    there |= folders(there)
    return lambda path: posixpath.normpath(posixpath.join(inside, path)) in there


def check(files, read, allow, tops=None, outside=None):
    """Findings [(file, line, path)]. files: {public path: where it is}; read(where) gives its text or None;
    outside(path) says whether a path that leaves this folder is there (see beside())."""
    there, dirs = set(files), folders(files)
    tops = tops or {f.split('/', 1)[0] for f in files if '/' in f and not f.startswith('.')}
    found = []
    for name, where in sorted(files.items()):
        if name.startswith(SKIP):
            continue
        text = read(where)
        if text is None:
            continue
        refs = list(mentions(text, tops))
        if name.endswith(('.md', '.html')):
            for m in LINK.finditer(text):
                target = (m.group(1) or m.group(2)).split('#')[0].split('?')[0]
                if target and not re.match(r'[a-z][a-z0-9+.-]*:|//|/|\$|\{', target):
                    refs.append((m.start(), posixpath.normpath(posixpath.join(posixpath.dirname(name), target))))
        for at, path in refs:
            bare = path.rstrip('/')
            if bare.startswith('../') and (outside is None or outside(bare)):
                continue
            if bare in there or bare in dirs or posixpath.join(posixpath.dirname(name), bare) in there | dirs:
                continue
            if any(bare == a or (a.endswith('/') and (bare + '/').startswith(a)) for a in allow):
                continue
            found.append((name, text.count('\n', 0, at) + 1, path))
    return sorted(set(found))


def main(argv):
    if argv not in ([], ['--all']):
        print(__doc__, file=sys.stderr)
        return 2
    files, private = tracked(), []
    if not argv and (ROOT / PATHS).is_file():
        private = list(json.loads((ROOT / PATHS).read_text())['paths'])
    names = published(files, private) if private else {f: f for f in files}
    tops = {f.split('/', 1)[0] for f in files if '/' in f and not f.startswith('.')}

    def read(rel):
        try:
            return (ROOT / rel).read_text()
        except UnicodeDecodeError:
            return None
    found = check(names, read, json.loads((ROOT / ALLOW).read_text())['paths'], tops, beside())
    for name, line, path in found:
        print(f'{name}:{line}: {path} is not there' + (' (private)' if is_private(path, private) or is_private(path + '/', private) else ''))
    print(f'{len(names)} files, {len(found)} findings')
    return 1 if found else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
