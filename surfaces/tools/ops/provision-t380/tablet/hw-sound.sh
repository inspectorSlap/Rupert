#!/bin/sh
# rupert-provision: hw-sound
# Physical check, run as root. One beep (START), 3 s recorded from the microphone while the person
# speaks, two beeps (END), then the recording is played back once. Only level numbers are
# printed; the recording stays on the tablet and is deleted at the end.
set -u
secs=${1:-3}
cue_init
[ -n "$CUE_P" ] || { echo "sound_service=not-answering"; echo "LISTENING"; echo "WINDOW-END"; cue_done; exit 1; }
SINK=alsa_output.platform-c051000.sound-card.HiFi__Speaker__sink
SRC=$($CUE_P pactl info | awk -F': ' '/Default Source/{print $2}')
echo "speaker_level=$($CUE_P pactl get-sink-volume "$SINK" 2>/dev/null | grep -o '[0-9]*%' | head -n1)"
D=$CUE_D
cue_start
$CUE_P timeout "$secs" parecord -d "$SRC" --raw --rate=48000 --channels=1 --format=s16le "$D/rec.raw" 2>/dev/null
cue_end
python3 - "$D/rec.raw" "$D/rec.wav" <<'PY'
import math, struct, sys, wave
try:
    d = open(sys.argv[1], 'rb').read()
except OSError:
    d = b''
n = len(d) // 2
if not n:
    print('recorded_seconds=0'); raise SystemExit
s = struct.unpack('<%dh' % n, d[:n * 2]); mean = sum(s) / n
win = 12000; levels = []
for i in range(0, n - win + 1, win):
    w = s[i:i + win]; m = sum(w) / win
    levels.append(math.sqrt(sum((x - m) ** 2 for x in w) / win))
print('recorded_seconds=%.2f' % (n / 48000))
print('clipped=%d' % sum(1 for x in s if abs(x) >= 32767))
if levels:
    print('quiet_floor=%.1f' % min(levels)); print('loudest=%.1f' % max(levels))
w = wave.open(sys.argv[2], 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(48000); w.writeframes(d); w.close()
PY
chmod 644 "$D/rec.wav" 2>/dev/null
sleep 0.5
echo "REPLAY"
$CUE_P paplay -d "$SINK" "$D/rec.wav" 2>/dev/null; echo "replay_exit=$?"
cue_done
echo "recording_deleted=$([ -e "$D" ] && echo NO || echo yes)"
