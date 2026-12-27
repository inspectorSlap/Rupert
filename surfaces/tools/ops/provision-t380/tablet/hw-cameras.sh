#!/bin/sh
# rupert-provision: hw-cameras
# Unattended check, run as root: each camera streams about two seconds at the preview size
# units A and B were tested with; only the last frame is kept long enough to say whether
# frames arrive and are not black, then deleted. No picture leaves the tablet, and this says
# nothing about picture quality.
set -u
D=$(mktemp -d /run/rupert-hw-cam.XXXXXX)
for spec in "1 back 240 640 360" "2 front 200 480 320"; do
  set -- $spec
  (cd "$D" && timeout 30 cam -c "$1" -s role=viewfinder,width="$4",height="$5" --capture="$3" --file="$D/$2-#.bin") > "$D/$2.log" 2>&1
  n=$(ls "$D" | grep -c "^$2-.*\.bin$")
  last=$(ls "$D"/"$2"-*.bin 2>/dev/null | sort | tail -n1)
  echo "camera_$2_frames=$n"
  if [ -n "$last" ]; then
    python3 - "$last" "$2" <<'PY'
import math, sys
d = open(sys.argv[1], 'rb').read()
ch = [d[k::4][::5] for k in range(4)]
colour = [c for c in ch if c and min(c) != max(c)] or ch[:3]
s = b''.join(colour)
if not s:
    print('camera_%s_picture=empty' % sys.argv[2]); raise SystemExit
m = sum(s) / len(s); sd = math.sqrt(sum((x - m) ** 2 for x in s) / len(s))
print('camera_%s_picture=%s mean=%.0f spread=%.0f' % (sys.argv[2], 'present' if sd > 8 and m > 12 else 'black-or-flat', m, sd))
PY
  else
    echo "camera_$2_picture=none"
  fi
  rm -f "$D"/"$2"-*.bin
done
rm -rf "$D"
echo "frames_deleted=$([ -e "$D" ] && echo NO || echo yes)"
