"""Test helpers: a throwaway bundle and a fake tablet root. Nothing here is real data."""
import copy
import hashlib
import json
import os
import struct
from pathlib import Path

DT_MODEL = 'Example Tab (SM-T380 test fixture)'
REVISION = 2

BASE_MANIFEST = {
    'format': 'rupert-surface-bundle/1', 'bundle': 'second-tablet-t380', 'version': '0.1.0',
    'status': 'candidate', 'source_revision': '0123456789abcdef0123456789abcdef01234567',
    'target': {'product_model': 'SM-T380', 'codename': 'gta2swifi', 'arch': 'aarch64', 'soc_ids': [307],
               'board_id': [8, REVISION], 'dt_model': DT_MODEL, 'dt_compatible': 'samsung,gta2swifi'},
    'components': {
        'bootloader': {'state': 'ready', 'version': '1', 'board_specific': True,
                       'covers': {'soc_ids': [307], 'board_revisions': [REVISION]},
                       'files': [{'path': 'bootloader/lk2nd.img', 'role': 'bootloader', 'write_target': 'BOOT'}]},
        'base': {'state': 'ready', 'version': '1', 'board_specific': True,
                 'files': [{'path': 'base/system.img', 'role': 'system image', 'write_target': 'USERDATA'}]},
        'runtime': {'state': 'ready', 'version': '1', 'board_specific': False, 'surfaces': ['legacy', 'bedroom'],
                    'requires': {'packages': {'qt6-qtbase': '6.12.0-r0', 'qt6-qtdeclarative': '6.12.0-r2'},
                                 'backlight': '1a94000.dsi.0'},
                    'files': [{'path': 'runtime/rupert-surface', 'role': 'interface',
                               'install_path': '/opt/rupert-surface/rupert-surface'}]},
        'guard': {'state': 'not-applicable', 'board_specific': True,
                  'reason': 'no charge guard is qualified for this board; supervised charging only'},
        'tools': {'state': 'ready', 'version': '1', 'board_specific': False,
                  'files': [{'path': 'tools/provision.py', 'role': 'provisioning'}]},
    },
}


def make_bundle(directory, change=None, on_tablet_only=False, write=True):
    """Write a consistent bundle; `change(manifest)` may edit it before checksums are added.

    With write=False only the manifest is built and returned: tests that put hostile paths in
    a manifest must never have those paths written.
    """
    directory = Path(directory)
    manifest = copy.deepcopy(BASE_MANIFEST)
    if change:
        change(manifest)
    for name, component in manifest['components'].items():
        for entry in component.get('files', []):
            data = ('contents of ' + entry['path']).encode()
            entry.setdefault('sha256', hashlib.sha256(data).hexdigest())
            entry.setdefault('bytes', len(data))
            if not write or (on_tablet_only and name in ('bootloader', 'base')):
                continue
            target = (directory / entry['path']).resolve()
            assert directory.resolve() in target.parents, 'fixture path escapes the bundle'
            target.parent.mkdir(parents=True, exist_ok=True)
            target.write_bytes(data)
    if write:
        (directory / 'manifest.json').write_text(json.dumps(manifest))
    return manifest


def make_tablet(root, model=DT_MODEL, compatible=('samsung,gta2swifi', 'qcom,msm8917'), soc=307,
                revision=REVISION, sysfs_soc=307, qt='6.12.0-r0', backlight='1a94000.dsi.0', profile=None):
    root = Path(root)
    tree = root / 'proc/device-tree'
    tree.mkdir(parents=True)
    (tree / 'model').write_bytes(model.encode() + b'\0')
    (tree / 'compatible').write_bytes(b''.join(c.encode() + b'\0' for c in compatible))
    (tree / 'qcom,msm-id').write_bytes(struct.pack('>2I', soc, 0))
    (tree / 'qcom,board-id').write_bytes(struct.pack('>2I', 8, revision))
    if profile:
        node = tree / 'i2c-12/sm5703mfd@49'
        node.mkdir(parents=True)
        (node / 'rupert,charge-profile').write_bytes(profile.encode() + b'\0')
    if sysfs_soc is not None:
        (root / 'sys/devices/soc0').mkdir(parents=True)
        (root / 'sys/devices/soc0/soc_id').write_text(f'{sysfs_soc}\n')
    if backlight:
        (root / 'sys/class/backlight' / backlight).mkdir(parents=True)
    (root / 'lib/apk/db').mkdir(parents=True)
    (root / 'lib/apk/db/installed').write_text(
        f'P:qt6-qtbase\nV:{qt}\n\nP:qt6-qtdeclarative\nV:6.12.0-r2\n\nP:musl\nV:1.2.5-r0\n\n')
    for directory in ('etc/rupert-surface', 'etc/ssh', 'home/user', 'var/lib', 'opt/rupert-surface'):
        (root / directory).mkdir(parents=True)
    # What a carelessly built image would carry: host keys shared by every unit flashed from it.
    for kind in ('ed25519', 'rsa', 'ecdsa'):
        (root / f'etc/ssh/ssh_host_{kind}_key').write_text('baked into the image\n')
        (root / f'etc/ssh/ssh_host_{kind}_key.pub').write_text('baked into the image\n')
    (root / 'etc/hostname').write_text('image-default-name\n')
    (root / 'etc/machine-id').write_text('0' * 32 + '\n')
    (root / 'opt/rupert-surface/rupert-surface').write_bytes(b'contents of runtime/rupert-surface')
    return root


def make_stage(directory, extra=None):
    directory = Path(directory)
    directory.mkdir(parents=True, exist_ok=True)
    (directory / 'site.json').write_text(json.dumps(
        {'host': 'gateway.example.test', 'port': 8443, 'server_name': 'gateway.example.test'}))
    (directory / 'ca.pem').write_text('-----BEGIN CERTIFICATE-----\nfixture\n-----END CERTIFICATE-----\n')
    for name, text in (extra or {}).items():
        (directory / name).write_text(text)
    return directory


def make_keygen(directory, fail=False):
    """A stand-in for ssh-keygen that writes distinct key files where -f points."""
    path = Path(directory) / 'ssh-keygen'
    body = 'exit 1\n' if fail else (
        'while [ $# -gt 0 ]; do if [ "$1" = -f ]; then out=$2; fi; shift; done\n'
        'head -c 24 /dev/urandom | od -An -tx1 | tr -d " \\n" > "$out"\n'
        'printf "public half of %s\\n" "$(cat "$out")" > "$out.pub"\n')
    path.write_text('#!/bin/sh\n' + body)
    os.chmod(path, 0o755)
    return str(path)


def snapshot(root):
    """Every path under root with its mode and content, to prove nothing changed."""
    out = {}
    for path in sorted(Path(root).rglob('*')):
        key = path.relative_to(root).as_posix()
        if path.is_symlink():
            out[key] = ('link', os.readlink(path))
        elif path.is_dir():
            out[key] = ('dir', path.stat().st_mode)
        else:
            out[key] = ('file', path.stat().st_mode, path.read_bytes())
    return out
