#!/usr/bin/env python3
"""Thirty-minute, private, thermal-guarded graphical qualification on one SM-T385."""
import json,time,subprocess,os
from pathlib import Path
assert Path('/proc/device-tree/model').read_bytes().rstrip(b'\0') == b'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)', 'wrong device'
start=time.monotonic();end=start+1800
out=Path('/var/lib/rupert-supervisor/graphical-endurance.jsonl')

def rss(pid):
 for line in Path(f'/proc/{pid}/status').read_text().splitlines():
  if line.startswith('VmRSS:'):return int(line.split()[1])

def sample():
 h=json.loads(Path('/run/rupert-surface/heartbeat.json').read_text())
 compositor=int(subprocess.check_output(['pgrep','-x','phoc'],text=True).strip())
 temps=[]
 for p in Path('/sys/class/thermal').glob('thermal_zone*/temp'):
  try:temps.append(int(p.read_text())/1000)
  except ValueError:pass
 memory={l.split(':')[0]:int(l.split()[1]) for l in Path('/proc/meminfo').read_text().splitlines() if l.startswith(('MemAvailable:','MemTotal:'))}
 r={'elapsed_s':round(time.monotonic()-start,2),'runtime_pid':h['pid'],'frames':h['frames'],'exposed':h['exposed'],'heartbeat_age_s':round(time.monotonic()-h['monotonic_ms']/1000,2),'runtime_rss_kib':rss(h['pid']),'compositor_rss_kib':rss(compositor),'mem_available_kib':memory['MemAvailable'],'max_temperature_c':max(temps)}
 if r['max_temperature_c']>=65:
  subprocess.run(['/opt/rupert-surface/restore-login.sh'],check=False)
  raise RuntimeError('thermal guard restored login')
 assert r['heartbeat_age_s']<15,r
 return r
with out.open('w') as f:
 os.chmod(out,0o600)
 while True:
  r=sample();f.write(json.dumps(r)+'\n');f.flush()
  if time.monotonic()>=end:break
  time.sleep(min(30,end-time.monotonic()))
print(json.dumps({'event':'graphical_endurance_completed','elapsed_s':round(time.monotonic()-start,2)}),flush=True)
