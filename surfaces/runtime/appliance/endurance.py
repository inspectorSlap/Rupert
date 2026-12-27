#!/usr/bin/env python3
"""Content-free qualification with bounded duration and RTC suspend cycles."""
import argparse,fcntl,json,os,re,signal,subprocess,time
from pathlib import Path
ROOT=Path('/var/lib/rupert-supervisor')
def boot():return time.clock_gettime(time.CLOCK_BOOTTIME)
def sample(start):
 h=json.loads(Path('/run/rupert-surface/heartbeat.json').read_text())
 def rss(pid):
  return next(int(l.split()[1]) for l in Path(f'/proc/{pid}/status').read_text().splitlines() if l.startswith('VmRSS:'))
 temps=[int(p.read_text())/1000 for p in Path('/sys/class/thermal').glob('thermal_zone*/temp')]
 return {'kind':'sample','elapsed_s':round(boot()-start,1),'pid':h['pid'],'frames':h['frames'],'heartbeat_age_s':round(time.monotonic()-h['monotonic_ms']/1000,2),'rss_kib':rss(h['pid']),'max_c':max(temps),'battery_percent':int(Path('/sys/class/power_supply/sm5703-battery/capacity').read_text()),'charger_online':int(Path('/sys/class/power_supply/sm5703-charger/online').read_text()),'phase':json.loads(Path('/run/rupert-power/state.json').read_text())['phase']}
def main():
 parser=argparse.ArgumentParser()
 parser.add_argument('--duration',type=int,default=3600)
 parser.add_argument('--cycle',type=int,default=480)
 parser.add_argument('--name',default='endurance-hour')
 args=parser.parse_args()
 if not 600<=args.duration<=7200 or not 120<=args.cycle<=480 or not re.fullmatch('[a-z][a-z0-9-]{0,39}',args.name):parser.error('bounded duration/cycle/name required')
 assert Path('/proc/device-tree/model').read_bytes().rstrip(b'\0')==b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
 os.umask(0o077)
 lock=(ROOT/'endurance.lock').open('w');fcntl.flock(lock,fcntl.LOCK_EX|fcntl.LOCK_NB)
 out=(ROOT/(args.name+'.jsonl')).open('x')
 start=boot();next_cycle=time.monotonic()+args.cycle;cycles=0;alarm=False;status='failed'
 def stop(*_):raise SystemExit('endurance stopped')
 signal.signal(signal.SIGTERM,stop)
 def log(d):out.write(json.dumps(d)+'\n');out.flush()
 try:
  # Start from a fresh idle window; keep a fallback armed even before cycle one.
  subprocess.run(['systemctl','kill','--kill-whom=main','--signal=USR1','rupert-surface-power'],check=True)
  subprocess.run(['rtcwake','-u','-m','no','-s',str(args.cycle+60)],check=True,stdout=subprocess.DEVNULL);alarm=True
  initial=sample(start);pid=initial['pid'];log(initial)
  while boot()-start<args.duration:
   r=sample(start);log(r)
   if r['max_c']>=65:raise RuntimeError('thermal limit')
   if r['battery_percent']<20:raise RuntimeError('battery floor')
   if not 0<=r['heartbeat_age_s']<15:raise RuntimeError('stale heartbeat')
   if r['pid']!=pid:raise RuntimeError('runtime process changed')
   if time.monotonic()>=next_cycle and boot()-start<args.duration-70:
    before=int(Path('/sys/power/suspend_stats/success').read_text());failed=int(Path('/sys/power/suspend_stats/fail').read_text());offset=boot()-time.monotonic()
    subprocess.run(['rtcwake','-u','-m','no','-s','25'],check=True,stdout=subprocess.DEVNULL);alarm=True
    result=subprocess.run(['systemctl','--check-inhibitors=yes','suspend'],capture_output=True,timeout=60)
    if result.returncode:
     log({'kind':'suspend_rejected','returncode':result.returncode,'stderr':result.stderr.decode(errors='replace').strip()[:1024]})
     raise RuntimeError('suspend request rejected; inspect inhibitors')
    # systemctl can return before sleep starts. Wait for measured resume, bounded.
    deadline=boot()+65
    while boot()-time.monotonic()-offset<2 and boot()<deadline:time.sleep(1)
    slept=boot()-time.monotonic()-offset
    subprocess.run(['rtcwake','-m','disable'],stdout=subprocess.DEVNULL,check=True);alarm=False
    time.sleep(8)
    success=int(Path('/sys/power/suspend_stats/success').read_text())-before
    failures=int(Path('/sys/power/suspend_stats/fail').read_text())-failed
    log({'kind':'cycle','elapsed_s':round(boot()-start,1),'accepted':result.returncode==0,'slept_s':round(slept,1),'success_delta':success,'failure_delta':failures})
    if result.returncode or success!=1 or failures or slept<2:raise RuntimeError('suspend cycle incomplete')
    cycles+=1;next_cycle=time.monotonic()+args.cycle
    subprocess.run(['rtcwake','-u','-m','no','-s',str(args.cycle+60)],check=True,stdout=subprocess.DEVNULL);alarm=True
   time.sleep(min(30,max(0,args.duration-(boot()-start))))
  status='passed'
 finally:
  if alarm:subprocess.run(['rtcwake','-m','disable'],stdout=subprocess.DEVNULL,check=False)
  log({'kind':'result','status':status,'elapsed_s':round(boot()-start,1),'cycles':cycles})
  out.close();lock.close()
if __name__=='__main__':main()
