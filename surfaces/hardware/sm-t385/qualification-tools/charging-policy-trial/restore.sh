#!/bin/sh
set -eu
root=/var/lib/rupert-input-policy-trial
cd "$root"
# Power settings restore even if the hardware read/write fails.
rc=0
python3 -c 'import chip; chip.restore_input()' || rc=$?
systemctl stop rupert-surface-power
install -m600 "$root/original-power.json" /etc/rupert-surface/power.json
install -m600 "$root/original-brightness.json" /var/lib/rupert-supervisor/brightness.json
systemctl start rupert-surface-power
date -u +%FT%TZ > "$root/restored-at.txt"
exit "$rc"
