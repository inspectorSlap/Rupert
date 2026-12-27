"""The SM-T380 tree generator still produces the committed trees from the committed SM-T385 sources.

    python3 -m unittest discover -s hardware/sm-t380/board -p 'test_*.py'
"""
import importlib.util
import subprocess
import sys
import tempfile
import unittest
from pathlib import Path

HERE = Path(__file__).resolve().parent
REPO = HERE.parents[2]
KERNEL = REPO / 'hardware/sm-t385/build/overlay/kernel'


def generator():
    spec = importlib.util.spec_from_file_location('make_linux_dts', HERE / 'make_linux_dts.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class Regenerate(unittest.TestCase):
    def setUp(self):
        self.out = Path(tempfile.mkdtemp())
        subprocess.run([sys.executable, '-I', str(HERE / 'make_linux_dts.py'),
                        str(KERNEL / 'msm8917-samsung-gta2slte.dts'),
                        str(KERNEL / 'gta2slte_wcnss_pronto.dtsi'), str(self.out)],
                       check=True, capture_output=True)

    def test_wcnss_include_is_the_committed_one(self):
        self.assertEqual((self.out / 'gta2swifi_wcnss_pronto.dtsi').read_bytes(),
                         (HERE / 'gta2swifi_wcnss_pronto.dtsi').read_bytes())

    def test_tree_is_the_committed_one_plus_the_guard(self):
        made = (self.out / 'msm8917-samsung-gta2swifi.dts').read_text()
        committed = (HERE / 'msm8917-samsung-gta2swifi.dts').read_text()
        self.assertEqual(made, committed + generator().GUARD)
        self.assertIn('rupert,charge-profile = "sm-t380-rev05-v1"', made)


class Packer(unittest.TestCase):
    """pack_image.py on synthetic parts: split(pack(x)) == x, and bad parts are refused."""

    def setUp(self):
        spec = importlib.util.spec_from_file_location('pack_image', HERE / 'pack_image.py')
        self.pack = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(self.pack)
        lk = bytearray(4096)
        lk[0x24:0x30] = (0x016F2818).to_bytes(4, 'little') + (0).to_bytes(4, 'little') \
            + len(lk).to_bytes(4, 'little')
        self.lk = bytes(lk)
        self.dtb = self.pack.FDT_MAGIC + (64).to_bytes(4, 'big') + bytes(56)

    def test_round_trip(self):
        image = self.pack.pack(self.lk, [self.dtb, self.dtb])
        self.assertEqual(image[:8], b'ANDROID!')
        self.assertEqual(len(image) % self.pack.PAGE, 0)
        self.assertEqual(self.pack.split(image), (self.lk, [self.dtb, self.dtb]))
        self.assertEqual(self.pack.pack(*self.pack.split(image)), image)

    def test_refuses_a_blob_that_hides_the_trees(self):
        with self.assertRaises(SystemExit):
            self.pack.pack(self.lk + b'\0', [self.dtb])
        with self.assertRaises(SystemExit):
            self.pack.check_dtb(self.dtb[:-1], 'short.dtb')


if __name__ == '__main__':
    unittest.main()
