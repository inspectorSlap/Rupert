#!/usr/bin/env python3
"""Bounded read-only trace for an operator unplug and replug of the charger.
Reads sysfs once a second; writes nothing to the charger and actuates nothing.
Passes when the guard inhibits while unplugged and, on the same boot, returns
to enabled and charging after the replug with no limit above 1.5 A / 2 A."""
import json,sys,time
from pathlib import Path
limit_s=int(sys.argv[1]) if len(sys.argv)>1 else 900
out=Path('/var/lib/rupert-kernel-charge-guard-update/replug-trace.json')
c=Path('/sys/class/power_supply/sm5703-charger');b=Path('/sys/class/power_supply/sm5703-battery')
boot=Path('/proc/sys/kernel/random/boot_id').read_text().strip()
rows=[];start=time.monotonic();unplugged=replugged=enabled_at=None;inhibited=False;result='no-unplug-seen'
def save(done):
 out.write_text(json.dumps({'status':result,'complete':done,'boot_id_unchanged':Path('/proc/sys/kernel/random/boot_id').read_text().strip()==boot,
  'srcversion':Path('/sys/module/sm5703_charger/srcversion').read_text().strip(),'started_utc':started,
  'unplugged_s':unplugged,'replugged_s':replugged,'enabled_s':enabled_at,'inhibited_while_unplugged':inhibited,'samples':rows}))
started=time.strftime('%FT%TZ',time.gmtime())
while time.monotonic()-start<limit_s:
 now=round(time.monotonic()-start,2)
 p=dict(x.split('=',1) for x in Path('/sys/bus/i2c/devices/7-0049/protection').read_text().split())
 dcp='DCP=1' in Path('/sys/class/extcon/extcon0/state').read_text().splitlines()
 row={'s':now,'dcp':dcp,'reason':int(p['reason']),'enabled':int(p['enabled']),'ceiling_ma':int(p['input_ceiling_ma']),
  'input_limit_ua':int((c/'current_max').read_text()),'charge_setting_ua':int((c/'constant_charge_current').read_text()),
  'charger':(c/'status').read_text().strip(),'battery_current_ua':int((b/'current_now').read_text())}
 rows.append(row)
 if row['input_limit_ua']>1500000 or row['charge_setting_ua']>2000000:
  result='failed-limit';break
 if not dcp and replugged is None:
  if unplugged is None:unplugged=now;result='unplugged-not-replugged'
  if row['enabled']==0 and row['input_limit_ua']==100000:inhibited=True
  elif now-unplugged>2:
   result='failed-inhibit';break
 elif unplugged is not None and dcp and replugged is None:
  replugged=now;result='replugged-not-enabled'
 if replugged is not None and enabled_at is None and row['reason']==8 and row['enabled']==1:
  enabled_at=now
 if enabled_at is not None:
  tail=[r for r in rows if r['s']>=enabled_at]
  good=all(r['reason']==8 and r['enabled']==1 and r['input_limit_ua']==1500000 for r in tail)
  charging=sum(r['charger']=='Charging' and r['battery_current_ua']>0 for r in tail)
  result='passed' if inhibited and good and charging>=10 else ('enabled-then-dropped' if not good else 'enabled-awaiting-charge')
  if now-enabled_at>=30:break
 if len(rows)%5==0:save(False)
 time.sleep(1)
save(True)
print(result,len(rows),'samples')
if result!='passed':raise SystemExit(1)
