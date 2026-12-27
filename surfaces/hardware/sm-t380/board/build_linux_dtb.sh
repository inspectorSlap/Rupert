#!/bin/sh
# Regenerate and compile only the SM-T380 Linux device tree (step 7 of build.sh), with the
# same control: the SM-T385 source compiled here must be byte-identical to the tree
# installed on the SM-T385. Run in alpine:3.23 with gcc, musl-dev, dtc, python3, tar and the
# mounts build.sh names (lk2nd sources are not needed).
set -eu
T=/work/t380; SRC=$T/src; OUT=$T/out; KOV=/src/kernel-overlay
KTAR=/src/distfiles/linux-postmarketos-qcom-msm89x7-v7.1.3-r1.tar.gz
S=/tmp/t380-linux-dtb; rm -rf "$S"; mkdir -p "$S/linux" "$S/linux-dts"
T385_LINUX_DTB_SHA256=$(grep -o 'T385_LINUX_DTB_SHA256=[0-9a-f]*' "$SRC/build.sh" | cut -d= -f2)
test "${#T385_LINUX_DTB_SHA256}" = 64
python3 "$SRC/make_linux_dts.py" "$KOV/msm8917-samsung-gta2slte.dts" "$KOV/gta2slte_wcnss_pronto.dtsi" "$S/linux-dts"
cp "$S/linux-dts/msm8917-samsung-gta2swifi.dts" "$S/linux-dts/gta2swifi_wcnss_pronto.dtsi" "$SRC/"
tar -xzf "$KTAR" -C "$S/linux" --strip-components=1 \
  linux-7.1.3-r1/arch/arm64/boot/dts/qcom linux-7.1.3-r1/arch/arm/boot/dts \
  linux-7.1.3-r1/include/dt-bindings linux-7.1.3-r1/include/uapi/linux/input-event-codes.h \
  linux-7.1.3-r1/scripts/dtc/include-prefixes
Q=$S/linux/arch/arm64/boot/dts/qcom; P=$S/linux/scripts/dtc/include-prefixes
cp "$KOV/msm8917-samsung-gta2slte.dts" "$KOV/gta2slte_wcnss_pronto.dtsi" "$SRC/msm8917-samsung-gta2swifi.dts" "$SRC/gta2swifi_wcnss_pronto.dtsi" "$Q/"
kdtc() {
  gcc -E -nostdinc -I "$P" -undef -D__DTS__ -x assembler-with-cpp -o "$S/$1.pre.dts" "$Q/$1.dts"
  dtc -O dtb -o "$2" -b 0 -i "$Q" -i "$P" \
    -Wno-unit_address_vs_reg -Wno-avoid_unnecessary_addr_size -Wno-alias_paths \
    -Wno-graph_child_address -Wno-simple_bus_reg -Wno-unique_unit_address \
    "$S/$1.pre.dts" 2> "$S/$1.dtc.log" || { cat "$S/$1.dtc.log"; exit 1; }
}
kdtc msm8917-samsung-gta2slte "$S/control-gta2slte.dtb"
test "$(sha256sum "$S/control-gta2slte.dtb" | cut -d' ' -f1)" = "$T385_LINUX_DTB_SHA256" || { echo 'control failed: the SM-T385 tree does not compile to the installed one'; exit 1; }
echo 'control passed: the SM-T385 tree compiled here is byte-identical to the installed one'
kdtc msm8917-samsung-gta2swifi "$OUT/msm8917-samsung-gta2swifi.dtb"
cp "$S/msm8917-samsung-gta2swifi.dtc.log" "$OUT/msm8917-samsung-gta2swifi.dtc-warnings.txt"
echo "dtc warnings: $(wc -l < "$OUT/msm8917-samsung-gta2swifi.dtc-warnings.txt") lines"
dtc -I dtb -O dts -s -q -o "$S/a.dts" "$S/control-gta2slte.dtb"
dtc -I dtb -O dts -s -q -o "$S/b.dts" "$OUT/msm8917-samsung-gta2swifi.dtb"
diff -u --label gta2slte.dtb --label gta2swifi.dtb "$S/a.dts" "$S/b.dts" > "$OUT/linux-dtb-compiled-difference.diff" || true
echo "compiled difference from the SM-T385 tree: $(grep -c '^[-+][^-+]' "$OUT/linux-dtb-compiled-difference.diff") changed lines"
sha256sum "$OUT/msm8917-samsung-gta2swifi.dtb"; ls -l "$OUT/msm8917-samsung-gta2swifi.dtb" | awk '{print $5}'
