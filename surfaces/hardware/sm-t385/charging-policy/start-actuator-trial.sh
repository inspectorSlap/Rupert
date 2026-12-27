#!/bin/sh
set -eu
root=/var/lib/rupert-charge-enable-trial
test ! -e "$root"
install -d -m700 "$root"
for f in gpio.py sense.py charger_read.py convert.py stock-calibration.json restore.py actuator_trial.py; do install -m600 /var/tmp/rupert-charge-policy/$f "$root/$f"; done
systemd-run --unit=rupert-charge-enable-fallback --on-active=90s /bin/sh -c 'systemctl stop rupert-charge-enable-test.service; /usr/bin/python3 /var/lib/rupert-charge-enable-trial/restore.py'
systemd-run --unit=rupert-charge-enable-test --property=RuntimeMaxSec=60s --property='ExecStopPost=/usr/bin/python3 /var/lib/rupert-charge-enable-trial/restore.py' /usr/bin/python3 "$root/actuator_trial.py"
