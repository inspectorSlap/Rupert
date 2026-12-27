#!/usr/bin/env python3
"""Fail when a committed file carries private house data.

    python3 tools/checks/private-data.py            # every Git-tracked file, as in the working tree
    python3 tools/checks/private-data.py FILE...    # only these files (paths relative to the repo)
    python3 tools/checks/private-data.py --public FILE...   # as for a public repository: nothing that is
                                                    # only tolerated because this one is private passes
    python3 tools/checks/private-data.py --counts ...       # how many of each kind, and nothing else

What it looks for, in every tracked text file:

  address   IPv4 addresses outside the documentation ranges (192.0.2.0/24, 198.51.100.0/24,
            203.0.113.0/24), loopback, 0.0.0.0, multicast and broadcast; and IPv6 addresses
            outside 2001:db8::/32 and ::1. Version strings such as foo-10.2.2.0-r1 are not
            addresses. 172.16.42.1 (postmarketOS's USB-network default) is allowed everywhere.
  mac       MAC addresses, except postmarketOS's fixed USB placeholders and the obvious fakes
            (00:00:00:00:00:00, ff:ff:ff:ff:ff:ff, aa:bb:cc:dd:ee:XX).
  serial    `adb -s <serial>` / `fastboot -s <serial>` with a literal value, and `serialno=<value>`.
  secret    private key blocks, SSH public keys with a body, JSON web tokens (Home Assistant's
            long-lived tokens are JWTs) and long Bearer values.
  path      a Mac home directory (/Users/<name>/).
  email     e-mail addresses outside example domains and the upstream sources listed in the
            allowlist.
  file      a tracked file with a private file's name: lights.json, tv.json, doorbell.json,
            devices.json, token.txt, fleet.json, *login*.txt, client*.json, or anything under
            artifacts/.
  term      words from the optional private list private-terms.txt (Wi-Fi names, live entity ids:
            one per line, # comments).
  name      first names from the optional private list private-names.txt, in the same form. A
            name is found in any case and inside an identifier too (`the_lamp_of_quillon`,
            `quillonLamp`), and in a file's path.
  room      a record of a real room: a presence sensor's recording (.looks, or the table
            watch.py writes), a house plan (house.json, or JSON with `places` and `doors`) or
            Home Assistant's history of an entity.
  picture   a picture nobody has looked at. Text cannot be searched for in a picture, so each one is
            listed with its SHA-256 in pictures.json, by the person who looked at it: `approved`, or
            `private` for one that shows the household and may only stay while the repository is
            private. A new or changed picture fails until it is listed:
                python3 tools/checks/private-data.py --approve PICTURE...
                python3 tools/checks/private-data.py --approve-private PICTURE...
            A picture written into a text file (`data:image/...`) counts as one of that file's.

The private lists are in artifacts/private/, which Git ignores; RUPERT_PRIVATE_LISTS names another
folder. When one is missing the check says so and the other kinds still run. What is on a list is
never printed, only its line number there.

Known, deliberate values live in tools/checks/private-data-allow.json, each with its reason
(test fixtures in gateway tests, for instance). An entry with `"private": true` holds only while
the repository is private. Findings print as `path:line: kind: masked
value`: the value is masked so the output can go into a CI log.

Exit status: 0 clean, 1 findings, 2 usage error.
"""
from __future__ import annotations

import collections
import fnmatch
import hashlib
import ipaddress
import json
import os
import re
import subprocess
import sys
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
ALLOW_FILE = Path(__file__).with_name('private-data-allow.json')
PICTURES_FILE = Path(__file__).with_name('pictures.json')


def private_lists() -> Path:
    """The folder of the private lists: RUPERT_PRIVATE_LISTS, else artifacts/private of this checkout,
    else of the main checkout (a worktree shares the main checkout's private files), as
    tools/ops/tablet_ssh.py finds the fleet file."""
    if os.environ.get('RUPERT_PRIVATE_LISTS'):
        return Path(os.environ['RUPERT_PRIVATE_LISTS'])
    here = REPO / 'artifacts/private'
    if here.exists():
        return here
    try:
        common, prefix = subprocess.run(['git', '-C', str(REPO), 'rev-parse', '--path-format=absolute', '--git-common-dir',
                                         '--show-prefix'], capture_output=True, text=True, check=True).stdout.split('\n')[:2]
        main = Path(common).parent / prefix / 'artifacts/private'
        return main if main.exists() else here
    except (OSError, subprocess.CalledProcessError):
        return here


TERMS_FILE = private_lists() / 'private-terms.txt'
NAMES_FILE = private_lists() / 'private-names.txt'
MAX_BYTES = 4 * 1024 * 1024

# Not preceded or followed by a version-string character ('-', '.', '+', '~', word), so package
# versions such as foo-10.2.2.0-r1 and 1.2.16.1-r0 are not mistaken for addresses.
IPV4 = re.compile(r'(?<![-.+~\w])(\d{1,3}(?:\.\d{1,3}){3})(?![-.+~\w]|\.\d)')
# Candidates only; ipaddress decides. At least two colons and a hex digit on each side of one.
IPV6 = re.compile(r'(?<![\w:.])((?:[0-9A-Fa-f]{1,4}:){1,7}(?::|[0-9A-Fa-f]{1,4})(?:[0-9A-Fa-f:]*))(?![\w:])')
MAC = re.compile(r'(?<![\w:-])((?:[0-9A-Fa-f]{2}[:-]){5}[0-9A-Fa-f]{2})(?![\w:-])')
SERIAL = re.compile(r'\b(?:adb|fastboot)\b[^\n|;&]{0,40}?\s-s\s+([^\s<$"\'{(`\\]\S*)|\bserialno\s*[=:]\s*([A-Za-z0-9]{6,})')
SECRET = re.compile(
    r'-----BEGIN [A-Z ]*PRIVATE KEY-----\s*\n\s*[A-Za-z0-9+/=]{40,}'
    r'|\bssh-(?:ed25519|rsa|ecdsa-sha2-nistp\d+) AAAA[A-Za-z0-9+/]{40,}'
    r'|\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}'
    r'|\bBearer\s+(?!\{|\$|<)[A-Za-z0-9._~+/-]{32,}')
HOME_PATH = re.compile(r'/Users/([A-Za-z0-9._-]+)/')
EMAIL = re.compile(r'\b[A-Za-z0-9._%+-]+@([A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,})\b')
# Last labels that make user@host.<label> an ssh target, a systemd unit instance or an example.
NOT_MAIL = {'local', 'service', 'timer', 'socket', 'target', 'mount', 'path', 'slice', 'test',
            'example', 'invalid', 'localhost', 'lan', 'home', 'internal'}
PICTURES = ('.png', '.jpg', '.jpeg', '.gif', '.webp', '.svg', '.ico', '.bmp', '.tif', '.tiff', '.heic', '.pdf', '.mp4', '.mov')
EMBEDDED = re.compile(r'data:image/[a-z+.-]+;base64,[A-Za-z0-9+/]{200,}')
ROOM_FILES = ('house.json', '*.looks')
ROOM_RECORD = re.compile(
    r'^seconds,entity,value\s*$'                                               # a recording of sensors
    r'|"places"\s*:\s*\{(?=[\s\S]*"doors"\s*:\s*\[)'                            # a house plan
    r'|"entity_id"\s*:\s*"[a-z_]+\.[^"]+"[^{}]*(?:\{[^{}]*\}[^{}]*)?"last_changed"\s*:\s*"\d{4}-', re.M)
PRIVATE_NAMES = ('lights.json', 'tv.json', 'doorbell.json', 'devices.json', 'token.txt',
                 'fleet.json', '*login*.txt', 'client*.json')

DOC_V4 = [ipaddress.ip_network(n) for n in ('192.0.2.0/24', '198.51.100.0/24', '203.0.113.0/24')]
DOC_V6 = ipaddress.ip_network('2001:db8::/32')
ULA = ipaddress.ip_network('fc00::/7')
PLACEHOLDER_MACS = {'ba:ad:f0:0d:ca:fe', 'de:ad:be:ef:ca:fe', '00:00:00:00:00:00',
                    'ff:ff:ff:ff:ff:ff'}


def load_allow(path: Path = ALLOW_FILE) -> dict:
    data = json.loads(path.read_text())
    for entry in data.get('values', []) + data.get('files', []):
        if not entry.get('reason'):
            raise SystemExit(f'{path}: every allowlist entry needs a reason: {entry}')
    return data


def public(allow: dict) -> dict:
    """The allowlist as a public repository has it."""
    return {k: [e for e in allow.get(k, []) if not e.get('private')] for k in ('values', 'files')}


def allowed(allow: dict, kind: str, value: str, rel: str) -> bool:
    low = value.lower()
    for entry in allow.get('values', []):
        if entry['kind'] != kind or entry['value'].lower() != low:
            continue
        paths = entry.get('paths')
        if not paths or any(fnmatch.fnmatch(rel, p) for p in paths):
            return True
    return False


def file_allowed(allow: dict, rel: str, kind: str) -> bool:
    return any(fnmatch.fnmatch(rel, e['path']) and kind in e.get('kinds', [kind])
               for e in allow.get('files', []))


def mask(kind: str, value: str) -> str:
    if kind == 'address':
        if '.' in value and ':' not in value:
            a, b = value.split('.')[:2]
            return f'{a}.{b}.*.*'
        return value.split(':')[0] + ':*'
    if kind == 'mac':
        return value[:2] + ':**:**:**:**:**'
    if kind == 'email':
        return '*@' + value.split('@', 1)[1]
    if kind == 'path':
        return '/Users/*/'
    return '***'


def public_or_private_v4(text: str):
    for m in IPV4.finditer(text):
        value = m.group(1)
        try:
            ip = ipaddress.IPv4Address(value)
        except ValueError:
            continue  # 300.1.1.1 and friends: not an address
        if (ip.is_loopback or ip.is_unspecified or ip.is_multicast or ip == ipaddress.IPv4Address('255.255.255.255')
                or any(ip in n for n in DOC_V4)):
            continue
        yield m.start(1), value


def v6(text: str):
    for m in IPV6.finditer(text):
        value = m.group(1)
        if value.count(':') < 2:
            continue
        try:
            ip = ipaddress.IPv6Address(value)
        except ValueError:
            continue
        if ip.is_loopback or ip.is_unspecified or ip.is_multicast or ip in DOC_V6:
            continue
        first = value.split(':', 1)[0].lower()
        if ip.is_link_local or ip in ULA:
            # fe80::1, fd00::1, fe80:: (a prefix): no interface identifier, nothing to identify.
            if int(ip) & 0xFFFFFFFFFFFFFFFF < 0x10000:
                continue
        elif not (len(first) == 4 and first[0] in '23'):
            # Times, ratios and short hex runs (1:2:3::) that merely parse; a global unicast
            # address starts with a four-digit 2xxx or 3xxx group.
            continue
        yield m.start(1), value


def name_pattern(name: str) -> re.Pattern:
    """A name as a word of its own or as a part of an identifier: after anything that is not a letter,
    or with a capital after a small letter; before anything that is not a small letter
    (a name in capitals: before no letter at all)."""
    small, first, all_big = (re.escape(n) for n in (name.lower(), name[:1].upper() + name[1:].lower(), name.upper()))
    return re.compile(rf'(?<![^\W\d_])(?:{small}|{first})(?![a-z])|(?<=[a-z]){first}(?![a-z])'
                      rf'|(?<![^\W\d_]){all_big}(?![^\W\d_])')


def scan_text(rel: str, text: str, allow: dict, terms: list[tuple[int, str]], names: list[tuple[int, str]] = ()):
    """Yield (line, kind, masked) for every finding in one file's text."""
    def line_of(pos: int) -> int:
        return text.count('\n', 0, pos) + 1

    found = []
    for pos, value in public_or_private_v4(text):
        found.append((pos, 'address', value))
    for pos, value in v6(text):
        found.append((pos, 'address', value))
    for m in MAC.finditer(text):
        value = m.group(1).lower().replace('-', ':')
        if value in PLACEHOLDER_MACS or value.startswith('aa:bb:cc:dd:ee:'):
            continue
        found.append((m.start(1), 'mac', value))
    for m in SERIAL.finditer(text):
        value = m.group(1) or m.group(2)
        found.append((m.start(), 'serial', value))
    for m in SECRET.finditer(text):
        found.append((m.start(), 'secret', m.group(0)[:12]))
    for m in HOME_PATH.finditer(text):
        found.append((m.start(), 'path', m.group(0)))
    for m in EMAIL.finditer(text):
        if m.group(1).lower().rsplit('.', 1)[-1] in NOT_MAIL:
            continue  # ssh user@host.local, systemd unit@instance.service, example domains
        found.append((m.start(), 'email', m.group(0)))
    for n, term in terms:
        for m in re.finditer(r'(?<![\w])' + re.escape(term) + r'(?![\w])', text, re.IGNORECASE):
            found.append((m.start(), 'term', f'#{n}'))
    small = text.lower() if names else ''
    for n, name in names:
        if name.lower() not in small:
            continue        # most files: much quicker than the pattern
        for m in name_pattern(name).finditer(text):
            found.append((m.start(), 'name', f'#{n}'))
    for m in ROOM_RECORD.finditer(text):
        found.append((m.start(), 'room', m.group(0)[:12]))
    for pos, kind, value in sorted(found):
        if kind != 'term' and (allowed(allow, kind, value, rel) or file_allowed(allow, rel, kind)):
            continue
        yield line_of(pos), kind, (f'private {kind} on line {value[1:]} of {(TERMS_FILE if kind == "term" else NAMES_FILE).name}'
                                   if kind in ('term', 'name') else mask(kind, value))


def tracked_files() -> list[str]:
    out = subprocess.run(['git', '-C', str(REPO), 'ls-files', '-z'], check=True,
                         capture_output=True).stdout.decode()
    return [f for f in out.split('\0') if f]


def load_terms(path: Path = TERMS_FILE) -> list[tuple[int, str]] | None:
    if not path.is_file():
        return None
    terms = []
    for n, raw in enumerate(path.read_text(errors='replace').splitlines(), 1):
        term = raw.strip()
        if term and not term.startswith('#') and len(term) >= 3:
            terms.append((n, term))
    return terms


def load_pictures(path: Path = PICTURES_FILE) -> dict:
    """{'approved': {path: sha256}, 'private': {path: sha256}}"""
    data = json.loads(path.read_text()) if path.is_file() else {}
    return {k: data.get(k, {}) for k in ('approved', 'private')}


def approve(files: list[str], status: str, path: Path = PICTURES_FILE) -> None:
    """List pictures as looked at, and drop those that are gone."""
    data = json.loads(path.read_text()) if path.is_file() else {}
    for rel in files:
        digest = hashlib.sha256((REPO / rel).read_bytes()).hexdigest()
        for k in ('approved', 'private'):
            data.setdefault(k, {}).pop(rel, None)
        data[status][rel] = digest
    for k in ('approved', 'private'):
        data[k] = {rel: d for rel, d in sorted(data.get(k, {}).items()) if (REPO / rel).is_file()}
    path.write_text(json.dumps(data, indent=0, ensure_ascii=False) + '\n')


def check_picture(rel: str, data: bytes, pictures: dict, is_public: bool) -> str | None:
    digest = hashlib.sha256(data).hexdigest()
    if pictures['approved'].get(rel) == digest or (not is_public and pictures['private'].get(rel) == digest):
        return None
    if rel in pictures['approved'] or rel in pictures['private']:
        return 'it shows the household' if pictures['private'].get(rel) == digest else 'it has changed since it was looked at'
    return 'nobody has looked at it'


def check(files: list[str], allow: dict, terms: list[tuple[int, str]], names: list[tuple[int, str]] = (),
          pictures: dict | None = None, is_public: bool = False) -> list[str]:
    """`pictures` None: pictures are not checked."""
    if is_public:
        allow = public(allow)
    problems = []
    for rel in files:
        name = rel.rsplit('/', 1)[-1]
        if (rel.startswith('artifacts/') or any(fnmatch.fnmatch(name, p) for p in PRIVATE_NAMES)) \
                and not file_allowed(allow, rel, 'file'):
            problems.append(f'{rel}: file: a private file name is tracked')
        if any(fnmatch.fnmatch(name, p) for p in ROOM_FILES) and not file_allowed(allow, rel, 'room'):
            problems.append(f'{rel}: room: a record of a room is tracked')
        if not file_allowed(allow, rel, 'name'):
            for n, private in names:
                if name_pattern(private).search(rel):
                    # The path is where the name is: it is not repeated here.
                    problems.append(f'(a file path): name: private name on line {n} of {NAMES_FILE.name}')
        path = REPO / rel
        if not path.is_file() or path.is_symlink():
            continue
        data = path.read_bytes()
        is_picture = name.lower().endswith(PICTURES)
        embedded = not is_picture and len(data) <= MAX_BYTES and EMBEDDED.search(data.decode('utf-8', errors='replace'))
        if pictures is not None and (is_picture or embedded) and not file_allowed(allow, rel, 'picture'):
            why = check_picture(rel, data, pictures, is_public)
            if why:
                problems.append(f'{rel}: picture: {why}')
        if len(data) > MAX_BYTES or b'\0' in data[:8192]:
            continue  # binary or very large: images, fonts, archives
        text = data.decode('utf-8', errors='replace')
        own_allowlist = rel == 'tools/checks/private-data-allow.json'
        for line, kind, shown in scan_text(rel, text, allow, terms, names):
            if own_allowlist and kind not in ('term', 'name'):
                continue  # the allowlist names its values; the private lists are still checked
            problems.append(f'{rel}:{line}: {kind}: {shown}')
    return problems


def main(argv: list[str]) -> int:
    options = {a for a in argv if a.startswith('-')}
    files = [a for a in argv if a not in options]
    if options & {'-h', '--help'}:
        print(__doc__)
        return 0
    approving = options & {'--approve', '--approve-private'}
    if options - {'--public', '--counts', '--approve', '--approve-private'} or len(approving) > 1 or (approving and not files):
        print(__doc__, file=sys.stderr)
        return 2
    if approving:
        approve(files, 'private' if '--approve-private' in approving else 'approved')
        return 0
    allow = load_allow()
    files = files or tracked_files()
    terms, names = load_terms(TERMS_FILE), load_terms(NAMES_FILE)
    problems = check(files, allow, terms or [], names or [], load_pictures(), '--public' in options)
    if '--counts' in options:
        for kind, count in sorted(collections.Counter(p.split(': ')[1] for p in problems).items()):
            print(f'{kind}: {count}')
    else:
        for p in problems:
            print(p)
    notes = [f'no {path.name} (Wi-Fi names, entity ids and names on it not checked)' if found is None
             else f'{len(found)} private {what}' for path, found, what in
             ((TERMS_FILE, terms, 'terms'), (NAMES_FILE, names, 'names'))]
    print(f'{len(files)} files, {len(problems)} findings; ' + '; '.join(notes))
    return 1 if problems else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
