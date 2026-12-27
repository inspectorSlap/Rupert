#!/bin/sh
# Runs upgrade-bedroom-room.sh and the restore script it writes against a fake appliance.
# For a throwaway container only: it must be root and it creates /opt/rupert-surface,
# /etc/rupert-surface and /var/lib/rupert-bedroom-room-backup. It refuses to run anywhere those
# already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-room-backup; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
for c in systemctl systemd-run loginctl pkill; do
    printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; chmod +x "$stubs/$c"
done
export PATH="$stubs:$PATH"
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/upgrade-bedroom-room.sh" > "$work/install.sh"
cp "$here/surface-lib.sh" "$work/surface-lib.sh"
grep -q "$work/model" "$work/install.sh"
fail() { echo "FAIL: $1" >&2; exit 1; }
state() { (cd / && for f in opt/rupert-surface/rupert-surface opt/rupert-surface/power.py opt/rupert-surface/session.sh etc/rupert-surface/surface etc/rupert-surface/render etc/rupert-surface/tv etc/rupert-surface/lightgroups; do
    if [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done); }
appliance() {  # the tablet as the software-rendering trial left it; $1 = optional existing room word
    rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-room-backup /etc/systemd/system/rupert-bedroom-*-rollback.*
    mkdir -p /opt/rupert-surface /etc/rupert-surface /etc/systemd/system/greetd.service.d /var/lib
    : > /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
    for f in rupert-surface power.py session.sh; do echo "old $f" > "/opt/rupert-surface/$f"; done
    echo bedroom > /etc/rupert-surface/surface; echo software > /etc/rupert-surface/render
    echo enabled > /etc/rupert-surface/tv
    if [ -n "${1:-}" ]; then echo "$1" > /etc/rupert-surface/lightgroups; fi
    : > "$calls"
}
stage=$work/stage; mkdir "$stage"
for f in rupert-surface session.sh; do echo "new $f" > "$stage/$f"; done
(cd "$stage" && sha256sum rupert-surface session.sh > SHA256SUMS)

# 1. Enabled: two files replaced, the word written, everything else as it was.
appliance; before=$(state)
sh "$work/install.sh" "$stage" enabled >/dev/null
[ "$(cat /opt/rupert-surface/rupert-surface)" = 'new rupert-surface' ] || fail 'binary not installed'
[ "$(cat /opt/rupert-surface/session.sh)" = 'new session.sh' ] || fail 'session script not installed'
[ "$(cat /opt/rupert-surface/power.py)" = 'old power.py' ] || fail 'power daemon was touched'
[ "$(cat /etc/rupert-surface/lightgroups)" = enabled ] || fail 'room word'
[ "$(cat /etc/rupert-surface/surface)" = bedroom ] && [ "$(cat /etc/rupert-surface/render)" = software ] || fail 'surface or renderer word changed'
[ "$(cat /etc/rupert-surface/tv)" = enabled ] || fail 'the TV word was touched'
[ "$(stat -c %a /var/lib/rupert-bedroom-room-backup/restore.sh)" = 700 ] || fail 'restore mode'
u=/etc/systemd/system/rupert-bedroom-room-rollback
grep -qx 'OnActiveSec=180s' "$u.timer" && grep -qx 'WantedBy=timers.target' "$u.timer" || fail 'the rollback does not survive a reboot'
grep -qx "ExecStart=/bin/sh /var/lib/rupert-bedroom-room-backup/restore.sh" "$u.service" || fail 'rollback service'
grep -q systemd-run "$calls" && fail 'a transient timer was used'
arm=$(grep -n 'systemctl enable --now rupert-bedroom-room-rollback.timer' "$calls" | cut -d: -f1)
stop=$(grep -n 'systemctl stop greetd' "$calls" | head -n1 | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$stop" ] || fail 'rollback not armed before the session was stopped'
tail -n1 "$calls" | grep -q 'systemctl start greetd rupert-surface-watchdog rupert-surface-power' || fail 'services not restarted'
# 2. Restore returns exactly the previous state, including the absence of the word.
sh /var/lib/rupert-bedroom-room-backup/restore.sh
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'
# 3. It will not run over an existing backup.
if sh "$work/install.sh" "$stage" enabled >/dev/null 2>&1; then fail 'ran over an existing backup'; fi
[ "$(state)" = "$before" ] || fail 'changed something while refusing'
# 4. Dormant writes no word, removes one that was there, and restore puts it back.
appliance; sh "$work/install.sh" "$stage" dormant >/dev/null
[ ! -e /etc/rupert-surface/lightgroups ] || fail 'dormant wrote the word'
appliance enabled; before=$(state)
sh "$work/install.sh" "$stage" dormant >/dev/null
[ ! -e /etc/rupert-surface/lightgroups ] || fail 'dormant left the word'
sh /var/lib/rupert-bedroom-room-backup/restore.sh
[ "$(state)" = "$before" ] || fail 'restore lost the previous word'
# 5. Every refusal leaves nothing behind.
refuses() {  # $1 = description; remaining = command. The caller prepared the appliance.
    what=$1; shift; before=$(state); : > "$calls"
    if "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ ! -e /var/lib/rupert-bedroom-room-backup ] || fail "left a backup directory: $what"
    if grep -qv 'is-active' "$calls"; then fail "touched services: $what"; fi
}
appliance; refuses 'no mode' sh "$work/install.sh" "$stage"
appliance; refuses 'unknown mode' sh "$work/install.sh" "$stage" on
appliance; refuses 'no staging directory' sh "$work/install.sh"
appliance; echo tampered >> "$stage/session.sh"; refuses 'checksum mismatch' sh "$work/install.sh" "$stage" enabled
echo 'new session.sh' > "$stage/session.sh"
appliance; printf 'Samsung Galaxy Tab A 8.0 (2017) (SM-T380)\000' > "$work/model"; refuses 'another tablet model' sh "$work/install.sh" "$stage" enabled
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
appliance; rm /etc/rupert-surface/render; refuses 'a tablet not on software rendering' sh "$work/install.sh" "$stage" enabled
appliance; echo opengl > /etc/rupert-surface/render; refuses 'a tablet on OpenGL' sh "$work/install.sh" "$stage" enabled
appliance; echo kitchen > /etc/rupert-surface/surface; refuses 'a tablet showing another surface' sh "$work/install.sh" "$stage" enabled
appliance; rm /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf; refuses 'no appliance override' sh "$work/install.sh" "$stage" enabled
appliance; echo '{}' > /etc/rupert-surface/unit.json; refuses 'a tablet with a unit manifest' sh "$work/install.sh" "$stage" enabled
rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-room-backup "$work" /etc/systemd/system/rupert-bedroom-*-rollback.*
echo 'tablet room installer sandbox: OK'
