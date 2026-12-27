#!/bin/sh
# rupert-provision: hw-keys
# Physical check, run as root. The three key devices are read from before START (the lesson
# of units A and B: a press before the listener runs is lost). Prints which keys went down
# and up; reads nothing else.
set -u
secs=${1:-20}
cue_init
D=$(mktemp -d /run/rupert-hw-keys.XXXXXX)
for d in /sys/class/input/input*; do
  n=$(cat "$d/name"); case "$n" in gpio-keys|pm8941_pwrkey|pm8941_resin)
    e=$(ls "$d" | grep '^event' | head -n1)
    timeout "$secs" cat "/dev/input/$e" > "$D/$n.bin" 2>/dev/null & ;;
  esac
done
sleep 0.3
cue_start
wait
cue_end
python3 - "$D" <<'PY'
import os, struct, sys
names = {114: 'volume-down', 115: 'volume-up', 116: 'power', 172: 'home', 102: 'home'}
seen_down, seen_up = set(), set()
for f in sorted(os.listdir(sys.argv[1])):
    d = open(os.path.join(sys.argv[1], f), 'rb').read()
    for i in range(len(d) // 24):
        _, _, t, c, v = struct.unpack_from('<qqHHi', d, i * 24)
        if t == 1:
            (seen_down if v == 1 else seen_up if v == 0 else set()).add(names.get(c, 'code-%d' % c))
both = sorted(seen_down & seen_up)
print('keys_down_and_up=%s' % (','.join(both) or 'none'))
print('keys_missing=%s' % (','.join(k for k in ('home', 'power', 'volume-up', 'volume-down') if k not in both) or 'none'))
PY
rm -rf "$D"
cue_done
