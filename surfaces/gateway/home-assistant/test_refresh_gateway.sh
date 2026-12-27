#!/bin/sh
# Runs refresh_gateway.sh and the restore script it writes against a fake gateway host: the
# existing gateway and, where a case says so, a room instance unit as install_room_instance.sh
# writes it (marker line, its own ExecStart). systemctl and journalctl are stubs answering from
# files; each gateway's port is a real listener on loopback. For a throwaway container only: it
# must be root, it creates /opt/rupert-gateway, and it refuses to run where that already exists.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
[ ! -e /opt/rupert-gateway ] || { echo 'refusing: /opt/rupert-gateway exists; this is not a throwaway container' >&2; exit 2; }
for f in /etc/systemd/system/rupert-gateway-kitchen.service /etc/systemd/system/rupert-gateway-renew.service; do
    [ ! -e "$f" ] || { echo "refusing: $f exists; this is not a throwaway container" >&2; exit 2; }
done
id gw >/dev/null 2>&1 || adduser -D gw
export PYTHONDONTWRITEBYTECODE=1
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs" "$work/u"; : > "$calls"
dropins=/etc/systemd/system/rupert-gateway.service.d
kunit=/etc/systemd/system/rupert-gateway-kitchen.service
lighting='/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface lo --port 9443 --rupertlife-config /etc/rupert-gateway/adapter.json --rupertlife-cache /var/lib/rupert-gateway-cache/display.json --home-assistant-config /etc/rupert-gateway/lights.json --light-ledger /var/lib/rupert-gateway-cache/light-actions.sqlite3'
full="$lighting --tv-config /etc/rupert-gateway/tv.json --light-group bedroom --light-group-entity light.rupert_bedroom_lamps"
# The kitchen instance's command as the room installer writes it, before its own options.
kitchen_base='/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway-kitchen/devices.json --interface /etc/rupert-gateway-kitchen/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface lo --port 9445 --home-assistant-config /etc/rupert-gateway-kitchen/lights.json --light-ledger /var/lib/rupert-gateway-kitchen-cache/light-actions.sqlite3 --tv-config /etc/rupert-gateway-kitchen/tv.json'
listening_line='{"event": "gateway_listening", "adapter": "mock-only"}'
lamp_line='{"event":"light_trace","stage":"ha_state_read","utc":"x","mono_ms":1,"control":"bedroom_left","observed":true,"available":true}'
bell_line='{"event":"doorbell_trace","stage":"available","utc":"x","mono_ms":1,"available":true}'
# Each gateway is a directory under $work/u: restarts, and flags down, fails (down after the
# next restart), looping (systemd keeps restarting it), changed (another command after the
# next restart), journal (what the new process logs after a restart, in journal-next).
cat > "$stubs/systemctl" <<STUB
#!/bin/sh
U=$work/u
command() {  # the bedroom from its drop-ins (a file here); an instance from its own unit file
    if [ -e \$U/\$1/now-other ]; then printf '/usr/bin/python3 -u /opt/rupert-gateway/server.py --port 1'
    elif [ "\$1" = rupert-gateway ]; then cat $work/running
    else sed -n 's/^ExecStart=//p' /etc/systemd/system/\$1.service; fi
}
case "\$*" in
 'show rupert-gateway -p User --value') cat $work/user ;;
 'show '*' -p ExecStart --value') printf '{ path=/usr/bin/python3 ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n' "\$(command \$2)" ;;
 'show '*' -p NRestarts --value') n=\$(cat \$U/\$2/restarts); echo "\$n"; [ ! -e \$U/\$2/looping ] || echo \$((n + 1)) > \$U/\$2/restarts ;;
 'is-active --quiet '*) [ -d \$U/\$3 ] && [ ! -e \$U/\$3/down ] ;;
 'restart rupert-gateway') echo "systemctl \$*" >> $calls
   # PartOf: every instance that is running restarts with the existing gateway.
   for d in \$U/*; do
     [ ! -e \$d/fails ] || : > \$d/down
     [ ! -e \$d/changed ] || : > \$d/now-other
     cp \$d/journal-next \$d/journal
   done ;;
 *) echo "systemctl \$*" >> $calls ;;
esac
STUB
cat > "$stubs/journalctl" <<STUB
#!/bin/sh
[ "\$1" = -u ] && cat $work/u/\$2/journal
STUB
printf '#!/bin/sh\necho "systemd-run $*" >> %s\n' "$calls" > "$stubs/systemd-run"
chmod +x "$stubs"/*
export PATH="$stubs:$PATH" RUPERT_WAIT=4
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/refresh_gateway.sh" > "$work/refresh.sh"; grep -q "$work/model" "$work/refresh.sh"
fail() { echo "FAIL: $1" >&2; exit 1; }
# Each gateway's port: a real listener on loopback, as the gateway would be.
cat > "$work/listener.py" <<'PY'
import socket,sys,time
s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',int(sys.argv[1])));s.listen(8)
while True:
    c,_=s.accept();c.close()
PY
python3 "$work/listener.py" 9443 & l9443=$!
python3 "$work/listener.py" 9445 & l9445=$!
trap 'kill $l9443 $l9445 2>/dev/null || true' EXIT
sleep 1
state() { (cd / && for f in opt/rupert-gateway/protocol_validators.py opt/rupert-gateway/room.py opt/rupert-gateway/server.py opt/rupert-gateway/light_groups.py opt/rupert-gateway/room_lights.py opt/rupert-gateway/doorbell.py opt/rupert-gateway/doorbell_call.py opt/rupert-gateway/tv.py opt/rupert-gateway/lighting.py opt/rupert-gateway/light_actions.py opt/rupert-gateway/light_trace.py; do
    if [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done
    if [ -e opt/rupert-gateway/capabilities ]; then stat -c '%n %U %G %a' opt/rupert-gateway/capabilities; ls -A opt/rupert-gateway/capabilities; sha256sum opt/rupert-gateway/capabilities/*.py 2>/dev/null || true; else echo 'absent  opt/rupert-gateway/capabilities'; fi
    ls opt/rupert-gateway | grep before- || true
    for f in etc/systemd/system/rupert-gateway.service.d/* etc/systemd/system/rupert-gateway-*.service; do [ ! -e "$f" ] || sha256sum "$f"; done); }
forget() { rm -rf /opt/rupert-gateway/before-refresh-abc1234 /opt/rupert-gateway/before-refresh-second; }
gateway() {  # $1 = unit, $2 = what its process logs after a restart
    rm -rf "${work:?}/u/$1"; mkdir "$work/u/$1"; echo 0 > "$work/u/$1/restarts"
    printf '%s\n' "$2" > "$work/u/$1/journal-next"; : > "$work/u/$1/journal"
}
host() {  # a fresh fake gateway host running lamps, the TV and the room entity, on older code
    rm -rf /opt/rupert-gateway "$dropins" /etc/systemd/system/rupert-gateway-*.service "${work:?}/u"; mkdir "$work/u"
    mkdir -p /opt/rupert-gateway "$dropins"
    # Working code, marked as the older build by a last line.
    for f in server.py light_groups.py tv.py; do cp "$here/../$f" "/opt/rupert-gateway/$f"; echo "# the $f that was running" >> "/opt/rupert-gateway/$f"; done
    # The generated validators, as a gateway refreshed with them has them (case 12: one without).
    for f in protocol_validators.py room.py lighting.py light_actions.py light_trace.py network.py; do cp "$here/../$f" "/opt/rupert-gateway/$f"; done
    # The capability registry the gateway imports (case 14: a gateway without it yet).
    mkdir -m755 /opt/rupert-gateway/capabilities; for f in $caps; do cp "$here/../$f" "/opt/rupert-gateway/$f"; done
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$full" > "$dropins/zzz-light-group_light-room.conf"
    echo gw > "$work/user"; printf '%s' "$full" > "$work/running"; : > "$calls"
    gateway rupert-gateway "$listening_line
$lamp_line"
}
instance() {  # $1 = the kitchen instance's own options, as the room installer wrote its unit
    printf '# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove kitchen\n[Unit]\nPartOf=rupert-gateway.service\n[Service]\nUser=gw\nExecStart=%s %s\n' "$kitchen_base" "$1" > "$kunit"
    # What a working instance of that kind logs: lamp reads unless room lights, the doorbell's subscription.
    log=$listening_line
    case " $1 " in *' --room-lights '*) ;; *) log="$log
$lamp_line" ;; esac
    case " $1 " in *' --doorbell '*) log="$log
$bell_line" ;; esac
    gateway rupert-gateway-kitchen "$log"
}
current() { for f in "$@"; do cp "$here/../$f" "/opt/rupert-gateway/$f"; done; }   # modules already installed
caps='capabilities/__init__.py capabilities/transport.py capabilities/lights.py capabilities/light_groups.py capabilities/room_lights.py capabilities/tv.py capabilities/rupertlife.py capabilities/doorbell.py capabilities/tv_text.py capabilities/tv_titles.py capabilities/comms.py capabilities/home_data.py capabilities/groceries.py capabilities/house.py capabilities/scene_save.py capabilities/recipes.py'
stage=$work/stage
staging() {  # $@ = the files this bundle carries (a capability as capabilities/NAME.py)
    rm -rf "${work:?}/stage"; mkdir "$stage"
    for f in "$@"; do mkdir -p "$stage/$(dirname "$f")"; cp "$here/../$f" "$stage/$f"; done
    (cd "$stage" && sha256sum "$@" > SHA256SUMS)
}
resum() { (cd "$stage" && sha256sum $(find . -type f ! -name SHA256SUMS | sed 's#^[.]/##' | LC_ALL=C sort) > SHA256SUMS); }
refresh() { sh "$work/refresh.sh" "$@"; }

# 1. Healthy: the three staged files replace the installed ones, nothing else changes, the
#    rollback is armed before the restart and stopped only after the gateway stayed up.
host; staging server.py light_groups.py tv.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "healthy refresh not kept: $out"
echo "$out" | grep -q '^KEPT' || fail 'no KEPT line'
for f in server.py light_groups.py tv.py; do cmp -s "$stage/$f" "/opt/rupert-gateway/$f" || fail "$f not installed"; done
cmp -s "$here/../lighting.py" /opt/rupert-gateway/lighting.py || fail 'touched a file it does not own'
[ ! -e /opt/rupert-gateway/__pycache__ ] || fail 'left a bytecode cache in the code directory'
backup=/opt/rupert-gateway/before-refresh-abc1234
[ "$(tail -n1 "$backup/tv.py")" = '# the tv.py that was running' ] || fail 'tv.py not backed up'
[ "$(tr '\n' ' ' < "$backup/files")" = 'light_groups.py tv.py server.py ' ] || fail "file list: $(cat "$backup/files")"
[ "$(stat -c %a "$backup/restore.sh")" = 700 ] || fail 'restore mode'
arm=$(grep -n 'systemd-run --unit=rupert-gateway-refresh-abc1234-rollback --on-active=300s' "$calls" | cut -d: -f1)
restart=$(grep -n 'systemctl restart rupert-gateway' "$calls" | head -n1 | cut -d: -f1)
keep=$(grep -n 'systemctl stop rupert-gateway-refresh-abc1234-rollback.timer' "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ -n "$restart" ] && [ "$arm" -lt "$restart" ] || fail 'rollback not armed before the restart'
[ -n "$keep" ] && [ "$restart" -lt "$keep" ] || fail 'rollback not stopped after the restart'
if grep -q 'daemon-reload' "$calls"; then fail 'reloaded systemd though no unit changed'; fi
# 2. Restore returns exactly the previous files.
sh "$backup/restore.sh"; forget
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'

# 3. Only what is staged and different is replaced; a second label is kept apart.
host; staging light_groups.py; before=$(state)
refresh "$stage" abc1234 >/dev/null || fail 'refused one staged file'
[ "$(tail -n1 /opt/rupert-gateway/server.py)" = '# the server.py that was running' ] || fail 'replaced a file that was not staged'
[ "$(tr '\n' ' ' < /opt/rupert-gateway/before-refresh-abc1234/files)" = 'light_groups.py ' ] || fail 'backed up more than it replaced'
staging server.py light_groups.py tv.py
refresh "$stage" second >/dev/null || fail 'refused a second refresh'
[ "$(tr '\n' ' ' < /opt/rupert-gateway/before-refresh-second/files)" = 'tv.py server.py ' ] || fail 'second refresh replaced a file that was already current'
sh /opt/rupert-gateway/before-refresh-second/restore.sh; sh /opt/rupert-gateway/before-refresh-abc1234/restore.sh; forget
[ "$(state)" = "$before" ] || fail 'reverse-order restores did not return the first state'

# 4. A gateway that does not come up, that systemd has to keep restarting, that comes back
#    running a different command, or whose log does not show it working, is NOT KEPT, and the
#    previous files are put back at once (the armed rollback is then stopped).
not_kept() {  # $1 = description; the gateway is set up already
    if out=$(refresh "$stage" abc1234 2>&1); then fail "kept a gateway that $1"; fi
    echo "$out" | grep -q '^NOT KEPT' || fail "no NOT KEPT line when $1: $out"
    echo "$out" | grep -q '^ROLLED BACK' || fail "not rolled back when $1: $out"
    [ -x /opt/rupert-gateway/before-refresh-abc1234/restore.sh ] || fail "the backup was not kept when $1"
    forget; [ "$(state)" = "$before" ] || fail "the previous files are not back when $1"
    restored=$(grep -n 'systemctl restart rupert-gateway' "$calls" | sed -n 2p | cut -d: -f1)
    stopped=$(grep -n 'rollback.timer' "$calls" | cut -d: -f1)
    [ -n "$restored" ] && [ -n "$stopped" ] && [ "$restored" -lt "$stopped" ] || fail "the restore did not run before the rollback was stopped when $1"
}
for trouble in fails looping changed; do
    host; staging server.py light_groups.py tv.py; before=$(state); : > "$work/u/rupert-gateway/$trouble"
    not_kept "the gateway $trouble"
done
host; staging server.py light_groups.py tv.py; before=$(state); echo "$lamp_line" > "$work/u/rupert-gateway/journal-next"
not_kept 'the gateway never logs that it is listening'
echo "$out" | grep -q 'rupert-gateway did not work with the refreshed code: it never logged that it was listening' || fail "the reason: $out"
host; staging server.py light_groups.py tv.py; before=$(state); echo "$listening_line" > "$work/u/rupert-gateway/journal-next"
not_kept 'no lamp read succeeds'
host; staging server.py light_groups.py tv.py; before=$(state)
printf '%s\n%s\n%s\n' "$listening_line" "$lamp_line" '{"event":"tv_trace","stage":"state_error","error":"http","http_status":401}' > "$work/u/rupert-gateway/journal-next"
not_kept 'Home Assistant refuses its token'
echo "$out" | grep -q '401 or 403' || fail "the reason for a refused token: $out"
host; staging server.py light_groups.py tv.py; before=$(state); kill $l9443; wait $l9443 2>/dev/null || true
not_kept 'nothing listens on its port'
python3 "$work/listener.py" 9443 & l9443=$!; sleep 1

# 5. The restore script refuses to run from anywhere else, and a file list it did not write.
host; staging server.py light_groups.py tv.py; refresh "$stage" abc1234 >/dev/null
cp -R /opt/rupert-gateway/before-refresh-abc1234 "$work/elsewhere"; : > "$calls"
if sh "$work/elsewhere/restore.sh" >/dev/null 2>&1; then fail 'restore ran outside its backup directory'; fi
[ ! -s "$calls" ] || fail 'misplaced restore touched services'
echo renew_certificate.py >> /opt/rupert-gateway/before-refresh-abc1234/files
if sh /opt/rupert-gateway/before-refresh-abc1234/restore.sh >/dev/null 2>&1; then fail 'restore took a file name it does not own'; fi
rm -rf "$work/elsewhere"

# 6. Every refusal leaves nothing behind and restarts nothing.
refuses() {  # $1 = description; remaining = arguments after the staging directory
    what=$1; shift; before=$(state); : > "$calls"
    if refresh "$stage" "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
}
all() { staging server.py light_groups.py tv.py; }
host; all;                                                                 refuses 'no label'
for bad in ABC 'a b' 'a/b' '../x' -a a- 'a;b' abcdefghijklmnopqrstuvwxyz ''; do
    host; all;                                                             refuses "label '$bad'" "$bad"
done
host; all; echo '# tampered' >> "$stage/tv.py";                            refuses 'checksum mismatch' abc1234
host; all; echo 'syntax error (' >> "$stage/server.py"; resum;             refuses 'code that does not import' abc1234
host; all; echo 'syntax error (' >> "$stage/tv.py"; resum;                 refuses 'a TV module that does not import' abc1234
host; all; echo 'syntax error (' >> "$stage/light_groups.py"; resum;       refuses 'a room module that does not import' abc1234
host; all; sed -i 's/--light-group-entity/--light-room-entity/' "$stage/server.py"; resum; refuses 'a server.py older than the running command' abc1234
host; all; sed -i "s/'--tv-config'/'--television-config'/" "$stage/server.py"; resum;      refuses 'a server.py without the TV option' abc1234
host; staging light_groups.py; sed -i "s/if kind=='power':return type(value) is bool/pass/" "$stage/light_groups.py"; resum; refuses 'a room module without room power under a gateway that offers it' abc1234
host; all; for f in server.py light_groups.py tv.py; do cp "$stage/$f" "/opt/rupert-gateway/$f"; done; refuses 'code that is already installed' abc1234
host; all; printf '/usr/bin/python3 -u /opt/other/server.py --port 1' > "$work/running"; refuses 'another service command' abc1234
host; all; rm /opt/rupert-gateway/lighting.py;                             refuses 'a gateway with a module missing' abc1234
host; all; echo root > "$work/user";                                       refuses 'a gateway running as root' abc1234
host; all; mkdir /opt/rupert-gateway/before-refresh-abc1234;               refuses 'an existing backup with this label' abc1234
host; all; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model";    refuses 'another host model' abc1234
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
# 7. The two lighting modules under the others are carried when they are staged and differ:
#    replaced before the modules that import them, backed up, and put back by the restore.
host; for f in light_actions.py light_trace.py; do echo "# the $f that was running" >> "/opt/rupert-gateway/$f"; done
staging light_trace.py light_actions.py light_groups.py tv.py server.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh with the lighting modules not kept: $out"
for f in light_trace.py light_actions.py light_groups.py tv.py server.py; do cmp -s "$stage/$f" "/opt/rupert-gateway/$f" || fail "$f not installed"; done
cmp -s "$here/../lighting.py" /opt/rupert-gateway/lighting.py || fail 'touched lighting.py'
[ "$(tr '\n' ' ' < /opt/rupert-gateway/before-refresh-abc1234/files)" = 'light_trace.py light_actions.py light_groups.py tv.py server.py ' ] || fail "file list with the lighting modules: $(cat /opt/rupert-gateway/before-refresh-abc1234/files)"
[ "$(tail -n1 /opt/rupert-gateway/before-refresh-abc1234/light_actions.py)" = '# the light_actions.py that was running' ] || fail 'light_actions.py not backed up'
sh /opt/rupert-gateway/before-refresh-abc1234/restore.sh; forget
[ "$(state)" = "$before" ] || fail 'restore did not return the lighting modules'
host; staging light_actions.py; echo 'syntax error (' >> "$stage/light_actions.py"; resum; refuses 'a lighting module that does not import' abc1234
host; staging light_actions.py; cp "$stage/light_actions.py" /opt/rupert-gateway/light_actions.py; refuses 'a lighting module that is already installed' abc1234
# A module the gateway does not have is not added by a refresh.
host; rm /opt/rupert-gateway/tv.py; printf '%s' "$lighting --light-group bedroom" > "$work/running"; all
refresh "$stage" abc1234 >/dev/null || fail 'refused a gateway without the TV adapter'
[ ! -e /opt/rupert-gateway/tv.py ] || fail 'added a module the gateway did not have'

# 8. room_lights.py (room-lights-v1), the one module a refresh adds where none is installed:
#    root-owned, mode 644, in import order with the modules it replaces, and removed again by
#    the restore. Installed already and different, it is replaced and put back like the others.
backup=/opt/rupert-gateway/before-refresh-abc1234
host; staging light_groups.py room_lights.py server.py; before=$(state)
[ ! -e /opt/rupert-gateway/room_lights.py ] || fail 'the fake host already had room_lights.py'
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding room_lights.py not kept: $out"
echo "$out" | grep -q '^Refreshed: light_groups.py room_lights.py server.py\.' || fail "what was refreshed, in order: $out"
cmp -s "$stage/room_lights.py" /opt/rupert-gateway/room_lights.py || fail 'room_lights.py not installed'
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/room_lights.py)" = 'root root 644' ] || fail 'room_lights.py owner or mode'
[ "$(tr '\n' ' ' < "$backup/files")" = 'light_groups.py server.py ' ] || fail "file list when adding: $(cat "$backup/files")"
[ "$(cat "$backup/added")" = room_lights.py ] || fail "added list: $(cat "$backup/added")"
[ ! -e "$backup/room_lights.py" ] || fail 'backed up a file that was not there'
sh "$backup/restore.sh"; forget
[ "$(state)" = "$before" ] || fail 'restore did not remove the added room_lights.py'
host; staging room_lights.py; before=$(state)
refresh "$stage" abc1234 >/dev/null || fail 'refused room_lights.py alone'
[ ! -s "$backup/files" ] && [ "$(cat "$backup/added")" = room_lights.py ] || fail 'room_lights.py alone: replaced something else'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore after room_lights.py alone'
host; cp "$here/../room_lights.py" /opt/rupert-gateway/; echo '# the room_lights.py that was running' >> /opt/rupert-gateway/room_lights.py
staging room_lights.py; before=$(state)
refresh "$stage" abc1234 >/dev/null || fail 'refused a newer room_lights.py'
[ "$(cat "$backup/files")" = room_lights.py ] && [ ! -s "$backup/added" ] || fail 'a newer room_lights.py was not a replacement'
[ "$(tail -n1 "$backup/room_lights.py")" = '# the room_lights.py that was running' ] || fail 'room_lights.py not backed up'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore did not put back room_lights.py'
host; staging room_lights.py; cp "$stage/room_lights.py" /opt/rupert-gateway/;      refuses 'a room-lights module that is already installed' abc1234
host; staging room_lights.py; echo 'syntax error (' >> "$stage/room_lights.py"; resum; refuses 'a room-lights module that does not import' abc1234
host; staging room_lights.py server.py; sed -i '/  room_lights.py$/d' "$stage/SHA256SUMS"; refuses 'room_lights.py not named in the checksums' abc1234
#    The instance that runs room lights is a real instance unit, not the existing gateway.
host; instance '--room-lights /etc/rupert-gateway-kitchen/room-lights.json'; staging server.py
                                                                            refuses 'an instance running room lights without room_lights.py' abc1234
host; instance '--room-lights /etc/rupert-gateway-kitchen/room-lights.json'; staging room_lights.py server.py
sed -i "s/'--room-lights'/'--room-light-file'/" "$stage/server.py"; resum;  refuses 'a server.py without the room-lights option of an instance' abc1234
#    The restore removes nothing but room_lights.py.
host; staging room_lights.py; refresh "$stage" abc1234 >/dev/null; echo lighting.py >> "$backup/added"
if sh "$backup/restore.sh" >/dev/null 2>&1; then fail 'restore removed a file name it does not own'; fi
[ -e /opt/rupert-gateway/lighting.py ] || fail 'restore removed lighting.py'

# 9. doorbell.py (doorbell-v1) is added the same way, and is the only other module that is: in
#    import order, root-owned, mode 644, removed again by the restore; installed already and
#    different, it is replaced and put back like the others.
host; staging room_lights.py doorbell.py server.py; before=$(state)
[ ! -e /opt/rupert-gateway/doorbell.py ] || fail 'the fake host already had doorbell.py'
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding doorbell.py not kept: $out"
echo "$out" | grep -q '^Refreshed: room_lights.py doorbell.py server.py\.' || fail "what was refreshed with the doorbell, in order: $out"
cmp -s "$stage/doorbell.py" /opt/rupert-gateway/doorbell.py || fail 'doorbell.py not installed'
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/doorbell.py)" = 'root root 644' ] || fail 'doorbell.py owner or mode'
[ "$(tr '\n' ' ' < "$backup/added")" = 'room_lights.py doorbell.py ' ] || fail "added list with the doorbell: $(cat "$backup/added")"
[ "$(cat "$backup/files")" = server.py ] || fail "file list with the doorbell: $(cat "$backup/files")"
sh "$backup/restore.sh"; forget
[ "$(state)" = "$before" ] || fail 'restore did not remove the added doorbell.py'
host; staging doorbell.py; before=$(state)
refresh "$stage" abc1234 >/dev/null || fail 'refused doorbell.py alone'
[ ! -s "$backup/files" ] && [ "$(cat "$backup/added")" = doorbell.py ] || fail 'doorbell.py alone: replaced something else'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore after doorbell.py alone'
host; cp "$here/../doorbell.py" /opt/rupert-gateway/; echo '# the doorbell.py that was running' >> /opt/rupert-gateway/doorbell.py
staging doorbell.py; before=$(state)
refresh "$stage" abc1234 >/dev/null || fail 'refused a newer doorbell.py'
[ "$(cat "$backup/files")" = doorbell.py ] && [ ! -s "$backup/added" ] || fail 'a newer doorbell.py was not a replacement'
[ "$(tail -n1 "$backup/doorbell.py")" = '# the doorbell.py that was running' ] || fail 'doorbell.py not backed up'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore did not put back doorbell.py'
host; staging doorbell.py; cp "$stage/doorbell.py" /opt/rupert-gateway/;           refuses 'a doorbell module that is already installed' abc1234
host; staging doorbell.py; echo 'syntax error (' >> "$stage/doorbell.py"; resum;      refuses 'a doorbell module that does not import' abc1234
host; staging doorbell.py server.py; sed -i '/  doorbell.py$/d' "$stage/SHA256SUMS"; refuses 'doorbell.py not named in the checksums' abc1234
host; instance '--doorbell /etc/rupert-gateway-kitchen/doorbell.json'; staging server.py
                                                                            refuses 'an instance running the doorbell without doorbell.py' abc1234
host; instance '--doorbell /etc/rupert-gateway-kitchen/doorbell.json'; staging doorbell.py doorbell_call.py server.py
sed -i "s/'--doorbell'/'--door-bell'/" "$stage/server.py"; resum;           refuses 'a server.py without the doorbell option of an instance' abc1234
# 10. doorbell_call.py (doorbell-call-v1) is added the same way, after doorbell.py; a gateway
#     running the doorbell is never left without it.
host; staging room_lights.py doorbell.py doorbell_call.py server.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding doorbell_call.py not kept: $out"
echo "$out" | grep -q '^Refreshed: room_lights.py doorbell.py doorbell_call.py server.py\.' || fail "what was refreshed with the call, in order: $out"
cmp -s "$stage/doorbell_call.py" /opt/rupert-gateway/doorbell_call.py || fail 'doorbell_call.py not installed'
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/doorbell_call.py)" = 'root root 644' ] || fail 'doorbell_call.py owner or mode'
[ "$(tr '\n' ' ' < "$backup/added")" = 'room_lights.py doorbell.py doorbell_call.py ' ] || fail "added list with the call: $(cat "$backup/added")"
sh "$backup/restore.sh"; forget
[ "$(state)" = "$before" ] || fail 'restore did not remove the added doorbell_call.py'
host; instance '--doorbell /etc/rupert-gateway-kitchen/doorbell.json'; current doorbell.py
staging server.py;                                                          refuses 'a doorbell instance left without doorbell_call.py' abc1234
host; instance '--doorbell /etc/rupert-gateway-kitchen/doorbell.json'; current doorbell.py
staging doorbell_call.py server.py; refresh "$stage" abc1234 >/dev/null || fail 'refused the call beside an installed doorbell'
[ "$(cat "$backup/added")" = doorbell_call.py ] || fail "added for the call: $(cat "$backup/added")"
sh "$backup/restore.sh"; forget
host; staging doorbell_call.py; echo 'syntax error (' >> "$stage/doorbell_call.py"; resum;  refuses 'a call module that does not import' abc1234
#    Still no other module is ever added, and the restore removes nothing but the three.
host; staging doorbell.py rupertlife.py; refresh "$stage" abc1234 >/dev/null || fail 'refused doorbell.py beside a module it does not carry'
[ ! -e /opt/rupert-gateway/rupertlife.py ] || fail 'added rupertlife.py'
echo lighting.py >> "$backup/added"
if sh "$backup/restore.sh" >/dev/null 2>&1; then fail 'restore removed a file name it does not own'; fi
[ -e /opt/rupert-gateway/lighting.py ] || fail 'restore removed lighting.py'

# 11. Every room instance is checked and watched, here the kitchen as the room
#     installer writes it: room lights, the TV with its opt-in key, and the doorbell.
kitchen='--tv-extra-keys rewind --room-lights /etc/rupert-gateway-kitchen/room-lights.json --doorbell /etc/rupert-gateway-kitchen/doorbell.json'
kitchen_host() { host; instance "$kitchen"; current room_lights.py doorbell.py doorbell_call.py; staging server.py light_groups.py tv.py; before=$(state); }
kitchen_host
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh with a kitchen instance not kept: $out"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line with a kitchen instance: $out"
echo "$out" | grep -q 'rupert-gateway rupert-gateway-kitchen' || fail "the kitchen was not watched: $out"
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore with a kitchen instance'
#     The kitchen failing in any way is NOT KEPT, though the existing gateway is fine.
for trouble in fails looping changed; do
    kitchen_host; : > "$work/u/rupert-gateway-kitchen/$trouble"
    not_kept "the kitchen $trouble"
    echo "$out" | grep -q '^NOT KEPT. rupert-gateway-kitchen did not work' || fail "the kitchen not named when it $trouble: $out"
done
kitchen_host; echo "$listening_line" > "$work/u/rupert-gateway-kitchen/journal-next"
not_kept 'the kitchen doorbell never subscribes'
echo "$out" | grep -q 'the doorbell did not subscribe' || fail "the reason for the doorbell: $out"
kitchen_host; printf '%s\n%s\n%s\n' "$listening_line" '{"event":"doorbell_trace","stage":"reconnect_wait","error":"http","http_status":403}' "$bell_line" > "$work/u/rupert-gateway-kitchen/journal-next"
not_kept 'Home Assistant refuses the kitchen token'
kitchen_host; kill $l9445; wait $l9445 2>/dev/null || true
not_kept 'the kitchen is not listening'
python3 "$work/listener.py" 9445 & l9445=$!; sleep 1
#     A kitchen with the lamps of the bedroom kind needs a lamp read; room lights do not.
host; instance ''; staging server.py light_groups.py tv.py; before=$(state); echo "$listening_line" > "$work/u/rupert-gateway-kitchen/journal-next"
not_kept 'the kitchen lamps never read'
host; instance '--room-lights /etc/rupert-gateway-kitchen/room-lights.json'; current room_lights.py; staging server.py light_groups.py tv.py; before=$(state)
echo "$listening_line" > "$work/u/rupert-gateway-kitchen/journal-next"
refresh "$stage" abc1234 >/dev/null || fail 'a room-lights kitchen needed a lamp read'
forget
#     An instance whose option the staged server.py does not know is refused before anything.
kitchen_host; sed -i "s/'--tv-extra-keys'/'--tv-more-keys'/" "$stage/server.py"; resum; refuses 'a server.py without an option only the kitchen runs with' abc1234
#     An instance unit not written by the room installer is not this refresh's, and the
#     certificate renewal unit is never taken for an instance.
host; instance "$kitchen"; sed -i 1d "$kunit"; printf '[Service]\nExecStart=/usr/bin/python3 /opt/rupert-gateway/renew_certificate.py\n' > /etc/systemd/system/rupert-gateway-renew.service
staging server.py light_groups.py tv.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refused beside units that are not instances: $out"
if echo "$out" | grep -q 'kitchen\|renew'; then fail "took a unit that is not an instance: $out"; fi
sh "$backup/restore.sh"; forget; rm -f /etc/systemd/system/rupert-gateway-renew.service
#     An instance that was not active before is named and not watched.
kitchen_host; : > "$work/u/rupert-gateway-kitchen/down"
out=$(refresh "$stage" abc1234 2>&1) || fail "an inactive instance stopped the refresh: $out"
echo "$out" | grep -q '^Not watched: rupert-gateway-kitchen was not active before the refresh' || fail "the inactive instance not named: $out"
sh "$backup/restore.sh"; forget

# 12. protocol_validators.py, the validators generated from protocol/schemas that server.py
#     imports, is added where a gateway does not have it yet (the Pi before the wiring): first
#     in import order, root-owned, mode 644, removed again by the restore. A server.py that
#     imports it is refused without it; a newer one replaces the installed one like any module.
pv_host() { host; rm /opt/rupert-gateway/protocol_validators.py; }
pv_host; staging server.py light_groups.py tv.py;                          refuses 'a server.py that needs the validators, without them' abc1234
pv_host; staging protocol_validators.py server.py light_groups.py tv.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding protocol_validators.py not kept: $out"
echo "$out" | grep -q '^Refreshed: protocol_validators.py light_groups.py tv.py server.py\.' || fail "what was refreshed with the validators, in order: $out"
cmp -s "$stage/protocol_validators.py" /opt/rupert-gateway/protocol_validators.py || fail 'protocol_validators.py not installed'
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/protocol_validators.py)" = 'root root 644' ] || fail 'protocol_validators.py owner or mode'
[ "$(cat "$backup/added")" = protocol_validators.py ] || fail "added list with the validators: $(cat "$backup/added")"
[ "$(tr '\n' ' ' < "$backup/files")" = 'light_groups.py tv.py server.py ' ] || fail "file list with the validators: $(cat "$backup/files")"
sh "$backup/restore.sh"; forget
[ "$(state)" = "$before" ] || fail 'restore did not remove the added protocol_validators.py'
pv_host; staging protocol_validators.py server.py; echo 'syntax error (' >> "$stage/protocol_validators.py"; resum; refuses 'validators that do not import' abc1234
pv_host; staging protocol_validators.py server.py; sed -i '/  protocol_validators.py$/d' "$stage/SHA256SUMS"; refuses 'protocol_validators.py not named in the checksums' abc1234
host; echo '# the protocol_validators.py that was running' >> /opt/rupert-gateway/protocol_validators.py; staging protocol_validators.py; before=$(state)
refresh "$stage" abc1234 >/dev/null || fail 'refused newer validators'
[ "$(cat "$backup/files")" = protocol_validators.py ] && [ ! -s "$backup/added" ] || fail 'newer validators were not a replacement'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore did not put back protocol_validators.py'

# 13. A gateway started from its room file (--room, room-v1): the refresh checks that the code as
#     it will be reads that file, and watches the gateway for what its room file says it has.
#     room.py is added where a gateway does not have it yet; a restore that would put back a
#     server.py that does not know --room while a room runs with it is refused.
kroom=/etc/rupert-gateway-kitchen
room_instance() {  # $1 = the room file's capabilities as JSON, $2 = what the instance logs
    rm -rf "$kroom"; mkdir -p "$kroom"; current doorbell.py doorbell_call.py room_lights.py
    printf '{"version":1,"room":"kitchen","state":"/var/lib/rupert-gateway-kitchen-cache","capabilities":%s}' "$1" > "$kroom/room.json"; chmod 644 "$kroom/room.json"
    printf '# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove kitchen\n[Unit]\nPartOf=rupert-gateway.service\n[Service]\nUser=gw\nExecStart=%s\n' \
        "/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials $kroom/devices.json --interface $kroom/interface.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface lo --port 9445 --room $kroom/room.json" > "$kunit"
    gateway rupert-gateway-kitchen "$2"
}
lamps_bell='{"lights":{"config":"lights.json"},"tv":{"config":"tv.json"},"doorbell":{"config":"doorbell.json"}}'
host; room_instance "$lamps_bell" "$listening_line
$lamp_line
$bell_line"; staging server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a room started from its room file was not kept: $out"
echo "$out" | grep -q '^KEPT. Every watched gateway (rupert-gateway rupert-gateway-kitchen)' || fail "the room instance not watched: $out"
sh "$backup/restore.sh"; forget
host; room_instance "$lamps_bell" "$listening_line
$lamp_line"; staging server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) && fail "kept a doorbell room (from its room file) that never subscribed: $out"
echo "$out" | grep -q '^NOT KEPT. rupert-gateway-kitchen did not work with the refreshed code: the doorbell did not subscribe' || fail "the doorbell of the room file not checked: $out"
forget
host; room_instance '{"room-lights":{"config":"lights.json","file":"room-lights.json"},"tv":{"config":"tv.json"}}' "$listening_line"
cp "$here/../examples/kitchen-room-lights.json" "$kroom/room-lights.json"; chmod 644 "$kroom/room-lights.json"; staging server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a room-lights room from its room file was not kept without lamp reads: $out"
sh "$backup/restore.sh"; forget
#     A room file the code as it will be does not take: refused before anything changes.
host; room_instance '{"lights":{"config":"lights.json"},"tv":{"config":"tv.json"},"garage":{"config":"garage.json"}}' "$listening_line"; staging server.py light_groups.py tv.py
refuses 'a room file the code does not take' abc1234
host; room_instance "$lamps_bell" "$listening_line"; chmod 666 "$kroom/room.json"; staging server.py light_groups.py tv.py
refuses 'a room file others may write' abc1234
#     room.py added where it is missing, and removed again by the restore.
host; rm /opt/rupert-gateway/room.py; staging server.py light_groups.py tv.py; refuses 'a server.py that needs room.py, without it' abc1234
host; rm /opt/rupert-gateway/room.py; staging room.py server.py light_groups.py tv.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding room.py not kept: $out"
echo "$out" | grep -q '^Refreshed: light_groups.py tv.py room.py server.py\.' || fail "what was refreshed with room.py, in order: $out"
[ "$(cat "$backup/added")" = room.py ] && [ "$(stat -c '%U %G %a' /opt/rupert-gateway/room.py)" = 'root root 644' ] || fail 'room.py not added'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore did not remove the added room.py'
#     The restore refuses a server.py that does not know --room while a room runs with it.
host; sed -i "s/'--room'/'--room-file'/" /opt/rupert-gateway/server.py; instance '--light-group kitchen --light-group-entity light.rupert_kitchen_lamps'
staging server.py light_groups.py tv.py
refresh "$stage" abc1234 >/dev/null 2>&1 || fail 'refused code that adds --room'
room_instance "$lamps_bell" "$listening_line"; after=$(state)
if sh "$backup/restore.sh" > "$work/restore.out" 2>&1; then fail 'restored a server.py that does not know --room while a room runs with it'; fi
grep -q 'refusing: rupert-gateway-kitchen runs with --room, which the previous server.py does not know' "$work/restore.out" || fail "the restore refusal: $(cat "$work/restore.out")"
[ "$(state)" = "$after" ] || fail 'a refused restore changed something'
instance '--light-group kitchen --light-group-entity light.rupert_kitchen_lamps'
sh "$backup/restore.sh" >/dev/null 2>&1 || fail 'the restore refused once the room was back on its options'
forget; rm -rf "$kroom"

# 14. The capability registry (capabilities/, one module per capability): added with the
#     server.py that imports it where a gateway does not have it yet, the directory root 755,
#     and removed again by the restore, directory and all; a capability that differs is
#     replaced on its own and put back by the restore; a server.py that needs it is refused
#     without it, and so is a capabilities directory that is a link.
host; rm -rf /opt/rupert-gateway/capabilities; staging server.py light_groups.py tv.py; refuses 'a server.py that needs the capability registry, without it' abc1234
host; rm -rf /opt/rupert-gateway/capabilities; staging $caps server.py light_groups.py tv.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding the capability registry not kept: $out"
echo "$out" | grep -q "^Refreshed: light_groups.py tv.py $caps server.py\\." || fail "what was refreshed with the registry, in order: $out"
[ "$(tr '\n' ' ' < "$backup/added")" = "$caps " ] && [ -e "$backup/added-directory" ] || fail "the registry not recorded as added: $(cat "$backup/added")"
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/capabilities)" = 'root root 755' ] || fail 'the capabilities directory owner or mode'
for f in $caps; do cmp -s "$stage/$f" "/opt/rupert-gateway/$f" && [ "$(stat -c '%U %G %a' "/opt/rupert-gateway/$f")" = 'root root 644' ] || fail "$f not added"; done
[ ! -e /opt/rupert-gateway/capabilities/__pycache__ ] || fail 'left a bytecode cache in the registry'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore did not remove the added registry'
host; echo '# the tv capability that was running' >> /opt/rupert-gateway/capabilities/tv.py; staging $caps; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh of one capability not kept: $out"
[ "$(cat "$backup/files")" = capabilities/tv.py ] && [ ! -s "$backup/added" ] && [ ! -e "$backup/added-directory" ] || fail "one capability not a replacement: $(cat "$backup/files")"
[ "$(tail -n1 "$backup/capabilities/tv.py")" = '# the tv capability that was running' ] || fail 'the capability not backed up'
sh "$backup/restore.sh"; forget; [ "$(state)" = "$before" ] || fail 'restore did not put back the capability'
host; mv /opt/rupert-gateway/capabilities "$work/caps-elsewhere"; ln -s "$work/caps-elsewhere" /opt/rupert-gateway/capabilities; staging $caps server.py light_groups.py tv.py
refuses 'a capabilities directory that is a link' abc1234
rm /opt/rupert-gateway/capabilities; rm -rf "$work/caps-elsewhere"

# 15. The existing gateway adopted as a room instance (install_room_instance.sh --adopt-existing):
#     its unit is the anchor, runs /bin/true and is not a gateway to check or watch, but it must
#     stay active; /bin/true without the anchor drop-in is refused as before.
anchored() {  # the anchor, and the kitchen instance as the room that runs
    host; printf '/bin/true' > "$work/running"
    printf '# Created by install_room_instance.sh --adopt-existing bedroom\n# room=bedroom\n[Service]\nExecStart=\nExecStart=/bin/true\n' > "$dropins/zzzz-room-instance-anchor.conf"
    gateway rupert-gateway ''
    instance '--light-group kitchen --light-group-entity light.rupert_kitchen_lamps'
}
anchored; staging server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a refresh with the anchor was not kept: $out"
echo "$out" | grep -q '^KEPT. Every watched gateway (rupert-gateway-kitchen)' || fail "the anchor watched as a gateway, or the room not: $out"
sh "$backup/restore.sh"; forget
anchored; : > "$work/u/rupert-gateway/fails"; staging server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) && fail "kept a refresh after which the anchor was not active: $out"
echo "$out" | grep -q '^NOT KEPT. rupert-gateway did not work with the refreshed code: it did not stay up' || fail "the anchor not checked: $out"
forget
anchored; rm "$dropins/zzzz-room-instance-anchor.conf"; staging server.py light_groups.py tv.py
refuses '/bin/true without the anchor drop-in' abc1234
rm -f "$dropins/zzzz-room-instance-anchor.conf"

# 16. The keyboard path to a TV (tv_text.py, tv-text-v1): added where it is missing, and removed
#     again by the restore; a gateway that runs with --tv-text is refused code without it, and
#     the module must import; it is kept only if the gateway still takes its keyboard file (it
#     logs tv_text on). A gateway given it in its room file (tv_text) is checked the same way.
text_line='{"event": "tv_text", "state": "on"}'
text_off='{"event": "tv_text", "state": "off", "reason": "no keyboard file"}'
texting() {  # the existing gateway on --tv-text; $1 = what it logs after a restart
    printf '%s --tv-text /etc/rupert-gateway/tvtext.json' "$full" > "$work/running"; gateway rupert-gateway "$1"
}
host; staging tv_text.py server.py light_groups.py tv.py; before=$(state)
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding tv_text.py not kept: $out"
echo "$out" | grep -q '^Refreshed: light_groups.py tv.py tv_text.py server.py\.' || fail "what was refreshed with tv_text.py, in order: $out"
[ "$(cat "$backup/added")" = tv_text.py ] && [ "$(stat -c '%U %G %a' /opt/rupert-gateway/tv_text.py)" = 'root root 644' ] || fail 'tv_text.py not added'
sh "$backup/restore.sh"; forget; [ ! -e /opt/rupert-gateway/tv_text.py ] || fail 'restore did not remove the added tv_text.py'
[ "$(state)" = "$before" ] || fail 'restore changed something else'
host; texting "$listening_line
$lamp_line
$text_line"; staging server.py light_groups.py
refuses 'a gateway on --tv-text without tv_text.py' abc1234
host; texting "$listening_line
$lamp_line
$text_line"; staging tv_text.py server.py light_groups.py
echo 'syntax error (' >> "$stage/tv_text.py"; resum; refuses 'a tv_text.py that does not import' abc1234
host; texting "$listening_line
$lamp_line
$text_line"; staging tv_text.py server.py light_groups.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a gateway on --tv-text not kept with tv_text.py staged: $out"
sh "$backup/restore.sh"; forget
host; texting "$listening_line
$lamp_line
$text_off"; staging tv_text.py server.py light_groups.py
out=$(refresh "$stage" abc1234 2>&1) && fail "kept a gateway on --tv-text whose keyboard path went off: $out"
echo "$out" | grep -q '^NOT KEPT. rupert-gateway did not work with the refreshed code: the keyboard path to the TV is off' || fail "the keyboard path not checked: $out"
forget
host; room_instance '{"lights":{"config":"lights.json"},"tv":{"config":"tv.json","tv_text":true}}' "$listening_line
$lamp_line
$text_line"; staging server.py light_groups.py tv.py
refuses 'a room file with tv_text, and code without tv_text.py' abc1234
host; room_instance '{"lights":{"config":"lights.json"},"tv":{"config":"tv.json","tv_text":true}}' "$listening_line
$lamp_line
$text_line"; staging tv_text.py server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a room with tv_text not kept with tv_text.py staged: $out"
sh "$backup/restore.sh"; forget; rm -rf "$kroom"

# 17. TV titles (tv-titles-v1; a stage carries the whole registry, as a bundle does, because the
#     staged capabilities/ is the package the check imports): the four modules, the capability and the reviewed launch table are
#     added where they are missing (the tv-titles directory with the table) and removed again by
#     the restore; a table the code does not take is refused; a gateway that runs with
#     --tv-titles is refused code without a piece of them, and is kept only if its helper
#     listener came up (it logs tv_titles listening). A room file with titles is checked the same.
titles='tv-titles/launch-table.json tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py'
titles_line='{"event": "tv_titles", "state": "listening"}'
titled() {  # the existing gateway on --tv-titles; $1 = what it logs after a restart
    printf '%s --tv-titles /etc/rupert-gateway/tvtitles.json --tv-titles-state /var/lib/rupert-gateway-cache/tv-titles.json' "$full" > "$work/running"; gateway rupert-gateway "$1"
}
untitled() { rm -f /opt/rupert-gateway/capabilities/tv_titles.py; }      # a host from before the titles: the registry module is not there yet
host; untitled; staging $titles $caps server.py; before=$(state)
[ ! -e /opt/rupert-gateway/tv-titles ] && [ ! -e /opt/rupert-gateway/tv_titles.py ] || fail 'the fake host already had the titles'
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh adding the titles not kept: $out"
echo "$out" | grep -q "^Refreshed: $titles capabilities/tv_titles.py server.py\\." || fail "what was refreshed with the titles, in order: $out"
[ "$(tr '\n' ' ' < "$backup/added")" = "$titles capabilities/tv_titles.py " ] || fail "the titles not listed as added: $(cat "$backup/added")"
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/tv-titles)" = 'root root 755' ] && [ "$(stat -c '%U %G %a' /opt/rupert-gateway/tv-titles/launch-table.json)" = 'root root 644' ] || fail 'the launch table or its directory: owner or mode'
cmp -s "$here/../tv-titles/launch-table.json" /opt/rupert-gateway/tv-titles/launch-table.json || fail 'the launch table not installed'
for f in tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py capabilities/tv_titles.py; do [ "$(stat -c '%U %G %a' "/opt/rupert-gateway/$f")" = 'root root 644' ] || fail "$f not added"; done
sh "$backup/restore.sh"; forget
for f in tv-titles tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py capabilities/tv_titles.py; do [ ! -e "/opt/rupert-gateway/$f" ] || fail "restore did not remove the added $f"; done
[ "$(state)" = "$before" ] || fail 'restore after the titles changed something else'
# Another source of titles beside catalogue.py goes with them, right after it, and is removed again by the restore; a
# name that is not one is refused.
host; untitled; staging $titles $caps server.py; before=$(state)
printf 'from catalogue import Sample as Source\n' > "$stage/catalogue_shelf.py"; resum
out=$(refresh "$stage" abc1234 2>&1) || fail "another source of titles not kept: $out"
echo "$out" | grep -q '^Refreshed: tv-titles/launch-table.json tv_launch.py catalogue.py catalogue_shelf.py tv_helper_endpoint.py' || fail "what was refreshed with another source, in order: $out"
[ "$(stat -c '%U %G %a' /opt/rupert-gateway/catalogue_shelf.py)" = 'root root 644' ] || fail 'the other source not added'
sh "$backup/restore.sh"; forget
[ ! -e /opt/rupert-gateway/catalogue_shelf.py ] && [ "$(state)" = "$before" ] || fail 'the restore left the other source'
host; untitled; staging $titles $caps server.py
printf 'x = 1\n' > "$stage/catalogue_A-b.py"; resum; refuses 'a source of titles with another kind of name' abc1234
# Replaced where they are installed and differ, and put back by the restore.
host; current tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py; mkdir -m755 /opt/rupert-gateway/tv-titles; cp "$here/../tv-titles/launch-table.json" /opt/rupert-gateway/tv-titles/
echo '# the tv_titles.py that was running' >> /opt/rupert-gateway/tv_titles.py
staging $titles server.py
out=$(refresh "$stage" abc1234 2>&1) || fail "refresh replacing tv_titles.py not kept: $out"
echo "$out" | grep -q '^Refreshed: tv_titles.py server.py\.' || fail "what was refreshed, in order: $out"
sh "$backup/restore.sh"; forget
[ "$(tail -n1 /opt/rupert-gateway/tv_titles.py)" = '# the tv_titles.py that was running' ] || fail 'restore did not put tv_titles.py back'
# A launch table the code does not take, and a module that does not import, are refused.
host; untitled; staging $titles $caps server.py
sed -i 's#"operation": "http://samsung.com/appcontrol/operation/eden_resume"#"operation": "http://tizen.org/appcontrol/operation/view"#' "$stage/tv-titles/launch-table.json"; resum
refuses 'a launch table with an operation that was never proven' abc1234
host; untitled; staging $titles $caps server.py
echo 'syntax error (' >> "$stage/catalogue.py"; resum; refuses 'a catalogue.py that does not import' abc1234
# The registry without its titles module: server.py would not start.
host; untitled; staging $titles server.py
refuses 'code whose capability registry names tv-titles, without capabilities/tv_titles.py' abc1234
# A gateway that runs with --tv-titles.
host; untitled; titled "$listening_line
$lamp_line
$titles_line"; staging tv_launch.py catalogue.py tv_helper_endpoint.py tv_titles.py $caps server.py
refuses 'a gateway on --tv-titles without the launch table' abc1234
host; untitled; titled "$listening_line
$lamp_line
$titles_line"; staging $titles $caps server.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a gateway on --tv-titles not kept with the titles staged: $out"
sh "$backup/restore.sh"; forget
host; untitled; titled "$listening_line
$lamp_line
{\"event\": \"tv_titles\", \"state\": \"no_listener\"}"; staging $titles $caps server.py
out=$(refresh "$stage" abc1234 2>&1) && fail "kept a gateway on --tv-titles whose helper listener never came up: $out"
echo "$out" | grep -q '^NOT KEPT. rupert-gateway did not work with the refreshed code: the TV titles are off' || fail "the titles not checked: $out"
forget
# A room file with titles.
host; untitled; room_instance '{"lights":{"config":"lights.json"},"tv":{"config":"tv.json","titles":true}}' "$listening_line
$lamp_line
$titles_line"; staging $titles $caps server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) || fail "a room with titles not kept with the titles staged: $out"
sh "$backup/restore.sh"; forget
host; untitled; room_instance '{"lights":{"config":"lights.json"},"tv":{"config":"tv.json","titles":true}}' "$listening_line
$lamp_line"; staging $titles $caps server.py light_groups.py tv.py
out=$(refresh "$stage" abc1234 2>&1) && fail "kept a room with titles whose helper listener never came up: $out"
echo "$out" | grep -q '^NOT KEPT. rupert-gateway-kitchen did not work with the refreshed code: the TV titles are off' || fail "a room's titles not checked: $out"
forget; rm -rf "$kroom"

# Every module the gateway is made of can be refreshed: one left out falls behind unseen. Not the
# gateway: the certificate and enrolment tools, the one that describes a room, and the grid typing engine (not wired).
for f in $(cd "$here/.." && ls *.py capabilities/*.py tv-titles/launch-table.json); do
    case "$f" in test_*|*/test_*|renew_certificate.py|enroll_device.py|make_room_stage.py|tv_grid.py|catalogue_*.py|examples/*) continue ;; esac   # catalogue_*.py: found where it is staged, above
    grep '^known="' "$here/refresh_gateway.sh" | tr '" ' '\n\n' | grep -qx "$f" || fail "refresh_gateway.sh does not know $f"
done
host; staging lighting.py rupertlife.py; echo '# newer' >> "$stage/lighting.py"; echo '# newer' >> "$stage/rupertlife.py"; resum
for f in network.py display_cache.py rupertlife.py; do [ -f "/opt/rupert-gateway/$f" ] || cp "$here/../$f" "/opt/rupert-gateway/$f"; done
out=$(refresh "$stage" abc1234 2>&1) || fail "lighting.py and rupertlife.py: $out"
echo "$out" | grep -q '^Refreshed: rupertlife.py lighting.py\.' || fail "what was refreshed: $out"
cmp -s "$stage/lighting.py" /opt/rupert-gateway/lighting.py || fail 'lighting.py not installed'
sh "$backup/restore.sh" >/dev/null 2>&1; cmp -s "$here/../lighting.py" /opt/rupert-gateway/lighting.py || fail 'lighting.py not restored'
host; staging light_groups.py; cp "$here/../enroll_device.py" "$stage/enroll_device.py"; resum; refuses 'a staged file it does not know' abc1234
rm -rf /opt/rupert-gateway "$dropins" /etc/systemd/system/rupert-gateway-*.service "${work:?}"
echo 'gateway refresh installer sandbox: OK'
