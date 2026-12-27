#!/usr/bin/env python3
"""Install-bundle manifest: format, validation and checksum verification.

Reads only. Used on the build host and on the tablet (stdlib only, Python 3.9+).

    python3 manifest.py validate MANIFEST            # format and rules
    python3 manifest.py verify   BUNDLE_DIRECTORY    # also every file's size and SHA-256

A manifest whose status is "draft" describes a bundle that does not exist yet. It can be
validated as a draft, but nothing that selects, installs or provisions accepts it.
"""
import hashlib
import json
import re
import sys
from pathlib import Path, PurePosixPath

FORMAT = 'rupert-surface-bundle/1'
STATUSES = ('draft', 'candidate', 'released')
COMPONENTS = ('bootloader', 'base', 'runtime', 'guard', 'tools')
COMPONENT_STATES = ('ready', 'missing', 'not-applicable')

# What this tooling may provision. The SM-T385 development tablet is deliberately absent:
# it has its own installers and must never be re-provisioned by this bundle.
# The SoC id and names for the SM-T380 are upstream claims;
# a device that reports anything else is refused, not adapted to.
SUPPORTED_TARGETS = {
    'SM-T380': {'codename': 'gta2swifi', 'soc_ids': [307], 'dt_compatible': 'samsung,gta2swifi'},
}

# Partitions a bundle may name as a write target. SYSTEM is excluded on purpose: on the
# first tablet the unit's own Wi-Fi calibration was recovered from its untouched stock
# SYSTEM partition after Linux booted. Widening this list is a reviewed source change.
ALLOWED_WRITE_TARGETS = ('BOOT', 'USERDATA')

# A bundle is the same for every unit, so it can never carry anything that belongs to one.
FORBIDDEN_NAMES = re.compile(
    r'(^|/)(client\.json|devices\.json|identity\.json|credential-request\.json|site\.json|'
    r'machine-id|authorized_keys|known_hosts|shadow|development-login\.txt|'
    r'ssh_host_[^/]*|id_(rsa|ed25519|ecdsa)[^/]*|[^/]*\.key|[^/]*\.pem|WCNSS_[^/]*)$',
    re.IGNORECASE)

SHA256 = re.compile(r'[0-9a-f]{64}')
WORD = re.compile(r'[a-z]{1,32}')
VERSION = re.compile(r'[0-9A-Za-z][0-9A-Za-z._+-]{0,63}')
REVISION = re.compile(r'[0-9a-f]{40}')


class ManifestError(ValueError):
    pass


def _need(condition, message):
    if not condition:
        raise ManifestError(message)


def _relative(path):
    _need(isinstance(path, str) and path, 'file path must be a non-empty string')
    pure = PurePosixPath(path)
    _need(not pure.is_absolute() and '..' not in pure.parts and '\\' not in path
          and str(pure) == path and path != 'manifest.json', f'unsafe file path: {path}')
    _need(not FORBIDDEN_NAMES.search(path),
          f'{path}: identity, credential and calibration files never go in a bundle')
    return path


def _target(target, draft):
    _need(isinstance(target, dict), 'target must be an object')
    keys = {'product_model', 'codename', 'arch', 'soc_ids', 'board_id', 'dt_model', 'dt_compatible'}
    _need(set(target) == keys, f'target fields must be exactly {sorted(keys)}')
    model = target['product_model']
    _need(model in SUPPORTED_TARGETS, f'unsupported target model: {model!r}')
    known = SUPPORTED_TARGETS[model]
    _need(target['codename'] == known['codename'], 'target codename does not match the model')
    _need(target['dt_compatible'] == known['dt_compatible'], 'target dt_compatible does not match the model')
    _need(target['soc_ids'] == known['soc_ids'], 'target soc_ids do not match the model')
    _need(target['arch'] == 'aarch64', 'target arch must be aarch64')
    board = target['board_id']
    _need(isinstance(board, list) and len(board) == 2, 'target board_id must be [platform, revision]')
    concrete = all(type(v) is int and 0 <= v <= 255 for v in board) and \
        isinstance(target['dt_model'], str) and 0 < len(target['dt_model']) <= 128
    if draft:
        _need(all(v is None or (type(v) is int and 0 <= v <= 255) for v in board), 'target board_id values')
        _need(target['dt_model'] is None or isinstance(target['dt_model'], str), 'target dt_model')
    else:
        _need(concrete, 'target board_id and dt_model must be read from the device before a bundle is cut')


def _component(name, component, draft):
    _need(isinstance(component, dict), f'{name}: must be an object')
    allowed = {'version', 'state', 'board_specific', 'files', 'requires', 'covers', 'profile',
               'surfaces', 'reason'}
    _need(set(component) <= allowed, f'{name}: unknown fields {sorted(set(component) - allowed)}')
    state = component.get('state')
    _need(state in COMPONENT_STATES, f'{name}: state must be one of {COMPONENT_STATES}')
    _need(type(component.get('board_specific')) is bool, f'{name}: board_specific must be true or false')
    files = component.get('files', [])
    _need(isinstance(files, list), f'{name}: files must be a list')
    if state != 'ready':
        _need(isinstance(component.get('reason'), str) and component['reason'].strip(),
              f'{name}: a component that is {state} must say why')
        _need(not files, f'{name}: a component that is {state} lists no files')
        _need(draft or state == 'not-applicable', f'{name}: missing; only a draft may have a missing component')
        return []
    _need(isinstance(component.get('version'), str) and VERSION.fullmatch(component['version']),
          f'{name}: version')
    _need(files, f'{name}: a ready component lists its files')
    seen = []
    for entry in files:
        _need(isinstance(entry, dict), f'{name}: file entries must be objects')
        _need(set(entry) <= {'path', 'sha256', 'bytes', 'role', 'write_target', 'install_path'}
              and {'path', 'sha256', 'bytes', 'role'} <= set(entry), f'{name}: file entry fields')
        path = _relative(entry['path'])
        _need(isinstance(entry['sha256'], str) and SHA256.fullmatch(entry['sha256']), f'{path}: sha256')
        _need(type(entry['bytes']) is int and entry['bytes'] > 0, f'{path}: bytes')
        _need(isinstance(entry['role'], str) and entry['role'], f'{path}: role')
        if 'write_target' in entry:
            _need(entry['write_target'] in ALLOWED_WRITE_TARGETS,
                  f'{path}: {entry["write_target"]!r} is not an allowed write target {ALLOWED_WRITE_TARGETS}')
            _need(name in ('bootloader', 'base'), f'{path}: only bootloader and base name a partition')
        if 'install_path' in entry:
            _need(isinstance(entry['install_path'], str) and entry['install_path'].startswith('/')
                  and '..' not in PurePosixPath(entry['install_path']).parts, f'{path}: install_path')
            _need(not FORBIDDEN_NAMES.search(entry['install_path'].lstrip('/')), f'{path}: install_path')
        seen.append(path)
    requires = component.get('requires', {})
    _need(isinstance(requires, dict), f'{name}: requires must be an object')
    if 'packages' in requires:
        _need(isinstance(requires['packages'], dict) and all(
            isinstance(k, str) and isinstance(v, str) for k, v in requires['packages'].items()),
            f'{name}: requires.packages')
    if 'backlight' in requires:
        _need(isinstance(requires['backlight'], str) and re.fullmatch(r'[A-Za-z0-9._:-]{1,64}', requires['backlight']),
              f'{name}: requires.backlight')
    if name == 'bootloader':
        covers = component.get('covers')
        _need(isinstance(covers, dict) and set(covers) == {'soc_ids', 'board_revisions'}
              and all(isinstance(covers[k], list) and covers[k] and all(type(v) is int for v in covers[k])
                      for k in covers), 'bootloader: covers must list soc_ids and board_revisions')
    if name == 'runtime':
        surfaces = component.get('surfaces')
        _need(isinstance(surfaces, list) and surfaces and all(
            isinstance(s, str) and WORD.fullmatch(s) for s in surfaces), 'runtime: surfaces')
    if name == 'guard':
        _need(isinstance(component.get('profile'), str) and re.fullmatch(r'[a-z0-9-]{1,48}', component['profile'])
              and component['profile'] != 'none', 'guard: profile')
        _need(not component['profile'].startswith('sm-t385'),
              'guard: the SM-T385 charge profile is never applied to another board')
    return seen


def validate(manifest, allow_draft=False):
    """Raise ManifestError unless the manifest is well formed. Returns it unchanged."""
    _need(isinstance(manifest, dict), 'manifest must be an object')
    keys = {'format', 'bundle', 'version', 'status', 'source_revision', 'target', 'components'}
    _need(set(manifest) == keys, f'manifest fields must be exactly {sorted(keys)}')
    _need(manifest['format'] == FORMAT, f'format must be {FORMAT}')
    _need(manifest['status'] in STATUSES, f'status must be one of {STATUSES}')
    draft = manifest['status'] == 'draft'
    _need(allow_draft or not draft, 'this manifest is a draft: no bundle has been built from it')
    _need(isinstance(manifest['bundle'], str) and re.fullmatch(r'[a-z0-9-]{1,48}', manifest['bundle']), 'bundle name')
    _need(isinstance(manifest['version'], str) and VERSION.fullmatch(manifest['version']), 'version')
    revision = manifest['source_revision']
    _need((draft and revision is None) or (isinstance(revision, str) and REVISION.fullmatch(revision)),
          'source_revision must be a full commit id')
    _target(manifest['target'], draft)
    components = manifest['components']
    _need(isinstance(components, dict) and set(components) == set(COMPONENTS),
          f'components must be exactly {COMPONENTS}')
    paths = []
    for name in COMPONENTS:
        paths += _component(name, components[name], draft)
    _need(len(paths) == len(set(paths)), 'a file is listed twice')
    if not draft:
        for name in ('base', 'runtime', 'tools'):
            _need(components[name]['state'] == 'ready', f'{name}: required in a bundle that is not a draft')
        _need(components['guard']['board_specific'] and components['bootloader']['board_specific']
              and components['base']['board_specific'], 'bootloader, base and guard are board specific')
    return manifest


def load(path, allow_draft=False):
    path = Path(path)
    _need(path.is_file() and not path.is_symlink(), f'{path}: not a regular file')
    _need(path.stat().st_size <= 262144, f'{path}: too large')
    try:
        data = json.loads(path.read_text(encoding='utf-8'))
    except (ValueError, UnicodeDecodeError) as error:
        raise ManifestError(f'{path}: {error}') from None
    return validate(data, allow_draft)


def files(manifest):
    return [entry for name in COMPONENTS for entry in manifest['components'][name].get('files', [])]


def digest(path):
    h = hashlib.sha256()
    with open(path, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    return h.hexdigest()


def verify(bundle, required=COMPONENTS):
    """Check a bundle directory against its manifest.json. Returns the manifest.

    Refuses a draft, and any extra, linked, resized or altered file. Files of the components
    named in `required` must all be present; the tablet holds only the components installed
    from inside Linux, so the on-tablet tool requires those and checks any others it finds.
    Reads only.
    """
    bundle = Path(bundle)
    manifest = load(bundle / 'manifest.json')
    listed, needed = {}, set()
    for name in COMPONENTS:
        for entry in manifest['components'][name].get('files', []):
            listed[entry['path']] = entry
            if name in required:
                needed.add(entry['path'])
    present = set()
    for found in sorted(bundle.rglob('*')):
        relative = found.relative_to(bundle).as_posix()
        _need(not found.is_symlink(), f'{relative}: links are not allowed in a bundle')
        if found.is_dir() or relative == 'manifest.json':
            continue
        _need(found.is_file(), f'{relative}: not a regular file')
        _need(relative in listed, f'{relative}: not listed in the manifest')
        present.add(relative)
    for path in sorted(needed - present):
        _need(False, f'{path}: listed but absent')
    for path in sorted(present):
        _need((bundle / path).stat().st_size == listed[path]['bytes'], f'{path}: size differs')
        _need(digest(bundle / path) == listed[path]['sha256'], f'{path}: checksum differs')
    return manifest


def main(argv):
    if len(argv) != 3 or argv[1] not in ('validate', 'verify'):
        print(__doc__.strip(), file=sys.stderr)
        return 2
    try:
        if argv[1] == 'validate':
            manifest = load(argv[2], allow_draft=True)
            print(f'{manifest["bundle"]} {manifest["version"]}: well formed, status {manifest["status"]}')
            return 0 if manifest['status'] != 'draft' else 3
        manifest = verify(argv[2])
        print(f'{manifest["bundle"]} {manifest["version"]}: {len(files(manifest))} files verified')
        return 0
    except ManifestError as error:
        print(f'refused: {error}', file=sys.stderr)
        return 1


if __name__ == '__main__':
    sys.exit(main(sys.argv))
