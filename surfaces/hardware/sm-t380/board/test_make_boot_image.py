"""make_boot_image.py on invented images: what it takes, what it refuses, and what it writes.

    python3 -m unittest discover -s hardware/sm-t380/board -p 'test_*.py'

The real inputs are not in Git (Samsung's firmware, the earlier project's bootloader binary).
"""
import contextlib
import hashlib
import io
import struct
import tempfile
import unittest
from pathlib import Path

import make_boot_image as M
import pack_image


def tree(model, chip=307, board=(8, 5)):
    """A device tree with only the root properties that are read."""
    names = b'model\0qcom,msm-id\0qcom,board-id\0'

    def prop(offset, value):
        return struct.pack('>III', 3, len(value), offset) + value + b'\0' * (-len(value) % 4)
    body = (struct.pack('>I', 1) + b'\0' * 4 + prop(0, model.encode() + b'\0')
            + prop(6, struct.pack('>II', chip, 0)) + prop(18, struct.pack('>II', *board)) + struct.pack('>II', 2, 9))
    start = 40 + 16
    total = start + len(body) + len(names)
    return (struct.pack('>10I', 0xd00dfeed, total, start, start + len(body), 40, 17, 16, 0, len(names), len(body))
            + b'\0' * 16 + body + names)


def code(fill=b'\x11'):
    blob = bytearray(fill * 4096)
    struct.pack_into('<3I', blob, 0x24, 0x016F2818, 0, len(blob))
    return bytes(blob)


T380 = 'Samsung GTA2SWIFI PROJECT Rev%02d'


class MakeBootImage(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.dir = Path(self.tmp.name)
        self.trees = [tree(T380 % n, board=(8, n)) for n in (0, 1, 5)]
        self.lk = self.put('lk2nd.img', pack_image.pack(code(), [tree('Samsung GTA2SLTE PROJECT Rev05', 303)]))
        self.stock = self.put('boot.img', pack_image.pack(code(b'\x22'), self.trees))
        self.sha = hashlib.sha256(self.lk.read_bytes()).hexdigest()

    def put(self, name, data):
        (self.dir / name).write_bytes(data)
        return self.dir / name

    def refuses(self, words, stock):
        with self.assertRaises(M.Refused) as caught:
            M.make(self.lk, stock, self.sha)
        self.assertIn(words, str(caught.exception))

    def test_the_result_is_the_bootloader_code_with_the_stock_trees_in_order(self):
        image, count = M.make(self.lk, self.stock, self.sha)
        self.assertEqual(count, 3)
        self.assertEqual(pack_image.split(image), (code(), self.trees))

    def test_another_bootloader_file_is_refused(self):
        with self.assertRaises(M.Refused):
            M.make(self.lk, self.stock)

    def test_the_other_models_firmware_is_refused(self):
        self.refuses('SM-T385', self.put('t385.img', pack_image.pack(code(), [tree('Samsung GTA2SLTE PROJECT Rev05', 303)])))

    def test_another_chip_or_board_is_refused(self):
        self.refuses("not the SM-T380's", self.put('chip.img', pack_image.pack(code(), [tree(T380 % 5, 303)])))
        self.refuses('revision 05', self.put('rev.img', pack_image.pack(code(), [tree(T380 % 4, board=(8, 4))])))

    def test_a_compressed_or_foreign_file_is_refused(self):
        self.refuses('compressed', self.put('boot.img.lz4', b'\x04\x22\x4d\x18' + b'\0' * 64))
        self.refuses('not an Android boot image', self.put('x.img', b'\0' * 4096))

    def test_an_untried_result_is_written_only_when_asked_for(self):
        out = self.dir / 'out.img'
        args = ['--lk2nd', str(self.lk), '--stock-boot', str(self.stock), '--out', str(out)]
        known, M.LK2ND_SHA256 = M.LK2ND_SHA256, self.sha
        M.make.__defaults__ = (self.sha,)
        try:
            said = io.StringIO()
            with contextlib.redirect_stderr(said), contextlib.redirect_stdout(said):
                self.assertEqual(M.main(args), 1)
                self.assertFalse(out.exists())
                self.assertEqual(M.main(args + ['--allow-untested']), 0)
                self.assertTrue(out.exists())
                self.assertEqual(M.main(args + ['--allow-untested']), 1)      # never over an existing file
        finally:
            M.LK2ND_SHA256 = known
            M.make.__defaults__ = (known,)
        self.assertEqual(said.getvalue().count('UNTESTED'), 2)


if __name__ == '__main__':
    unittest.main()
