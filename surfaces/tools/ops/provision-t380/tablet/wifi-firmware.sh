#!/bin/sh
# rupert-provision: wifi-firmware
# Phase 5a, run as root on the new unit. Copies the three Wi-Fi files from this unit's OWN
# stock SYSTEM partition, as on units A and B: the partition is set read-only at the block
# layer, mounted read-only with no journal replay (noload), the files are copied and compared
# byte for byte, and it is unmounted. Nothing is written to SYSTEM; no donor files.
# If the three files are already in place it changes nothing (idempotent).
# Prints KEY=VALUE lines: file names and SHA-256 only.
set -eu
dst=/lib/firmware/wlan/prima
# The SM-T380's SYSTEM. Another model's size may be given as the one argument (docs/build/3-tablet.md).
want_bytes=${1:-3674210304}
# The three files the Wi-Fi driver reads, by name. Stock SYSTEM may hold others beside them
# (unit C's has a 5-byte grippower.info, which the driver does not use): those are left alone.
files='WCNSS_cfg.dat WCNSS_qcom_cfg.ini WCNSS_qcom_wlan_nv.bin'
report() {
  n=0
  for f in "$dst"/*; do
    [ -f "$f" ] || continue
    n=$((n+1)); echo "file.$n=$(basename "$f") $(sha256sum "$f" | cut -c1-64)"
  done
  echo "files=$n"
}
if [ -d "$dst" ] && [ "$(find "$dst" -maxdepth 1 -type f | wc -l)" -eq 3 ]; then
  echo "wifi_firmware=already-present"; report; exit 0
fi
dev=
for l in /dev/disk/by-partlabel/*; do
  case "$(basename "$l" | tr 'A-Z' 'a-z')" in system) dev=$(readlink -f "$l") ;; esac
done
[ -n "$dev" ] && [ -b "$dev" ] || { echo "wifi_firmware=no-system-partition"; exit 1; }
bytes=$(blockdev --getsize64 "$dev")
[ "$bytes" = "$want_bytes" ] || { echo "wifi_firmware=system-size-unexpected bytes=$bytes"; exit 1; }
grep -q "^$dev " /proc/mounts && { echo "wifi_firmware=system-already-mounted"; exit 1; }
blockdev --setro "$dev"
mnt=$(mktemp -d /run/rupert-stock-system.XXXXXX)
trap 'umount "$mnt" 2>/dev/null || true; rmdir "$mnt" 2>/dev/null || true' EXIT
mount -t ext4 -o ro,noload,nodev,noexec,nosuid "$dev" "$mnt"
src=
for c in "$mnt/vendor/firmware/wlan/prima" "$mnt/system/vendor/firmware/wlan/prima"; do
  [ -d "$c" ] && { src=$c; break; }
done
[ -n "$src" ] || { echo "wifi_firmware=not-found-in-system"; exit 1; }
for n in $files; do [ -f "$src/$n" ] && [ ! -L "$src/$n" ] || { echo "wifi_firmware=missing-$n"; exit 1; }; done
install -d -m 755 "$dst"
for n in $files; do
  install -m 644 -o 0 -g 0 "$src/$n" "$dst/$n"
  cmp -s "$src/$n" "$dst/$n" || { echo "wifi_firmware=copy-differs"; exit 1; }
done
umount "$mnt"; rmdir "$mnt"; trap - EXIT
grep -q "^$dev " /proc/mounts && { echo "wifi_firmware=system-still-mounted"; exit 1; }
echo "wifi_firmware=copied"
echo "system_unmounted=yes"
report
