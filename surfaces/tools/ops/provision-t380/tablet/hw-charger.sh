#!/bin/sh
# rupert-provision: hw-charger
# Physical check, run as root. Reads the charge guard once a second for SECONDS while the person
# plugs in the wall charger at START. Read-only: it writes nothing to the charger. The guard
# waits five seconds after a supply appears before it enables charging.
set -u
secs=${1:-45}
cue_init
cue_start
python3 - "$secs" <<'PY'
import sys, time
G = '/sys/bus/i2c/devices/7-0049/protection'
B = '/sys/class/power_supply/sm5703-battery/'
C = '/sys/class/power_supply/sm5703-charger/'
REASONS = ['start', 'source', 'sensor', 'hot', 'cold', 'voltage', 'aicl', 'stabilizing', 'ready', 'io', 'suspend']
def read(p):
    try: return open(p).read().strip()
    except OSError: return ''
def guard():
    return dict(x.split('=', 1) for x in read(G).split() if '=' in x)
t0 = time.monotonic(); online_at = enabled_at = None; reasons = []; currents = []; packs = []; gauges = []
while time.monotonic() - t0 < float(sys.argv[1]):
    g = guard(); t = time.monotonic() - t0
    if read(C + 'online') == '1' and online_at is None: online_at = t
    if g.get('enabled') == '1':
        if enabled_at is None: enabled_at = t
        try: currents.append(int(read(B + 'current_now')) // 1000)
        except ValueError: pass
    try: name = REASONS[int(g.get('reason', '-1'))]
    except (ValueError, IndexError): name = 'unknown'
    if not reasons or reasons[-1] != name: reasons.append(name)
    for k, out in (('pack_candidate_decic', packs), ('gauge_decic', gauges)):
        try: out.append(int(g[k]))
        except (KeyError, ValueError): pass
    time.sleep(1)
print('WINDOW-CLOSED')
print('guard_profile=%s' % guard().get('profile', 'none'))
print('supply_seen_at_s=%s' % ('%.0f' % online_at if online_at is not None else 'never'))
print('guard_enabled_at_s=%s' % ('%.0f' % enabled_at if enabled_at is not None else 'never'))
print('guard_reasons=%s' % ','.join(reasons))
print('hot_stop=%s' % ('yes' if 'hot' in reasons else 'no'))
print('battery_ma_while_enabled=%s' % (round(sum(currents) / len(currents)) if currents else 'na'))
print('pack_decic=%s' % ('%d-%d' % (min(packs), max(packs)) if packs else 'na'))
print('gauge_decic=%s' % ('%d-%d' % (min(gauges), max(gauges)) if gauges else 'na'))
print('battery_capacity=%s' % read(B + 'capacity'))
PY
cue_end
cue_done
