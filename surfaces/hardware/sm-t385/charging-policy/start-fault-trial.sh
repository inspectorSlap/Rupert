#!/bin/sh
set -eu
root=/var/lib/rupert-charge-policy-fault-trial
test ! -e "$root"
install -d -m700 "$root"
for f in gpio.py sense.py charger_read.py convert.py stock-calibration.json; do install -m600 /var/lib/rupert-charge-enable-trial/$f "$root/$f"; done
for f in policy.py fault_trial.py restore_fault_trial.py; do install -m600 /var/tmp/rupert-charge-policy/$f "$root/$f"; done
systemd-run --unit=rupert-charge-policy-fault-fallback --on-active=100s /bin/sh -c 'systemctl stop rupert-charge-policy-fault-test.service; /usr/bin/python3 /var/lib/rupert-charge-policy-fault-trial/restore_fault_trial.py'
systemd-run --unit=rupert-charge-policy-fault-test --property=RuntimeMaxSec=80s --property='ExecStopPost=/usr/bin/python3 /var/lib/rupert-charge-policy-fault-trial/restore_fault_trial.py' /usr/bin/python3 "$root/fault_trial.py"
