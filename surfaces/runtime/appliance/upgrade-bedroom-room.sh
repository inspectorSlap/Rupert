#!/bin/sh
# Guarded install of the runtime with room level, tone and scenes on the bedroom tablet.
#
#   sh upgrade-bedroom-room.sh STAGE enabled|dormant
#
# Install it after the TV runtime (upgrade-bedroom-tv.sh): this bundle's runtime and session
# script include everything that one has, and the TV word is left as it is. Replaces two
# files (runtime binary, session script). The surface and renderer words are not touched,
# and it refuses a tablet that is not already showing the bedroom surface with software
# rendering. power.py, charging, watchdog, credentials, gateway address and cache are not
# touched.
#
# "enabled" writes /etc/rupert-surface/lightgroups so the runtime tells the gateway it takes
# room level, tone and scenes. Use it only after the gateway runs with --light-group: an
# older gateway refuses such a client and the tablet would not connect. "dormant" installs
# the same files without the word.
#
# Everything replaced is backed up first and a 180-second rollback that survives a reboot is
# armed before anything changes (surface-lib.sh, which must be beside this script).
# Roll back in reverse order: this one before the TV one.
set -eu
stage=${1:?reviewed staging directory required}
mode=${2:?enabled or dormant}
case "$mode" in enabled|dormant) ;; *) echo 'second argument must be enabled or dormant' >&2; exit 2 ;; esac
here=$(cd "$(dirname "$0")" && pwd)
test -f "$here/surface-lib.sh" || { echo 'surface-lib.sh is not beside this installer' >&2; exit 1; }
. "$here/surface-lib.sh"
test "$(id -u)" = 0
# It writes one-word files, which a tablet with a unit manifest no longer reads: set-unit.sh.
test ! -e /etc/rupert-surface/unit.json || { echo 'this tablet has a unit manifest: use set-unit.sh' >&2; exit 1; }
test "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
test -e /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
(cd "$stage" && sha256sum -c SHA256SUMS)
for f in rupert-surface session.sh; do test -f "$stage/$f"; grep -q "  $f\$" "$stage/SHA256SUMS"; done
systemctl is-active --quiet greetd rupert-surface-watchdog rupert-surface-power
for f in rupert-surface session.sh; do test -f "/opt/rupert-surface/$f"; done
# Only the tablet that passed the software-rendering trial as the bedroom surface.
test "$(cat /etc/rupert-surface/surface)" = bedroom
test "$(cat /etc/rupert-surface/render)" = software
backup=/var/lib/rupert-bedroom-room-backup
test ! -e "$backup"
rollback_free rupert-bedroom-room-rollback
install -d -m700 "$backup"
for f in rupert-surface session.sh; do cp -p "/opt/rupert-surface/$f" "$backup/$f"; done
if [ -e /etc/rupert-surface/lightgroups ]; then cp -p /etc/rupert-surface/lightgroups "$backup/lightgroups"; fi
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=/var/lib/rupert-bedroom-room-backup
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface session.sh; do
 install -m755 "$backup/$f" "/opt/rupert-surface/$f.restore"
 mv "/opt/rupert-surface/$f.restore" "/opt/rupert-surface/$f"
done
if [ -e "$backup/lightgroups" ]; then install -o root -g root -m644 "$backup/lightgroups" /etc/rupert-surface/lightgroups
else rm -f /etc/rupert-surface/lightgroups; fi
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
ROLLBACK
chmod 700 "$backup/restore.sh"
arm_rollback rupert-bedroom-room-rollback "$backup/restore.sh"
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface session.sh; do
 install -o root -g root -m755 "$stage/$f" "/opt/rupert-surface/$f.next"
 mv "/opt/rupert-surface/$f.next" "/opt/rupert-surface/$f"
done
if [ "$mode" = enabled ]; then
 printf 'enabled\n' > /etc/rupert-surface/lightgroups.next
 chown root:root /etc/rupert-surface/lightgroups.next
 chmod 644 /etc/rupert-surface/lightgroups.next
 mv /etc/rupert-surface/lightgroups.next /etc/rupert-surface/lightgroups
else rm -f /etc/rupert-surface/lightgroups; fi
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
printf 'Installed, room controls %s. ' "$mode"
rollback_instructions rupert-bedroom-room-rollback "$backup"
