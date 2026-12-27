#!/bin/sh
set -eu
root=/var/lib/rupert-charge-termination-trial
test ! -e "$root"
install -d -m700 "$root"
for f in gpio.py sense.py charger_read.py convert.py stock-calibration.json; do install -m600 /var/lib/rupert-charge-enable-trial/$f "$root/$f"; done
for f in termination_trial.py restore_termination_trial.py; do install -m600 /var/tmp/charge-termination-$f "$root/$f"; done
systemd-run --unit=rupert-charge-termination-fallback --on-active=30s /bin/sh -c 'systemctl stop rupert-charge-termination-test.service; /usr/bin/python3 /var/lib/rupert-charge-termination-trial/restore_termination_trial.py'
systemd-run --unit=rupert-charge-termination-test --property=RuntimeMaxSec=5s --property=KillSignal=SIGKILL --property='ExecStopPost=/usr/bin/python3 /var/lib/rupert-charge-termination-trial/restore_termination_trial.py' /usr/bin/python3 "$root/termination_trial.py"
