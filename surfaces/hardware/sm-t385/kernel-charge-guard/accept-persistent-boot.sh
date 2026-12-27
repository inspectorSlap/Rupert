#!/bin/sh
set -eu
root=/var/lib/rupert-kernel-charge-guard
[ "$(cat /proc/sys/kernel/random/boot_id)" != "$(cat "$root/persistent-boot-before")" ]
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 04AE642EF79D8AE4BE741F5 ]
grep -q 'reason=8 enabled=1 input_ceiling_ma=1500' /sys/bus/i2c/devices/7-0049/protection
python3 - <<'PY'
import sys
sys.path.insert(0,'/var/lib/rupert-charge-enable-trial')
from sense import sample,safe_to_enable
s=sample();assert safe_to_enable(s);assert s['registers']['0xa']&1
PY
systemctl is-active greetd rupert-surface-power rupert-surface-watchdog sshd
systemctl stop rupert-charge-restore.timer rupert-charge-recover.timer rupert-charge-restore.service rupert-charge-recover.service
# File restoration may already have run; promote the verified running pair again.
for kind in module dtb; do
 case "$kind" in
 module) target=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst; expected=7a7feb04c8b82b6fe06e0a6c08886415497cd8891524e918cac3b5f70151b88e;;
 dtb) target=/boot/msm8917-samsung-gta2slte.dtb; expected=7802277eaf97ed41aa7406e73ddab199ff94d88364d1ad5efe84b55dcb262f9f;;
 esac
 [ "$(sha256sum "$root/candidate.$kind" | cut -d ' ' -f1)" = "$expected" ]
 cp -p "$target" "$target.accepted"
 cat "$root/candidate.$kind" > "$target.accepted"
 mv "$target.accepted" "$target"
 [ "$(sha256sum "$target" | cut -d ' ' -f1)" = "$expected" ]
done
depmod -a 7.1.3-msm89x7
sync
rm "$root/armed"
systemctl disable rupert-charge-restore.timer rupert-charge-recover.timer
date -u +%FT%TZ > "$root/persistent-qualified"
cat /sys/bus/i2c/devices/7-0049/protection
systemctl --failed --no-legend
