#!/bin/sh
# Load the guard module into the running kernel without touching any file. The tree
# with the guard lines must already be accepted. It always ends the same way: 120
# seconds later live-recover.sh loads the stock driver again and restarts the tablet.
# Making the guard permanent is a separate restart trial (boot-trial.sh module).
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); . "$here/common.sh"
identity
[ ! -e "$root/armed" ] && [ ! -e "$root/live-armed" ]
[ -e "$root/accepted-tree" ] && [ "$(sha "$dtb")" = "$guard_dtb_sha" ]
[ "$(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile)" = "$profile" ]
[ "$(sha "$stage/candidate.ko")" = "$guard_ko_sha" ]
[ "$(sha "$module")" = "$stock_module_sha" ]
[ "$(cat /sys/module/sm5703_charger/srcversion)" = "$stock_srcversion" ]
[ "$(cat /sys/class/power_supply/sm5703-battery/capacity)" -ge 15 ]
for f in common.sh live-recover.sh; do install -m700 "$stage/$f" "$root/$f"; done
touch "$root/live-armed"
systemd-run --unit=rupert-charge-guard-t380-live-recover --on-active=120s /bin/sh "$root/live-recover.sh"
modprobe -r sm5703_charger
insmod "$stage/candidate.ko"
sleep 8
cat /sys/module/sm5703_charger/srcversion
cat "$protection"
