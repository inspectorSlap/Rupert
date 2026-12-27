#!/bin/sh
# Runs set-unit.sh (migrate, set, --switch ROOM) and the restore script it writes against a fake
# appliance whose "session" is the real session.sh: a stubbed `systemctl start greetd` runs it
# with a recording systemd-cat and turns the command it would hand the compositor into a fake
# /proc entry, so every check compares what the real session would launch.
# For a throwaway container only: it must be root, needs /usr/bin/python3, and creates
# /opt/rupert-surface, /etc/rupert-surface, /var/lib/rupert-surface-unit-backup-* and units in
# /etc/systemd/system. It refuses to run anywhere those already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
[ -x /usr/bin/python3 ] || { echo 'needs /usr/bin/python3' >&2; exit 2; }
for d in /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-surface-unit-backup-*; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
for d in /etc/systemd/system/rupert-surface-unit-*; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; launcher=$work/launcher; calls=$work/calls
mkdir -p "$stubs" "$launcher" /etc/systemd/system/greetd.service.d; : > "$calls"
fail() { echo "FAIL: $1" >&2; exit 1; }
for c in loginctl pkill; do printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; done
printf '#!/bin/sh\nexit 0\n' > "$stubs/sleep"
printf '#!/bin/sh\n[ -s %s/pid ] && [ ! -e %s/stopped ] && cat %s/pid\nexit 0\n' "$work" "$work" "$work" > "$stubs/pgrep"
# The compositor is never started: the command it would be given is recorded instead.
cat > "$launcher/systemd-cat" <<EOF
#!/bin/sh
printf '%s\n' "\${QT_QUICK_BACKEND-}" > $work/launched-env
while [ \$# -gt 0 ]; do if [ "\$1" = -E ]; then printf '%s' "\$2" > $work/launched; fi; shift; done
EOF
cat > "$stubs/systemctl" <<EOF
#!/bin/sh
echo "systemctl \$*" >> $calls
case "\$*" in
"stop greetd") touch $work/stopped ;;
"start greetd"*)
    rm -f $work/stopped
    [ ! -e $work/nostart ] || exit 0
    PATH=$launcher:\$PATH sh /opt/rupert-surface/session.sh 2>>$work/session-errors || exit 0
    n=\$(( \$(cat $work/pid 2>/dev/null || echo 100) + 1 )); mkdir -p $work/proc/\$n
    tr ' ' '\000' < $work/launched > $work/proc/\$n/cmdline
    printf 'QT_QPA_PLATFORM=wayland\000QT_QUICK_BACKEND=%s\000' "\$(cat $work/launched-env)" > $work/proc/\$n/environ
    echo \$n > $work/pid ;;
esac
exit 0
EOF
chmod +x "$stubs"/* "$launcher"/*
export PATH="$stubs:$PATH"
printf 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)\000' > "$work/model"
sed -e "s#/proc/device-tree/model#$work/model#" -e "s#^proc=/proc\$#proc=$work/proc#" "$here/set-unit.sh" > "$work/set-unit.sh"
grep -q "$work/model" "$work/set-unit.sh" && grep -q "^proc=$work/proc\$" "$work/set-unit.sh" || fail 'could not point the installer at the fakes'
cp "$here/surface-lib.sh" "$work/surface-lib.sh"
install=$work/set-unit.sh

new_binary() { printf '#!/bin/sh\ncase "$1" in --features) printf "tv\\nlight-groups\\nroom-lights\\ndoorbell\\ndoorbell-call\\n" ;; --surfaces) printf "bedroom\\nfamilyroom\\nkitchen\\nlegacy\\n" ;; --orientations) printf "bedroom portrait\\nfamilyroom portrait\\nkitchen portrait\\nlegacy portrait\\n" ;; *) exit 1 ;; esac\n# %s\n' "$1" > "$2"; chmod 755 "$2"; }
old_binary() { printf '#!/bin/sh\necho ran >> %s/old-ran\necho "Unknown option" >&2\nexit 1\n# old\n' "$work" > "$1"; chmod 755 "$1"; }
credential() {  # FILE PORT
    printf '{"ca_file": "/etc/rupert-surface/ca.pem", "device_id": "test-unit", "host": "gateway.test", "port": %s, "server_name": "gateway.test", "token": "not-a-real-token-%s"}\n' "$2" "$2" > "$1"
    chmod 600 "$1"
}
state() { (cd / && find opt/rupert-surface etc/rupert-surface -type f | sort | while read -r f; do sha256sum "$f"; done); }
# The running command, without the manifest handed to the runtime (--unit=FILE, which session.sh
# adds for an accepted manifest ahead of the same flags; handed() says whether it is there).
running() {
    p=$work/proc/$(cat "$work/pid")
    printf '%s backend=%s\n' "$(tr '\000' ' ' < "$p/cmdline" | sed 's# --unit=/etc/rupert-surface/unit.json##')" "$(tr '\000' '\n' < "$p/environ" | sed -n 's/^QT_QUICK_BACKEND=//p')"
}
handed() { tr '\000' ' ' < "$work/proc/$(cat "$work/pid")/cmdline" | grep -q -- ' --unit=/etc/rupert-surface/unit.json '; }
appliance() {  # the kitchen SM-T385 as it runs today: words, an older runtime, the session running
    rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-surface-unit-backup-* /etc/systemd/system/rupert-surface-unit-* "$work/proc" "$work/pid" "$work/nostart"
    mkdir -p /opt/rupert-surface /etc/rupert-surface
    : > /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
    { cat "$here/session.sh"; echo '# the session.sh the tablet had'; } > /opt/rupert-surface/session.sh
    old_binary /opt/rupert-surface/rupert-surface
    echo kitchen > /etc/rupert-surface/surface; echo software > /etc/rupert-surface/render
    echo enabled > /etc/rupert-surface/tv; echo enabled > /etc/rupert-surface/roomlights; echo call > /etc/rupert-surface/doorbell
    credential /etc/rupert-surface/client.json 9445
    systemctl start greetd; : > "$calls"
}
stage=$work/stage
make_stage() {  # [with-runtime]
    rm -rf "$stage"; mkdir -p "$stage/rooms"
    cp "$here/session.sh" "$here/unit.py" "$stage/"
    printf '{"version": 1, "surface": "familyroom", "render": "software", "gateway": {"host": "gateway.test", "port": 9444, "server_name": "gateway.test"}, "features": ["tv", "light-groups"]}\n' > "$stage/rooms/familyroom.json"
    printf '{"version": 1, "surface": "bedroom", "render": "software", "features": ["tv"]}\n' > "$stage/rooms/bedroom.json"
    files='session.sh unit.py rooms/familyroom.json rooms/bedroom.json'
    if [ "${1:-}" = with-runtime ]; then new_binary staged "$stage/rupert-surface"; files="$files rupert-surface"; fi
    if [ -e "$work/stage-unit.json" ]; then cp "$work/stage-unit.json" "$stage/unit.json"; files="$files unit.json"; fi
    (cd "$stage" && sha256sum $files > SHA256SUMS)
}
KITCHEN='/opt/rupert-surface/rupert-surface --interface /etc/rupert-surface/startup.json --prefer-cache --cache /var/lib/rupert-surface/interface.json --transport-config /etc/rupert-surface/client.json --heartbeat /run/rupert-surface/heartbeat.json --surface kitchen --tv --room-lights --doorbell --doorbell-call backend=software'
FAMILY='/opt/rupert-surface/rupert-surface --interface /etc/rupert-surface/startup.json --prefer-cache --cache /var/lib/rupert-surface/interface.json --transport-config /etc/rupert-surface/client.json --heartbeat /run/rupert-surface/heartbeat.json --surface familyroom --tv --light-groups backend=software'
refuses() {  # $1 = description; remaining = command. The caller prepared the appliance.
    what=$1; shift; before=$(state); pid=$(cat "$work/pid"); : > "$calls"
    if "$@" >"$work/out" 2>&1; then cat "$work/out" >&2; fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ "$(cat "$work/pid")" = "$pid" ] || fail "restarted the session: $what"
    for d in /var/lib/rupert-surface-unit-backup-* /etc/systemd/system/rupert-surface-unit-*; do [ ! -e "$d" ] || fail "left $d: $what"; done
    if grep -qv 'is-active' "$calls"; then fail "touched services: $what"; fi
}

# 1. Migrate the kitchen from its words, on the runtime it has (which cannot list features).
appliance; make_stage; before=$(state); [ "$(running)" = "$KITCHEN" ] || fail 'fake appliance'
sh "$install" "$stage" migrate1 > "$work/out" || { cat "$work/out" >&2; fail 'migrate'; }
grep -q 'migrate (migrate1): surface=kitchen render=software gateway-port=9445 features=tv,room-lights,doorbell,doorbell-call' "$work/out" || fail 'migrate summary'
grep -q 'systemctl disable --now rupert-surface-unit-migrate1-rollback.timer' "$work/out" || fail 'keep instruction'
[ "$(running)" = "$KITCHEN" ] || fail 'the migrated tablet does not run exactly as before'
handed || fail 'the migrated tablet runs without its manifest handed to the runtime'
/usr/bin/python3 - <<'PY' || fail 'unit.json content'
import json
m=json.load(open('/etc/rupert-surface/unit.json'))
assert m=={'version':1,'surface':'kitchen','render':'software','gateway':{'host':'gateway.test','port':9445,'server_name':'gateway.test'},'features':['tv','room-lights','doorbell','doorbell-call']},m
PY
[ "$(stat -c '%U %a' /etc/rupert-surface/unit.json)" = 'root 644' ] || fail 'unit.json owner or mode'
grep -q token /etc/rupert-surface/unit.json && fail 'a credential reached unit.json'
for w in surface render tv roomlights doorbell; do [ -e "/etc/rupert-surface/$w" ] || fail "the $w word was removed"; done
cmp -s "$here/unit.py" /opt/rupert-surface/unit.py && cmp -s "$here/session.sh" /opt/rupert-surface/session.sh || fail 'session.sh or unit.py not installed'
[ ! -e "$work/old-ran" ] || fail 'a migration started the runtime in use to ask it something'
# The rollback: persistent units, enabled before the session was stopped.
backup=/var/lib/rupert-surface-unit-backup-migrate1; unit=/etc/systemd/system/rupert-surface-unit-migrate1-rollback
grep -qx 'OnActiveSec=180s' "$unit.timer" && grep -qx 'WantedBy=timers.target' "$unit.timer" || fail 'the timer does not survive a reboot'
grep -qx "ExecStart=/bin/sh $backup/restore.sh" "$unit.service" || fail 'the rollback service'
grep -qx 'ExecStartPost=/bin/systemctl disable rupert-surface-unit-migrate1-rollback.timer' "$unit.service" || fail 'the rollback does not disarm itself'
arm=$(grep -n 'systemctl enable --now rupert-surface-unit-migrate1-rollback.timer' "$calls" | cut -d: -f1)
stop=$(grep -n 'systemctl stop greetd' "$calls" | head -n1 | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$stop" ] || fail 'rollback not armed before the session was stopped'
grep -q 'systemd-run' "$calls" && fail 'a transient timer was used'
# Restore returns exactly the previous state and the same running command.
sh "$backup/restore.sh"
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'
[ "$(running)" = "$KITCHEN" ] || fail 'restored tablet runs differently'
handed && fail 'the restored tablet (words again) was handed a manifest'

# 2. A label is used once; an armed or settled rollback of that name is not overwritten.
if sh "$install" "$stage" migrate1 >/dev/null 2>&1; then fail 'ran over an existing backup'; fi
appliance; make_stage; : > /etc/systemd/system/rupert-surface-unit-again-rollback.timer
before=$(state); if sh "$install" "$stage" again >/dev/null 2>&1; then fail 'overwrote an existing rollback unit'; fi
[ "$(state)" = "$before" ] || fail 'changed something while refusing a rollback name'
rm /etc/systemd/system/rupert-surface-unit-again-rollback.timer

# 3. Migration refuses when the runtime runs with something other than the words say.
appliance; make_stage; echo enabled > /etc/rupert-surface/lightgroups
refuses 'words changed by hand since the session started' sh "$install" "$stage" handmade

# 4. Switch the migrated kitchen to the family room, with a newer runtime staged.
appliance; make_stage; sh "$install" "$stage" migrate2 >/dev/null; systemctl disable --now rupert-surface-unit-migrate2-rollback.timer
credential /etc/rupert-surface/client-familyroom.json 9444
make_stage with-runtime; before=$(state); : > "$calls"
sh "$install" "$stage" tofamily --switch familyroom > "$work/out" || { cat "$work/out" >&2; fail 'switch'; }
grep -q 'switch (tofamily): surface=familyroom render=software gateway-port=9444 features=tv,light-groups' "$work/out" || fail 'switch summary'
[ "$(running)" = "$FAMILY" ] || fail 'the switched tablet does not run the family room'
handed || fail 'the switched tablet runs without its manifest handed to the runtime'
cmp -s /etc/rupert-surface/client.json /etc/rupert-surface/client-familyroom.json || fail 'client.json is not the family room credential'
[ "$(stat -c '%a' /etc/rupert-surface/client.json)" = 600 ] || fail 'client.json mode'
cmp -s "$stage/rupert-surface" /opt/rupert-surface/rupert-surface || fail 'the staged runtime was not installed'
cmp -s "$stage/rooms/familyroom.json" /etc/rupert-surface/unit.json || fail 'the room manifest was not installed'
sh /var/lib/rupert-surface-unit-backup-tofamily/restore.sh
[ "$(state)" = "$before" ] || fail 'switch restore did not return the kitchen'
[ "$(running)" = "$KITCHEN" ] || fail 'restored kitchen runs differently'
grep -q 'not-a-real-token' "$work/out" && fail 'a token was printed'

# 5. The switched runtime does not come up: the kitchen is restored at once and the timer disarmed.
appliance; credential /etc/rupert-surface/client-familyroom.json 9444; make_stage with-runtime; before=$(state)
touch "$work/nostart"
if sh "$install" "$stage" nostart --switch familyroom > "$work/out" 2>&1; then fail 'kept a switch whose runtime never started'; fi
rm "$work/nostart"
grep -q 'restoring the previous state now' "$work/out" || fail 'no immediate restore'
[ "$(state)" = "$before" ] || fail 'immediate restore did not return the kitchen'
grep -q 'systemctl disable --now rupert-surface-unit-nostart-rollback.timer' "$calls" || fail 'the timer was left armed after the immediate restore'
[ "$(running)" = "$KITCHEN" ] || fail 'the kitchen does not run after the immediate restore'

# 6. No credential: the enrolment hook makes it; without the hook, or when it fails, nothing changes.
appliance; make_stage with-runtime
refuses 'no credential and no hook' sh "$install" "$stage" nohook --switch familyroom
grep -q 'no enrolment hook' "$work/out" || fail 'missing hook not named'
mkdir -p /opt/rupert-surface/hooks
printf '#!/bin/sh\necho "$*" > %s/hook-args\nexit 3\n' "$work" > /opt/rupert-surface/hooks/enroll-room; chmod 755 /opt/rupert-surface/hooks/enroll-room
refuses 'the hook fails' sh "$install" "$stage" hookfails --switch familyroom
[ ! -e /etc/rupert-surface/client-familyroom.json ] || fail 'a failed hook left a credential'
cat > /opt/rupert-surface/hooks/enroll-room <<EOF
#!/bin/sh
echo "\$*" > $work/hook-args
printf '{"ca_file": "/etc/rupert-surface/ca.pem", "device_id": "test-unit", "host": "%s", "port": %s, "server_name": "%s", "token": "not-a-real-token-hook"}\n' "\$2" "\$3" "\$4" > "\$5"
chmod 600 "\$5"
EOF
sh "$install" "$stage" hooked --switch familyroom > "$work/out" 2>&1 || { cat "$work/out" >&2; fail 'switch with the hook'; }
[ "$(cat "$work/hook-args")" = 'familyroom gateway.test 9444 gateway.test /etc/rupert-surface/client-familyroom.json' ] || fail "hook arguments: $(cat "$work/hook-args")"
[ "$(running)" = "$FAMILY" ] || fail 'the hook-enrolled switch does not run the family room'
appliance; make_stage with-runtime
mkdir -p /opt/rupert-surface/hooks; ln -sf /bin/true /opt/rupert-surface/hooks/enroll-room
refuses 'a hook that is a link' sh "$install" "$stage" hooklink --switch familyroom
rm -rf /opt/rupert-surface/hooks

# 7. Every other refusal leaves nothing behind.
appliance; credential /etc/rupert-surface/client-familyroom.json 9445; make_stage with-runtime
refuses 'a credential for another instance' sh "$install" "$stage" wrongport --switch familyroom
[ -e /etc/rupert-surface/client-familyroom.json ] || fail 'removed a credential it did not make'
appliance; credential /etc/rupert-surface/client-familyroom.json 9444; chmod 644 /etc/rupert-surface/client-familyroom.json; make_stage with-runtime
refuses 'a credential readable by others' sh "$install" "$stage" mode --switch familyroom
appliance; credential /etc/rupert-surface/client-familyroom.json 9444; make_stage
refuses 'a runtime that cannot list its packs, none staged' sh "$install" "$stage" oldbin --switch familyroom
appliance; credential /etc/rupert-surface/client-familyroom.json 9444; make_stage with-runtime
refuses 'a room the stage does not carry' sh "$install" "$stage" noroom --switch garage
refuses 'the room it already is' sh "$install" "$stage" same --switch kitchen
refuses 'a room manifest with no gateway' sh "$install" "$stage" nogw --switch bedroom
printf '{"version": 1, "surface": "familyroom", "render": "software", "gateway": {"host": "gateway.test", "port": 9444, "server_name": "gateway.test"}, "features": ["tv", "garage-door"]}\n' > "$stage/rooms/familyroom.json"
(cd "$stage" && sha256sum session.sh unit.py rooms/familyroom.json rooms/bedroom.json rupert-surface > SHA256SUMS)
refuses 'a feature the runtime does not know' sh "$install" "$stage" unknown --switch familyroom
make_stage with-runtime; printf '#!/bin/sh\ncase "$1" in --features) echo tv ;; --surfaces) echo kitchen ;; *) exit 1 ;; esac\n' > "$stage/rupert-surface"
(cd "$stage" && sha256sum session.sh unit.py rooms/familyroom.json rooms/bedroom.json rupert-surface > SHA256SUMS)
refuses 'a runtime without the family room pack' sh "$install" "$stage" nopack --switch familyroom
make_stage with-runtime; echo tampered >> "$stage/rooms/familyroom.json"
refuses 'checksum mismatch' sh "$install" "$stage" tampered --switch familyroom
make_stage with-runtime; grep -v "unit.py session" "$here/session.sh" > "$stage/session.sh"; (cd "$stage" && sha256sum session.sh unit.py rooms/familyroom.json rooms/bedroom.json rupert-surface > SHA256SUMS)
refuses 'a session.sh that does not read unit.json' sh "$install" "$stage" oldsession --switch familyroom
make_stage with-runtime
for bad in ABC 'a b' '../x' -a a- 'a;b' abcdefghijklmnopqrstuvwxyz ''; do refuses "label '$bad'" sh "$install" "$stage" "$bad"; done
refuses 'a malformed room' sh "$install" "$stage" badroom --switch 'family room'
refuses 'a stray argument' sh "$install" "$stage" stray --switched familyroom
refuses 'no staging directory' sh "$install"
printf 'Samsung Galaxy Tab A 9.7 (SM-T550)\000' > "$work/model"; refuses 'another tablet model' sh "$install" "$stage" model
printf 'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)\000' > "$work/model"
rm /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf; refuses 'no appliance session' sh "$install" "$stage" nosession
: > /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf

# 8. Set: a manifest for the same room is installed, checked against the runtime and the credential.
appliance; printf '{"version": 1, "surface": "kitchen", "render": "software", "gateway": {"host": "gateway.test", "port": 9445, "server_name": "gateway.test"}, "features": ["tv", "room-lights", "doorbell"]}\n' > "$work/stage-unit.json"
make_stage with-runtime; before=$(state)
sh "$install" "$stage" setone > "$work/out" 2>&1 || { cat "$work/out" >&2; fail 'set'; }
grep -q 'set (setone): surface=kitchen render=software gateway-port=9445 features=tv,room-lights,doorbell orientation=portrait$' "$work/out" || fail 'set summary'
case "$(running)" in *'--doorbell backend=software') ;; *) fail 'set did not take the call away' ;; esac
sh /var/lib/rupert-surface-unit-backup-setone/restore.sh; [ "$(state)" = "$before" ] || fail 'set restore'
appliance; sed 's/9445/9444/' "$work/stage-unit.json" > "$work/x" && mv "$work/x" "$work/stage-unit.json"; make_stage with-runtime
refuses 'a set manifest for another gateway' sh "$install" "$stage" setother
appliance; make_stage
refuses 'a set manifest on a runtime that cannot list its features' sh "$install" "$stage" setold
rm -f "$work/stage-unit.json"

# 9. Orientation: a manifest's is its pack's, and the restarted session holds the panel there.
appliance; printf '{"version": 1, "surface": "kitchen", "render": "software", "orientation": "landscape", "gateway": {"host": "gateway.test", "port": 9445, "server_name": "gateway.test"}, "features": ["tv", "room-lights", "doorbell", "doorbell-call"]}\n' > "$work/stage-unit.json"
make_stage with-runtime
refuses 'an orientation that is not the pack'"'"'s' sh "$install" "$stage" sideways
grep -q "orientation is not its pack's" "$work/out" || fail 'the orientation refusal is not named'
sed 's/"landscape"/"portrait"/' "$work/stage-unit.json" > "$work/x" && mv "$work/x" "$work/stage-unit.json"; make_stage with-runtime
mkdir -p /run/rupert-surface
sh "$install" "$stage" upright > "$work/out" 2>&1 || { cat "$work/out" >&2; fail 'set with the pack orientation'; }
grep -qx 'panel transform: normal (held by the session)' "$work/out" || { cat "$work/out" >&2; fail 'the held transform is not reported'; }
[ "$(sed -n 's/^rotate = //p' /run/rupert-surface/phoc.ini)" = normal ] && grep -qx 'drm-panel-orientation = false' /run/rupert-surface/phoc.ini || fail 'the session did not hold the panel'
rm -rf /run/rupert-surface "$work/stage-unit.json"

rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-surface-unit-backup-* /etc/systemd/system/rupert-surface-unit-* "$work"
echo 'tablet unit manifest installer sandbox: OK'
