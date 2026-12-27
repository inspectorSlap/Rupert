#!/bin/sh
# Content-free diagnostics. Does not print credentials or cached display text.
set -eu
systemctl is-active greetd sshd rupert-usb-network.service rupert-surface-watchdog.service
systemctl is-enabled rupert-surface-watchdog.service
systemctl is-active rupert-surface-power.service
python3 - <<'PY'
import json,time
from pathlib import Path
p=Path('/run/rupert-surface/heartbeat.json')
if not p.exists():
 print(json.dumps({'heartbeat':'missing'}));raise SystemExit(1)
r=json.loads(p.read_text())
power=Path('/run/rupert-power/state.json')
if power.exists():print(json.dumps({'display_phase':json.loads(power.read_text())['phase']}))
print(json.dumps({'heartbeat_age_s':round(time.monotonic()-r['monotonic_ms']/1000,2),'rendered_frames':r['frames'],'exposed':r['exposed']}))
# The panel transform the session told the compositor to hold (session.sh), if it wrote one.
ini=Path('/run/rupert-surface/phoc.ini')
held=[l.split('=',1)[1].strip() for l in ini.read_text().splitlines() if l.startswith('rotate')] if ini.exists() else []
print(json.dumps({'panel_transform':held[0] if held else 'not written by the session'}))
PY
systemctl --failed --no-pager
