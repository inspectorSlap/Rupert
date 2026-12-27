#!/bin/sh
set -eu
root=/var/lib/rupert-kernel-charge-guard
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 04AE642EF79D8AE4BE741F5 ]
grep -q 'reason=8 enabled=1 input_ceiling_ma=1500' /sys/bus/i2c/devices/7-0049/protection
[ "$(sha256sum /var/tmp/rupert-kernel-charge-live/candidate.module | cut -d ' ' -f1)" = 7a7feb04c8b82b6fe06e0a6c08886415497cd8891524e918cac3b5f70151b88e ]
[ "$(sha256sum "$root/candidate.dtb" | cut -d ' ' -f1)" = 7802277eaf97ed41aa7406e73ddab199ff94d88364d1ad5efe84b55dcb262f9f ]
(cd "$root" && sha256sum -c backup.sha256)
cp /var/tmp/rupert-kernel-charge-live/candidate.module "$root/candidate.module"
cat /proc/sys/kernel/random/boot_id > "$root/persistent-boot-before"
rm -f "$root/files-restored"
touch "$root/armed"
systemctl enable rupert-charge-restore.timer rupert-charge-recover.timer
systemd-run --unit=rupert-charge-persist-preboot-restore --on-active=3min /bin/sh "$root/restore-files.sh"
for kind in module dtb; do
 case "$kind" in
 module) target=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst;;
 dtb) target=/boot/msm8917-samsung-gta2slte.dtb;;
 esac
 cp -p "$target" "$target.trial"
 cat "$root/candidate.$kind" > "$target.trial"
 mv "$target.trial" "$target"
done
depmod -a 7.1.3-msm89x7
sync
systemd-run --unit=rupert-charge-persistent-reboot --on-active=5s /usr/bin/systemctl reboot
