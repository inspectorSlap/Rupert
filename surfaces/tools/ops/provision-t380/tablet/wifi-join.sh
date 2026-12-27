#!/bin/sh
# rupert-provision: wifi-join
# Phase 5b, run as root on the new unit. Standard input is the home Wi-Fi setting, piped from
# an existing unit; this script never prints it, and nothing on the Mac stores it. It is kept
# as /etc/NetworkManager/system-connections/home-wifi.nmconnection (root, 600) with a new
# identifier of its own, as on units A and B. A setting with a hardware or fixed address in it
# is refused. If the unit already has the setting it is not replaced.
# Then: join, the router answers, the clock synchronises, the gateway's name resolves and its
# port answers. Arguments: GATEWAY_HOST GATEWAY_PORT (never printed), or none when there is no gateway yet.
# Undo: rm the file, nmcli connection reload.
set -u
gw=${1:-}; port=${2:-}
[ $# = 0 ] || [ $# = 2 ] || { echo 'arguments: GATEWAY_HOST GATEWAY_PORT, or none' >&2; exit 2; }
dst=/etc/NetworkManager/system-connections/home-wifi.nmconnection
umask 077
tmp=$(mktemp /run/rupert-wifi.XXXXXX)
trap 'rm -f "$tmp"' EXIT
head -c 8192 > "$tmp"
if [ -s "$tmp" ]; then
  grep -q '^\[connection\]' "$tmp" && grep -q -E '^type=(wifi|802-11-wireless)$' "$tmp" \
    && grep -q '^\[wifi-security\]' "$tmp" || { echo "wifi_setting=not-a-wifi-setting"; exit 1; }
  if grep -q -E '^(mac-address|cloned-mac-address|address[0-9]+|addresses)=' "$tmp"; then
    echo "wifi_setting=carries-a-hardware-or-fixed-address"; exit 1
  fi
  if [ -e "$dst" ]; then
    echo "wifi_setting=already-present-not-replaced"
  else
    new=$(cat /proc/sys/kernel/random/uuid)
    sed -i "s/^uuid=.*/uuid=$new/" "$tmp"
    [ "$(grep -c "^uuid=$new\$" "$tmp")" = 1 ] || { echo "wifi_setting=no-uuid-line"; exit 1; }
    install -o 0 -g 0 -m 600 "$tmp" "$dst"
    echo "wifi_setting=installed"
  fi
else
  [ -e "$dst" ] && echo "wifi_setting=already-present" || { echo "wifi_setting=none-received"; exit 1; }
fi
rm -f "$tmp"
echo "wifi_setting_mode=$(stat -c '%a %u:%g' "$dst")"
nmcli connection reload
uuid=$(sed -n 's/^uuid=//p' "$dst" | head -n1)
state=$(nmcli -t -f GENERAL.STATE device show wlan0 2>/dev/null | cut -d: -f2)
case "$state" in 100*) ;; *) nmcli -w 45 connection up uuid "$uuid" >/dev/null 2>&1 || true ;; esac
i=0
while [ $i -lt 30 ]; do
  case "$(nmcli -t -f GENERAL.STATE device show wlan0 2>/dev/null | cut -d: -f2)" in 100*) break ;; esac
  i=$((i+1)); sleep 2
done
echo "wlan0_state=$(nmcli -t -f GENERAL.STATE device show wlan0 2>/dev/null | cut -d: -f2)"
addr=$(ip -4 -o addr show dev wlan0 2>/dev/null | awk '{print $4}' | cut -d/ -f1 | head -n1)
echo "wifi_address=${addr:-none}"
router=$(ip -4 route show default dev wlan0 2>/dev/null | awk '{print $3; exit}')
if [ -n "$router" ]; then
  echo "router_answers=$(ping -c 3 -W 2 "$router" 2>/dev/null | sed -n 's/.* \([0-9]*\) received.*/\1/p') of 3"
else
  echo "router_answers=no-route"
fi
i=0
while [ "$(timedatectl show -p NTPSynchronized --value 2>/dev/null)" != yes ] && [ $i -lt 15 ]; do i=$((i+1)); sleep 2; done
echo "clock_synchronised=$(timedatectl show -p NTPSynchronized --value 2>/dev/null)"
[ -z "$gw" ] || python3 - "$gw" "$port" <<'PY'
import socket, sys
host, port = sys.argv[1], int(sys.argv[2])
try:
    socket.getaddrinfo(host, port, socket.AF_INET, socket.SOCK_STREAM)
    print('gateway_name_resolves=yes')
except OSError:
    print('gateway_name_resolves=no'); print('gateway_port_answers=no'); raise SystemExit
try:
    socket.create_connection((host, port), 5).close(); print('gateway_port_answers=yes')
except OSError:
    print('gateway_port_answers=no')
PY
echo "wifi_join=done"
