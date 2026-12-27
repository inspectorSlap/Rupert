#!/usr/bin/env python3
import json,time,subprocess,pwd,os
from pathlib import Path
ROOT=Path('/var/lib/rupert-screen-power-test-v2')
BL=Path('/sys/class/backlight/1a94000.dsi.0')
PS=Path('/sys/class/power_supply')
def sample():
 h=json.loads(Path('/run/rupert-surface/heartbeat.json').read_text())
 return {'utc_s':time.time(),'pid':h['pid'],'heartbeat_age_s':round(time.monotonic()-h['monotonic_ms']/1000,3),'frames':h['frames'],'phase':json.loads(Path('/run/rupert-power/state.json').read_text())['phase'],'brightness':int((BL/'brightness').read_text()),'bl_power':int((BL/'bl_power').read_text()),'battery':{k:(PS/'sm5703-battery'/k).read_text().strip() for k in ['status','capacity','current_now','voltage_now','temp']},'charger':{k:(PS/'sm5703-charger'/k).read_text().strip() for k in ['status','online','current_max','constant_charge_current']},'max_c':max(int(f.read_text())/1000 for f in Path('/sys/class/thermal').glob('thermal_zone*/temp'))}
def guard(r):
 assert r['charger']['online']=='1','external power lost'
 assert int(r['battery']['temp'])<420 and r['max_c']<60,'temperature guard'
 assert r['heartbeat_age_s']<10,'heartbeat stale'
 assert int(r['battery']['capacity'])>=30,'battery reserve'
start=time.monotonic();status='failed';reason='not completed'
try:
 deadline=time.monotonic()+30
 while True:
  try:
   initial=sample();guard(initial)
   if initial['phase']=='awake':break
  except (FileNotFoundError,ValueError,KeyError):pass
  if time.monotonic()>deadline:raise RuntimeError('power daemon readiness timeout')
  time.sleep(1)
 with (ROOT/'samples.jsonl').open('w') as out:
  for percent in [8,30,100]:
   request=Path('/run/rupert-surface/brightness-request')
   tmp=request.with_suffix('.screen-test');tmp.write_text(str(percent));account=pwd.getpwnam('greetd');os.chown(tmp,account.pw_uid,account.pw_gid);os.chmod(tmp,0o600);os.replace(tmp,request)
   time.sleep(5)
   phase_start=time.monotonic();drain=0
   for i in range(21):
    r=sample();r.update(level_percent=percent,phase_elapsed_s=round(time.monotonic()-phase_start,2),elapsed_s=round(time.monotonic()-start,2))
    out.write(json.dumps(r)+'\n');out.flush();guard(r)
    assert r['pid']==initial['pid'],'runtime restarted'
    assert r['bl_power']==0 and r['phase']=='awake','panel not continuously awake'
    assert abs(r['brightness']-max(1,(percent*255+50)//100))<=1,'brightness mismatch'
    drain=drain+1 if int(r['battery']['current_now'])<-50000 else 0
    assert drain<3,'battery draining for three successive samples'
    if i<20:time.sleep(max(0,phase_start+(i+1)*15-time.monotonic()))
 status='completed';reason=None
except Exception as e:
 reason=str(e);raise
finally:
 (ROOT/'result.json').write_text(json.dumps({'status':status,'reason':reason,'elapsed_s':round(time.monotonic()-start,2)}))
