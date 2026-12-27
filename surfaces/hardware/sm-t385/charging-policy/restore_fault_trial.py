"""Diagnostic recovery: only re-enable on fresh healthy reference conditions."""
from pathlib import Path
import json
from gpio import EnableLine
from sense import sample,safe_to_enable
root=Path('/var/lib/rupert-charge-policy-fault-trial')
if not (root/'armed').exists():raise SystemExit(0)
try:s=sample();enable=safe_to_enable(s)
except Exception:s=None;enable=False
line=EnableLine(initial=0 if enable else 1)
try:
 line.set(0 if enable else 1)
 (root/'restoration.json').write_text(json.dumps({'charging_reenabled':enable,'pin':line.get(),'sample':s}))
finally:line.close()
if enable:(root/'armed').unlink(missing_ok=True)
else:raise SystemExit('Charging left disabled: fresh recovery prerequisites not met')
