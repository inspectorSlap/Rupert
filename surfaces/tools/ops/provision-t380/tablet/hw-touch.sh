#!/bin/sh
# rupert-provision: hw-touch
# Physical check, run as root. The listener is open before START. Reads the touch controller
# for SECONDS and prints only where contacts were sensed, as percentages of the panel.
set -u
secs=${1:-15}
cue_init
python3 - "$secs" <<'PY' &
import fcntl, os, re, select, struct, sys, time
secs = float(sys.argv[1])
dev = None
for blk in open('/proc/bus/input/devices').read().split('\n\n'):
    if 'Name="stmfts"' in blk:
        dev = re.search(r'event\d+', blk).group(0)
if not dev:
    print('touch_controller=absent'); raise SystemExit(1)
f = open('/dev/input/' + dev, 'rb', buffering=0)
rng = {}
for name, code in (('x', 0x35), ('y', 0x36)):
    _, mn, mx, _, _, _ = struct.unpack('6i', fcntl.ioctl(f, 0x80184540 + code, bytes(24)))
    rng[name] = (mn, mx)
open('/run/rupert-touch.listening', 'w').close()
end = time.time() + secs; pts = []; x = y = None; downs = 0
while time.time() < end:
    r, _, _ = select.select([f], [], [], 0.25)
    if not r:
        continue
    d = os.read(f.fileno(), 24 * 64)
    for i in range(len(d) // 24):
        _, _, t, c, v = struct.unpack_from('<qqHHi', d, i * 24)
        if t == 3 and c == 0x35: x = v
        elif t == 3 and c == 0x36: y = v
        elif t == 3 and c == 0x39 and v >= 0: downs += 1
        elif t == 0 and c == 0 and x is not None and y is not None: pts.append((x, y))
os.unlink('/run/rupert-touch.listening')
print('WINDOW-CLOSED')
if not pts:
    print('touch_contacts=0'); print('touch_samples=0'); print('touch_grid=0'); raise SystemExit
pct = lambda v, a: 100.0 * (v - rng[a][0]) / (rng[a][1] - rng[a][0])
px = [pct(p[0], 'x') for p in pts]; py = [pct(p[1], 'y') for p in pts]
cells = {(min(3, int(a / 25)), min(3, int(b / 25))) for a, b in zip(px, py)}
print('touch_contacts=%d' % downs); print('touch_samples=%d' % len(pts))
print('touch_across=%.0f-%.0f' % (min(px), max(px))); print('touch_down=%.0f-%.0f' % (min(py), max(py)))
print('touch_edges=%d' % sum((min(px) <= 5, max(px) >= 95, min(py) <= 5, max(py) >= 95)))
print('touch_grid=%d' % len(cells))
PY
i=0; while [ ! -e /run/rupert-touch.listening ] && [ $i -lt 50 ]; do i=$((i+1)); sleep 0.1; done
cue_start
wait
cue_end
cue_done
