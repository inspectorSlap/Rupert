#!/usr/bin/env python3
"""Give one tablet another surface on the gateway it already has, or other features.

    python3 tools/ops/set-surface.py UNIT BUNDLE --surface seasonal --features tv,light-groups
    python3 tools/ops/set-surface.py UNIT BUNDLE ... --show      # say what would change, change nothing
    python3 tools/ops/set-surface.py UNIT BUNDLE ... --app       # the same surface, the bundle's newer app

It reads the tablet's unit.json, changes only those two things in it and installs it with the
bundle's runtime through set-unit.sh: that keeps the old one, puts it back by itself when the new
one does not run, and prints nothing of the gateway's address. The tablet stays a tablet of its
room's gateway, with its own credential: moving it to another gateway is install_room_instance.sh --switch-device.

Undo: echo 'sh /var/lib/rupert-surface-unit-backup-LABEL/restore.sh' | tools/ops/tablet-ssh UNIT
"""
import argparse, hashlib, json, re, shutil, subprocess, sys, tempfile
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]


def changed(manifest, surface, features):
    """The manifest with its surface and features replaced; the rest is the tablet's own."""
    if not re.fullmatch('[a-z]{1,24}', surface) or not features or len(set(features)) != len(features) or not all(re.fullmatch('[a-z-]{1,24}', f) for f in features):
        raise ValueError('a surface and features are plain names')
    return {**manifest, 'surface': surface, 'features': list(features)}


def stage(bundle, manifest, into):
    """The bundle's tablet files with this manifest, all covered by SHA256SUMS."""
    for f in (Path(bundle) / 'tablet').iterdir():
        if f.is_file():
            shutil.copy2(f, into / f.name)
    (into / 'unit.json').write_text(json.dumps(manifest, indent=2) + '\n')
    names = sorted(f.name for f in into.iterdir() if f.name != 'SHA256SUMS')
    (into / 'SHA256SUMS').write_text(''.join('%s  %s\n' % (hashlib.sha256((into / n).read_bytes()).hexdigest(), n) for n in names))


def installer(bundle, manifest, into, label):
    """The script that installs it, from a bundle of its own in `into`."""
    (into / 'tablet').mkdir()
    stage(bundle, manifest, into / 'tablet')
    return subprocess.run([sys.executable, ROOT / 'tools/ops/make-stdin-installer.py', into, '--upgrader', 'unit', '--label', label], stdout=subprocess.PIPE, cwd=ROOT)


def tablet(unit, script):
    r = subprocess.run([ROOT / 'tools/ops/tablet-ssh', unit], input=script, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, cwd=ROOT, timeout=600)
    return r.returncode, r.stdout.decode('utf-8', 'replace')


def main(argv=None):
    p = argparse.ArgumentParser(description=__doc__.split('\n\n')[0])
    p.add_argument('unit')
    p.add_argument('bundle')
    p.add_argument('--surface', required=True)
    p.add_argument('--features', required=True, help='separated by commas')
    p.add_argument('--show', action='store_true')
    p.add_argument('--app', action='store_true', help="install the bundle's app although the surface and features stay the same")
    a = p.parse_args(argv)
    code, said = tablet(a.unit, b'cat /etc/rupert-surface/unit.json')
    try:
        now = json.loads(said[said.index('{'):said.rindex('}') + 1])
    except ValueError:
        raise SystemExit('%s did not give its unit.json (asleep?)' % a.unit)
    new = changed(now, a.surface, a.features.split(','))
    print('%s: %s (%s)\n   -> %s (%s)' % (a.unit, now['surface'], ', '.join(now['features']), new['surface'], ', '.join(new['features'])))
    if a.show:
        return 0
    if new == now and not a.app:
        print('Nothing was installed: the tablet has this surface already. For the bundle\'s newer app, add --app.')
        return 3
    label = ('%s-%s' % (a.surface, Path(a.bundle).name.removeprefix('bundle-')))[:24]
    with tempfile.TemporaryDirectory() as d:
        r = installer(a.bundle, new, Path(d), label)
    if r.returncode:
        raise SystemExit('no installer')
    code, said = tablet(a.unit, r.stdout)
    print(said[-1500:])
    print("Undo: echo 'sh /var/lib/rupert-surface-unit-backup-%s/restore.sh' | tools/ops/tablet-ssh %s" % (label, a.unit))
    return code


if __name__ == '__main__':
    sys.exit(main())
