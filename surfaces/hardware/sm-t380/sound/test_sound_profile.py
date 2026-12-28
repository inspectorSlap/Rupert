"""Reproduce the SM-T380 image builder's sound profile without a tablet or image."""
import hashlib
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


SOUND = Path(__file__).resolve().parent
BASE = SOUND.parents[1] / "sm-t385/build/overlay/device/ucm-HiFi.conf"


class SoundProfileTest(unittest.TestCase):
    def test_own_build_checksums(self):
        builder = (SOUND.parent / "image/make_unit_image.sh").read_text()
        readme = (SOUND / "README.md").read_text()
        with tempfile.TemporaryDirectory() as directory:
            profile = Path(directory) / "HiFi.conf"
            shutil.copyfile(BASE, profile)
            before = hashlib.sha256(profile.read_bytes()).hexdigest()
            with (SOUND / "gta2swifi-sound-profile.patch").open("rb") as patch:
                subprocess.run(["patch", "-s", "-F", "0", "HiFi.conf"],
                               cwd=directory, stdin=patch, check=True)
            after = hashlib.sha256(profile.read_bytes()).hexdigest()

        for label, source, digest in [
            ("Input", 'sha "$UCM"', before),
            ("Output", "sha /tmp/HiFi.conf", after),
        ]:
            with self.subTest(stage=label):
                self.assertIn(f'test "$({source})" = {digest} ', builder)
                self.assertRegex(readme, rf"(?m)^\| {label} .*?\| `{digest}` \|$")
