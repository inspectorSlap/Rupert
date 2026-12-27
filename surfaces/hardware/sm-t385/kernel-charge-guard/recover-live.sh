#!/bin/sh
# Only for this development unit's bounded live-module trial.
set -eu
root=/var/lib/rupert-kernel-charge-guard
[ -e "$root/live-armed" ] || exit 0
if [ -d /sys/module/sm5703_charger ]; then modprobe -r sm5703_charger; fi
sh "$root/restore-files.sh"
modprobe sm5703_charger
[ "$(cat /sys/module/sm5703_charger/srcversion)" = BF6D19A6500733CB8A75791 ]
# Reuse the previously qualified board/GPIO and fresh-sensor recovery predicate.
# It never raises an input limit; failure leaves charging inhibited.
python3 - <<'PY'
import sys,json
from pathlib import Path
sys.path.insert(0,'/var/lib/rupert-charge-enable-trial')
from sense import sample,safe_to_enable
from gpio import EnableLine
try:
 s=sample();enable=safe_to_enable(s)
except Exception:
 s=None;enable=False
line=EnableLine(initial=0 if enable else 1)
try:
 line.set(0 if enable else 1)
 Path('/var/lib/rupert-kernel-charge-guard/live-recovery.json').write_text(json.dumps({'charging_reenabled':enable,'pin':line.get(),'sample':s}))
finally:line.close()
if not enable:raise SystemExit('Original driver restored but fresh conditions do not permit charging')
PY
rm "$root/live-armed"
