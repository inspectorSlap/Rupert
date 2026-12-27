"""Secret and identity checks shared by assemble-image.py and validate-rootfs.py.

Pure functions over file text and a root directory, so they can be tested on any host:

    python3 -m unittest discover -s hardware/sm-t385/build -p 'test_*.py'

A fleet image must carry no usable password, no SSH host key, no machine id and no access key.
Each unit gets those on its own (hardware/sm-t380/image/make_unit_image.sh, provisioning/).
"""
import hashlib
import re
import subprocess
from pathlib import Path

LOCKED = '!'


def _fields(line):
    parts = line.split(':')
    if len(parts) < 2:
        raise ValueError('not a shadow line')
    return parts


def lock_shadow(text, user):
    """Return shadow text with USER's password field replaced by '!' (no password, locked).

    Refuses a file in which USER is missing or appears twice; every other line is unchanged.
    """
    out, found = [], 0
    for line in text.splitlines(keepends=True):
        body = line.rstrip('\n')
        if body and body.split(':', 1)[0] == user:
            parts = _fields(body)
            parts[1] = LOCKED
            line = ':'.join(parts) + line[len(body):]
            found += 1
        out.append(line)
    if found != 1:
        raise ValueError(f'{user}: expected one shadow entry, found {found}')
    return ''.join(out)


def usable_passwords(text):
    """Accounts whose shadow password field would accept a login (an empty field does too)."""
    names = []
    for line in text.splitlines():
        if not line.strip() or line.startswith('#'):
            continue
        name, field = _fields(line)[:2]
        if not field.startswith(('!', '*')):
            names.append(name)
    return names


def _non_empty(path):
    return path.is_file() and path.stat().st_size > 0


def identity_problems(root, allow_login=False):
    """What in the root filesystem ROOT would make it one unit's image rather than a fleet image."""
    root = Path(root)
    found = []
    ssh = root / 'etc/ssh'
    if ssh.is_dir():
        found += [f'SSH host key: etc/ssh/{p.name}' for p in sorted(ssh.glob('ssh_host_*'))]
    machine_id = root / 'etc/machine-id'
    if machine_id.is_file() and machine_id.read_text().strip() not in ('', 'uninitialized'):
        found.append('machine id: etc/machine-id is set')
    dbus_id = root / 'var/lib/dbus/machine-id'
    if not dbus_id.is_symlink() and _non_empty(dbus_id):
        found.append('machine id: var/lib/dbus/machine-id is set')
    homes = [root / 'root'] + sorted(p for p in (root / 'home').glob('*') if p.is_dir())
    for home in homes:
        for name in ('authorized_keys', 'authorized_keys2'):
            keys = home / '.ssh' / name
            if _non_empty(keys):
                found.append(f'access key: {keys.relative_to(root)}')
    shadow = root / 'etc/shadow'
    if not shadow.is_file():
        found.append('etc/shadow is missing')
    elif not allow_login:
        found += [f'usable password: {name}' for name in usable_passwords(shadow.read_text())]
    return found


PANEL_PACKAGES = ('qt6-qtbase', 'qt6-qtbase-wayland', 'qt6-qtdeclarative', 'qt6-qtsvg', 'qt6-qtwayland',
                  'swayidle', 'wlopm')
TREES = {'sm-t380': 'msm8917-samsung-gta2swifi.dtb', 'sm-t385': 'msm8917-samsung-gta2slte.dtb'}


def unpacked(path):
    """A kernel module's bytes, whether or not it is stored compressed."""
    if path.suffix == '.zst':
        return subprocess.run(['zstd', '-dc', str(path)], check=True, capture_output=True).stdout
    return path.read_bytes()


def guard_in_rootfs(root, model, packages):
    """What someone's own build (hardware/own-build) made, as the facts make_unit_image.sh checks.

    Refuses a root filesystem without the model's charging guard in its kernel module and its
    device tree, or without the panel's packages. PACKAGES is `apk list --installed`.
    """
    root, profile = Path(root), f'{model}-rev05-v1'.encode()
    modules = sorted((root / 'usr/lib/modules').glob('*/kernel/drivers/power/supply/sm5703-charger.ko*'))
    if len(modules) != 1:
        raise ValueError(f'expected one charger module, found {len(modules)}')
    if profile not in unpacked(modules[0]):
        raise ValueError(f'the charger module is not the {model} charging guard')
    tree = root / 'boot/dtbs/qcom' / TREES[model]
    if not tree.is_file() or profile not in tree.read_bytes():
        raise ValueError(f'the {model} device tree has no charging-guard lines')
    installed = {}
    for line in packages.splitlines():
        found = re.match(r'^(\S+?)-(\d[^-\s]*)-r\d+ ', line)
        if found:
            installed[found.group(1)] = found.group(2)
    missing = [name for name in PANEL_PACKAGES if name not in installed]
    if missing:
        raise ValueError('packages missing: ' + ', '.join(missing))
    return {'model': model, 'kernel_release': modules[0].relative_to(root / 'usr/lib/modules').parts[0],
            'charger_module_sha256': hashlib.sha256(modules[0].read_bytes()).hexdigest(),
            'dtb_sha256': hashlib.sha256(tree.read_bytes()).hexdigest(),
            'qt_version': installed['qt6-qtbase']}
