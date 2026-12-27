"""compare-pictures.py: the same pixels however they are packed, a changed pixel, a missing picture."""
import contextlib
import importlib.util
import io
import struct
import tempfile
import unittest
import zlib
from pathlib import Path

spec = importlib.util.spec_from_file_location('compare_pictures', Path(__file__).with_name('compare-pictures.py'))
cp = importlib.util.module_from_spec(spec)
spec.loader.exec_module(cp)


def png(rows, how=0, level=6):
    """RGB rows, each written with the filter `how`."""
    height, width, body, last = len(rows), len(rows[0]) // 3, b'', bytes(len(rows[0]))
    for row in rows:
        body += bytes([how])
        for i, value in enumerate(row):
            left, up, corner = row[i - 3] if i >= 3 else 0, last[i], last[i - 3] if i >= 3 else 0
            p = left + up - corner
            near = min((abs(p - left), 0, left), (abs(p - up), 1, up), (abs(p - corner), 2, corner))[2]
            body += bytes([(value - [0, left, up, (left + up) // 2, near][how]) & 255])
        last = row

    def chunk(kind, data):
        return struct.pack('>I', len(data)) + kind + data + struct.pack('>I', zlib.crc32(kind + data))
    return (b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', width, height, 8, 2, 0, 0, 0))
            + chunk(b'IDAT', zlib.compress(body, level)) + chunk(b'IEND', b''))


ROWS = [bytes((x * 37 + y * 91) % 256 for x in range(15)) for y in range(4)]


class ComparePictures(unittest.TestCase):
    def test_every_way_of_packing_is_the_same_picture(self):
        for how in range(5):
            self.assertEqual(cp.difference(png(ROWS), png(ROWS, how, 1)), '', how)

    def test_one_changed_pixel_is_found_and_placed(self):
        other = [bytearray(r) for r in ROWS]
        other[2][3 * 4 + 1] ^= 7
        self.assertEqual(cp.difference(png(ROWS), png([bytes(r) for r in other], 4)).split(',', 2)[0], '1 pixels')
        self.assertTrue(cp.difference(png(ROWS), png([bytes(r) for r in other])).endswith('x 4-4, y 2-2'))
        self.assertIn('became', cp.difference(png(ROWS), png(ROWS[:3])))

    def test_folders(self):
        with tempfile.TemporaryDirectory() as d:
            one, two = Path(d) / 'one', Path(d) / 'two'
            for folder in (one, two):
                (folder / 'room').mkdir(parents=True)
                (folder / 'room/a.png').write_bytes(png(ROWS))
            said = io.StringIO()
            with contextlib.redirect_stdout(said):
                self.assertEqual(cp.main([str(one), str(two)]), 0)
                (two / 'room/b.png').write_bytes(png(ROWS))
                self.assertEqual(cp.main([str(one), str(two)]), 1)
                (one / 'room/b.png').write_bytes(png(ROWS[:2]))
                self.assertEqual(cp.main([str(one), str(two)]), 1)
                self.assertEqual(cp.main([str(one), str(two), str(two)]), 0)
            self.assertIn('room/b.png: only after', said.getvalue())
            with contextlib.redirect_stderr(io.StringIO()):
                self.assertEqual(cp.main([str(one)]), 2)


if __name__ == '__main__':
    unittest.main()
