"""Building from saved packages: complete or stopped, with the package's name, and never from elsewhere.

    python3 -m unittest discover -s hardware/own-build -p 'test_*.py'
"""
import base64
import contextlib
import hashlib
import http.server
import io
import re
import subprocess
import tarfile
import tempfile
import threading
import unittest
import urllib.error
import urllib.request
from pathlib import Path

import saved_packages as saved

HERE = Path(__file__).resolve().parent
LIST = HERE / 'saved-2026-12-04.tsv'
INSTALLED = HERE.parents[1] / 'hardware/sm-t385/build/first-image/rootfs-packages.txt'


class Saved(unittest.TestCase):
    """A folder with two packages, an index that also has an empty package, and one source."""

    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.folder = Path(tmp.name) / 'saved'
        (self.folder / 'packages-a').mkdir(parents=True)
        (self.folder / 'inputs').mkdir()
        (self.folder / 'inputs/kernel.tar.gz').write_bytes(b'source')
        index = ''
        for name, version, size in (('lamp', '1.2-r0', 9), ('lamp-dev', '1.2_rc1-r3', 9), ('everything', '7-r1', 0)):
            checksum = hashlib.sha1(name.encode()).digest()
            index += f'C:Q1{base64.b64encode(checksum).decode()}\nP:{name}\nV:{version}\nS:5\nI:{size}\n\n'
            if size:
                (self.folder / f'packages-a/{name}-{version}.{checksum.hex()[:8]}.apk').write_bytes(name.encode())
        with tarfile.open(self.folder / 'packages-a/APKINDEX.53194aba.tar.gz', 'w:gz') as archive:
            entry = tarfile.TarInfo('APKINDEX')
            entry.size = len(index)
            archive.addfile(entry, io.BytesIO(index.encode()))
        self.list = Path(tmp.name) / 'list.tsv'
        self.log = Path(tmp.name) / 'refused.txt'
        self.list.write_text(self.run_it('list', self.folder))

    def run_it(self, *arguments):
        with contextlib.redirect_stdout(io.StringIO()) as out:
            saved.main([str(a) for a in arguments])
        return out.getvalue()

    def lamp(self):
        return next(self.folder.glob('packages-a/lamp-1.2-r0.*'))

    def test_a_whole_folder_passes(self):
        self.assertIn('4 saved files, all as listed', self.run_it('check', self.list, self.folder))

    def test_a_missing_and_a_changed_file_stop_it_by_name(self):
        self.lamp().unlink()
        (self.folder / 'inputs/kernel.tar.gz').write_bytes(b'other')
        with self.assertRaises(SystemExit) as stopped:
            self.run_it('check', self.list, self.folder)
        self.assertIn('missing: lamp 1.2-r0', str(stopped.exception))
        self.assertIn('differs from the list: kernel (input)', str(stopped.exception))

    def test_a_package_no_index_knows_stops_it(self):
        (self.folder / 'packages-a/stray-1-r0.00000000.apk').write_bytes(b'x')
        with self.assertRaises(SystemExit) as stopped:
            self.run_it('list', self.folder)
        self.assertIn('stray 1-r0', str(stopped.exception))

    def test_a_list_cannot_name_a_file_outside_the_folder(self):
        self.list.write_text('package\ta\t1-r0\t' + '0' * 64 + '\t../a-1-r0.00000000.apk\n')
        with self.assertRaises(SystemExit):
            saved.read_list(self.list)

    def serve(self):
        mirror = saved.handler(saved.addresses(saved.read_list(self.list), self.folder), self.folder, self.log)
        server = http.server.ThreadingHTTPServer(('127.0.0.1', 0), mirror)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f'http://127.0.0.1:{server.server_port}/alpine/edge/main/aarch64/'

    def test_the_mirror_has_the_listed_files_and_says_what_else_was_asked_for(self):
        base = self.serve()
        self.assertEqual(urllib.request.urlopen(base + 'lamp-1.2-r0.apk').read(), b'lamp')
        self.assertTrue(urllib.request.urlopen(base + 'APKINDEX.tar.gz').read())
        for address in ('lamp-1.3-r0.apk', 'everything-7-r1.apk', '../../../../inputs/kernel.tar.gz'):
            with self.assertRaises(urllib.error.HTTPError) as refused:
                urllib.request.urlopen(base + address)
            self.assertEqual(refused.exception.code, 404)
        self.assertIn('not among the saved packages: /alpine/edge/main/aarch64/lamp-1.3-r0.apk', self.log.read_text())

    def test_a_file_that_changes_under_the_mirror_is_refused(self):
        base = self.serve()
        self.lamp().write_bytes(b'pmal')
        with self.assertRaises(urllib.error.HTTPError):
            urllib.request.urlopen(base + 'lamp-1.2-r0.apk')
        self.assertIn('lamp 1.2-r0', self.log.read_text())


class TheRealList(unittest.TestCase):
    def test_it_has_every_package_of_the_december_image_that_has_files(self):
        have = {f'{row[1]}-{row[2]}' for row in saved.read_list(LIST) if row[0] == 'package'}
        ours = re.compile(r'(device-samsung-gta2slte|linux-postmarketos-qcom-msm89x7|(py3-)?libcamera(-\w+)?)-')
        absent = [line.split()[0] for line in INSTALLED.read_text().splitlines()]
        absent = [name for name in absent if name not in have and not ours.match(name)]
        # Packages without files (saved_packages.py), each seen in the saved indexes with size 0.
        self.assertEqual(len(absent), 23, absent)
        self.assertIn('hwdata-0.413-r0', absent)

    def test_the_build_has_no_network_when_it_uses_them(self):
        text = (HERE / 'build.sh').read_text()
        self.assertIn('set -- --network none -v "$saved:/saved:ro"', text)
        for script in ('build.sh', 'in-container.sh'):
            subprocess.run(['sh', '-n', str(HERE / script)], check=True)


if __name__ == '__main__':
    unittest.main()
