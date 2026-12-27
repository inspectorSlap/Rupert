"""The own-build recipe: the project's own, with the model's charging guard compiled in, and nothing else.

    python3 -m unittest discover -s hardware/own-build -p 'test_*.py'
"""
import contextlib
import hashlib
import io
import json
import os
import re
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

import prepare

HARDWARE = Path(__file__).resolve().parents[1]
BUILD = HARDWARE / 'sm-t385/build'
FETCHED = '0015-s5k4h5-preview-mode.patch'      # not in Git: camera-file.sh downloads it when a build runs


class Prepare(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)

    def recipe(self, model):
        dest = Path(self.tmp.name) / model
        with contextlib.redirect_stdout(io.StringIO()):
            prepare.prepare(model, 'Europe/London', dest)
        return dest

    def test_every_source_is_listed_and_its_checksum_is_right(self):
        for model in prepare.MODELS:
            kernel = self.recipe(model) / 'overlay/kernel'
            text = (kernel / 'APKBUILD').read_text()
            listed = re.search('\nsource="\n(.*?)\n"', text, re.S).group(1).split()[1:]
            sums = dict(reversed(line.split('  ')) for line in text.split('sha512sums="\n')[1].rstrip('\n"').splitlines())
            self.assertIn(FETCHED, listed)
            self.assertEqual(sorted({p.name for p in kernel.iterdir()} | {FETCHED}), sorted(['APKBUILD', *(n.replace('$_config', '') or
                             'config-postmarketos-qcom-msm89x7.aarch64' for n in listed)]))
            for path in kernel.iterdir():
                if path.name != 'APKBUILD':
                    self.assertEqual(sums[path.name], hashlib.sha512(path.read_bytes()).hexdigest(), path.name)

    def test_the_file_that_is_fetched_is_the_one_the_tablets_were_built_with(self):
        script, page = (BUILD / 'camera-file.sh').read_text(), (BUILD / 'README.md').read_text()
        want = json.loads((BUILD / 'first-image/manifest.json').read_text())['files']['overlay/kernel/' + FETCHED]
        revision = 'e6bca89d3f8fc306895c60b213bae740df2a4bb4'
        for text in (script, page):
            self.assertIn(want, text)
            self.assertIn(revision, text)
        for build in (HARDWARE / 'own-build/build.sh', BUILD / 'build-in-linux.sh'):
            self.assertIn('camera-file.sh"', build.read_text())
        # Another file under that name is never used, and never replaced either.
        there = Path(self.tmp.name) / 'build'
        (there / 'overlay/kernel').mkdir(parents=True)
        (there / 'camera-file.sh').write_text(script)
        (there / 'overlay/kernel' / FETCHED).write_text('something else')
        ran = subprocess.run(['sh', str(there / 'camera-file.sh')], capture_output=True, text=True, env={'PATH': os.environ['PATH'], 'http_proxy': 'http://127.0.0.1:9', 'https_proxy': 'http://127.0.0.1:9'})
        self.assertEqual(ran.returncode, 1)
        self.assertIn("isn't the file", ran.stderr)
        self.assertEqual((there / 'overlay/kernel' / FETCHED).read_text(), 'something else')
        # And when it can't be downloaded, the build stops and says where to look.
        (there / 'overlay/kernel' / FETCHED).unlink()
        ran = subprocess.run(['sh', str(there / 'camera-file.sh')], capture_output=True, text=True, env={'PATH': os.environ['PATH'], 'http_proxy': 'http://127.0.0.1:9', 'https_proxy': 'http://127.0.0.1:9'})
        self.assertEqual((ran.returncode, list((there / 'overlay/kernel').iterdir())), (1, []))
        self.assertIn('README.md', ran.stderr)

    def test_every_checksum_of_the_packages_that_are_built_is_right(self):
        for part in ('device', 'kernel', 'libcamera'):
            folder = BUILD / 'overlay' / part
            listed = re.findall('^([0-9a-f]{128})  (\\S+)$', (folder / 'APKBUILD').read_text().split('sha512sums="')[1], re.M)
            self.assertTrue(listed)
            for checksum, name in listed:
                if (folder / name).is_file():
                    self.assertEqual(hashlib.sha512((folder / name).read_bytes()).hexdigest(), checksum, name)

    def test_only_the_guard_the_tree_and_the_settings_differ_from_the_projects_recipe(self):
        changed = {'sm-t380': {'overlay/kernel/APKBUILD', 'overlay/libcamera/APKBUILD', 'pmbootstrap.cfg'},
                   'sm-t385': {'overlay/kernel/APKBUILD', 'overlay/libcamera/APKBUILD', 'pmbootstrap.cfg', 'overlay/kernel/msm8917-samsung-gta2slte.dts'}}
        for model in prepare.MODELS:
            dest = self.recipe(model)
            found = {str(p.relative_to(BUILD)) for p in BUILD.rglob('*') if p.is_file() and '__pycache__' not in p.parts
                     and not p.name.startswith('test_') and p.read_bytes() != (dest / p.relative_to(BUILD)).read_bytes()}
            self.assertEqual(found, changed[model])

    def test_each_model_gets_its_own_guard_unedited(self):
        for model, other in (('sm-t380', 'sm-t385'), ('sm-t385', 'sm-t380')):
            kernel = self.recipe(model) / 'overlay/kernel'
            guard = HARDWARE / model / 'kernel-charge-guard'
            self.assertEqual((kernel / 'rupert-sm5703-charger.c').read_bytes(), (guard / 'sm5703-charger.c').read_bytes())
            tree = kernel / ('msm8917-samsung-gta2swifi.dts' if model == 'sm-t380' else 'msm8917-samsung-gta2slte.dts')
            self.assertEqual(tree.read_text().count(f'"{model}-rev05-v1"'), 1)
            self.assertNotIn(f'"{other}-rev05-v1"', tree.read_text())

    def test_the_recipe_is_valid_shell_and_puts_the_guard_in_place(self):
        for model in prepare.MODELS:
            recipe = self.recipe(model) / 'overlay/kernel/APKBUILD'
            subprocess.run(['sh', '-n', str(recipe)], check=True)
            text = recipe.read_text()
            self.assertIn('rupert-sm5703-charger.c drivers/power/supply/sm5703-charger.c', text)
            self.assertEqual('msm8917-samsung-gta2swifi.dtb' in text, model == 'sm-t380')

    def test_a_release_build_drops_the_december_pins_and_a_saved_one_keeps_them(self):
        release = self.recipe('sm-t380')
        kept = Path(self.tmp.name) / 'saved'
        prepare.prepare('sm-t380', 'Europe/London', kept, saved=True)
        for recipe, there in ((release, False), (kept, True)):
            self.assertEqual('linux-headers=' in (recipe / 'overlay/kernel/APKBUILD').read_text(), there)
            self.assertEqual('v3.23' in (recipe / 'pmbootstrap.cfg').read_text(), there)
            camera = (recipe / 'overlay/libcamera/APKBUILD').read_text()
            self.assertEqual('https://gitlab.freedesktop.org/camera/libcamera/-/archive' in camera, there)
            self.assertEqual(prepare.CAMERA_TAR + '  libcamera-v0.7.2.tar\n' in camera, not there)
        self.assertIn('\tlinux-headers\n', (release / 'overlay/kernel/APKBUILD').read_text())

    def test_the_settings_are_the_persons(self):
        cfg = (self.recipe('sm-t380') / 'pmbootstrap.cfg').read_text()
        self.assertIn('timezone = Europe/London', cfg)
        for name in prepare.PANEL_PACKAGES:
            self.assertRegex(cfg, f'extra_packages = .*{name}')

    def test_what_is_refused(self):
        for model, zone in (('sm-t580', 'Europe/London'), ('sm-t380', 'x; reboot'), ('sm-t380', '../etc')):
            with self.assertRaises(SystemExit):
                prepare.prepare(model, zone, Path(self.tmp.name) / 'no')
        with self.assertRaises(SystemExit):
            prepare.prepare('sm-t380', 'Europe/London', self.tmp.name)      # an existing directory

    def test_the_panel_packages_are_the_ones_the_image_check_wants(self):
        sys.path.insert(0, str(BUILD))
        import image_checks
        self.assertEqual(sorted(image_checks.PANEL_PACKAGES), sorted(prepare.PANEL_PACKAGES))


if __name__ == '__main__':
    unittest.main()
