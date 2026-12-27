#!/bin/sh
# Runs upgrade-runtime.sh (and its old name, upgrade-bedroom-runtime.sh) and the restore script it writes against a fake appliance.
# For a throwaway container only: it must be root and it creates /opt/rupert-surface,
# /etc/rupert-surface and /var/lib/rupert-bedroom-runtime-backup-*. It refuses to run
# anywhere those already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-runtime-backup-*; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
for c in systemctl systemd-run loginctl pkill; do
    printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; chmod +x "$stubs/$c"
done
export PATH="$stubs:$PATH"
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/upgrade-runtime.sh" > "$work/install.sh"
cp "$here/surface-lib.sh" "$work/surface-lib.sh"
grep -q "$work/model" "$work/install.sh"
fail() { echo "FAIL: $1" >&2; exit 1; }
state() { (cd / && for f in opt/rupert-surface/rupert-surface opt/rupert-surface/power.py opt/rupert-surface/session.sh opt/rupert-surface/unit.py etc/rupert-surface/surface etc/rupert-surface/render etc/rupert-surface/tv etc/rupert-surface/lightgroups etc/rupert-surface/unit.json; do
    if [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done); }
appliance() {  # the tablet as the TV install left it; $1 = optional room word
    rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-runtime-backup-* /etc/systemd/system/rupert-bedroom-*-rollback.*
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

# 1. Two files replaced; every word and the power daemon exactly as they were.
appliance; before=$(state)
sh "$work/install.sh" "$stage" abc1234 >/dev/null
[ "$(cat /opt/rupert-surface/rupert-surface)" = 'new rupert-surface' ] || fail 'binary not installed'
[ "$(cat /opt/rupert-surface/session.sh)" = 'new session.sh' ] || fail 'session script not installed'
[ "$(stat -c %a /opt/rupert-surface/rupert-surface)" = 755 ] || fail 'binary mode'
[ "$(cat /opt/rupert-surface/power.py)" = 'old power.py' ] || fail 'power daemon was touched'
[ "$(cat /etc/rupert-surface/surface)" = bedroom ] && [ "$(cat /etc/rupert-surface/render)" = software ] || fail 'surface or renderer word changed'
[ "$(cat /etc/rupert-surface/tv)" = enabled ] || fail 'the TV word was touched'
[ ! -e /etc/rupert-surface/lightgroups ] || fail 'wrote the room word'
backup=/var/lib/rupert-bedroom-runtime-backup-abc1234
[ "$(stat -c %a "$backup/restore.sh")" = 700 ] || fail 'restore mode'
u=/etc/systemd/system/rupert-bedroom-runtime-abc1234-rollback
grep -qx 'OnActiveSec=180s' "$u.timer" && grep -qx 'WantedBy=timers.target' "$u.timer" || fail 'the rollback does not survive a reboot'
grep -qx "ExecStart=/bin/sh $backup/restore.sh" "$u.service" || fail 'rollback service'
grep -q systemd-run "$calls" && fail 'a transient timer was used'
arm=$(grep -n 'systemctl enable --now rupert-bedroom-runtime-abc1234-rollback.timer' "$calls" | cut -d: -f1)
stop=$(grep -n 'systemctl stop greetd' "$calls" | head -n1 | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$stop" ] || fail 'rollback not armed before the session was stopped'
tail -n1 "$calls" | grep -q 'systemctl start greetd rupert-surface-watchdog rupert-surface-power' || fail 'services not restarted'
# 2. Restore returns exactly the previous state.
sh "$backup/restore.sh"
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'
# 2b. A stage that carries the power service installs it too, and the restore puts the old one back.
pstage=$work/pstage; cp -R "$stage" "$pstage"; echo 'print("new power.py")' > "$pstage/power.py"
(cd "$pstage" && sha256sum rupert-surface session.sh power.py > SHA256SUMS)
sh "$work/install.sh" "$pstage" withpower >/dev/null
[ "$(cat /opt/rupert-surface/power.py)" = 'print("new power.py")' ] || fail 'power service not installed'
[ "$(stat -c %a /opt/rupert-surface/power.py)" = 755 ] || fail 'power service mode'
sh /var/lib/rupert-bedroom-runtime-backup-withpower/restore.sh
[ "$(state)" = "$before" ] || fail 'restore did not return the previous power service'
echo 'print("broken' > "$pstage/power.py"; (cd "$pstage" && sha256sum rupert-surface session.sh power.py > SHA256SUMS)
if sh "$work/install.sh" "$pstage" broken >/dev/null 2>&1; then fail 'installed a power service that does not compile'; fi
[ "$(state)" = "$before" ] || fail 'changed something while refusing a broken power service'
# 3. It will not run over a backup with the same label, and a second label is kept apart.
if sh "$work/install.sh" "$stage" abc1234 >/dev/null 2>&1; then fail 'ran over an existing backup'; fi
[ "$(state)" = "$before" ] || fail 'changed something while refusing'
sh "$work/install.sh" "$stage" second >/dev/null
[ "$(cat /var/lib/rupert-bedroom-runtime-backup-second/rupert-surface)" = 'old rupert-surface' ] || fail 'second backup'
[ "$(cat "$backup/rupert-surface")" = 'old rupert-surface' ] || fail 'first backup was changed'
sh /var/lib/rupert-bedroom-runtime-backup-second/restore.sh
[ "$(state)" = "$before" ] || fail 'second restore did not return the previous state'
# 4. An enabled room word is left alone, by the install and by the restore.
appliance enabled; before=$(state)
sh "$work/install.sh" "$stage" abc1234 >/dev/null
[ "$(cat /etc/rupert-surface/lightgroups)" = enabled ] || fail 'the room word was touched'
sh "$backup/restore.sh"
[ "$(state)" = "$before" ] || fail 'restore changed a word'
# 5. The restore script refuses to run from anywhere else.
cp "$backup/restore.sh" "$work/restore.sh"; : > "$calls"
if sh "$work/restore.sh" >/dev/null 2>&1; then fail 'restore ran outside its backup directory'; fi
[ ! -s "$calls" ] || fail 'misplaced restore touched services'
# 6. Every refusal leaves nothing behind.
refuses() {  # $1 = description; remaining = command. The caller prepared the appliance.
    what=$1; shift; before=$(state); : > "$calls"
    if "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    for d in /var/lib/rupert-bedroom-runtime-backup-*; do [ ! -e "$d" ] || fail "left a backup directory: $what"; done
    if grep -qv 'is-active' "$calls"; then fail "touched services: $what"; fi
}
appliance; refuses 'no label' sh "$work/install.sh" "$stage"
for bad in ABC 'a b' 'a/b' '../x' -a a- 'a;b' abcdefghijklmnopqrstuvwxyz ''; do
    appliance; refuses "label '$bad'" sh "$work/install.sh" "$stage" "$bad"
done
appliance; refuses 'no staging directory' sh "$work/install.sh"
appliance; echo tampered >> "$stage/session.sh"; refuses 'checksum mismatch' sh "$work/install.sh" "$stage" abc1234
echo 'new session.sh' > "$stage/session.sh"
appliance; printf 'Samsung Galaxy Tab A 8.0 (2017) (SM-T380)\000' > "$work/model"; refuses 'a model string that is not listed' sh "$work/install.sh" "$stage" abc1234
appliance; printf 'Samsung Galaxy Tab A 9.7 (SM-T550)\000' > "$work/model"; refuses 'another tablet model' sh "$work/install.sh" "$stage" abc1234
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
appliance; rm /etc/rupert-surface/render; refuses 'a tablet not on software rendering' sh "$work/install.sh" "$stage" abc1234
appliance; echo opengl > /etc/rupert-surface/render; refuses 'a tablet on OpenGL' sh "$work/install.sh" "$stage" abc1234
appliance; echo garage > /etc/rupert-surface/surface; refuses 'a tablet showing another surface' sh "$work/install.sh" "$stage" abc1234
appliance; rm /opt/rupert-surface/session.sh; refuses 'a tablet with no runtime to refresh' sh "$work/install.sh" "$stage" abc1234
appliance; rm /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf; refuses 'no appliance override' sh "$work/install.sh" "$stage" abc1234
appliance; echo familyroom > /etc/rupert-surface/surface; printf 'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)\000' > "$work/model"
sh "$work/install.sh" "$stage" unitb >/dev/null || fail 'a family room SM-T380 unit was refused'
[ "$(cat /opt/rupert-surface/rupert-surface)" = 'new rupert-surface' ] || fail 'family room unit not refreshed'
[ "$(cat /etc/rupert-surface/surface)" = familyroom ] || fail 'family room word changed'
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
# 7. A tablet with a unit manifest: the manifest, not the words, says what it is; the staged
#    session.sh must read it; a runtime that lists what it carries must carry the tablet's room
#    and features; unit.py comes along when staged and goes back on restore.
manifest() { printf '{"version": 1, "surface": "%s", "render": "software", "features": [%s]}\n' "$1" "$2" > /etc/rupert-surface/unit.json; chmod 644 /etc/rupert-surface/unit.json; }
unitstage=$work/unitstage; mkdir "$unitstage"
cp "$here/session.sh" "$here/unit.py" "$unitstage/"; echo 'new rupert-surface' > "$unitstage/rupert-surface"
(cd "$unitstage" && sha256sum rupert-surface session.sh unit.py > SHA256SUMS)
appliance; manifest familyroom '"tv", "light-groups"'; echo garage > /etc/rupert-surface/surface; before=$(state)
sh "$work/install.sh" "$unitstage" unit1 >/dev/null || fail 'a tablet whose manifest names the family room was refused'
cmp -s "$here/unit.py" /opt/rupert-surface/unit.py || fail 'unit.py not installed'
sh /var/lib/rupert-bedroom-runtime-backup-unit1/restore.sh
[ "$(state)" = "$before" ] && [ ! -e /opt/rupert-surface/unit.py ] || fail 'restore did not take unit.py away again'
appliance; manifest garage '"tv"'; refuses 'a manifest naming another surface' sh "$work/install.sh" "$unitstage" unit2
appliance; cp "$here/unit.py" /opt/rupert-surface/unit.py; manifest bedroom '"tv"'; refuses 'a staged session.sh that does not read unit.json' sh "$work/install.sh" "$stage" unit3
printf '#!/bin/sh\ncase "$1" in --features) echo tv ;; --surfaces) printf "bedroom\\nkitchen\\n" ;; *) exit 1 ;; esac\n' > "$unitstage/rupert-surface"; chmod 755 "$unitstage/rupert-surface"
(cd "$unitstage" && sha256sum rupert-surface session.sh unit.py > SHA256SUMS)
appliance; manifest bedroom '"tv", "light-groups"'; refuses 'a runtime without a feature the tablet advertises' sh "$work/install.sh" "$unitstage" unit4
appliance; manifest familyroom '"tv"'; refuses 'a runtime without the tablet'"'"'s pack' sh "$work/install.sh" "$unitstage" unit5
appliance; manifest bedroom '"tv"'; sh "$work/install.sh" "$unitstage" unit6 >/dev/null || fail 'a runtime that carries the tablet was refused'
# Every tablet the runtime has a pack for can be refreshed, not only the rooms; never one it does not list, nor legacy.
n=0
for s in familyroom kitchen ownpack household; do n=$((n+1))
    appliance; manifest "$s" '"tv"'
    printf '#!/bin/sh\ncase "$1" in --features) echo tv ;; --surfaces) echo %s ;; *) exit 1 ;; esac\n' "$s" > "$unitstage/rupert-surface"
    (cd "$unitstage" && sha256sum rupert-surface session.sh unit.py > SHA256SUMS)
    sh "$work/install.sh" "$unitstage" "pack$n" >/dev/null || fail "a $s tablet was refused"
done
appliance; manifest garage '"tv"'; refuses 'a pack the staged runtime does not list' sh "$work/install.sh" "$unitstage" nopack
printf '#!/bin/sh\ncase "$1" in --features) echo tv ;; --surfaces) echo legacy ;; *) exit 1 ;; esac\n' > "$unitstage/rupert-surface"
(cd "$unitstage" && sha256sum rupert-surface session.sh unit.py > SHA256SUMS)
appliance; manifest legacy '"tv"'; refuses 'the old surface' sh "$work/install.sh" "$unitstage" legacy
printf '#!/bin/sh\ncase "$1" in --features) echo tv ;; --surfaces) printf "bedroom\\nkitchen\\n" ;; *) exit 1 ;; esac\n' > "$unitstage/rupert-surface"
(cd "$unitstage" && sha256sum rupert-surface session.sh unit.py > SHA256SUMS)
# The old name runs upgrade-runtime.sh beside it, with the same arguments, backup and rollback.
cp "$here/upgrade-bedroom-runtime.sh" "$work/upgrade-bedroom-runtime.sh"; cp "$work/install.sh" "$work/upgrade-runtime.sh"
appliance; manifest bedroom '"tv"'; sh "$work/upgrade-bedroom-runtime.sh" "$unitstage" unit7 >/dev/null || fail 'the old name does not run upgrade-runtime.sh'
[ -d /var/lib/rupert-bedroom-runtime-backup-unit7 ] && grep -q 'systemctl enable --now rupert-bedroom-runtime-unit7-rollback.timer' "$calls" || fail 'the old name used other backups or rollback units'
rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-bedroom-runtime-backup-* "$work" /etc/systemd/system/rupert-bedroom-*-rollback.*
echo 'tablet runtime installer sandbox: OK'
