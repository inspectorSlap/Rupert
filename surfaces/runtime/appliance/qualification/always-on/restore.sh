#!/bin/sh
set -eu
root=/var/lib/rupert-screen-power-test-v2
test -f "$root/original-power.json"
systemctl stop rupert-surface-power
install -m600 "$root/original-power.json" /etc/rupert-surface/power.json
install -m600 "$root/original-brightness.json" /var/lib/rupert-supervisor/brightness.json
systemctl start rupert-surface-power
sha256sum /etc/rupert-surface/power.json /var/lib/rupert-supervisor/brightness.json > "$root/restored.sha256"
date -u +%FT%TZ > "$root/restored-at.txt"
