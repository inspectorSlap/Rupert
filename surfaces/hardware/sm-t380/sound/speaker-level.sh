#!/bin/sh
# Set the loudspeaker to its start level (half) once, on this unit's first start.
# The amplifier on the SM-T380 runs without Samsung's speaker protection, and the sound card
# appears after the sound service has read its start-up file, so a setting there is not
# applied. This waits for the speaker to exist in the screen session's sound service, sets
# it once, and the sound service remembers it from then on. Plays nothing.
set -u
SINK=alsa_output.platform-c051000.sound-card.HiFi__Speaker__sink
LEVEL=32768
i=0
while [ $i -lt 90 ]; do i=$((i+1))
  W=$(loginctl list-sessions --no-legend | awk '$4=="seat0"{print $3; exit}')
  if [ -n "$W" ]; then
    G=$(id -u "$W")
    if sudo -u "$W" env XDG_RUNTIME_DIR=/run/user/$G pactl get-sink-volume "$SINK" >/dev/null 2>&1; then
      sudo -u "$W" env XDG_RUNTIME_DIR=/run/user/$G pactl set-sink-volume "$SINK" $LEVEL || exit 1
      now=$(sudo -u "$W" env XDG_RUNTIME_DIR=/run/user/$G pactl get-sink-volume "$SINK" | grep -o '[0-9]* /' | head -1 | tr -d ' /')
      [ "$now" = "$LEVEL" ] || { echo "speaker level reads $now, wanted $LEVEL"; exit 1; }
      touch /var/lib/rupert-speaker-level.done
      echo "speaker start level set for the screen session after $i tries"
      exit 0
    fi
  fi
  sleep 2
done
echo "speaker did not appear in three minutes; level not set, will try again at the next start"
exit 1
