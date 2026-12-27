#!/usr/bin/env python3
"""Bounded read-only trace for an operator-controlled unplug/replug. No actuation."""
import json,time
from pathlib import Path
root=Path('/var/lib/rupert-kernel-charge-guard');rows=[];start=time.monotonic()
unplugged=None;inhibited=False;result='incomplete'
for i in range(181):
 now=time.monotonic();p=dict(x.split('=',1) for x in Path('/sys/bus/i2c/devices/7-0049/protection').read_text().split())
 dcp='DCP=1' in Path('/sys/class/extcon/extcon0/state').read_text().splitlines()
 limit=int(Path('/sys/class/power_supply/sm5703-charger/current_max').read_text())
 rows.append({'elapsed_s':now-start,'dcp':dcp,'input_limit_ua':limit,'protection':p})
 if limit>1500000:
  result='failed-limit';break
 if not dcp:
  if unplugged is None:unplugged=now
  if p['enabled']=='0' and limit==100000:inhibited=True
  elif now-unplugged>2:
   result='failed-inhibit';break
 elif unplugged is not None and inhibited and p['reason']=='8' and p['enabled']=='1' and limit==1500000:
  result='passed';break
 time.sleep(1)
(root/'source-transition.json').write_text(json.dumps({'status':result,'duration_s':time.monotonic()-start,'samples':rows}))
print(result,len(rows),'samples')
if result.startswith('failed'):raise SystemExit(1)
