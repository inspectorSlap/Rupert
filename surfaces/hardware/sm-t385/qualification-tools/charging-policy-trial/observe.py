#!/usr/bin/env python3
import json,time,os,pwd
from pathlib import Path
import chip
ROOT=Path('/var/lib/rupert-input-policy-trial')
PS=Path('/sys/class/power_supply');BL=Path('/sys/class/backlight/1a94000.dsi.0')
def snap():
 h=json.loads(Path('/run/rupert-surface/heartbeat.json').read_text());r={x:chip.read(x) for x in chip.regs}
 return {'elapsed_s':round(time.monotonic()-start,3),'raw':{hex(k):hex(v) for k,v in r.items()},'input_ma':100+50*(r[0x0d]&63),'battery':{k:int((PS/'sm5703-battery'/k).read_text()) for k in ['current_now','capacity','temp','voltage_now']},'online':(PS/'sm5703-charger/online').read_text().strip()=='1','dcp':chip.dedicated(),'brightness':int((BL/'brightness').read_text()),'bl_power':int((BL/'bl_power').read_text()),'max_c':max(int(x.read_text())/1000 for x in Path('/sys/class/thermal').glob('thermal_zone*/temp')),'heartbeat_age':time.monotonic()-h['monotonic_ms']/1000,'pid':h['pid']},r

def guard(s,r,expected):
 if not s['online'] or not s['dcp']:raise RuntimeError('source disconnected or changed')
 if (r[0x6b]&0xe0)!=0x20 or r[0x08]&1:raise RuntimeError('VBUS/AICL protection flag')
 if s['battery']['temp']>=380 or s['max_c']>=55:raise RuntimeError('conservative thermal stop')
 if s['heartbeat_age']>=10 or s['pid']!=initial['pid']:raise RuntimeError('runtime unhealthy')
 if s['input_ma']!=expected:raise RuntimeError('input setting changed externally')
 for addr in [0x0c,0x0f,0x10,0x12]:
  if r[addr]!=original[addr]:raise RuntimeError('protected configuration changed')
 if s['battery']['capacity']<30:raise RuntimeError('reserve low')
start=time.monotonic();status='failed';reason='preflight';phase='preflight'
try:
 initial,original=snap()
 if original[0x0d]&63!=28 or original[0x0f]&63!=38:raise RuntimeError('requires existing 1.5 A input and 2 A charge settings')
 if not original[0x12]&128 or original[0x0c]&7!=5:raise RuntimeError('requires enabled AICL and charging mode')
 guard(initial,original,1500)
 (ROOT/'original-registers.json').write_text(json.dumps(original))
 request=Path('/run/rupert-surface/brightness-request');tmp=request.with_suffix('.input-trial');tmp.write_text('100');u=pwd.getpwnam('greetd');os.chown(tmp,u.pw_uid,u.pw_gid);os.chmod(tmp,0o600);os.replace(tmp,request)
 time.sleep(5)
 with (ROOT/'samples.jsonl').open('w') as out:
  for phase,ma,duration in [('baseline',1500,30),('candidate',1800,60),('return',1500,30)]:
   s,r=snap();guard(s,r,1500 if phase!='return' else 1800)
   if phase!='baseline':
    (ROOT/'write-armed').touch(mode=0o600)
    chip.write_input(ma)
   until=time.monotonic()+duration;nextlog=0
   while True:
    s,r=snap();s['phase']=phase
    # Log failures too; healthy evidence sampled at roughly one-second intervals.
    try:
     guard(s,r,ma)
     if s['brightness']!=255 or s['bl_power']!=0:raise RuntimeError('panel not at maximum')
    except Exception:
     out.write(json.dumps(s)+'\n');out.flush();raise
    now=time.monotonic()
    if now>=nextlog:out.write(json.dumps(s)+'\n');out.flush();nextlog=now+1
    if now>=until:break
    time.sleep(.2)
 status='completed';reason=None
except Exception as e:
 reason=str(e);raise
finally:
 try:chip.restore_input();restored=True
 except Exception as e:restored=False;reason=str(reason)+'; input restoration: '+str(e)
 (ROOT/'result.json').write_text(json.dumps({'status':status,'reason':reason,'elapsed_s':round(time.monotonic()-start,3),'input_restoration_completed':restored}))
 os.close(chip.fd)
