#!/bin/sh
# rupert-provision: sample-enrol
# --sample, run as root. The panel's own new token (surface-stage.sh made it on this tablet) is put on the
# sample house's list, on the same tablet. It is never printed. Argument: DEVICE_ID.
set -eu
device=${1:?device id}
umask 077
python3 - "$device" <<'PY'
import json, os, sys
stage, devices = '/var/lib/rupert-provision/stage-sample/client.json', '/var/lib/rupert-sample/devices.json'
try:
    source = json.load(open(stage))
except FileNotFoundError:               # installed before: the surface has its own copy
    source = json.load(open('/etc/rupert-surface/client.json'))
with open(devices + '.new', 'w') as f:
    json.dump({sys.argv[1]: source['token']}, f)
os.replace(devices + '.new', devices)
PY
systemctl restart rupert-sample.service
i=0; until ss -tlnH 'sport = :9444' | grep -q 127.0.0.1; do
  i=$((i+1)); [ $i -lt 30 ] || { echo "enrol=no-gateway"; journalctl -u rupert-sample -n 5 --no-pager -o cat; exit 1; }; sleep 1
done
echo "enrol=done"
echo "listens=$(ss -tlnpH | grep -E ':(9444|8123) ' | awk '{print $4}' | sort | tr '\n' ' ')"
