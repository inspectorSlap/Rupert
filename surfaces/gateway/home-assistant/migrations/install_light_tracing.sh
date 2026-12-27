#!/bin/sh
# Refresh diagnostics only on the already configured development lighting gateway.
set -eu
[ "$(id -u)" = 0 ]
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
stage=${1:?staging directory required}
test -f /etc/systemd/system/rupert-gateway.service.d/lighting.conf
test "$(systemctl show rupert-gateway -p User --value)" = raspberrypi
for name in server.py lighting.py light_actions.py light_trace.py; do test -f "$stage/$name"; done
backup=$(mktemp -d /opt/rupert-gateway/before-trace.XXXXXX)
for name in server.py lighting.py light_actions.py light_trace.py; do
 if [ -f "/opt/rupert-gateway/$name" ]; then cp -p "/opt/rupert-gateway/$name" "$backup/$name"; fi
done
rollback() {
 for name in server.py lighting.py light_actions.py light_trace.py; do
  if [ -f "$backup/$name" ]; then cp -p "$backup/$name" "/opt/rupert-gateway/$name"; else rm -f "/opt/rupert-gateway/$name"; fi
 done
 systemctl restart rupert-gateway
}
trap 'rollback' HUP INT TERM
for name in light_trace.py light_actions.py lighting.py server.py; do
 if ! install -o root -g root -m644 "$stage/$name" "/opt/rupert-gateway/$name"; then rollback; exit 1; fi
done
if ! systemctl restart rupert-gateway; then rollback; exit 1; fi
sleep 3
if ! systemctl is-active --quiet rupert-gateway; then rollback; exit 1; fi
trap - HUP INT TERM
printf 'Light tracing active; rollback modules retained at %s\n' "$backup"
