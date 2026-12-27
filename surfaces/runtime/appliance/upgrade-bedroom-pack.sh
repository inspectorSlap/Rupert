#!/bin/sh
# Guarded install of the bedroom pack runtime on the bedroom tablet, whatever interface it is
# running now. Replaces three files (runtime binary, power daemon, session script) and writes
# two words of local configuration: the surface, and the renderer.
#
#   sh upgrade-bedroom-pack.sh STAGE [software|opengl]
#
# The renderer defaults to software: the interface is drawn on the CPU and its process sends
# nothing to the GPU. On 2026-12-06 the pack ran on OpenGL and the GPU locked up; cause unproven.
#
# power.py IS replaced: same policy, the mailbox it publishes gains fields. Charging, watchdog,
# credentials, gateway address, cache and power.json are not touched. Everything replaced is
# backed up first and a 180-second rollback that survives a reboot is armed before anything changes
# (surface-lib.sh, which must be beside this script).
set -eu
stage=${1:?reviewed staging directory required}
render=${2:-software}
case "$render" in software|opengl) ;; *) echo 'renderer must be software or opengl' >&2; exit 2 ;; esac
here=$(cd "$(dirname "$0")" && pwd)
test -f "$here/surface-lib.sh" || { echo 'surface-lib.sh is not beside this installer' >&2; exit 1; }
. "$here/surface-lib.sh"
test "$(id -u)" = 0
# It writes one-word files, which a tablet with a unit manifest no longer reads: set-unit.sh.
test ! -e /etc/rupert-surface/unit.json || { echo 'this tablet has a unit manifest: use set-unit.sh' >&2; exit 1; }
test "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
test -e /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
(cd "$stage" && sha256sum -c SHA256SUMS)
for f in rupert-surface power.py session.sh; do test -f "$stage/$f"; grep -q "  $f\$" "$stage/SHA256SUMS"; done
systemctl is-active --quiet greetd rupert-surface-watchdog rupert-surface-power
# Everything that can refuse is checked before the backup directory exists, so a refused run
# leaves nothing behind and can simply be run again.
for f in rupert-surface power.py session.sh; do test -f "/opt/rupert-surface/$f"; done
test -d /etc/rupert-surface
backup=/var/lib/rupert-bedroom-upgrade-backup
test ! -e "$backup"
rollback_free rupert-bedroom-upgrade-rollback
install -d -m700 "$backup"
for f in rupert-surface power.py session.sh; do cp -p "/opt/rupert-surface/$f" "$backup/$f"; done
# Remember whether each configuration word existed, so rollback restores exactly what was there.
for w in surface render; do
 if [ -e "/etc/rupert-surface/$w" ]; then cp -p "/etc/rupert-surface/$w" "$backup/$w"; fi
done
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=/var/lib/rupert-bedroom-upgrade-backup
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface power.py session.sh; do
 install -m755 "$backup/$f" "/opt/rupert-surface/$f.restore"
 mv "/opt/rupert-surface/$f.restore" "/opt/rupert-surface/$f"
done
for w in surface render; do
 if [ -e "$backup/$w" ]; then install -o root -g root -m644 "$backup/$w" "/etc/rupert-surface/$w"
 else rm -f "/etc/rupert-surface/$w"; fi
done
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
ROLLBACK
chmod 700 "$backup/restore.sh"
arm_rollback rupert-bedroom-upgrade-rollback "$backup/restore.sh"
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface power.py session.sh; do
 install -o root -g root -m755 "$stage/$f" "/opt/rupert-surface/$f.next"
 mv "/opt/rupert-surface/$f.next" "/opt/rupert-surface/$f"
done
word() {
 printf '%s\n' "$2" > "/etc/rupert-surface/$1.next"
 chown root:root "/etc/rupert-surface/$1.next"
 chmod 644 "/etc/rupert-surface/$1.next"
 mv "/etc/rupert-surface/$1.next" "/etc/rupert-surface/$1"
}
word surface bedroom
if [ "$render" = software ]; then word render software; else rm -f /etc/rupert-surface/render; fi
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
printf 'Installed, renderer %s. ' "$render"
rollback_instructions rupert-bedroom-upgrade-rollback "$backup"
