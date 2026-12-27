#!/usr/bin/env python3
"""Make the SM-T380's bootloader image from two files you fetch yourself. Local file work
only; nothing here talks to a tablet.

    make_boot_image.py --lk2nd lk2nd-gta2slte.img --stock-boot boot.img --out OUT.img

  --lk2nd       lk2nd-gta2slte.img from github.com/akprof2000/samsung-t385-postmarketos at
                e6bca89d3f8fc306895c60b213bae740df2a4bb4. Its bootloader code is used byte for
                byte; its device trees (SM-T385) are left out. Checked by SHA-256.
  --stock-boot  boot.img from Samsung's own SM-T380 firmware (the AP file), not compressed.

The SM-T380's first-stage bootloader starts an image only if one of the device trees appended
to it is this board's. So the result is that bootloader code followed by Samsung's own SM-T380
trees, unmodified and in their stock order. That is how the image written to every SM-T380 of
this project was made (BOOT 196cbe9f...), from the firmware T380DXS4CUD3; with the same two
files this script gives that file, byte for byte, and says so. With another firmware version
the trees may differ: the script then says the result is UNTESTED and stops, unless you add
--allow-untested.

Exit status: 0 made, 1 refused (nothing written).
"""
import argparse
import hashlib
import struct
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import inspect_image  # noqa: E402
import pack_image  # noqa: E402

LK2ND_SHA256 = '172a4d9deeadb7b0679fe00c06ac6101065477b9d72ef210ec0386af6b7be709'
TESTED_SHA256 = '196cbe9f18ce7b9828313d699356a8ef79d1d1bb6fcc83f30f2d577f9eb9a5b8'
CHIP = 307                       # qcom,msm-id of the SM-T380 (APQ8017)
BOARD = [8, 5]                   # qcom,board-id of board revision 05, the only one tried


class Refused(Exception):
    pass


def sha256(data):
    return hashlib.sha256(data).hexdigest()


def stock_trees(path):
    """Samsung's device trees from a stock SM-T380 boot.img, in their order."""
    head = Path(path).read_bytes()[:8]
    if head[:4] == b'\x04\x22\x4d\x18':
        raise Refused('the stock boot image is still compressed: unpack it first (lz4 -d boot.img.lz4 boot.img)')
    if head != b'ANDROID!':
        raise Refused('the stock boot image is not an Android boot image')
    with tempfile.TemporaryDirectory() as scratch:
        info = inspect_image.inspect(path, scratch)
        if info['dt_size']:
            raise Refused('the stock boot image keeps its device trees in a table, not appended: not the layout '
                          'this board was checked with')
        trees = [(Path(scratch) / f'dtb-{n}.dtb').read_bytes() for n in range(1, len(info['embedded_dtbs']) + 1)]
    if not trees:
        raise Refused('the stock boot image has no device trees')
    boards = []
    for tree in info['embedded_dtbs']:
        root = tree['root_properties']
        model = ' '.join(root.get('model', []))
        if 'GTA2SLTE' in model.upper():
            raise Refused('this is SM-T385 firmware. Nothing from one model may go on the other')
        if 'GTA2SWIFI' not in model.upper() or root.get('qcom,msm-id', [None])[0] != CHIP:
            raise Refused(f'a device tree in the stock boot image is not the SM-T380\'s ({model or "no model"})')
        boards.append(root.get('qcom,board-id'))
    if BOARD not in boards:
        raise Refused('the stock boot image has no tree for board revision 05, the only one tried')
    return trees


def make(lk2nd, stock_boot, lk2nd_sha256=LK2ND_SHA256):
    data = Path(lk2nd).read_bytes()
    if sha256(data) != lk2nd_sha256:
        raise Refused('the lk2nd file is not the one this was tried with (SHA-256 differs)')
    code, _t385_trees = pack_image.split(data)
    trees = stock_trees(stock_boot)
    return pack_image.pack(code, trees), len(trees)


def main(argv=None):
    ap = argparse.ArgumentParser(description=__doc__.splitlines()[0])
    ap.add_argument('--lk2nd', required=True)
    ap.add_argument('--stock-boot', required=True)
    ap.add_argument('--out', required=True)
    ap.add_argument('--allow-untested', action='store_true', help='write a result nobody has started a tablet with')
    a = ap.parse_args(argv)
    try:
        if Path(a.out).exists():
            raise Refused(f'{a.out} exists already')
        image, count = make(a.lk2nd, a.stock_boot)
        digest = sha256(image)
        if digest != TESTED_SHA256 and not a.allow_untested:
            raise Refused(f'the result (SHA-256 {digest}) is UNTESTED: not the image this project\'s SM-T380s '
                          'start with. Use the boot.img of T380DXS4CUD3, or add --allow-untested if you accept that '
                          'the tablet may not start')
    except (Refused, OSError, AssertionError, struct.error) as error:
        print(f'refused: {error}', file=sys.stderr)
        return 1
    Path(a.out).write_bytes(image)
    print(f'{a.out}: {len(image)} bytes, {count} SM-T380 device trees, SHA-256 {digest}')
    print('This is the image this project\'s SM-T380s start with.' if digest == TESTED_SHA256 else
          'UNTESTED: nobody has started a tablet with this image.')
    return 0


if __name__ == '__main__':
    sys.exit(main())
