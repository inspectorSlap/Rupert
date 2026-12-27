#!/bin/sh
# Build the SM-T380 (gta2swifi) boot-artifact candidates. Preparation only:
# nothing here talks to a tablet, and nothing is downloaded except Alpine
# packages when the container is created.
#
# Run inside an official alpine:3.23 container (see NOTES.md for the exact
# docker command) with these mounts:
#   /work/t380             work/t380                      (read-write)
#   /src/lk2nd-reference   work/lk2nd-reference           (read-only)
#   /src/upstream-t385     work/upstream-t385             (read-only)
#   /src/kernel-overlay    hardware/sm-t385/build/overlay/kernel (read-only)
#   /src/distfiles         work/distfiles                 (read-only)
# and these packages: gcc-arm-none-eabi binutils-arm-none-eabi dtc make python3
# git patch gcc musl-dev tar gzip coreutils diffutils findutils bash
#
# Outputs go to /work/t380/out. Scratch goes to /tmp inside the container.
set -eu

T=/work/t380
SRC=$T/src
OUT=$T/out
REF=/src/lk2nd-reference
T385=/src/upstream-t385/lk2nd
KOV=/src/kernel-overlay
KTAR=/src/distfiles/linux-postmarketos-qcom-msm89x7-v7.1.3-r1.tar.gz
S=/tmp/t380-build

PROVEN_SHA256=172a4d9deeadb7b0679fe00c06ac6101065477b9d72ef210ec0386af6b7be709
PROVEN_LK_SHA256=fa9a1b4487c5f8c55f97b09a4bdfe43bf381dc11d94d9337a5896a9dccdbcb59
REF_COMMIT=09fb57ef012501522968e8c90d9fd5903301a4bb
KTAR_SHA512=c4bebf0d92f803297004d14573fbf0ccca5fc8927944f0aeecd767472ca21639ec931b6648b5601ec46eb49dd489939ae00e17f36933307bcdd371b87059796a
T385_LINUX_DTB_SHA256=0ca53d106f4fd54468fa6ce0e8fa448852b51dc771537624a008db932d7f95ba

say() { printf '\n== %s\n' "$*"; }
need() { [ "$1" = "$2" ] || { echo "MISMATCH: $3: got $1, want $2" >&2; exit 1; }; }

rm -rf "$S"; mkdir -p "$S" "$OUT" "$OUT/alt"

say "tools"
{
  cat /etc/alpine-release
  arm-none-eabi-gcc --version | head -1
  arm-none-eabi-ld --version | head -1
  gcc --version | head -1
  dtc --version
  python3 --version
  apk info -v 2>/dev/null | grep -E '^(gcc-arm-none-eabi|binutils-arm-none-eabi|dtc|gcc|make|python3|musl-dev|patch)-[0-9]' | sort
} | tee "$OUT/tool-versions.txt"

say "inputs"
need "$(sha256sum "$T385/lk2nd-gta2slte.img" | cut -d' ' -f1)" "$PROVEN_SHA256" "lk2nd-gta2slte.img"
need "$(git -c safe.directory='*' -C "$REF" rev-parse HEAD)" "$REF_COMMIT" "lk2nd reference revision"
need "$(sha512sum "$KTAR" | cut -d' ' -f1)" "$KTAR_SHA512" "kernel tarball"
echo "inputs match their pins"

# ---------------------------------------------------------------------------
say "1. packer self-test: reassemble the SM-T385 image from its own parts"
python3 "$SRC/pack_image.py" --self-test "$T385/lk2nd-gta2slte.img"

say "2. take the lk code out of the SM-T385 image, byte for byte"
python3 "$SRC/pack_image.py" --split "$T385/lk2nd-gta2slte.img" "$S/t385-parts"
need "$(sha256sum "$S/t385-parts/lk.bin" | cut -d' ' -f1)" "$PROVEN_LK_SHA256" "lk code"

say "3. compile the lk2nd device tree (same cpp and dtc flags as lk2nd's make/build.mk)"
git -c safe.directory='*' -C "$REF" archive HEAD | { mkdir -p "$S/ref"; tar -x -C "$S/ref"; }
D=$S/ref/lk2nd/device/dts
arm-none-eabi-cpp -nostdinc -undef -x assembler-with-cpp \
  -D_DTB_NAME_=\"samsung-gta2swifi\" -I"$D" -I"$D/include" \
  "$SRC/lk2nd-samsung-gta2swifi.dts" -o "$S/lk2nd-samsung-gta2swifi.pre.dts"
dtc -O dtb -I dts --align 16 -o "$OUT/lk2nd-samsung-gta2swifi.dtb" "$S/lk2nd-samsung-gta2swifi.pre.dts"

say "4. candidate image: SM-T385 lk code + the one gta2swifi device tree"
python3 "$SRC/pack_image.py" --lk "$S/t385-parts/lk.bin" \
  --dtb "$OUT/lk2nd-samsung-gta2swifi.dtb" --out "$OUT/lk2nd-gta2swifi-candidate.img"

say "5. validate it the way the SM-T385 image was validated"
python3 "$SRC/inspect_image.py" "$T385/lk2nd-gta2slte.img" "$OUT/lk2nd-gta2swifi-candidate.img" \
  --json "$OUT/bootloader-validation.json"
python3 - "$T385/lk2nd-gta2slte.img" "$OUT/lk2nd-gta2swifi-candidate.img" <<'PY'
import sys
a, b = (open(p, "rb").read() for p in sys.argv[1:3])
n = 272184
# header: everything except kernel_size (bytes 8..12) and the SHA-1 id (576..596)
same_header = a[:8] == b[:8] and a[12:576] == b[12:576] and a[596:2048] == b[596:2048]
print("header identical apart from kernel_size and id:", same_header)
print("lk code identical to the SM-T385 image's:", a[2048:2048 + n] == b[2048:2048 + n])
assert same_header and a[2048:2048 + n] == b[2048:2048 + n]
PY

# ---------------------------------------------------------------------------
say "6. alternate: lk2nd rebuilt from the reference checkout (code never run on either tablet)"
cd "$S/ref"
patch -p1 < "$T385/0001-samsung-xpu-smc-stub.patch"
patch -p1 < "$SRC/0002-add-gta2swifi-dtb.patch"
cmp lk2nd/device/dts/msm8952/samsung-gta2swifi.dts "$SRC/lk2nd-samsung-gta2swifi.dts"
make -j"$(nproc)" TOOLCHAIN_PREFIX=arm-none-eabi- \
  LK2ND_VERSION="ref-09fb57e-t380-candidate" \
  LK2ND_ADTBS="samsung-gta2swifi.dtb" LK2ND_QCDTBS="" \
  lk2nd-msm8952 > "$OUT/alt/rebuild.log" 2>&1 || { tail -30 "$OUT/alt/rebuild.log"; exit 1; }
cp build-lk2nd-msm8952/lk2nd.img "$OUT/alt/lk2nd-gta2swifi-rebuilt-from-reference.img"
python3 "$SRC/inspect_image.py" "$OUT/alt/lk2nd-gta2swifi-rebuilt-from-reference.img" \
  --json "$OUT/alt/bootloader-validation.json"
cd /

# ---------------------------------------------------------------------------
say "7. Linux device tree"
python3 "$SRC/make_linux_dts.py" "$KOV/msm8917-samsung-gta2slte.dts" \
  "$KOV/gta2slte_wcnss_pronto.dtsi" "$S/linux-dts"
cmp "$S/linux-dts/msm8917-samsung-gta2swifi.dts" "$SRC/msm8917-samsung-gta2swifi.dts"
cmp "$S/linux-dts/gta2swifi_wcnss_pronto.dtsi" "$SRC/gta2swifi_wcnss_pronto.dtsi"
mkdir -p "$S/linux"
tar -xzf "$KTAR" -C "$S/linux" --strip-components=1 \
  linux-7.1.3-r1/arch/arm64/boot/dts/qcom \
  linux-7.1.3-r1/arch/arm/boot/dts \
  linux-7.1.3-r1/include/dt-bindings \
  linux-7.1.3-r1/include/uapi/linux/input-event-codes.h \
  linux-7.1.3-r1/scripts/dtc/include-prefixes
Q=$S/linux/arch/arm64/boot/dts/qcom
cp "$KOV/msm8917-samsung-gta2slte.dts" "$KOV/gta2slte_wcnss_pronto.dtsi" \
   "$SRC/msm8917-samsung-gta2swifi.dts" "$SRC/gta2swifi_wcnss_pronto.dtsi" "$Q/"
P=$S/linux/scripts/dtc/include-prefixes
# The kernel's own recipe (scripts/Makefile.dtbs): cc -E, then dtc -b 0.
kdtc() {
  gcc -E -nostdinc -I "$P" -undef -D__DTS__ -x assembler-with-cpp -o "$S/$1.pre.dts" "$Q/$1.dts"
  dtc -O dtb -o "$2" -b 0 -i "$Q" -i "$P" \
    -Wno-unit_address_vs_reg -Wno-avoid_unnecessary_addr_size -Wno-alias_paths \
    -Wno-graph_child_address -Wno-simple_bus_reg -Wno-unique_unit_address \
    "$S/$1.pre.dts" 2> "$S/$1.dtc.log" || { cat "$S/$1.dtc.log"; exit 1; }
}
kdtc msm8917-samsung-gta2slte "$S/control-gta2slte.dtb"
need "$(sha256sum "$S/control-gta2slte.dtb" | cut -d' ' -f1)" "$T385_LINUX_DTB_SHA256" \
  "control: SM-T385 tree compiled here vs the one installed on the SM-T385"
echo "control passed: the SM-T385 tree compiled here is byte-identical to the installed one"
kdtc msm8917-samsung-gta2swifi "$OUT/msm8917-samsung-gta2swifi.dtb"
cp "$S/msm8917-samsung-gta2swifi.dtc.log" "$OUT/msm8917-samsung-gta2swifi.dtc-warnings.txt"
cp "$S/msm8917-samsung-gta2slte.dtc.log" "$S/control.dtc-warnings.txt"
echo "dtc warnings: gta2swifi $(wc -l < "$OUT/msm8917-samsung-gta2swifi.dtc-warnings.txt") lines, gta2slte control $(wc -l < "$S/control.dtc-warnings.txt") lines"
dtc -I dtb -O dts -s -q -o "$S/a.dts" "$S/control-gta2slte.dtb"
dtc -I dtb -O dts -s -q -o "$S/b.dts" "$OUT/msm8917-samsung-gta2swifi.dtb"
diff -u --label gta2slte.dtb --label gta2swifi.dtb "$S/a.dts" "$S/b.dts" \
  > "$OUT/linux-dtb-compiled-difference.diff" || true
echo "compiled difference: $(grep -c '^[-+][^-+]' "$OUT/linux-dtb-compiled-difference.diff") changed lines"

say "8. checksums"
cd "$OUT"
sha256sum lk2nd-gta2swifi-candidate.img lk2nd-samsung-gta2swifi.dtb msm8917-samsung-gta2swifi.dtb \
  alt/lk2nd-gta2swifi-rebuilt-from-reference.img | tee SHA256SUMS
ls -l lk2nd-gta2swifi-candidate.img alt/lk2nd-gta2swifi-rebuilt-from-reference.img msm8917-samsung-gta2swifi.dtb
