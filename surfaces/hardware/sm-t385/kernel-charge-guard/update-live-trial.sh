#!/bin/sh
# Module-only update of the already accepted guard on the one bedroom SM-T385:
# load the candidate into the running kernel before any file on disk changes.
# If it does not load, or panics, the accepted module on disk comes back by
# itself (the 120-second recovery below, or the next boot).
set -eu
root=/var/lib/rupert-kernel-charge-guard-update
stage=/var/tmp/rupert-kernel-charge-update
module=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst
[ "$(uname -r)" = 7.1.3-msm89x7 ]
[ "$(zcat /proc/config.gz | sha256sum | cut -d ' ' -f1)" = 1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7 ]
[ "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)' ]
[ "$(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile)" = sm-t385-rev05-v1 ]
[ "$(sha256sum "$stage/candidate.ko" | cut -d ' ' -f1)" = a05e48560d218b7310a2339a01c079d760d61de28d9b8792f4a70d2765a921df ]
[ "$(sha256sum "$module" | cut -d ' ' -f1)" = 7a7feb04c8b82b6fe06e0a6c08886415497cd8891524e918cac3b5f70151b88e ]
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 04AE642EF79D8AE4BE741F5 ]
[ ! -e /var/lib/rupert-kernel-charge-guard/armed ]
[ ! -e /var/lib/rupert-kernel-charge-guard/live-armed ]
[ ! -e "$root/armed" ]
[ ! -e "$root/live-armed" ]
# The accepted guard must be healthy and charging now, so a different result
# afterwards is the candidate's doing.
grep -q 'reason=8 enabled=1 input_ceiling_ma=1500' /sys/bus/i2c/devices/7-0049/protection
install -d -m700 "$root"
install -m700 "$stage/update-live-recover.sh" "$root/update-live-recover.sh"
touch "$root/live-armed"
systemd-run --unit=rupert-charge-update-live-recover --on-active=120s /bin/sh "$root/update-live-recover.sh"
modprobe -r sm5703_charger
insmod "$stage/candidate.ko"
sleep 8
cat /sys/module/sm5703_charger/srcversion
cat /sys/bus/i2c/devices/7-0049/protection
cat /sys/class/power_supply/sm5703-charger/current_max
cat /sys/class/power_supply/sm5703-charger/constant_charge_current
cat /sys/class/power_supply/sm5703-charger/status
