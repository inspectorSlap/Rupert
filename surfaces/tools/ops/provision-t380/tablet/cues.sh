# rupert-provision: cues (prepended to each physical-check script; not run on its own)
# START is one beep, END two, played through the screen session's sound service so the person
# hears them at the tablet even when the run is relayed through chat. If the sound service
# does not answer, the cue is skipped and the terminal line is the only cue.
cue_init() {
  CUE_W=$(loginctl list-sessions --no-legend 2>/dev/null | awk '$4=="seat0"{print $3; exit}')
  CUE_P=
  if [ -n "$CUE_W" ]; then
    CUE_P="sudo -u $CUE_W env XDG_RUNTIME_DIR=/run/user/$(id -u "$CUE_W")"
    $CUE_P pactl info >/dev/null 2>&1 || CUE_P=
  fi
  CUE_D=$(mktemp -d /run/rupert-cue.XXXXXX); chmod 700 "$CUE_D"
  # the screen session's account plays and records here; nobody else can read it
  [ -n "$CUE_P" ] && chown "$CUE_W" "$CUE_D"
  python3 - "$CUE_D/beep.wav" <<'PY'
import math, struct, sys, wave
r = 44100; n = int(r * 0.3); a = 9000
w = wave.open(sys.argv[1], 'wb'); w.setnchannels(1); w.setsampwidth(2); w.setframerate(r)
w.writeframes(b''.join(struct.pack('<h', int(a * math.sin(2 * math.pi * 880 * i / r) * min(1, i / 400, (n - i) / 400))) for i in range(n)))
w.close()
PY
  chmod 644 "$CUE_D/beep.wav"
}
cue_beep() { [ -n "$CUE_P" ] && $CUE_P paplay "$CUE_D/beep.wav" 2>/dev/null; return 0; }
cue_start() { echo "LISTENING"; cue_beep; }
cue_end() { echo "WINDOW-END"; cue_beep; sleep 0.15; cue_beep; }
cue_done() { rm -rf "$CUE_D"; }
