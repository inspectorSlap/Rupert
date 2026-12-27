#!/bin/sh
set -eu
test "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
root=/var/lib/rupert-screen-power-test-v2
test ! -e "$root"
install -d -m700 "$root"
cp -p /etc/rupert-surface/power.json "$root/original-power.json"
cp -p /var/lib/rupert-supervisor/brightness.json "$root/original-brightness.json"
sha256sum /etc/rupert-surface/power.json /var/lib/rupert-supervisor/brightness.json > "$root/original.sha256"
install -m700 /var/tmp/rupert-screen-power/restore.sh "$root/restore.sh"
install -m700 /var/tmp/rupert-screen-power/observe.py "$root/observe.py"
systemd-run --unit=rupert-screen-power-v2-fallback --on-active=20min /bin/sh -c 'systemctl stop rupert-screen-power-v2-test.service; /bin/sh /var/lib/rupert-screen-power-test-v2/restore.sh'
systemctl stop rupert-surface-power
python3 - <<'PYCONFIG'
import json
from pathlib import Path
p=Path('/etc/rupert-surface/power.json');d=json.loads(p.read_text());d.update(dim_seconds=3500,off_seconds=3600,battery_suspend_seconds=0);p.write_text(json.dumps(d))
PYCONFIG
systemctl start rupert-surface-power
systemd-run --unit=rupert-screen-power-v2-test --property=RuntimeMaxSec=18min --property='ExecStopPost=/bin/sh /var/lib/rupert-screen-power-test-v2/restore.sh' /usr/bin/python3 "$root/observe.py"
