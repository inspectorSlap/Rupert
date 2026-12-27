#!/bin/sh
# One tablet's own times on battery, run as root on it: how long after the last touch the screen
# goes dark, and how long until it sleeps. On the charger, or while it is the TV's remote, neither
# happens. Runtime updates leave the setting alone (/etc/rupert-surface/power.json).
#
#   { echo "OFF=1800 SLEEP=2100"; cat tools/ops/set-idle-times.sh; } | tools/ops/tablet-ssh UNIT
#   { echo "UNDO=1"; cat tools/ops/set-idle-times.sh; } | tools/ops/tablet-ssh UNIT      (as it was before the first change)
#
# The new times are checked by the power service's own rules before they are put in place, and the
# old ones come back if the service does not run with them.
set -eu
F=${POWER_JSON:-/etc/rupert-surface/power.json}; KEPT=$F.before-idle-times
CODE=${POWER_CODE:-/opt/rupert-surface}
NEW=$(mktemp "$F.XXXXXX"); LAST=$(mktemp "$F.XXXXXX"); trap 'rm -f "$NEW" "$LAST"' EXIT
cp "$F" "$LAST"
if [ "${UNDO:-}" = 1 ]; then
    [ -f "$KEPT" ] || { echo "nothing to undo"; exit 1; }
    cp "$KEPT" "$NEW"
else
    python3 - "$F" "$NEW" "${OFF:?seconds until dark}" "${SLEEP:?seconds until sleep, 0 for never}" <<'PY'
import json, sys
d = json.load(open(sys.argv[1])); d['off_seconds'] = int(sys.argv[3]); d['battery_suspend_seconds'] = int(sys.argv[4])
open(sys.argv[2], 'w').write(json.dumps(d, separators=(',', ':')) + '\n')
PY
fi
python3 -c 'import sys; sys.path.insert(0, sys.argv[1]); sys.dont_write_bytecode = True
from pathlib import Path
from power import config
config(Path(sys.argv[2]))' "$CODE" "$NEW" || { echo "refused: not times the power service takes"; exit 1; }
[ -f "$KEPT" ] || cp -p "$F" "$KEPT"
put() { install -o root -g root -m 600 "$1" "$F"; systemctl restart rupert-surface-power.service; sleep 4; systemctl is-active --quiet rupert-surface-power.service; }
if put "$NEW"; then
    [ "${UNDO:-}" = 1 ] && rm -f "$KEPT"
    echo "idle times: $(cat "$F")"
else
    put "$LAST" || true
    echo "not kept: the power service did not run with them; the old times are back"; exit 1
fi
