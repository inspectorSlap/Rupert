#!/bin/sh
# Qualify removal/recovery of a functioning guard, then reinstate the same pair.
set -eu
root=/var/lib/rupert-kernel-charge-guard
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 04AE642EF79D8AE4BE741F5 ]
python3 - <<'PY'
from pathlib import Path
import json
assert json.loads(Path('/var/lib/rupert-kernel-charge-guard/powered-observation.json').read_text())['status']=='passed'
PY
[ "$(sha256sum /var/tmp/rupert-kernel-charge-live/candidate.ko | cut -d ' ' -f1)" = 647e411d69cafab225f07478df4883e4d360902cc5c6bccd7639543765335a7a ]
touch "$root/live-armed"
systemd-run --unit=rupert-charge-rollback-validation-fallback --on-active=90s /bin/sh "$root/recover-live.sh"
sh "$root/recover-live.sh"
sleep 1
python3 - <<'PY'
import sys,json
from pathlib import Path
sys.path.insert(0,'/var/lib/rupert-charge-enable-trial')
from sense import sample,safe_to_enable
s=sample();assert safe_to_enable(s) and s['registers']['0xa']&1
assert Path('/sys/module/sm5703_charger/srcversion').read_text().strip()=='BF6D19A6500733CB8A75791'
Path('/var/lib/rupert-kernel-charge-guard/working-driver-rollback.json').write_text(json.dumps({'status':'passed','sample':s}))
print('Working guard removed; original driver, fresh safety and CHGON verified')
PY
touch "$root/live-armed"
modprobe -r sm5703_charger
insmod /var/tmp/rupert-kernel-charge-live/candidate.ko
sleep 7
grep -q 'reason=8 enabled=1 input_ceiling_ma=1500' /sys/bus/i2c/devices/7-0049/protection
# Re-verify physical prerequisites and reinstall both known files.
touch "$root/armed"
sh /var/tmp/rupert-kernel-accept-persistent.sh
systemctl stop rupert-charge-rollback-validation-fallback.timer
rm "$root/live-armed"
echo 'Protected driver and persistent files reinstated after rollback qualification'
