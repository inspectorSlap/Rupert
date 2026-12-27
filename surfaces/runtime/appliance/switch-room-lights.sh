#!/bin/sh
# Guarded move of a tablet to a room-lights surface (room-lights-v1), such as the kitchen, and
# to that room's own gateway instance.
#
#   sh switch-room-lights.sh ROOM LABEL
#
# Needs /etc/rupert-surface/client-ROOM.json, prepared on this tablet beforehand with the room's
# gateway port and the tablet's own credential for that instance (generated here, never shown),
# and a runtime that knows --room-lights (session.sh reads /etc/rupert-surface/roomlights).
# Writes: the surface word ROOM, the word roomlights=enabled, no lightgroups word, and
# client.json from client-ROOM.json. The TV, renderer, power, charging, watchdog and cache are
# not touched. Everything changed is backed up first and a 180-second rollback that survives a
# reboot is armed before anything changes (surface-lib.sh, which must be beside this script):
# run the checks, then `systemctl disable --now rupert-room-switch-LABEL-rollback.timer` to keep it.
#
# For the words only. A tablet with a unit manifest (/etc/rupert-surface/unit.json) changes room
# with set-unit.sh --switch ROOM, which this refuses to stand in for.
set -eu
room=${1:?room word required}
label=${2:?a label is required}
case "$room" in ''|*[!a-z]*) echo 'room must be lower-case letters' >&2; exit 2 ;; esac
test "${#room}" -le 24
case "$label" in ''|-*|*-|*[!a-z0-9-]*) echo 'label must be lower-case letters, digits and hyphens' >&2; exit 2 ;; esac
test "${#label}" -le 24
here=$(cd "$(dirname "$0")" && pwd)
test -f "$here/surface-lib.sh" || { echo 'surface-lib.sh is not beside this installer' >&2; exit 1; }
. "$here/surface-lib.sh"
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in
 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'|'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)') ;;
 *) echo 'this model is not listed' >&2; exit 1 ;;
esac
e=/etc/rupert-surface
test ! -e $e/unit.json || { echo 'this tablet has a unit manifest: use set-unit.sh --switch' >&2; exit 1; }
test "$(cat $e/render)" = software
test -f "$e/client-$room.json" && test ! -L "$e/client-$room.json"
test "$(stat -c %a "$e/client-$room.json")" = "$(stat -c %a $e/client.json)"
# The binary says what it knows; one built before it could say is judged by its session script.
if known=$(binary_list /opt/rupert-surface/rupert-surface features); then
 printf '%s\n' "$known" | grep -qx room-lights || { echo 'the runtime does not know room lights: refresh it first' >&2; exit 1; }
else
 grep -q 'roomlights' /opt/rupert-surface/session.sh || { echo 'the runtime does not know room lights: refresh it first' >&2; exit 1; }
fi
systemctl is-active --quiet greetd rupert-surface-watchdog rupert-surface-power
backup=/var/lib/rupert-room-switch-backup-$label
test ! -e "$backup"
rollback_free "rupert-room-switch-$label-rollback"
install -d -m700 "$backup"
for f in surface client.json lightgroups roomlights; do if [ -e "$e/$f" ]; then cp -p "$e/$f" "$backup/$f"; else echo "$f" >> "$backup/absent"; fi; done
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=$(cd "$(dirname "$0")" && pwd)
case "$backup" in /var/lib/rupert-room-switch-backup-*) ;; *) echo 'not a room switch backup directory' >&2; exit 1 ;; esac
e=/etc/rupert-surface
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in surface client.json lightgroups roomlights; do [ -e "$backup/$f" ] && cp -p "$backup/$f" "$e/$f"; done
if [ -e "$backup/absent" ]; then while read -r f; do case "$f" in surface|client.json|lightgroups|roomlights) rm -f "$e/$f" ;; esac; done < "$backup/absent"; fi
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
ROLLBACK
chmod 700 "$backup/restore.sh"
arm_rollback "rupert-room-switch-$label-rollback" "$backup/restore.sh"
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
owner=$(stat -c %u:%g $e/surface)
printf '%s\n' "$room" > $e/surface.next && chown "$owner" $e/surface.next && chmod 644 $e/surface.next && mv $e/surface.next $e/surface
printf 'enabled\n' > $e/roomlights.next && chown "$owner" $e/roomlights.next && chmod 644 $e/roomlights.next && mv $e/roomlights.next $e/roomlights
rm -f $e/lightgroups
cp -p "$e/client-$room.json" $e/client.json.next && mv $e/client.json.next $e/client.json
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
printf 'Switched to %s. ' "$room"
rollback_instructions "rupert-room-switch-$label-rollback" "$backup"
