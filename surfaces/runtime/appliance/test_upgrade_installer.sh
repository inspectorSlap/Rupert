#!/bin/sh
# Runs upgrade-bedroom-pack.sh and the restore script it writes against a fake appliance.
# For a throwaway container only: it must be root and it creates /opt/rupert-surface,
# /etc/rupert-surface and /var/lib/rupert-bedroom-upgrade-backup. It refuses to run anywhere
# those already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-upgrade-backup; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
for c in systemctl systemd-run loginctl pkill; do
    printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; chmod +x "$stubs/$c"
done
export PATH="$stubs:$PATH"
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
# The only edit: the script reads the device model from a file we can provide.
sed "s#/proc/device-tree/model#$work/model#" "$here/upgrade-bedroom-pack.sh" > "$work/install.sh"
cp "$here/surface-lib.sh" "$work/surface-lib.sh"
grep -q "$work/model" "$work/install.sh"
fail() { echo "FAIL: $1" >&2; exit 1; }
state() { (cd / && for f in opt/rupert-surface/rupert-surface opt/rupert-surface/power.py opt/rupert-surface/session.sh etc/rupert-surface/surface etc/rupert-surface/render; do
    if [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done); }
appliance() {  # a fresh fake appliance; $1 = optional existing surface word
    rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-upgrade-backup /etc/systemd/system/rupert-bedroom-*-rollback.*
    mkdir -p /opt/rupert-surface /etc/rupert-surface /etc/systemd/system/greetd.service.d /var/lib
    : > /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
    for f in rupert-surface power.py session.sh; do echo "old $f" > "/opt/rupert-surface/$f"; done
    if [ -n "${1:-}" ]; then echo "$1" > /etc/rupert-surface/surface; fi
    : > "$calls"
}
stage=$work/stage; mkdir "$stage"
for f in rupert-surface power.py session.sh; do echo "new $f" > "$stage/$f"; done
(cd "$stage" && sha256sum rupert-surface power.py session.sh > SHA256SUMS)

# 1. Default install is software, with the rollback armed before anything is replaced.
appliance; before=$(state)
sh "$work/install.sh" "$stage" >/dev/null
[ "$(cat /opt/rupert-surface/rupert-surface)" = 'new rupert-surface' ] || fail 'binary not installed'
[ "$(cat /etc/rupert-surface/surface)" = bedroom ] || fail 'surface word'
[ "$(cat /etc/rupert-surface/render)" = software ] || fail 'render word'
[ "$(stat -c %a /var/lib/rupert-bedroom-upgrade-backup)" = 700 ] || fail 'backup mode'
[ "$(stat -c %a /var/lib/rupert-bedroom-upgrade-backup/restore.sh)" = 700 ] || fail 'restore mode'
u=/etc/systemd/system/rupert-bedroom-upgrade-rollback
grep -qx 'OnActiveSec=180s' "$u.timer" && grep -qx 'WantedBy=timers.target' "$u.timer" || fail 'the rollback does not survive a reboot'
grep -qx "ExecStart=/bin/sh /var/lib/rupert-bedroom-upgrade-backup/restore.sh" "$u.service" || fail 'rollback service'
grep -q systemd-run "$calls" && fail 'a transient timer was used'
arm=$(grep -n 'systemctl enable --now rupert-bedroom-upgrade-rollback.timer' "$calls" | cut -d: -f1)
stop=$(grep -n 'systemctl stop greetd' "$calls" | head -n1 | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$stop" ] || fail 'rollback not armed before the session was stopped'
tail -n1 "$calls" | grep -q 'systemctl start greetd rupert-surface-watchdog rupert-surface-power' || fail 'services not restarted'
# 2. Restore returns exactly the previous state, including the absence of both words.
sh /var/lib/rupert-bedroom-upgrade-backup/restore.sh
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'
# 3. It will not run over an existing backup.
if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail 'ran over an existing backup'; fi
[ "$(state)" = "$before" ] || fail 'changed something while refusing'
# 4. An existing surface word is kept through install and restore; opengl writes no render word.
appliance kitchen; before=$(state)
sh "$work/install.sh" "$stage" opengl >/dev/null
[ "$(cat /etc/rupert-surface/surface)" = bedroom ] || fail 'surface word (opengl)'
[ ! -e /etc/rupert-surface/render ] || fail 'render word written for opengl'
sh /var/lib/rupert-bedroom-upgrade-backup/restore.sh
[ "$(state)" = "$before" ] || fail 'restore lost the previous surface word'
# 5. Every refusal leaves nothing behind.
refuses() {  # $1 = description; remaining = command
    what=$1; shift; appliance; before=$(state)
    if "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ ! -e /var/lib/rupert-bedroom-upgrade-backup ] || fail "left a backup directory: $what"
    [ ! -s "$calls" ] || grep -qv 'is-active' "$calls" && [ -s "$calls" ] && fail "touched services: $what" || true
}
refuses 'unknown renderer' sh "$work/install.sh" "$stage" vulkan
refuses 'no staging directory' sh "$work/install.sh"
echo tampered >> "$stage/power.py"
refuses 'checksum mismatch' sh "$work/install.sh" "$stage"
echo 'new power.py' > "$stage/power.py"
printf 'Samsung Galaxy Tab A 8.0 (2017) (SM-T380)\000' > "$work/model"
refuses 'another tablet model' sh "$work/install.sh" "$stage"
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
appliance; rm /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf; before=$(state)
if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail 'ran without the appliance override'; fi
[ "$(state)" = "$before" ] && [ ! -e /var/lib/rupert-bedroom-upgrade-backup ] || fail 'changed something without the override'
appliance; echo '{}' > /etc/rupert-surface/unit.json; before=$(state)
if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail 'wrote words on a tablet with a unit manifest'; fi
[ "$(state)" = "$before" ] && [ ! -e /var/lib/rupert-bedroom-upgrade-backup ] || fail 'changed something on a tablet with a unit manifest'
rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-upgrade-backup "$work" /etc/systemd/system/rupert-bedroom-*-rollback.*
echo 'installer sandbox: OK'
