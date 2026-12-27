"""Every asset generator writes exactly the PNGs that are committed.

    python3 -m unittest tools/test_surface_assets.py      # needs numpy and Pillow

Each pack's runtime/surfaces/*/assets/generate.py (and runtime/system/assets/generate.py) is run
on a copy of its folder, with tools/surface_assets.py beside it as in the repository, and every
PNG it writes must be byte-identical to the committed one. This is what lets the shared drawing
primitives move into tools/surface_assets.py without a pixel changing. Skipped where numpy or
Pillow is not installed (the repository's other tests need neither).
"""
import filecmp
import shutil
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

REPO = Path(__file__).resolve().parents[1]
GENERATORS = ['runtime/surfaces/twolamps/assets', 'runtime/surfaces/seasonal/assets',
              'runtime/surfaces/manylights/assets', 'runtime/system/assets']
try:
    import numpy  # noqa: F401
    import PIL  # noqa: F401
    HAVE = True
except ImportError:
    HAVE = False


@unittest.skipUnless(HAVE, 'numpy and Pillow are needed to run the asset generators')
class Generators(unittest.TestCase):
    def test_every_generator_writes_the_committed_bytes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            (root / 'tools').mkdir()
            shutil.copy(REPO / 'tools/surface_assets.py', root / 'tools/surface_assets.py')
            for folder in GENERATORS:
                with self.subTest(folder=folder):
                    dest = root / folder
                    dest.mkdir(parents=True)
                    shutil.copy(REPO / folder / 'generate.py', dest / 'generate.py')
                    run = subprocess.run([sys.executable, 'generate.py'], cwd=dest, capture_output=True, text=True, timeout=600)
                    self.assertEqual(run.returncode, 0, run.stderr)
                    written = sorted(p.name for p in dest.glob('*.png'))
                    committed = sorted(p.name for p in (REPO / folder).glob('*.png'))
                    self.assertEqual(written, committed)
                    changed = [n for n in written if not filecmp.cmp(dest / n, REPO / folder / n, shallow=False)]
                    self.assertEqual(changed, [], f'{folder}: these PNGs come out different')


if __name__ == '__main__':
    unittest.main()
