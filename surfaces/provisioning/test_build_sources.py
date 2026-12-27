"""The committed image build sources are the ones the manifest records, and carry nothing private.

    cd provisioning && python3 -m unittest test_build_sources
"""
import hashlib
import json
import re
import unittest
from pathlib import Path

import inventory

REPO = Path(__file__).resolve().parents[1]
BUILD = REPO / 'hardware/sm-t385/build'

# Files that differ from hardware/sm-t385/build/first-image/manifest.json on purpose; each is explained in BUILD/README.md.
DELIBERATE = {
    'build-in-linux.sh': 'fetches the camera file that is not in Git',
    'pmbootstrap.cfg': 'sanitized: no fixed host name, no ssh_keys setting',
    'assemble-image.py': 'sanitized: fleet images lock the login account',
    'validate-rootfs.py': 'adds the unit-identity checks',
    'overlay/device/ucm-HiFi.conf': 'microphone fix applied after the image was built',
    'overlay/device/APKBUILD': 'the checksum of that microphone fix',
}
# Not in Git: camera-file.sh downloads it when a build runs. Where it has been, it must be the recorded one.
FETCHED = {'overlay/kernel/0015-s5k4h5-preview-mode.patch'}
# postmarketOS's fixed USB-network placeholders (deviceinfo), not any device's address.
PLACEHOLDER_MACS = {'ba:ad:f0:0d:ca:fe', 'de:ad:be:ef:ca:fe'}

# Not preceded or followed by a version-string character ('-', '.', word), so package versions
# such as foo-10.2.2.0-r1 are not mistaken for addresses.
PRIVATE_IPV4 = re.compile(r'(?<![-.\w])(?:10\.\d{1,3}|192\.168|172\.(?:1[6-9]|2\d|3[01]))\.\d{1,3}\.\d{1,3}(?![-.\w])')
MAC = re.compile(r'\b(?:[0-9a-fA-F]{2}:){5}[0-9a-fA-F]{2}\b')
FASTBOOT_SERIAL = re.compile(r'fastboot\s+-s\s+(?!<)\S+')
KEYS = re.compile(r'-----BEGIN [A-Z ]*PRIVATE KEY-----|\bssh-(?:ed25519|rsa) AAAA|Bearer [A-Za-z0-9._-]{20,}')


def committed_sanitized_files():
    """Every file under an inventory entry that was committed after sanitizing."""
    for e in inventory.load()['inputs']:
        if 'sanitized' not in e:
            continue
        root = REPO / e['path']
        for path in ([root] if root.is_file() else sorted(root.rglob('*'))):
            if path.is_file() and '__pycache__' not in path.parts:
                yield path


class Manifest(unittest.TestCase):
    def test_build_files_match_the_manifest_except_the_explained_ones(self):
        files = json.loads((REPO / 'hardware/sm-t385/build/first-image/manifest.json').read_text())['files']
        readme = (BUILD / 'README.md').read_text()
        differing = set()
        for name, digest in files.items():
            path = BUILD / name
            if name in FETCHED and not path.exists():
                continue
            self.assertTrue(path.is_file(), name)
            if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
                differing.add(name)
        self.assertEqual(differing, set(DELIBERATE))
        for name in DELIBERATE:
            self.assertIn(f'`{name}`', readme, f'{name} differs but README.md does not say why')

    def test_pmbootstrap_config_has_no_host_name_or_key_setting(self):
        config = (BUILD / 'pmbootstrap.cfg').read_text()
        self.assertNotRegex(config, r'(?m)^\s*hostname\s*=')
        self.assertNotRegex(config, r'(?m)^\s*ssh_keys?\s*=')


class Privacy(unittest.TestCase):
    def test_no_address_serial_or_key_in_committed_build_sources(self):
        paths = list(committed_sanitized_files())
        self.assertGreater(len(paths), 80)
        for path in paths:
            text = path.read_text(errors='replace')
            where = path.relative_to(REPO)
            self.assertIsNone(PRIVATE_IPV4.search(text), f'{where}: home-network address')
            macs = set(m.lower() for m in MAC.findall(text)) - PLACEHOLDER_MACS
            self.assertEqual(macs, set(), f'{where}: MAC address')
            self.assertIsNone(FASTBOOT_SERIAL.search(text), f'{where}: fastboot serial')
            self.assertIsNone(KEYS.search(text), f'{where}: key or token')

    def test_t380_board_has_no_workspace_backups(self):
        names = [p.name for p in (REPO / 'hardware/sm-t380/board').iterdir()]
        self.assertFalse([n for n in names if '.before-' in n], names)


if __name__ == '__main__':
    unittest.main()
