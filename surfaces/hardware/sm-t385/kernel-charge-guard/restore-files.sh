#!/bin/sh
set -eu
root=/var/lib/rupert-kernel-charge-guard
cd "$root"
sha256sum -c backup.sha256
for kind in module dtb; do
 case "$kind" in
 module) target=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst;;
 dtb) target=/boot/msm8917-samsung-gta2slte.dtb;;
 esac
 old=$(sha256sum "original.$kind" | cut -d ' ' -f1)
 new=$(sha256sum "candidate.$kind" | cut -d ' ' -f1)
 actual=$(sha256sum "$target" | cut -d ' ' -f1)
 [ "$actual" = "$old" ] || [ "$actual" = "$new" ] || { echo 'Unexpected target change; refusing overwrite' >&2; exit 1; }
done
for kind in module dtb; do
 case "$kind" in
 module) target=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst;;
 dtb) target=/boot/msm8917-samsung-gta2slte.dtb;;
 esac
 cp -p "original.$kind" "$target.restore"
 mv "$target.restore" "$target"
done
depmod -a 7.1.3-msm89x7
sync
date -u +%FT%TZ > files-restored
