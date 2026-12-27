#!/bin/sh
set -eu
test "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
root=/var/lib/rupert-input-policy-trial
test ! -e "$root"
install -d -m700 "$root"
cp -p /etc/rupert-surface/power.json "$root/original-power.json"
cp -p /var/lib/rupert-supervisor/brightness.json "$root/original-brightness.json"
for f in chip.py observe.py restore.sh; do install -m700 /var/tmp/rupert-input-policy-trial/$f "$root/$f"; done
systemd-run --unit=rupert-input-policy-fallback --on-active=4min /bin/sh -c 'systemctl stop rupert-input-policy-test.service; /bin/sh /var/lib/rupert-input-policy-trial/restore.sh'
systemctl stop rupert-surface-power
python3 - <<'CONFIG'
import json
from pathlib import Path
p=Path('/etc/rupert-surface/power.json');d=json.loads(p.read_text());d.update(dim_seconds=3500,off_seconds=3600,battery_suspend_seconds=0);p.write_text(json.dumps(d))
CONFIG
systemctl start rupert-surface-power
systemd-run --unit=rupert-input-policy-test --property=RuntimeMaxSec=3min --property='ExecStopPost=/bin/sh /var/lib/rupert-input-policy-trial/restore.sh' /usr/bin/python3 "$root/observe.py"
