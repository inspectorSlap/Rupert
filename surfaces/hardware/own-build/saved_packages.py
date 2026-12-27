#!/usr/bin/env python3
"""Build from a folder of saved packages, and from nothing else.

    saved_packages.py check LIST FOLDER         every file is there and is the one listed, or stop
    saved_packages.py serve LIST FOLDER LOG     the package mirror, on this machine only
    saved_packages.py list FOLDER               print a list for a folder (how LIST was made)

LIST is tracked in Git; the folder never is. A line of LIST is five fields with tabs between:

    package  NAME                VERSION  SHA-256  FILE
    index    MIRROR/REPOSITORY   -        SHA-256  FILE     a repository's signed list of packages
    input    WHAT                -        SHA-256  FILE     a source archive, or the build machine

A package file is called NAME-VERSION.CHECKSUM.apk, as Alpine's own cache calls it. CHECKSUM is the
start of the checksum that the signed index gives, so each file is tied to the repository it came
from. Packages with an installed size of zero have no file: they only name other packages, apk
never fetches them, and the index is all there is of them.

`serve` answers on 127.0.0.1 for a build in a container that has no network at all. It hashes each
file as it sends it. What isn't in LIST is refused and its name written to LOG. There is no other
place to get it from, so the build stops there.
"""
import base64
import hashlib
import http.server
import re
import sys
import tarfile
from pathlib import Path

PORT = 8099
ARCH = 'aarch64'
APK = re.compile(r'(?P<name>.+)-(?P<version>[0-9][^-]*-r[0-9]+)\.(?P<checksum>[0-9a-f]{8})\.apk')
# Which repository each saved index is, by the names the 2026-12-04 build's cache gave them.
INDEXES = {'APKINDEX.53194aba.tar.gz': 'alpine/edge/main', 'APKINDEX.180de0ad.tar.gz': 'alpine/edge/community',
           'APKINDEX.9b60f87e.tar.gz': 'alpine/edge/testing', 'APKINDEX.69615ce8.tar.gz': 'alpine/v3.23/main',
           'APKINDEX.5ecaf5a7.tar.gz': 'postmarketos/main',
           'APKINDEX.0d459957.tar.gz': 'postmarketos/extra-repos/systemd/main'}


def sha256(path):
    digest = hashlib.sha256()
    with open(path, 'rb') as file:
        for block in iter(lambda: file.read(1 << 20), b''):
            digest.update(block)
    return digest.hexdigest()


def read_list(path):
    rows = []
    for number, line in enumerate(Path(path).read_text().splitlines(), 1):
        if not line or line.startswith('#'):
            continue
        row = line.split('\t')
        if len(row) != 5 or row[0] not in ('package', 'index', 'input') or not re.fullmatch('[0-9a-f]{64}', row[3]) \
                or row[4].startswith('/') or '..' in Path(row[4]).parts:
            raise SystemExit(f'{path}: line {number} is not a line of a package list')
        rows.append(row)
    if not rows:
        raise SystemExit(f'{path}: an empty list')
    return rows


def label(row):
    return f'{row[1]} {row[2]}' if row[0] == 'package' else f'{row[1]} ({row[0]})'


def check(rows, folder):
    """The things wrong with the folder, one line each."""
    wrong = []
    for row in rows:
        path = Path(folder) / row[4]
        if not path.is_file():
            wrong.append(f'missing: {label(row)}, {row[4]}')
        elif sha256(path) != row[3]:
            wrong.append(f'differs from the list: {label(row)}, {row[4]}')
    return wrong


def read_index(path):
    """[{field letter: value}] for each package of an APKINDEX.tar.gz."""
    with tarfile.open(path) as archive:
        text = archive.extractfile('APKINDEX').read().decode()
    return [dict((line[0], line[2:]) for line in block.split('\n') if line[1:2] == ':')
            for block in text.split('\n\n') if block.strip()]


def short_checksum(package):
    return base64.b64decode(package['C'][2:]).hex()[:8]


def addresses(rows, folder):
    """{address: row}: what the mirror has. A package is served only where that repository's own
    index has the same name, version and checksum."""
    files = {}
    for row in rows:
        if row[0] == 'package':
            found = APK.fullmatch(Path(row[4]).name)
            if not found or (found['name'], found['version']) != (row[1], row[2]):
                raise SystemExit(f'the list calls {row[4]} {label(row)}')
            files[row[1], row[2], found['checksum']] = row
    served, placed = {}, set()
    for row in rows:
        if row[0] != 'index':
            continue
        base = f'/{row[1]}/{ARCH}/'
        served[base + 'APKINDEX.tar.gz'] = row
        for package in read_index(Path(folder) / row[4]):
            key = (package['P'], package['V'], short_checksum(package))
            if key in files:
                served[f'{base}{key[0]}-{key[1]}.apk'] = files[key]
                placed.add(key)
    lost = sorted(set(files) - placed)
    if lost:
        raise SystemExit('in no saved index: ' + ', '.join(f'{n} {v}' for n, v, _ in lost))
    return served


def handler(served, folder, log):
    class Mirror(http.server.BaseHTTPRequestHandler):
        protocol_version = 'HTTP/1.1'

        def refuse(self, code, reason):
            with open(log, 'a') as file:
                file.write(reason + '\n')
            self.send_response(code)
            self.send_header('Content-Length', '0')
            self.end_headers()

        def do_GET(self):
            row = served.get(self.path)
            if row is None:
                return self.refuse(404, f'not among the saved packages: {self.path}')
            data = (Path(folder) / row[4]).read_bytes() if (Path(folder) / row[4]).is_file() else None
            if data is None or hashlib.sha256(data).hexdigest() != row[3]:
                return self.refuse(500, f'missing or changed since the check: {label(row)}')
            self.send_response(200)
            self.send_header('Content-Length', str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *_):
            pass
    return Mirror


def make_list(folder):
    folder = Path(folder)
    rows = []
    for path in sorted(folder.glob('packages-a*/*')):
        found = APK.fullmatch(path.name)
        if found:
            rows.append(['package', found['name'], found['version'], sha256(path), str(path.relative_to(folder))])
        elif path.name in INDEXES:
            rows.append(['index', INDEXES[path.name], '-', sha256(path), str(path.relative_to(folder))])
    for path in sorted((folder / 'inputs').iterdir()):
        if not path.name.startswith('.'):
            rows.append(['input', path.name.split('.tar')[0], '-', sha256(path), str(path.relative_to(folder))])
    order = ('index', 'input', 'package')
    return sorted(rows, key=lambda row: (order.index(row[0]), row[1], row[2], row[4]))


def main(arguments):
    if len(arguments) == 2 and arguments[0] == 'list':
        rows = make_list(arguments[1])
        addresses(rows, arguments[1])
        print('\n'.join('\t'.join(row) for row in rows))
    elif len(arguments) == 3 and arguments[0] == 'check':
        rows = read_list(arguments[1])
        wrong = check(rows, arguments[2])
        if wrong:
            raise SystemExit('\n'.join(['The saved packages are not complete. Nothing was built.'] + wrong))
        addresses(rows, arguments[2])
        print(f'{len(rows)} saved files, all as listed')
    elif len(arguments) == 4 and arguments[0] == 'serve':
        served = addresses(read_list(arguments[1]), arguments[2])
        http.server.ThreadingHTTPServer(('127.0.0.1', PORT), handler(served, arguments[2], arguments[3])).serve_forever()
    else:
        raise SystemExit(__doc__)


if __name__ == '__main__':
    main(sys.argv[1:])
