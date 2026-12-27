#!/bin/sh
# Activate only after private token/entity mapping and end-to-end tests are ready.
set -eu
[ "$(id -u)" = 0 ]
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
stage=${1:?private staging directory required}
test "$(systemctl show rupert-gateway -p User --value)" = raspberrypi
for name in server.py lighting.py light_actions.py light_trace.py lights.json; do test -f "$stage/$name"; done
python3 - "$stage/lights.json" <<'PY'
import json,sys,stat
from pathlib import Path
p=Path(sys.argv[1]);assert not stat.S_IMODE(p.stat().st_mode)&0o077
c=json.loads(p.read_text());assert c['base_url']=='http://127.0.0.1:8123' and c['allow_local_http'] is True
assert len(c['bindings'])==2 and len(c['allowed_devices'])==1
PY
install -d -m755 /opt/rupert-gateway/before-lighting /etc/systemd/system/rupert-gateway.service.d
if [ ! -f /opt/rupert-gateway/before-lighting/server.py ]; then
 cp -p /opt/rupert-gateway/server.py /opt/rupert-gateway/before-lighting/server.py
fi
for name in server.py lighting.py light_actions.py light_trace.py; do install -o root -g root -m644 "$stage/$name" "/opt/rupert-gateway/$name"; done
install -o raspberrypi -g "$(id -gn raspberrypi)" -m600 "$stage/lights.json" /etc/rupert-gateway/lights.json
cat > /etc/systemd/system/rupert-gateway.service.d/lighting.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface wlan0 --port 9443 --home-assistant-config /etc/rupert-gateway/lights.json --light-ledger /var/lib/rupert-gateway-cache/light-actions.sqlite3
UNIT
systemctl daemon-reload
systemd-analyze verify rupert-gateway.service
systemctl restart rupert-gateway
