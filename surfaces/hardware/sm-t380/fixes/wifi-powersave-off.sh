#!/bin/sh
# Turn Wi-Fi power save off on a running SM-T380 or SM-T385 (wcn36xx BMPS), or undo it. Runs as root on
# the tablet, for example: tools/ops/tablet-ssh t380-a < hardware/sm-t380/fixes/wifi-powersave-off.sh
#
#   sh wifi-powersave-off.sh          install the drop-in and reconnect Wi-Fi in 5 s
#   sh wifi-powersave-off.sh --undo   remove it and reconnect the same way
#
# The drop-in is 60-rupert-wifi-powersave.conf beside this script, written inline below with
# the same bytes (test_fixes_in_image.py checks they agree). A unit made by
# hardware/sm-t380/image/make_unit_image.sh already has it. One SM-T385 without it had lost 629
# beacons in a day, against 1 on an SM-T380 with it. The reconnect is detached, so it does not
# depend on the SSH session that started it; it takes 2-3 s.
set -eu
F=/etc/NetworkManager/conf.d/60-rupert-wifi-powersave.conf
case "$(tr -d '\000' </proc/device-tree/model 2>/dev/null)" in
  *SM-T380*|*SM-T385*) ;;      # the same radio driver; a network manager setting, nothing of the board's
  *) echo "not an SM-T380 or SM-T385; nothing changed" >&2; exit 1 ;;
esac
test "$(id -u)" = 0 || { echo "run as root" >&2; exit 1; }
if [ "${1:-}" = --undo ]; then
  rm -f "$F"
  action=removed
else
  install -d -m755 /etc/NetworkManager/conf.d
  cat > "$F.tmp" <<'CONF'
# Rupert Surfaces: Wi-Fi power save off on wlan0 (wcn36xx BMPS).
# See docs/qualification/sm-t380-wifi-beacon-loss.md. Remove this file to undo.
[connection-rupert-wifi-powersave]
match-device=interface-name:wlan0
wifi.powersave=2
CONF
  chmod 644 "$F.tmp"; chown root:root "$F.tmp"; mv "$F.tmp" "$F"
  action=written
fi
nmcli general reload conf
U=$(nmcli -t -f UUID,TYPE,DEVICE connection show --active | awk -F: '$2=="802-11-wireless" && $3=="wlan0"{print $1}')
[ -n "$U" ] || { echo "file $action; no active Wi-Fi connection, so it applies at the next one"; exit 0; }
systemd-run --quiet --unit="rupert-wifi-reconnect-$(date +%s)" --on-active=5 /usr/bin/nmcli connection up uuid "$U"
echo "$(hostname) file=$action reconnect=in-5s"
