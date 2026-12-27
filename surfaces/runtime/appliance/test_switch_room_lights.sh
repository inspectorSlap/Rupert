#!/bin/sh
# Runs switch-room-lights.sh and the restore script it writes against a fake appliance that
# still uses one-word files. For a throwaway container only: it must be root and it creates
# /opt/rupert-surface, /etc/rupert-surface, /var/lib/rupert-room-switch-backup-* and units in
# /etc/systemd/system. It refuses to run anywhere those already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-room-switch-backup-* /etc/systemd/system/rupert-room-switch-*; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs" /etc/systemd/system; : > "$calls"
for c in systemctl loginctl pkill; do printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; chmod +x "$stubs/$c"; done
export PATH="$stubs:$PATH"
fail() { echo "FAIL: $1" >&2; exit 1; }
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/switch-room-lights.sh" > "$work/switch.sh"
grep -q "$work/model" "$work/switch.sh"
cp "$here/surface-lib.sh" "$work/surface-lib.sh"
state() { (cd / && find opt/rupert-surface etc/rupert-surface -type f | sort | while read -r f; do sha256sum "$f"; done); }
appliance() {  # $1 = runtime: new (lists room-lights) | old (session.sh mentions it)
    rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-room-switch-backup-* /etc/systemd/system/rupert-room-switch-*
    mkdir -p /opt/rupert-surface /etc/rupert-surface
    if [ "$1" = new ]; then printf '#!/bin/sh\n[ "$1" = --features ] && printf "tv\\nroom-lights\\n" && exit 0\nexit 1\n' > /opt/rupert-surface/rupert-surface; echo 'no word here' > /opt/rupert-surface/session.sh
    else printf '#!/bin/sh\nexit 1\n' > /opt/rupert-surface/rupert-surface; echo 'reads roomlights' > /opt/rupert-surface/session.sh; fi
    chmod 755 /opt/rupert-surface/rupert-surface
    echo bedroom > /etc/rupert-surface/surface; echo software > /etc/rupert-surface/render; echo enabled > /etc/rupert-surface/lightgroups
    echo '{"port": 9443}' > /etc/rupert-surface/client.json; echo '{"port": 9445}' > /etc/rupert-surface/client-kitchen.json
    chmod 600 /etc/rupert-surface/client.json /etc/rupert-surface/client-kitchen.json; : > "$calls"
}
for runtime in new old; do
    appliance $runtime; before=$(state)
    sh "$work/switch.sh" kitchen k1 > "$work/out" || fail "switch ($runtime runtime)"
    [ "$(cat /etc/rupert-surface/surface)" = kitchen ] && [ "$(cat /etc/rupert-surface/roomlights)" = enabled ] && [ ! -e /etc/rupert-surface/lightgroups ] || fail 'words'
    cmp -s /etc/rupert-surface/client.json /etc/rupert-surface/client-kitchen.json || fail 'client.json'
    u=/etc/systemd/system/rupert-room-switch-k1-rollback
    grep -qx 'OnActiveSec=180s' "$u.timer" && grep -qx 'WantedBy=timers.target' "$u.timer" || fail 'the rollback does not survive a reboot'
    arm=$(grep -n 'systemctl enable --now rupert-room-switch-k1-rollback.timer' "$calls" | cut -d: -f1)
    stop=$(grep -n 'systemctl stop greetd' "$calls" | head -n1 | cut -d: -f1)
    [ -n "$arm" ] && [ "$arm" -lt "$stop" ] || fail 'rollback not armed before the session was stopped'
    grep -q 'systemctl disable --now rupert-room-switch-k1-rollback.timer' "$work/out" || fail 'keep instruction'
    sh /var/lib/rupert-room-switch-backup-k1/restore.sh
    [ "$(state)" = "$before" ] || fail 'restore did not return the previous state'
done
refuses() {
    what=$1; shift; before=$(state); units=$(ls /etc/systemd/system/ | grep rupert-room-switch || true); : > "$calls"
    if "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ "$(ls /etc/systemd/system/ | grep rupert-room-switch || true)" = "$units" ] || fail "wrote a rollback unit: $what"
    for d in /var/lib/rupert-room-switch-backup-*; do [ ! -e "$d" ] || fail "left $d: $what"; done
    if grep -qv 'is-active' "$calls"; then fail "touched services: $what"; fi
}
appliance new; echo '{}' > /etc/rupert-surface/unit.json; refuses 'a tablet with a unit manifest' sh "$work/switch.sh" kitchen k2
appliance new; printf '#!/bin/sh\n[ "$1" = --features ] && echo tv && exit 0\nexit 1\n' > /opt/rupert-surface/rupert-surface; refuses 'a runtime without room lights' sh "$work/switch.sh" kitchen k3
appliance old; echo 'nothing' > /opt/rupert-surface/session.sh; refuses 'an old runtime whose session does not know room lights' sh "$work/switch.sh" kitchen k4
appliance new; : > /etc/systemd/system/rupert-room-switch-k5-rollback.service; refuses 'an earlier rollback of that name' sh "$work/switch.sh" kitchen k5
rm -f /etc/systemd/system/rupert-room-switch-k5-rollback.service
appliance new; rm /etc/rupert-surface/client-kitchen.json; refuses 'no credential for the room' sh "$work/switch.sh" kitchen k6
rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-room-switch-backup-* /etc/systemd/system/rupert-room-switch-* "$work"
echo 'room lights switch sandbox: OK'
