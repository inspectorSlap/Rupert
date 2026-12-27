#!/bin/sh
set -eu
root=/var/lib/rupert-kernel-charge-guard
stage=/var/tmp/rupert-kernel-charge-live
[ "$(sha256sum "$stage/candidate.ko" | cut -d ' ' -f1)" = 647e411d69cafab225f07478df4883e4d360902cc5c6bccd7639543765335a7a ]
[ "$(zcat /proc/config.gz | sha256sum | cut -d ' ' -f1)" = 1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7 ]
[ "$(cat /sys/module/sm5703_charger/srcversion)" = BF6D19A6500733CB8A75791 ]
[ "$(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile)" = sm-t385-rev05-v1 ]
python3 - <<'PY'
import sys
sys.path.insert(0,'/var/lib/rupert-charge-enable-trial')
from sense import sample,safe_to_enable
assert safe_to_enable(sample()),'Fresh recovery conditions missing'
PY
install -m700 "$stage/recover-live.sh" "$root/recover-live.sh"
touch "$root/live-armed"
systemd-run --unit=rupert-charge-live-recover --on-active=120s /bin/sh "$root/recover-live.sh"
modprobe -r sm5703_charger
insmod "$stage/candidate.ko"
sleep 7
cat /sys/bus/i2c/devices/7-0049/protection
cat /sys/class/power_supply/sm5703-charger/current_max
cat /sys/class/power_supply/sm5703-charger/status
cat /sys/module/sm5703_charger/srcversion
