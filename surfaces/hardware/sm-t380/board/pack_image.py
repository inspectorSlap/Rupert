#!/usr/bin/env python3
"""Assemble an lk2nd Android boot image (header v0) from an lk code blob and
device trees appended to it, with the same header as lk2nd-gta2slte.img:
page 2048, kernel 0x80008000, ramdisk 0x81000000, second 0x80f00000,
tags 0x80000100, no ramdisk, no second stage, no QCDT, empty name and cmdline.

    pack_image.py --lk LK.BIN --dtb A.dtb [--dtb B.dtb ...] --out IMAGE

The lk blob is used byte for byte. Its ARM zImage-style header (magic at 0x24,
start at 0x28, end at 0x2c) already says where appended device trees begin: at
the end of the blob. This script refuses a blob for which that is not true.

Deterministic: same inputs, same bytes. `--self-test IMAGE` splits an existing
image into its lk blob and device trees, reassembles it and requires the result
to be byte-identical.
"""
import argparse
import hashlib
import struct
import sys
from pathlib import Path

PAGE = 2048
BASE = 0x80000000
KERNEL_ADDR = BASE + 0x00008000
RAMDISK_ADDR = BASE + 0x01000000
SECOND_ADDR = BASE + 0x00F00000
TAGS_ADDR = BASE + 0x00000100
FDT_MAGIC = b"\xd0\x0d\xfe\xed"
BOOT_PARTITION_BYTES = 32 * 1024 * 1024


def check_lk(lk):
    magic, start, end = struct.unpack_from("<3I", lk, 0x24)
    if magic != 0x016F2818:
        sys.exit("lk blob has no zImage-style header")
    if end - start != len(lk):
        sys.exit("lk blob declares its end at %d but is %d bytes: appended device "
                 "trees would not be found" % (end - start, len(lk)))


def check_dtb(d, name):
    if d[:4] != FDT_MAGIC:
        sys.exit("%s is not a flattened device tree" % name)
    if struct.unpack_from(">I", d, 4)[0] != len(d):
        sys.exit("%s: header size does not equal file size" % name)


def pack(lk, dtbs):
    check_lk(lk)
    payload = lk + b"".join(dtbs)
    sha = hashlib.sha1()
    sha.update(payload)
    sha.update(struct.pack("<I", len(payload)))
    sha.update(struct.pack("<I", 0))  # no ramdisk
    sha.update(struct.pack("<I", 0))  # no second stage
    header = b"ANDROID!" + struct.pack(
        "<10I", len(payload), KERNEL_ADDR, 0, RAMDISK_ADDR, 0, SECOND_ADDR,
        TAGS_ADDR, PAGE, 0, 0)
    header += b"\0" * 16            # name
    header += b"\0" * 512           # cmdline
    header += sha.digest() + b"\0" * 12
    header += b"\0" * 1024          # extra cmdline
    header += b"\0" * (PAGE - len(header))
    assert len(header) == PAGE
    image = header + payload
    image += b"\0" * (-len(image) % PAGE)
    if len(image) > BOOT_PARTITION_BYTES:
        sys.exit("image larger than the 32 MiB BOOT partition")
    return image


def split(image):
    assert image[:8] == b"ANDROID!"
    ks, _ka, rs, _ra, ss, _sa, _ta, ps, ds, _u = struct.unpack_from("<10I", image, 8)
    if rs or ss or ds:
        sys.exit("image has a ramdisk, second stage or QCDT section; not handled here")
    payload = image[ps:ps + ks]
    _magic, start, end = struct.unpack_from("<3I", payload, 0x24)
    lk, rest, dtbs = payload[:end - start], payload[end - start:], []
    while rest:
        if rest[:4] != FDT_MAGIC:
            sys.exit("bytes after the lk blob are not a run of device trees")
        size = struct.unpack_from(">I", rest, 4)[0]
        dtbs.append(rest[:size])
        rest = rest[size:]
    return lk, dtbs


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--lk")
    ap.add_argument("--dtb", action="append", default=[])
    ap.add_argument("--out")
    ap.add_argument("--self-test")
    ap.add_argument("--split", nargs=2, metavar=("IMAGE", "DIR"))
    a = ap.parse_args()
    if a.self_test:
        original = Path(a.self_test).read_bytes()
        lk, dtbs = split(original)
        rebuilt = pack(lk, dtbs)
        ok = rebuilt == original
        print("self-test %s: %d device trees, lk %d bytes, reassembled %s (sha256 %s)" % (
            Path(a.self_test).name, len(dtbs), len(lk),
            "BYTE-IDENTICAL" if ok else "DIFFERENT", hashlib.sha256(rebuilt).hexdigest()))
        sys.exit(0 if ok else 1)
    if a.split:
        lk, dtbs = split(Path(a.split[0]).read_bytes())
        out = Path(a.split[1])
        out.mkdir(parents=True, exist_ok=True)
        (out / "lk.bin").write_bytes(lk)
        for i, d in enumerate(dtbs, 1):
            (out / ("stock-%d.dtb" % i)).write_bytes(d)
        print("split: lk.bin %d bytes sha256 %s, %d device trees" % (
            len(lk), hashlib.sha256(lk).hexdigest(), len(dtbs)))
        return
    if not (a.lk and a.dtb and a.out):
        ap.error("--lk, --dtb and --out are required")
    dtbs = []
    for name in a.dtb:
        d = Path(name).read_bytes()
        check_dtb(d, name)
        dtbs.append(d)
    image = pack(Path(a.lk).read_bytes(), dtbs)
    Path(a.out).write_bytes(image)
    print("%s: %d bytes, sha256 %s" % (a.out, len(image), hashlib.sha256(image).hexdigest()))


if __name__ == "__main__":
    main()
