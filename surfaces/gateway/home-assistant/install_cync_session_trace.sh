#!/bin/sh
# Temporary content-free Cync session trace on the single Home Assistant instance, for ONE
# observed reproduction. Sends no lamp command. Preserves the installed package and arms
# a rollback: five minutes unless a longer window is given, 300 to 1800 seconds, for a
# reproduction that needs more time. Restarts only the Home Assistant container.
#   sudo sh STAGE/install_cync_session_trace.sh STAGE [--check]
#   sudo sh STAGE/install_cync_session_trace.sh STAGE install SECONDS
set -eu
[ "$(id -u)" = 0 ]
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
stage=${1:?staging directory holding cync_session_trace.py required}
mode=${2:-install}
case "$mode" in install|--check) ;; *) echo "Unknown option: $mode" >&2; exit 2 ;; esac
window=${3:-300}
case "$window" in ''|*[!0-9]*) echo 'rollback window must be whole seconds' >&2; exit 2 ;; esac
if [ "$window" -lt 300 ] || [ "$window" -gt 1800 ]; then echo 'rollback window is 300 to 1800 seconds' >&2; exit 2; fi
container=rupert-home-assistant
target=/usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py
state=/var/lib/rupert-cync-session-trace
test -f "$stage/cync_session_trace.py"
[ "$(docker inspect -f '{{.State.Running}}' "$container")" = true ]
if systemctl is-active --quiet rupert-cync-frame-rollback.timer; then
 echo 'The frame-buffer rollback guard is still pending; settle that trial first.' >&2; exit 1
fi
if [ -e "$state" ]; then
 echo "$state exists: a trace is installed or was rolled back. Nothing changed." >&2; exit 1
fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
docker cp "$container:$target" "$work/installed.py"
base=$(sha256sum "$work/installed.py" | cut -d' ' -f1)
# installed tcp_manager.py) candidate this generator must produce from it
case "$base" in
 ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16) want=50de39518dd486e7ba45de802b8359f989e6792e9fdac67cdefd50f1a81d19be ;;
 69ae781716517829089c16e9a59dc2920e9a21b24e632b884b9c963b0413ff6d) want=fbeff6289f7da0bbef2f2de6e0157240491f6ec083e1b385f93fae742a8fbb86 ;;
 *) echo "Unexpected installed tcp_manager.py ($base). Nothing changed." >&2; exit 1 ;;
esac
python3 "$stage/cync_session_trace.py" "$work/installed.py" "$work/candidate.py" >/dev/null
[ "$(sha256sum "$work/candidate.py" | cut -d' ' -f1)" = "$want" ]
docker exec -i "$container" python3 -c 'import sys; compile(sys.stdin.read(), "tcp_manager.py", "exec")' <"$work/candidate.py"
if [ "$mode" = --check ]; then
 printf 'Check only: installed %s, candidate %s verified. Nothing changed.\n' "$base" "$want"
 exit 0
fi
install -d -m700 "$state"
install -m600 "$work/installed.py" "$state/tcp_manager.before-trace.py"
[ "$(sha256sum "$state/tcp_manager.before-trace.py" | cut -d' ' -f1)" = "$base" ]
printf '%s\n' "$base" >"$state/before-trace.sha256"
cat >"$state/rollback.sh" <<'ROLLBACK'
#!/bin/sh
# Put back exactly the tcp_manager.py that was installed before the trace.
set -eu
state=/var/lib/rupert-cync-session-trace
target=/usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py
[ "$(sha256sum "$state/tcp_manager.before-trace.py" | cut -d' ' -f1)" = "$(cat "$state/before-trace.sha256")" ]
docker cp "$state/tcp_manager.before-trace.py" "rupert-home-assistant:$target"
docker exec rupert-home-assistant chmod 644 "$target"
docker restart --time 30 rupert-home-assistant
date -u +%Y-%m-%dT%H:%M:%SZ >"$state/rolled-back"
systemctl stop rupert-cync-trace-rollback.timer 2>/dev/null || true
ROLLBACK
chmod 700 "$state/rollback.sh"
systemd-run --unit=rupert-cync-trace-rollback --on-active="${window}s" /bin/sh "$state/rollback.sh"
docker cp "$work/candidate.py" "$container:$target"
docker exec "$container" chmod 644 "$target"
docker restart --time 30 "$container"
printf 'Session trace installed over %s; rollback guard is armed for %s seconds.\n' "$base" "$window"
