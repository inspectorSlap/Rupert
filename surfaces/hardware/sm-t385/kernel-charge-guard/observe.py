#!/usr/bin/env python3
"""Five-minute development observation; read-only hardware access, no policy override."""
import json,sys,time
from pathlib import Path
sys.path.insert(0,'/var/lib/rupert-charge-enable-trial')
from sense import sample,safe_to_enable
root=Path('/var/lib/rupert-kernel-charge-guard')
start=time.monotonic();rows=[]
try:
 for i in range(31):
  status=Path('/sys/bus/i2c/devices/7-0049/protection').read_text().strip()
  s=sample();rows.append({'elapsed':time.monotonic()-start,'protection':status,'sample':s})
  if not safe_to_enable(s) or 'reason=8 enabled=1 input_ceiling_ma=1500' not in status:
   raise RuntimeError('Reference qualification conditions changed; observation stopped')
  if i<30:time.sleep(10)
 result={'status':'passed','duration_s':time.monotonic()-start,'samples':rows}
except Exception as e:
 result={'status':'stopped','reason':type(e).__name__,'duration_s':time.monotonic()-start,'samples':rows}
finally:
 (root/'powered-observation.json').write_text(json.dumps(result))
print(result['status'],len(rows),'samples')
if result['status']!='passed':raise SystemExit(1)
