"""Bounded stop/restore test. No input-current or voltage writes."""
from pathlib import Path
import json,time
from gpio import EnableLine
from sense import sample,safe_to_enable
root=Path('/var/lib/rupert-charge-enable-trial');line=None;start=time.monotonic();result={'status':'failed'}
try:
 first=sample()
 if not safe_to_enable(first):raise RuntimeError('preflight not healthy')
 line=EnableLine(as_is=True)
 if line.get()!=0:raise RuntimeError('expected initially enabled pin')
 line.close();line=EnableLine(initial=0)
 with (root/'samples.jsonl').open('w') as out:
  for phase,pin,seconds in [('baseline',0,5),('disabled',1,15),('restored',0,15)]:
   if phase=='restored' and not safe_to_enable(sample()):raise RuntimeError('re-enable conditions failed')
   (root/'armed').touch(mode=0o600);line.set(pin)
   for i in range(seconds):
    s=sample();s.update(phase=phase,pin=line.get(),elapsed_s=round(time.monotonic()-start,3));out.write(json.dumps(s)+'\n');out.flush()
    if s['pid']!=first['pid'] or not safe_to_enable(s):raise RuntimeError('runtime or protection prerequisite changed')
    if i>=3 and phase=='disabled' and s['registers']['0xa']&1:raise RuntimeError('CHGON stayed on after disable')
    time.sleep(1)
 result={'status':'completed','elapsed_s':round(time.monotonic()-start,3)}
except Exception as e:result={'status':'failed','reason':str(e),'elapsed_s':round(time.monotonic()-start,3)};raise
finally:
 if line is not None:
  try:
   ok=safe_to_enable(sample());line.set(0 if ok else 1);result['charging_reenabled']=ok
   if ok:(root/'armed').unlink(missing_ok=True)
  finally:line.close()
 (root/'result.json').write_text(json.dumps(result))
