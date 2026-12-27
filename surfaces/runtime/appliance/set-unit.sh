#!/bin/sh
# The unit manifest installer: what room a tablet is, and what it advertises.
# Run as root on the tablet, from the stage it came in:
#
#   sh STAGE/set-unit.sh STAGE LABEL                  migrate, or set
#   sh STAGE/set-unit.sh STAGE LABEL --switch ROOM    become another room
#
# STAGE holds set-unit.sh, surface-lib.sh, session.sh and unit.py, and may hold rupert-surface
# (a runtime to install with the change), all covered by its SHA256SUMS, and:
#   migrate  nothing more. /etc/rupert-surface/unit.json is written from the one-word files this
#            tablet runs on now (surface, render, tv, lightgroups, roomlights, doorbell), with the
#            gateway address from client.json. It refuses unless the running runtime was started
#            with exactly what the words say, and after the restart it checks the new runtime
#            runs with the same again. The words are left as they are: they are the rollback.
#   set      unit.json, the manifest to install (same room: the gateway, if named, must be the
#            one client.json is for). Checked against the runtime that will run it.
#   switch   rooms/ROOM.json, the manifest of the room to become: its surface is ROOM and it
#            names the room's gateway instance. The runtime that will run it must bundle the
#            ROOM pack and know every feature (stage a newer rupert-surface if it does not).
#            The tablet's own credential for that instance is /etc/rupert-surface/client-ROOM.json,
#            made on this tablet. Credentials are never copied between tablets. If it is not
#            there, the enrolment hook /opt/rupert-surface/hooks/enroll-room is run to make it
#            (see below); with no hook, or if the hook fails, nothing is changed.
#
# Everything replaced is backed up to /var/lib/rupert-surface-unit-backup-LABEL first, and a
# rollback that survives a reboot is armed before the session is stopped
# (rupert-surface-unit-LABEL-rollback, surface-lib.sh). If the restarted runtime does not run
# with the new manifest within about 90 seconds, the old state is restored at once. Otherwise:
# check the screen, then keep it with
#   systemctl disable --now rupert-surface-unit-LABEL-rollback.timer
# The cache, power policy, charging and watchdog are not touched.
#
# The enrolment hook (provided by the gateway side; not part of this stage):
#   /opt/rupert-surface/hooks/enroll-room ROOM HOST PORT SERVER_NAME OUT
# makes a new credential for this tablet on ROOM's gateway instance and writes it to OUT
# (owned by greetd, mode 600, the format of client.json). It must never reuse another tablet's
# credential. It is root-owned and executable, or it is not run.
set -eu
stage=${1:?reviewed staging directory required}
label=${2:?a label is required}
mode=migrate room=
if [ $# -gt 2 ]; then
    [ "$3" = --switch ] && [ $# -eq 4 ] || { echo 'usage: set-unit.sh STAGE LABEL [--switch ROOM]' >&2; exit 2; }
    mode=switch room=$4
    case "$room" in ''|*[!a-z]*) echo 'room must be lower-case letters' >&2; exit 2 ;; esac
    [ "${#room}" -le 32 ] || { echo 'room name too long' >&2; exit 2; }
fi
case "$label" in ''|-*|*-|*[!a-z0-9-]*) echo 'label must be lower-case letters, digits and hyphens' >&2; exit 2 ;; esac
[ "${#label}" -le 24 ] || { echo 'label too long' >&2; exit 2; }
here=$(cd "$(dirname "$0")" && pwd)
test -f "$here/surface-lib.sh" || { echo 'surface-lib.sh is not beside set-unit.sh' >&2; exit 1; }
. "$here/surface-lib.sh"
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in
 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'|'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)') ;;
 *) echo 'this model is not listed' >&2; exit 1 ;;
esac
proc=/proc
e=/etc/rupert-surface
o=/opt/rupert-surface
hook=$o/hooks/enroll-room
name=rupert-surface-unit-$label-rollback
backup=/var/lib/rupert-surface-unit-backup-$label
test -e /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf || { echo 'the appliance session is not installed' >&2; exit 1; }

# ---- the stage is exactly the reviewed files
(cd "$stage" && sha256sum -c SHA256SUMS >/dev/null) || { echo 'staged files do not match SHA256SUMS' >&2; exit 1; }
covered() { grep -q "^[0-9a-f]\{64\}  [*]\{0,1\}$1\$" "$stage/SHA256SUMS"; }
for f in session.sh unit.py; do
    test -f "$stage/$f" && covered "$f" || { echo "$f is missing from the stage or not in SHA256SUMS" >&2; exit 1; }
done
runtime=
if [ -e "$stage/rupert-surface" ]; then covered rupert-surface || { echo 'rupert-surface is not in SHA256SUMS' >&2; exit 1; }; runtime=$stage/rupert-surface; fi
grep -q "^ *if unit=.*/opt/rupert-surface/unit.py session /etc/rupert-surface/unit.json" "$stage/session.sh" || { echo 'the staged session.sh does not read unit.json' >&2; exit 1; }
unitpy="/usr/bin/python3 $stage/unit.py"

# ---- this tablet now
systemctl is-active --quiet greetd rupert-surface-watchdog rupert-surface-power || { echo 'the appliance is not running' >&2; exit 1; }
for f in rupert-surface session.sh; do test -f "$o/$f" || { echo "$o/$f is missing" >&2; exit 1; }; done
test -f "$e/client.json" && test ! -L "$e/client.json" || { echo 'client.json is missing' >&2; exit 1; }
test ! -e "$backup" || { echo "$backup exists: use a new label" >&2; exit 1; }
rollback_free "$name"
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
if [ -e "$e/unit.json" ]; then
    $unitpy check "$e/unit.json" >/dev/null || { echo 'the installed unit.json does not pass the check' >&2; exit 1; }
    cp "$e/unit.json" "$work/current.json"
else
    $unitpy from-words "$e" "$e/client.json" > "$work/current.json"
fi
old=$(runtime_pid)
[ -n "$old" ] || { echo 'no runtime is running to compare with' >&2; exit 1; }
$unitpy live "$proc/$old/cmdline" "$proc/$old/environ" > "$work/running.json"
# What the rollback brings back must be what runs now.
$unitpy same "$work/current.json" "$work/running.json" || {
    echo 'the running runtime was not started with this configuration (changed by hand?): restart the session first' >&2; exit 1; }

# ---- what it becomes, checked against the runtime that will run it
bin=${runtime:-$o/rupert-surface}
# Asked only when the flags change (set, switch) or a runtime is staged; a migration keeps the
# flags exactly, so the runtime in use is not even started to ask.
supported= bundled= orients=
needs_binary() {
    supported=$(binary_list "$bin" features) && bundled=$(binary_list "$bin" surfaces) \
        || { echo 'this runtime cannot list its features and packs: stage a newer rupert-surface' >&2; exit 1; }
    # Each pack's orientation, from a runtime that can say (older ones cannot: not checked).
    orients=$(binary_orientations "$bin") || orients=
}
# The manifest's orientation is its pack's, when the runtime says what that is.
pack_orientation() {
    [ -z "$orients" ] || $unitpy check "$1" --orientations "$orients" >/dev/null \
        || { echo "the manifest's orientation is not its pack's" >&2; exit 1; }
}
case "$mode" in
migrate)
    if [ -e "$stage/unit.json" ]; then
        mode=set
        covered unit.json || { echo 'unit.json is not in SHA256SUMS' >&2; exit 1; }
        needs_binary
        $unitpy check "$stage/unit.json" --supported "$supported" --surfaces "$bundled" >/dev/null
        pack_orientation "$stage/unit.json"
        # The same room: a gateway, if the manifest names one, is the one client.json is for.
        if [ -n "$($unitpy get "$stage/unit.json" gateway)" ]; then
            $unitpy client-matches "$e/client.json" "$stage/unit.json" || { echo 'unit.json names another gateway than client.json is for: use --switch' >&2; exit 1; }
        fi
        cp "$stage/unit.json" "$work/target.json"
    else
        cp "$work/current.json" "$work/target.json"
        # The flags do not change, so the runtime in use is fine; a staged one must carry them.
        if [ -n "$runtime" ]; then
            needs_binary
            $unitpy check "$work/target.json" --supported "$supported" --surfaces "$bundled" >/dev/null
            pack_orientation "$work/target.json"
        fi
    fi
    ;;
switch)
    [ "$($unitpy get "$work/current.json" surface)" != "$room" ] || { echo "this tablet is already $room" >&2; exit 1; }
    target=$stage/rooms/$room.json
    test -f "$target" && covered "rooms/$room.json" || { echo "rooms/$room.json is missing from the stage or not in SHA256SUMS" >&2; exit 1; }
    needs_binary
    $unitpy check "$target" --room "$room" --supported "$supported" --surfaces "$bundled" >/dev/null
    pack_orientation "$target"
    credential=$e/client-$room.json
    made=
    # A credential the hook just made and that then fails a check is removed, so the next try
    # enrols afresh; one that was already here is left for the operator to look at.
    bad_credential() { [ -z "$made" ] || rm -f "$credential"; echo "$1: nothing changed on this tablet" >&2; exit 1; }
    if [ ! -e "$credential" ] && [ ! -L "$credential" ]; then
        # The enrolment hook makes this tablet's own credential for the room's instance.
        [ -f "$hook" ] && [ -x "$hook" ] && [ ! -L "$hook" ] && [ "$(stat -c %u "$hook")" = 0 ] || {
            echo "no credential for $room on this tablet and no enrolment hook at $hook: nothing changed" >&2; exit 1; }
        gateway=$($unitpy get "$target" gateway)
        made=1
        # Three words from a checked manifest: host, port, server name.
        # shellcheck disable=SC2086
        "$hook" "$room" $gateway "$credential" || bad_credential "the enrolment hook failed for $room"
    fi
    test -f "$credential" && test ! -L "$credential" || bad_credential "client-$room.json is not a plain file"
    [ "$(stat -c '%U:%G %a' "$credential")" = "$(stat -c '%U:%G %a' "$e/client.json")" ] || bad_credential "client-$room.json must have the owner and mode of client.json"
    $unitpy client-matches "$credential" "$target" || bad_credential "client-$room.json is not a credential for $room's gateway"
    ! cmp -s "$credential" "$e/client.json" || bad_credential "client-$room.json is the credential in use"
    cp "$target" "$work/target.json"
    ;;
esac

# ---- back up, arm the rollback, change, restart
install -d -m700 "$backup" "$backup/files"
files="$o/session.sh $o/unit.py $e/unit.json"
[ -z "$runtime" ] || files="$files $o/rupert-surface"
[ "$mode" != switch ] || files="$files $e/client.json"
for f in $files; do
    if [ -e "$f" ]; then cp -p "$f" "$backup/files/$(basename "$f")"; echo "present $f" >> "$backup/list"
    else echo "absent $f" >> "$backup/list"; fi
done
cp "$work/current.json" "$backup/previous.json"
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
# Puts back every file the unit change replaced, removes the ones it added, restarts the session.
set -eu
backup=$(cd "$(dirname "$0")" && pwd)
case "$backup" in /var/lib/rupert-surface-unit-backup-*) ;; *) echo 'not a unit backup directory' >&2; exit 1 ;; esac
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
while read -r state f; do
    case "$f" in /opt/rupert-surface/*|/etc/rupert-surface/*) ;; *) continue ;; esac
    if [ "$state" = present ]; then
        cp -p "$backup/files/$(basename "$f")" "$f.restore" && mv "$f.restore" "$f"
    else rm -f "$f"; fi
done < "$backup/list"
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
ROLLBACK
chmod 700 "$backup/restore.sh"
arm_rollback "$name" "$backup/restore.sh"
stop_session
put() {  # SOURCE DEST MODE OWNER: atomic
    cp "$1" "$2.next" && chown "$4" "$2.next" && chmod "$3" "$2.next" && mv "$2.next" "$2"
}
put "$stage/session.sh" "$o/session.sh" 755 root:root
put "$stage/unit.py" "$o/unit.py" 755 root:root
[ -z "$runtime" ] || put "$runtime" "$o/rupert-surface" 755 root:root
put "$work/target.json" "$e/unit.json" 644 root:root
if [ "$mode" = switch ]; then cp -p "$credential" "$e/client.json.next" && mv "$e/client.json.next" "$e/client.json"; fi
start_session

# ---- the new runtime must run with the new manifest, or the old state comes back now
if new=$(wait_for_runtime "$old") && $unitpy live "$proc/$new/cmdline" "$proc/$new/environ" > "$work/after.json" \
        && $unitpy same "$work/target.json" "$work/after.json"; then
    printf '%s (%s): %s\n' "$mode" "$label" "$($unitpy summary "$work/target.json")"
    # The compositor's configuration the session wrote: the panel's transform it holds.
    held=$(sed -n 's/^rotate = //p' /run/rupert-surface/phoc.ini 2>/dev/null || true)
    if [ "$held" = "$($unitpy get "$work/target.json" transform)" ]; then echo "panel transform: $held (held by the session)"
    else echo "panel transform: not confirmed (/run/rupert-surface/phoc.ini says '${held:-nothing}'); look at the screen"; fi
    rollback_instructions "$name" "$backup"
else
    echo "set-unit: the runtime did not start with the new manifest; restoring the previous state now" >&2
    sh "$backup/restore.sh"
    systemctl disable --now "$name.timer"
    echo "set-unit: restored: $($unitpy summary "$backup/previous.json")" >&2
    exit 1
fi
