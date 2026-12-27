#!/bin/sh
# Guarded refresh of the runtime on any tablet (named upgrade-bedroom-runtime.sh until 2026-12-10;
# that name is kept as a wrapper, and the backups and rollback units keep their old names so a
# refresh made under either name is undone the same way). Nothing is switched on or off.
#
#   sh upgrade-runtime.sh STAGE LABEL
#
# For a tablet that already runs the bedroom runtime and needs a newer build of it. Replaces
# two files (runtime binary, session script) and touches nothing else: not the surface,
# renderer, TV or room words, so what the tablet tells the gateway it can do is unchanged
# and no gateway change is needed first. The power service (power.py) goes with the runtime when
# the stage carries it (since 2026-12-12: the interface asks it to hold the screen while the tablet
# is the TV's remote); its settings (power.json), charging, watchdog, credentials, gateway address
# and cache are not touched. It refuses a tablet that is not already showing the
# bedroom or the family room surface with software rendering, on a listed model (the
# bedroom SM-T385, or an SM-T380 unit installed by install-unit.sh).
#
# LABEL names this refresh (lower-case letters, digits and hyphens, for example the short
# revision). It keeps this refresh's backup and rollback apart from earlier ones:
# /var/lib/rupert-bedroom-runtime-backup-LABEL and rupert-bedroom-runtime-LABEL-rollback.
# Everything replaced is backed up first and a 180-second rollback that survives a reboot is
# armed before anything changes (surface-lib.sh, which must be beside this script).
#
# On a tablet with a unit manifest (/etc/rupert-surface/unit.json, set-unit.sh) the staged
# session.sh must read it, and a staged runtime that can list its features and packs must know
# every feature the tablet advertises and bundle its surface: a runtime refresh never changes
# what the tablet is. unit.py is installed too when the stage carries it.
set -eu
stage=${1:?reviewed staging directory required}
label=${2:?a label for this refresh is required}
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
test -e /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
(cd "$stage" && sha256sum -c SHA256SUMS)
files='rupert-surface session.sh'
if [ -e "$stage/unit.py" ]; then files="$files unit.py"; fi
if [ -e "$stage/power.py" ]; then
 files="$files power.py"
 /usr/bin/python3 -I -c 'import sys; compile(open(sys.argv[1]).read(), "power.py", "exec")' "$stage/power.py"
fi
for f in $files; do test -f "$stage/$f"; grep -q "  $f\$" "$stage/SHA256SUMS"; done
systemctl is-active --quiet greetd rupert-surface-watchdog rupert-surface-power
for f in rupert-surface session.sh power.py; do test -f "/opt/rupert-surface/$f"; done
# Only a tablet on software rendering, showing a surface this runtime is refreshed for: as the
# unit manifest says when there is one, else as the words say.
if [ -e /etc/rupert-surface/unit.json ]; then
 checker=/opt/rupert-surface/unit.py; if [ -e "$stage/unit.py" ]; then checker=$stage/unit.py; fi
 surface=$(/usr/bin/python3 "$checker" get /etc/rupert-surface/unit.json surface)
 render=$(/usr/bin/python3 "$checker" get /etc/rupert-surface/unit.json render)
else
 surface=$(cat /etc/rupert-surface/surface) render=$(cat /etc/rupert-surface/render)
fi
case "$surface" in bedroom|familyroom|kitchen|household|twolamps|seasonal|manylights) ;;
 # A pack of a copy of its own: one the staged runtime says it carries.
 *) [ "$surface" != legacy ] && binary_list "$stage/rupert-surface" surfaces | grep -qxF -- "$surface" || { echo 'not a surface this runtime is refreshed for' >&2; exit 1; } ;; esac
test "$render" = software
if [ -e /etc/rupert-surface/unit.json ]; then
 grep -q "^ *if unit=.*/opt/rupert-surface/unit.py session /etc/rupert-surface/unit.json" "$stage/session.sh" || { echo 'the staged session.sh does not read unit.json' >&2; exit 1; }
 if supported=$(binary_list "$stage/rupert-surface" features) && bundled=$(binary_list "$stage/rupert-surface" surfaces); then
  /usr/bin/python3 "$checker" check /etc/rupert-surface/unit.json --supported "$supported" --surfaces "$bundled" >/dev/null || { echo 'the staged runtime does not carry what this tablet is' >&2; exit 1; }
 fi
 # A runtime and unit.py that know orientations: the tablet's is still its pack's.
 if [ -e "$stage/unit.py" ] && orients=$(binary_orientations "$stage/rupert-surface"); then
  /usr/bin/python3 "$checker" check /etc/rupert-surface/unit.json --orientations "$orients" >/dev/null || { echo "the staged runtime's pack is held another way up than this tablet's manifest says" >&2; exit 1; }
 fi
fi
backup=/var/lib/rupert-bedroom-runtime-backup-$label
test ! -e "$backup"
rollback_free "rupert-bedroom-runtime-$label-rollback"
install -d -m700 "$backup"
for f in rupert-surface session.sh; do cp -p "/opt/rupert-surface/$f" "$backup/$f"; done
if [ -e "$stage/unit.py" ]; then
 if [ -e /opt/rupert-surface/unit.py ]; then cp -p /opt/rupert-surface/unit.py "$backup/unit.py"; else : > "$backup/unit.py.absent"; fi
fi
if [ -e "$stage/power.py" ]; then cp -p /opt/rupert-surface/power.py "$backup/power.py"; fi
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=$(cd "$(dirname "$0")" && pwd)
case "$backup" in /var/lib/rupert-bedroom-runtime-backup-*) ;; *) echo 'not a runtime backup directory' >&2; exit 1 ;; esac
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface session.sh unit.py power.py; do
 if [ -e "$backup/$f" ]; then
  install -m755 "$backup/$f" "/opt/rupert-surface/$f.restore"
  mv "/opt/rupert-surface/$f.restore" "/opt/rupert-surface/$f"
 fi
done
if [ -e "$backup/unit.py.absent" ]; then rm -f /opt/rupert-surface/unit.py; fi
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
ROLLBACK
chmod 700 "$backup/restore.sh"
arm_rollback "rupert-bedroom-runtime-$label-rollback" "$backup/restore.sh"
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in $files; do
 install -o root -g root -m755 "$stage/$f" "/opt/rupert-surface/$f.next"
 mv "/opt/rupert-surface/$f.next" "/opt/rupert-surface/$f"
done
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
printf 'Installed. '
rollback_instructions "rupert-bedroom-runtime-$label-rollback" "$backup"
