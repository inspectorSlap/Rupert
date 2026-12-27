#!/usr/bin/env python3
"""Static inspection of an lk2nd Android boot image (header v0).

Applies the same checks as work/inspect_bootloader.py did for the SM-T385 image
(magic, page size, section bounds, header SHA-1, fits BOOT, every embedded device
tree and its root identity properties) and adds: the header's name/cmdline, the
ARM zImage-style header of the payload (where the first-stage bootloader is told
the appended device trees start), a QCDT table if present, and for each device
tree whether it has a /lk2nd node and which device nodes that holds.

Reads files only. Usage: inspect_image.py IMAGE [--json OUT] [--extract DIR]
"""
import hashlib
import json
import struct
import sys
from pathlib import Path

BOOT_PARTITION_BYTES = 32 * 1024 * 1024  # observed on both tablets: BOOT is 32 MiB
FDT_MAGIC = b"\xd0\x0d\xfe\xed"
ROOT_KEYS = ("model", "compatible", "qcom,msm-id", "qcom,board-id", "qcom,pmic-id")
LK2ND_KEYS = ("model", "compatible", "lk2nd,match-bootloader", "lk2nd,match-cmdline",
              "lk2nd,dtb-files")


def strings(v):
    return v.rstrip(b"\0").decode(errors="replace").split("\0")


def walk_fdt(blob):
    """Return {path: {prop: bytes}} for the whole tree."""
    magic, total, off_struct, off_strings, _mem, _ver, _last, _cpu, sz_strings, sz_struct = \
        struct.unpack_from(">10I", blob, 0)
    cursor, end, stack, nodes = off_struct, off_struct + sz_struct, [], {}
    while cursor < end:
        token = struct.unpack_from(">I", blob, cursor)[0]
        cursor += 4
        if token == 1:
            n = blob.index(0, cursor)
            stack.append(blob[cursor:n].decode())
            cursor = (n + 4) & ~3
            nodes["/" + "/".join(stack[1:])] = {}
        elif token == 2:
            stack.pop()
        elif token == 3:
            size, idx = struct.unpack_from(">II", blob, cursor)
            cursor += 8
            name = blob[off_strings + idx:blob.index(0, off_strings + idx)].decode()
            nodes["/" + "/".join(stack[1:])][name] = blob[cursor:cursor + size]
            cursor = (cursor + size + 3) & ~3
        elif token == 4:
            continue
        elif token == 9:
            break
        else:
            raise ValueError("bad token")
    return nodes


def describe_fdt(blob, offset):
    nodes = walk_fdt(blob)
    root = nodes["/"]
    props = {}
    for key in ROOT_KEYS:
        if key in root:
            v = root[key]
            props[key] = list(struct.unpack(">%dI" % (len(v) // 4), v)) \
                if key.startswith("qcom,") else strings(v)
    lk2nd = None
    if "/lk2nd" in nodes:
        lk2nd = {}
        for path, p in nodes.items():
            if path == "/lk2nd" or path.startswith("/lk2nd/") and path.count("/") == 2:
                entry = {k: strings(p[k]) for k in LK2ND_KEYS if k in p}
                if entry or path == "/lk2nd":
                    lk2nd[path] = entry
    return {
        "offset": offset,
        "size": len(blob),
        "sha256": hashlib.sha256(blob).hexdigest(),
        "node_count": len(nodes),
        "has_chosen": "/chosen" in nodes,
        "has_memory": any(p.startswith("/memory") and p.count("/") == 1 for p in nodes),
        "has_symbols": "/__symbols__" in nodes,
        "root_properties": props,
        "lk2nd": lk2nd,
    }


def inspect(path, extract=None):
    b = Path(path).read_bytes()
    assert b[:8] == b"ANDROID!", "not an Android boot image"
    ks, ka, rs, ra, ss, sa, ta, ps, ds, unused = struct.unpack_from("<10I", b, 8)
    assert ps >= 608 and ps & (ps - 1) == 0
    off, sha = ps, hashlib.sha1()
    for size in (ks, rs, ss):
        assert off + size <= len(b)
        sha.update(b[off:off + size])
        sha.update(struct.pack("<I", size))
        off += (size + ps - 1) // ps * ps
    qcdt = None
    if ds:
        assert off + ds <= len(b)
        sha.update(b[off:off + ds])
        sha.update(struct.pack("<I", ds))
        qcdt = b[off:off + ds][:4].decode(errors="replace")
    payload = b[ps:ps + ks]
    zmagic, zstart, zend = struct.unpack_from("<3I", payload, 0x24)
    info = {
        "file": Path(path).name,
        "bytes": len(b),
        "sha256": hashlib.sha256(b).hexdigest(),
        "page_size": ps,
        "kernel_size": ks,
        "ramdisk_size": rs,
        "second_size": ss,
        "dt_size": ds,
        "dt_magic": qcdt,
        "kernel_address": hex(ka),
        "ramdisk_address": hex(ra),
        "second_address": hex(sa),
        "tags_address": hex(ta),
        "header_name": b[48:64].rstrip(b"\0").decode(errors="replace"),
        "header_cmdline": b[64:576].rstrip(b"\0").decode(errors="replace"),
        "header_sha1_matches": sha.digest() == b[576:596],
        "bytes_after_last_section_all_zero": not any(b[ps + ks:]) if not (rs or ss or ds) else None,
        "fits_observed_boot_partition": len(b) <= BOOT_PARTITION_BYTES,
        "payload_zimage_magic_ok": zmagic == 0x016F2818,
        "payload_declared_end": zend - zstart,
        "embedded_dtbs": [],
    }
    pos = ps
    first = None
    while True:
        pos = b.find(FDT_MAGIC, pos)
        if pos < 0 or pos + 40 > len(b):
            break
        _m, total, st, strs, _mem, _ver, _last, _cpu, ns, nt = struct.unpack_from(">10I", b, pos)
        if not (40 <= total <= len(b) - pos and st + nt <= total and strs + ns <= total):
            pos += 4
            continue
        blob = b[pos:pos + total]
        try:
            info["embedded_dtbs"].append(describe_fdt(blob, pos))
        except (ValueError, IndexError, struct.error, KeyError):
            pos += 4
            continue
        if first is None:
            first = pos
        if extract:
            Path(extract).mkdir(parents=True, exist_ok=True)
            (Path(extract) / ("dtb-%d.dtb" % len(info["embedded_dtbs"]))).write_bytes(blob)
        pos += total
    code_end = (first if first is not None else ps + ks)
    code = b[ps:code_end]
    info["lk_code_bytes"] = len(code)
    info["lk_code_sha256"] = hashlib.sha256(code).hexdigest()
    info["payload_declared_end_equals_first_dtb"] = (first is not None and zend - zstart == first - ps)
    info["dtbs_are_contiguous_to_payload_end"] = (
        first is not None
        and all(a["offset"] + a["size"] == c["offset"]
                for a, c in zip(info["embedded_dtbs"], info["embedded_dtbs"][1:]))
        and info["embedded_dtbs"][-1]["offset"] + info["embedded_dtbs"][-1]["size"] == ps + ks)
    if extract:
        (Path(extract) / "lk.bin").write_bytes(code)
    return info


def table(info):
    rows = ["# | offset | bytes | model | msm-id | board-id | pmic-id | /lk2nd device nodes"]
    for i, d in enumerate(info["embedded_dtbs"], 1):
        p = d["root_properties"]
        pairs = lambda v, n: " ".join("<" + " ".join(str(x) if x < 4096 else hex(x) for x in v[j:j + n]) + ">"
                                      for j in range(0, len(v), n)) if v else "-"
        lk = "none"
        if d["lk2nd"] is not None:
            lk = "; ".join("%s: %s" % (k.rsplit("/", 1)[1], ",".join(v.get("compatible", ["?"])[:1]))
                           for k, v in d["lk2nd"].items() if k != "/lk2nd") or "empty /lk2nd"
        rows.append("%d | %d | %d | %s | %s | %s | %s | %s" % (
            i, d["offset"], d["size"], p.get("model", ["-"])[0],
            pairs(p.get("qcom,msm-id"), 2), pairs(p.get("qcom,board-id"), 2),
            pairs(p.get("qcom,pmic-id"), 4), lk))
    return "\n".join(rows)


if __name__ == "__main__":
    args = sys.argv[1:]
    out = extract = None
    if "--json" in args:
        i = args.index("--json"); out = args[i + 1]; del args[i:i + 2]
    if "--extract" in args:
        i = args.index("--extract"); extract = args[i + 1]; del args[i:i + 2]
    result = [inspect(p, extract if len(args) == 1 else None) for p in args]
    if out:
        Path(out).write_text(json.dumps(result, indent=2) + "\n")
    for info in result:
        print(json.dumps({k: v for k, v in info.items() if k != "embedded_dtbs"}, indent=1))
        print(table(info))
