#!/usr/bin/env python3
"""Turn a built bundle's tablet stage into one self-contained installer script for stdin.

    tools/ops/make-stdin-installer.py BUNDLE --upgrader runtime --label 4cb19ca \\
        | tools/ops/tablet-ssh t380-a

    --upgrader runtime            upgrade-runtime.sh STAGE LABEL (upgrade-bedroom-runtime.sh in
                                  a stage from before 2026-12-10)
    --upgrader room --mode M      upgrade-bedroom-room.sh STAGE enabled|dormant
    --upgrader tv --mode M        upgrade-bedroom-tv.sh STAGE enabled|dormant
    --upgrader unit               set-unit.sh STAGE LABEL (migrate, or set a staged unit.json)
    --upgrader unit --switch ROOM set-unit.sh STAGE LABEL --switch ROOM
    --stage-only                  stage and check the files, run nothing

The tablets have no copy tool in the deploy path, so every file of BUNDLE/tablet (as listed in
its SHA256SUMS, which is checked here first) travels inside the script as base64. On the
tablet the script stages them in a private directory, checks SHA256SUMS again, and runs the
upgrader with sleep inhibited. The upgrader arms its own 180-second rollback. The script then
checks that the new binary is in place, that the runtime's heartbeat moves and that the
interface logged no QML warnings, and disarms the rollback only if all three hold; otherwise
the rollback is left to restore the previous files. Generalized from the scratchpad
mk-install.py of 2026-12-09, which disarmed the rollback unconditionally.
"""
import argparse
import base64
import hashlib
import re
import sys
from pathlib import Path

# The upgraders' own rule: lower-case letters, digits, inner hyphens, at most 24 characters.
LABEL = re.compile(r'^[a-z0-9](?:[a-z0-9-]{0,22}[a-z0-9])?$')
NAME = re.compile(r'^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$')
# One level of subdirectory is allowed only for a room's manifest (set-unit.sh --switch reads
# STAGE/rooms/ROOM.json).
ROOM_FILE = re.compile(r'^rooms/[a-z]{1,24}\.json$')
UPGRADERS = {
    # The rollback units keep their old names (live tablets have them), whatever the script is called.
    'runtime': ('upgrade-runtime.sh', 'rupert-bedroom-runtime-{label}-rollback.timer'),
    'room': ('upgrade-bedroom-room.sh', 'rupert-bedroom-room-rollback.timer'),
    'tv': ('upgrade-bedroom-tv.sh', 'rupert-bedroom-tv-rollback.timer'),
    'unit': ('set-unit.sh', 'rupert-surface-unit-{label}-rollback.timer'),
}
# Renamed 2026-12-10 (single-room assumption 8); the old names stay in stages as wrappers.
OLD_NAMES = {'upgrade-runtime.sh': 'upgrade-bedroom-runtime.sh'}
UNIT_FILES = ('set-unit.sh', 'surface-lib.sh', 'session.sh', 'unit.py')
ROOM = re.compile(r'^[a-z]{1,24}$')
MODES = ('enabled', 'dormant')
BINARY = 'rupert-surface'


class BundleError(Exception):
    pass


def read_stage(stage):
    """Names and bytes of every file SHA256SUMS lists, after checking each hash."""
    sums = stage / 'SHA256SUMS'
    if not sums.is_file():
        raise BundleError(f'{stage}: no SHA256SUMS')
    files = {}
    for line in sums.read_text().splitlines():
        match = re.match(r'^([0-9a-f]{64}) [ *](.+)$', line)
        if not match or not (NAME.match(match.group(2)) or ROOM_FILE.match(match.group(2))):
            raise BundleError(f'SHA256SUMS: unexpected line {line!r}')
        digest, name = match.groups()
        data = (stage / name).read_bytes()
        if hashlib.sha256(data).hexdigest() != digest:
            raise BundleError(f'{name}: does not match SHA256SUMS')
        files[name] = data
    files['SHA256SUMS'] = sums.read_bytes()
    return files


def heredoc(name, data):
    make = "mkdir -p -m700 'rooms'; " if name.startswith('rooms/') else ''
    return make + f"base64 -d > '{name}' <<'B64'\n" + base64.encodebytes(data).decode() + 'B64'


def build(stage, upgrader, label, mode=None, stage_only=False, stage_dir=None, switch=None):
    if not LABEL.match(label):
        raise BundleError('label: lower-case letters, digits and inner hyphens, at most 24')
    if upgrader not in UPGRADERS:
        raise BundleError(f'upgrader: one of {", ".join(UPGRADERS)}')
    script, timer = UPGRADERS[upgrader]
    if switch is not None and (upgrader != 'unit' or not ROOM.match(switch)):
        raise BundleError('--switch ROOM: the unit upgrader only, ROOM lower-case letters')
    if upgrader in ('runtime', 'unit'):
        if mode is not None:
            raise BundleError(f'the {upgrader} upgrader takes no mode')
        args = [label] + (['--switch', switch] if switch else [])
        if switch is not None and f'rooms/{switch}.json' not in read_stage(Path(stage)):
            raise BundleError(f'--switch {switch}: the stage has no rooms/{switch}.json')
    else:
        if mode not in MODES:
            raise BundleError(f'the {upgrader} upgrader needs --mode {"|".join(MODES)}')
        args = [mode]
    files = read_stage(Path(stage))
    # A stage built before the room-neutral name has only the old one.
    script = OLD_NAMES.get(script, script) if script not in files and OLD_NAMES.get(script) in files else script
    for needed in (UNIT_FILES if upgrader == 'unit' else (script, BINARY)):
        if needed not in files:
            raise BundleError(f'{needed} is not in the stage')
    d = stage_dir or f'/tmp/rupert-stage-{label}'
    if not re.match(r'^/[A-Za-z0-9/._-]+$', d):
        raise BundleError('stage directory: an absolute path without spaces')
    timer = timer.format(label=label)
    out = [
        '# Generated by tools/ops/make-stdin-installer.py; runs as root on the tablet from stdin.',
        f'# upgrader={script} label={label}' + (f' mode={mode}' if mode else ''),
        'set -eu',
        'umask 077',
        f"d='{d}'",
        'rm -rf "$d"; mkdir -m700 "$d"; cd "$d"',
    ]
    out += [heredoc(name, data) for name, data in files.items()]
    out += [
        'if sha256sum -c SHA256SUMS >/dev/null 2>&1; then echo stage-ok=yes; '
        'else echo stage-ok=NO; cd /; rm -rf "$d"; exit 1; fi',
    ]
    if BINARY in files:
        # The heredocs are written under umask 077; the staged runtime must run where it is staged
        # (set-unit.sh asks it for its features and packs before installing it).
        out += [f'chmod 700 {BINARY}']
    if stage_only:
        out += ['echo "staged in $d; nothing run"']
        return '\n'.join(out) + '\n'
    quoted = ' '.join(f"'{a}'" for a in args)
    out += [
        "cat > apply.sh <<'APPLY'",
        'd=$1',
        f'if sh "$d/{script}" "$d" {quoted} > "$d/upgrade.log" 2>&1; then echo upgrade=ok; '
        'else echo upgrade=FAILED; tail -5 "$d/upgrade.log"; exit 1; fi',
        'sleep 30',
        'ok=yes',
        (f'if cmp -s /opt/rupert-surface/{BINARY} "$d/{BINARY}"; then echo binary=new; '
         'else echo binary=OLD; ok=no; fi') if BINARY in files else
        ('if cmp -s /opt/rupert-surface/session.sh "$d/session.sh"; then echo session=new; '
         'else echo session=OLD; ok=no; fi'),
        'f1=$(cut -d, -f2 /run/rupert-surface/heartbeat.json 2>/dev/null || true); sleep 6',
        'f2=$(cut -d, -f2 /run/rupert-surface/heartbeat.json 2>/dev/null || true)',
        'echo "heartbeat: $f1 -> $f2"',
        'if [ -z "$f2" ] || [ "$f1" = "$f2" ]; then ok=no; fi',
        'w=$(journalctl --no-pager --since "-2min" -o cat _UID="$(id -u greetd)" 2>/dev/null'
        ' | grep -ci -E "warning|ReferenceError|TypeError" || true)',
        'echo "qml-warnings=${w:-unknown}"',
        '[ "${w:-1}" = 0 ] || ok=no',
        'if [ "$ok" = yes ]; then',
        f'  systemctl disable --now {timer}; echo "accepted: rollback disarmed"',
        'else',
        f'  echo "NOT accepted: {timer} left armed; the previous files come back when it fires"',
        '  exit 1',
        'fi',
        'APPLY',
        'date +%H:%M:%S',
        'status=0',
        f'systemd-inhibit --what=sleep --why="rupert upgrade {label}" sh apply.sh "$d" || status=$?',
        'cd /; rm -rf "$d"',
        'exit $status',
    ]
    return '\n'.join(out) + '\n'


def main(argv=None):
    ap = argparse.ArgumentParser(prog='make-stdin-installer.py',
                                 description=__doc__.splitlines()[0])
    ap.add_argument('bundle', type=Path, help='bundle output directory (holds tablet/)')
    ap.add_argument('--upgrader', required=True, choices=sorted(UPGRADERS))
    ap.add_argument('--label', required=True, help='names this install, e.g. the short revision')
    ap.add_argument('--mode', choices=MODES)
    ap.add_argument('--stage', default='tablet', help='stage subdirectory of the bundle')
    ap.add_argument('--switch', metavar='ROOM', help='unit upgrader: become ROOM')
    ap.add_argument('--stage-only', action='store_true')
    ap.add_argument('--stage-dir', help='directory on the tablet (default /tmp/rupert-stage-LABEL)')
    ap.add_argument('--out', type=Path, help='write here instead of stdout')
    args = ap.parse_args(argv)
    try:
        text = build(args.bundle / args.stage, args.upgrader, args.label, args.mode,
                     args.stage_only, args.stage_dir, args.switch)
    except (BundleError, OSError) as error:
        print(f'make-stdin-installer: {error}', file=sys.stderr)
        return 2
    if args.out:
        args.out.write_text(text)
    else:
        sys.stdout.write(text)
    return 0


if __name__ == '__main__':
    sys.exit(main())
