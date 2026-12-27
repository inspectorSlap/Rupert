#!/usr/bin/env python3
"""Compare two folders of pictures (tools/pictures.sh), pixel by pixel.

    python3 tools/checks/compare-pictures.py BEFORE [BEFORE...] AFTER

With several BEFORE folders (the same revision drawn more than once) a picture passes when it equals
the one in any of them: a busy machine can catch a fade one frame earlier or later.
Every PNG under either folder is matched by its path. A picture that differs is named with how
many pixels changed, by how much at most (of 255) and the area they are in. A picture on one side
only is a difference too. Standard library only.

Exit status: 0 all the same, 1 something differs, 2 usage error or nothing to compare.
"""
from __future__ import annotations

import struct
import sys
import zlib
from pathlib import Path


def pixels(data: bytes) -> tuple[int, int, int, list[bytes]]:
    """An 8-bit, not interlaced PNG as (width, height, channels, rows)."""
    if data[:8] != b'\x89PNG\r\n\x1a\n':
        raise ValueError('not a PNG')
    at, body, head = 8, [], None
    while at < len(data):
        size, kind = struct.unpack('>I4s', data[at:at + 8])
        if kind == b'IHDR':
            head = struct.unpack('>IIBBBBB', data[at + 8:at + 8 + size])
        elif kind == b'IDAT':
            body.append(data[at + 8:at + 8 + size])
        at += 12 + size
    if head is None or head[2] != 8 or head[3] not in (0, 2, 4, 6) or head[6] != 0:
        raise ValueError('a kind of PNG this does not read')
    width, height, channels = head[0], head[1], {0: 1, 2: 3, 4: 2, 6: 4}[head[3]]
    raw, stride, rows, last = zlib.decompress(b''.join(body)), width * channels, [], bytes(width * channels)
    for y in range(height):
        start = y * (stride + 1)
        how, row = raw[start], bytearray(raw[start + 1:start + 1 + stride])
        for i in range(stride if how else 0):
            left = row[i - channels] if i >= channels else 0
            up, corner = last[i], last[i - channels] if i >= channels else 0
            if how == 1:
                row[i] = (row[i] + left) & 255
            elif how == 2:
                row[i] = (row[i] + up) & 255
            elif how == 3:
                row[i] = (row[i] + (left + up) // 2) & 255
            else:
                p = left + up - corner
                a, b, c = abs(p - left), abs(p - up), abs(p - corner)
                row[i] = (row[i] + (left if a <= b and a <= c else up if b <= c else corner)) & 255
        last = bytes(row)
        rows.append(last)
    return width, height, channels, rows


def difference(before: bytes, after: bytes) -> str:
    """'' for the same pixels, otherwise what differs."""
    if before == after:
        return ''
    (w, h, n, one), (w2, h2, n2, two) = pixels(before), pixels(after)
    if (w, h, n) != (w2, h2, n2):
        return f'{w}x{h}x{n} became {w2}x{h2}x{n2}'
    count = most = 0
    left, top, right, bottom = w, h, -1, -1
    for y in range(h):
        if one[y] == two[y]:
            continue
        for x in range(w):
            a, b = one[y][x * n:x * n + n], two[y][x * n:x * n + n]
            if a != b:
                count += 1
                most = max(most, max(abs(p - q) for p, q in zip(a, b)))
                left, right, top, bottom = min(left, x), max(right, x), min(top, y), max(bottom, y)
    return f'{count} pixels, by {most} at most, within x {left}-{right}, y {top}-{bottom}' if count else ''


def main(argv: list[str]) -> int:
    if len(argv) < 2 or not all(Path(a).is_dir() for a in argv):
        print(__doc__, file=sys.stderr)
        return 2
    *befores, after = ({p.relative_to(root).as_posix(): p for p in Path(root).rglob('*.png')} for root in argv)
    known = set().union(*befores)
    if not known and not after:
        print('no pictures', file=sys.stderr)
        return 2
    differs = 0
    for name in sorted(known | set(after)):
        if name not in after or name not in known:
            what = 'only before' if name in known else 'only after'
        else:
            new = after[name].read_bytes()
            # The first folder's difference is the one told.
            told = [difference(b[name].read_bytes(), new) for b in befores if name in b]
            what = told[0] if all(told) else ''
        if what:
            differs += 1
            print(f'{name}: {what}')
    print(f'{len(known & set(after))} pictures compared, {differs} differ')
    return 1 if differs else 0


if __name__ == '__main__':
    sys.exit(main(sys.argv[1:]))
