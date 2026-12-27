#!/bin/sh
# Accept a fresh install made by install-unit.sh: disarm the rescue only if the surface is
# demonstrably running. Run as root on the tablet. Prints content-free facts. Exit 0 = kept.
# If any check fails it changes nothing: the rescue stays armed and restores the login.
set -eu
test "$(id -u)" = 0
test -x /opt/rupert-surface/rupert-surface
fail() { echo "accept-unit: NOT KEPT: $1" >&2; exit 1; }
systemctl is-active --quiet greetd || fail 'greetd is not active'
systemctl is-active --quiet rupert-surface-watchdog.service || fail 'watchdog is not active'
systemctl is-active --quiet rupert-surface-power.service || fail 'power policy is not active'
systemctl show greetd -p ExecStart --value | grep -q /etc/rupert-surface/greetd.toml || fail 'greetd is not on the appliance session'
pgrep -u greetd -x rupert-surface >/dev/null || fail 'the runtime is not running as greetd'
python3 - <<'PY' || fail 'heartbeat is missing, stale or not rendering'
import json,time,sys
from pathlib import Path
p=Path('/run/rupert-surface/heartbeat.json')
def read():
    r=json.loads(p.read_text()); return r['monotonic_ms'],r['frames'],r.get('exposed')
m1,f1,e1=read()
if time.monotonic()-m1/1000>10: sys.exit(1)
time.sleep(6)
m2,f2,e2=read()
if m2<=m1 or time.monotonic()-m2/1000>10: sys.exit(1)
if f2<=f1 and e2: sys.exit(1)
print(json.dumps({'heartbeat_age_s':round(time.monotonic()-m2/1000,2),'frames_in_6s':f2-f1,'exposed':e2}))
PY
if [ -e /etc/rupert-surface/unit.json ]; then
 # The runtime must be running with exactly what the unit manifest says.
 /usr/bin/python3 /opt/rupert-surface/unit.py check /etc/rupert-surface/unit.json || fail 'unit.json does not pass the check'
 pid=$(pgrep -u greetd -x rupert-surface | head -n1)
 /usr/bin/python3 /opt/rupert-surface/unit.py live "/proc/$pid/cmdline" "/proc/$pid/environ" > /run/rupert-surface-accept.json || fail 'cannot read the running runtime'
 /usr/bin/python3 /opt/rupert-surface/unit.py same /etc/rupert-surface/unit.json /run/rupert-surface-accept.json || { rm -f /run/rupert-surface-accept.json; fail 'the runtime does not run with unit.json'; }
 rm -f /run/rupert-surface-accept.json
else
 for w in surface render; do test -s /etc/rupert-surface/$w || fail "$w word missing"; done
 echo "surface=$(cat /etc/rupert-surface/surface) render=$(cat /etc/rupert-surface/render) tv=$(cat /etc/rupert-surface/tv 2>/dev/null || echo off) lightgroups=$(cat /etc/rupert-surface/lightgroups 2>/dev/null || echo off) roomlights=$(cat /etc/rupert-surface/roomlights 2>/dev/null || echo off) doorbell=$(cat /etc/rupert-surface/doorbell 2>/dev/null || echo off)"
fi
systemctl disable --now rupert-surface-install-rescue.timer >/dev/null 2>&1 || true
systemctl stop rupert-surface-install-rescue.service >/dev/null 2>&1 || true
systemctl is-active --quiet rupert-surface-install-rescue.timer && fail 'rescue timer is still active'
echo 'accept-unit: KEPT; the rescue is disarmed. Manual rollback: /opt/rupert-surface/restore-login.sh'
