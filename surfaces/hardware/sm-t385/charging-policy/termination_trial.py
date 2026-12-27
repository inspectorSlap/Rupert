"""Intentionally killed by systemd; no finally handler. Independent recovery required."""
from pathlib import Path
import json,time
from gpio import EnableLine
from sense import sample,safe_to_enable
root=Path('/var/lib/rupert-charge-termination-trial')
s=sample()
if not safe_to_enable(s):raise RuntimeError('physical preflight failed')
line=EnableLine(as_is=True)
if line.get()!=0:raise RuntimeError('expected charger enabled')
line.close();line=EnableLine(initial=0)
(root/'armed').touch(mode=0o600);line.set(1);time.sleep(.5)
s=sample()
if s['registers']['0xa']&1:raise RuntimeError('charging did not stop')
(root/'disabled.json').write_text(json.dumps({'pin':line.get(),'sample':s}))
while True:time.sleep(1)
