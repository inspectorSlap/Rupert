#!/usr/bin/env python3
"""Create only a local image; never flash any device.

    python3 assemble-image.py                      # fleet image: the login account is locked
    python3 assemble-image.py --development-login  # the first tablet's way: a password kept in
                                                   # /build/private/development-login.txt

pmbootstrap install needs a password. For a fleet image it gets a random one that is never
written anywhere, and the account is then locked ('!') in both the root filesystem and the
image, so the image has no usable password. Each unit gets its own login and access key later
(hardware/sm-t380/image/make_unit_image.sh). The development mode is the 2026-12-04 behaviour
that built the first SM-T385 image; its password file stays private.
"""
import argparse
import os
import secrets
import stat
import subprocess
import sys
import time
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import image_checks  # noqa: E402

USER = 'user'
IMAGE = '/build/pmbootstrap/chroot_native/home/pmos/rootfs/samsung-gta2slte.img'
ROOTFS = Path('/build/pmbootstrap/chroot_rootfs_samsung-gta2slte')
ROOT_PARTITION = 2

parser = argparse.ArgumentParser(description=__doc__.splitlines()[0])
parser.add_argument('--development-login', action='store_true',
                    help='keep a usable password in the private file (first development tablet only)')
parser.add_argument('--saved-mirror', metavar='ADDRESS',
                    help='the mirror inside the build container the packages came from; the finished '
                         'image names the public ones instead (hardware/own-build/saved_packages.py)')
args = parser.parse_args()

os.umask(0o077)
private = Path('/build/private')
private.mkdir(exist_ok=True)
if args.development_login:
    credential = private / 'development-login.txt'
    if not credential.exists():
        credential.write_text(''.join(secrets.choice('0123456789') for _ in range(12)) + '\n')
    password = credential.read_text().strip()
else:
    password = secrets.token_urlsafe(32)  # never stored; the account is locked below
expected = IMAGE


def partition_nodes(loop):
    """Create /dev nodes for a loop device's partitions (Docker may not) and return them."""
    nodes = []
    for part in sorted(loop.glob(loop.name + 'p*')):
        major, minor = map(int, (part / 'dev').read_text().strip().split(':'))
        node = Path('/dev') / part.name
        number = os.makedev(major, minor)
        if node.exists():
            current = node.stat()
            if not stat.S_ISBLK(current.st_mode):
                raise RuntimeError(f'Unexpected non-block device: {node}')
            if current.st_rdev == number:
                nodes.append(node)
                continue
            node.unlink()
        os.mknod(node, stat.S_IFBLK | 0o600, number)
        nodes.append(node)
    return nodes


def lock_file(shadow):
    text = shadow.read_text()
    locked = image_checks.lock_shadow(text, USER)
    temporary = shadow.with_name('shadow.rupert-new')
    temporary.write_text(locked)
    os.chmod(temporary, stat.S_IMODE(shadow.stat().st_mode))
    os.chown(temporary, shadow.stat().st_uid, shadow.stat().st_gid)
    os.replace(temporary, shadow)
    if USER in image_checks.usable_passwords(shadow.read_text()):
        raise RuntimeError(f'{shadow}: {USER} still has a usable password')


def name_public_mirrors(repositories):
    """An image made from saved packages must not look for its updates on the build machine."""
    if not args.saved_mirror:
        return
    text = repositories.read_text()
    for ours, public in (('alpine/', 'https://dl-cdn.alpinelinux.org/alpine/'),
                         ('postmarketos/', 'https://mirror.nura.eco/postmarketos/')):
        text = text.replace(args.saved_mirror + ours, public)
    if args.saved_mirror in text or 'https://' not in text:
        raise RuntimeError(f'{repositories}: not as expected')
    repositories.write_text(text)


def lock_in_image(image):
    """Lock the login account inside the image's root filesystem (partition 2)."""
    loop = subprocess.check_output(['losetup', '--find', '--show', '--partscan', image],
                                   text=True).strip()
    target = Path('/build/lock-root')
    target.mkdir(parents=True, exist_ok=True)
    try:
        nodes = partition_nodes(Path('/sys/class/block') / Path(loop).name)
        root = [n for n in nodes if n.name.endswith('p%d' % ROOT_PARTITION)]
        if len(root) != 1:
            raise RuntimeError('image root partition not found')
        subprocess.run(['mount', str(root[0]), str(target)], check=True)
        try:
            lock_file(target / 'etc/shadow')
            name_public_mirrors(target / 'etc/apk/repositories')
        finally:
            subprocess.run(['umount', str(target)], check=True)
    finally:
        subprocess.run(['losetup', '--detach', loop], check=True)


owned_nodes = []
for backing in Path('/sys/class/block').glob('loop*/loop/backing_file'):
    if backing.read_text().strip() == expected:
        loop = backing.parent.parent
        owned_nodes.extend(Path('/dev') / part.name for part in loop.glob(loop.name + 'p*'))
with (private / 'image-shutdown.log').open('w') as log:
    subprocess.run(['pmbootstrap', '--as-root', '-c', '/build/pmbootstrap.cfg', 'shutdown'],
                   stdout=log, stderr=subprocess.STDOUT, check=True)
for node in owned_nodes:
    if node.exists() and not (Path('/sys/class/block') / node.name).exists():
        if not stat.S_ISBLK(node.stat().st_mode):
            raise RuntimeError(f'Unexpected non-block device: {node}')
        node.unlink()
command = ['pmbootstrap', '--as-root', '-c', '/build/pmbootstrap.cfg', '-j', '3', '-y',
           'install', '--no-split', '--no-sparse', '--password', password]
with (private / 'image-install.log').open('w') as log:
    process = subprocess.Popen(command, stdout=log, stderr=subprocess.STDOUT)
    while process.poll() is None:
        # Docker may not propagate loop partition device nodes into /dev.
        # Only handle a loop device backed by this exact local image.
        for backing in Path('/sys/class/block').glob('loop*/loop/backing_file'):
            try:
                if backing.read_text().strip() != expected:
                    continue
                partition_nodes(backing.parent.parent)
            except FileNotFoundError:
                pass  # Partition scan/detach races are normal.
        time.sleep(0.25)
    result = process
password = None
print('Local image assembly exit status:', result.returncode)
if result.returncode == 0 and not args.development_login:
    subprocess.run(['pmbootstrap', '--as-root', '-c', '/build/pmbootstrap.cfg', 'shutdown'],
                   stdout=subprocess.DEVNULL, stderr=subprocess.STDOUT, check=True)
    lock_file(ROOTFS / 'etc/shadow')
    name_public_mirrors(ROOTFS / 'etc/apk/repositories')
    lock_in_image(IMAGE)
    print(f'Login account {USER!r} locked in the root filesystem and the image.')
raise SystemExit(result.returncode)
