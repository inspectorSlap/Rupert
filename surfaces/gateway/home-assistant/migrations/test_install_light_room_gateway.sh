#!/bin/sh
# Runs install_light_room_gateway.sh and the restore script it writes against a fake gateway
# host and a fake Home Assistant API. For a throwaway container only: it must be root, it
# creates /opt/rupert-gateway and /etc/rupert-gateway, and it refuses to run where those exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-gateway /etc/rupert-gateway; do [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }; done
id gw >/dev/null 2>&1 || adduser -D gw
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
dropins=/etc/systemd/system/rupert-gateway.service.d
lighting='/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface wlan0 --port 9443 --rupertlife-config /etc/rupert-gateway/adapter.json --rupertlife-cache /var/lib/rupert-gateway-cache/display.json --home-assistant-config /etc/rupert-gateway/lights.json --light-ledger /var/lib/rupert-gateway-cache/light-actions.sqlite3'
tv="$lighting --tv-config /etc/rupert-gateway/tv.json"
base="$tv --light-group bedroom"
entity=light.rupert_bedroom_lamps
# systemctl: after a restart the running command is the last drop-in's, as systemd would
# resolve it, unless the fake gateway is told to fail (never active) or to crash-loop.
cat > "$stubs/systemctl" <<STUB
#!/bin/sh
case "\$*" in
 'show rupert-gateway -p User --value') cat $work/user ;;
 'show rupert-gateway -p ExecStart --value') printf '{ path=/usr/bin/python3 ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n' "\$(cat $work/running)" ;;
 'show rupert-gateway -p NRestarts --value') n=\$(cat $work/restarts); echo "\$n"; [ ! -e $work/looping ] || echo \$((n + 1)) > $work/restarts ;;
 'is-active --quiet rupert-gateway') [ ! -e $work/down ] ;;
 'restart rupert-gateway') echo "systemctl \$*" >> $calls
   last=\$(ls $dropins | LC_ALL=C sort | tail -n1); sed -n 's/^ExecStart=\(..*\)\$/\1/p' "$dropins/\$last" | tr -d '\n' > $work/running
   [ ! -e $work/fails ] || : > $work/down ;;
 *) echo "systemctl \$*" >> $calls ;;
esac
STUB
for c in systemd-run systemd-analyze; do printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; done
chmod +x "$stubs"/*
export PATH="$stubs:$PATH" RUPERT_WAIT=4
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/install_light_room_gateway.sh" > "$work/install.sh"; grep -q "$work/model" "$work/install.sh"
# A fake Home Assistant: one state per entity from a directory, only with the right token.
mkdir "$work/states"
cat > "$work/ha.py" <<PY
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        name=self.path.rsplit('/',1)[1]
        if self.headers.get('Authorization')!='Bearer secret-token' or not self.path.startswith('/api/states/') or '..' in name:self.send_response(401);self.end_headers();return
        try:body=open('$work/states/'+name,'rb').read()
        except OSError:self.send_response(404);self.end_headers();return
        self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(body)
http.server.HTTPServer(('127.0.0.1',8123),H).serve_forever()
PY
python3 "$work/ha.py" & ha=$!; trap 'kill $ha 2>/dev/null' EXIT; sleep 1
fail() { echo "FAIL: $1" >&2; exit 1; }
room() { printf '{"entity_id":"%s","state":"%s","attributes":{"cync_target":"%s","member_count":%s}}' "$1" "$2" "$3" "$4" > "$work/states/$1"; }
state() { (cd / && for f in opt/rupert-gateway/server.py opt/rupert-gateway/light_groups.py opt/rupert-gateway/tv.py opt/rupert-gateway/before-light-room; do
    if [ -d "$f" ]; then echo "directory  $f"; elif [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done
    for f in etc/systemd/system/rupert-gateway.service.d/*; do [ ! -e "$f" ] || sha256sum "$f"; done); }
forget() { rm -rf /opt/rupert-gateway/before-light-room; }
host() {  # a fresh fake gateway host running room controls, and a ready room entity
    rm -rf /opt/rupert-gateway /etc/rupert-gateway /etc/systemd/system/rupert-gateway.service.d
    for flag in down fails looping; do rm -f "${work:?}/$flag"; done
    mkdir -p /opt/rupert-gateway /etc/rupert-gateway "$dropins"
    echo '# the server that was running' > /opt/rupert-gateway/server.py
    echo '# the room module that was running' > /opt/rupert-gateway/light_groups.py
    # The generated validators server.py imports, as on a gateway refreshed with them.
    for f in protocol_validators.py room.py tv.py lighting.py light_actions.py light_trace.py; do cp "$here/../../$f" "/opt/rupert-gateway/$f"; done
    mkdir -p /opt/rupert-gateway/capabilities; cp "$here/../../capabilities/"*.py /opt/rupert-gateway/capabilities/   # the capability registry, as installed
    printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"bedroom_left":"light.lamp_b","bedroom_right":"light.lamp_a"}}' > /etc/rupert-gateway/lights.json
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$lighting" > "$dropins/lighting.conf"
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$tv" > "$dropins/zz-tv.conf"
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$base" > "$dropins/zzz-light-group.conf"
    rm -rf "${work:?}/states"; mkdir "$work/states"; room "$entity" on group 2; room light.lamp_a on group 2
    echo gw > "$work/user"; printf '%s' "$base" > "$work/running"; echo 0 > "$work/restarts"; : > "$calls"
}
stage=$work/stage
resum() { (cd "$stage" && sha256sum server.py light_groups.py > SHA256SUMS); }
staging() { rm -rf "${work:?}/stage"; mkdir "$stage"; cp "$here/../../server.py" "$here/../../light_groups.py" "$stage/"; resum; }
install() { sh "$work/install.sh" "$@"; }
last() { ls "$dropins" | LC_ALL=C sort | tail -n1; }

# 1. Healthy: both files replaced, the command extended in a drop-in that sorts last, the
#    rollback armed before the restart and stopped only after the gateway stayed up.
host; staging; before=$(state)
out=$(install "$stage" "$entity" 2>&1) || fail "healthy install not kept: $out"
echo "$out" | grep -q '^KEPT' || fail 'no KEPT line'
if echo "$out" | grep -q 'secret-token'; then fail 'the token was printed'; fi
for f in server.py light_groups.py; do cmp -s "$stage/$f" "/opt/rupert-gateway/$f" || fail "$f not installed"; done
mine=$(cat /opt/rupert-gateway/before-light-room/dropin)
[ "$mine" = zzz-light-group_light-room.conf ] || fail "drop-in name: $mine"
[ "$(last)" = "$mine" ] || fail 'drop-in does not sort last'
[ "$(sed -n 2p "$dropins/$mine")" = 'ExecStart=' ] || fail 'drop-in does not clear the old command'
[ "$(sed -n 3p "$dropins/$mine")" = "ExecStart=$base --light-group-entity $entity" ] || fail 'drop-in command'
[ "$(stat -c %a /opt/rupert-gateway/before-light-room/restore.sh)" = 700 ] || fail 'restore mode'
[ "$(cat /opt/rupert-gateway/before-light-room/light_groups.py)" = '# the room module that was running' ] || fail 'room module not backed up'
arm=$(grep -n 'systemd-run --unit=rupert-gateway-light-room-rollback --on-active=300s' "$calls" | cut -d: -f1)
restart=$(grep -n 'systemctl restart rupert-gateway' "$calls" | head -n1 | cut -d: -f1)
keep=$(grep -n 'systemctl stop rupert-gateway-light-room-rollback.timer' "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ -n "$restart" ] && [ "$arm" -lt "$restart" ] || fail 'rollback not armed before the restart'
[ -n "$keep" ] && [ "$restart" -lt "$keep" ] || fail 'rollback not stopped after the restart'
# 2. Restore returns exactly the previous files and drop-ins.
sh /opt/rupert-gateway/before-light-room/restore.sh
forget
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'

# 3. A gateway that does not come up, or that systemd has to keep restarting, is NOT KEPT:
#    the rollback stays armed and the installer says so.
for trouble in fails looping; do
    host; staging; : > "$work/$trouble"
    if out=$(install "$stage" "$entity" 2>&1); then fail "kept a gateway that $trouble"; fi
    echo "$out" | grep -q '^NOT KEPT' || fail "no NOT KEPT line when the gateway $trouble"
    if grep -q 'rollback.timer' "$calls"; then fail "stopped the rollback when the gateway $trouble"; fi
    grep -q 'systemd-run --unit=rupert-gateway-light-room-rollback' "$calls" || fail 'rollback was never armed'
    for flag in down fails looping; do rm -f "${work:?}/$flag"; done
    sh /opt/rupert-gateway/before-light-room/restore.sh; forget
    [ "$(state)" = "$before" ] || fail "restore after a gateway that $trouble"
done

# 4. A drop-in installed afterwards holds this one in place.
host; staging; install "$stage" "$entity" >/dev/null
: > "$dropins/zzzz-later.conf"; held=$(state)
if sh /opt/rupert-gateway/before-light-room/restore.sh >/dev/null 2>&1; then fail 'rolled back underneath a later drop-in'; fi
[ "$(state)" = "$held" ] || fail 'changed something while refusing to roll back'

# 5. A paced gateway keeps its option.
host; staging; printf '[Service]\nExecStart=\nExecStart=%s --light-min-interval 2\n' "$base" > "$dropins/zzz-light-group_light-pacing.conf"
printf '%s --light-min-interval 2' "$base" > "$work/running"
install "$stage" "$entity" >/dev/null || fail 'refused a paced gateway'
mine=$(cat /opt/rupert-gateway/before-light-room/dropin)
[ "$(last)" = "$mine" ] || fail 'drop-in does not sort after pacing'
[ "$(sed -n 3p "$dropins/$mine")" = "ExecStart=$base --light-min-interval 2 --light-group-entity $entity" ] || fail 'dropped the pacing option'

# 6. Every refusal leaves nothing behind and restarts nothing.
refuses() {  # $1 = description; remaining = arguments after the staging directory
    what=$1; shift; before=$(state); : > "$calls"
    if install "$stage" "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
}
host; staging;                                                             refuses 'no entity'
for bad in switch.room light. light.Room 'light.a b' 'light.a --tv-config /x' light.a/b 'light.a;b' room ''; do
    host; staging;                                                         refuses "entity '$bad'" "$bad"
done
host; staging;                                                             refuses 'one of the lamps as the room' light.lamp_a
host; staging; rm "$work/states/$entity";                                  refuses 'an entity Home Assistant does not have' "$entity"
host; staging; room "$entity" unavailable group 2;                         refuses 'an unavailable room entity' "$entity"
host; staging; room "$entity" on group 3;                                  refuses 'a group of a different number of lamps' "$entity"
host; staging; room "$entity" on none 2;                                   refuses 'a light that is not a Cync group or room' "$entity"
host; staging; printf '{"entity_id":"%s","state":"on","attributes":{}}' "$entity" > "$work/states/$entity"; refuses 'an ordinary light' "$entity"
host; staging; sed -i 's/secret-token/wrong-token/' /etc/rupert-gateway/lights.json; refuses 'a Home Assistant that turns the gateway away' "$entity"
host; staging; echo '# tampered' >> "$stage/light_groups.py";              refuses 'checksum mismatch' "$entity"
host; staging; echo 'syntax error (' >> "$stage/server.py"; resum;          refuses 'code that does not import' "$entity"
host; staging; sed -i 's/--light-group-entity/--light-room-entity/' "$stage/server.py"; resum; refuses 'a server.py without the option' "$entity"
# A server.py from before light-room-v1 (the capability list is the generated validators' since 2026-12-10).
host; staging; sed -i "s/    return pv.valid('transport-v1','capabilities'/    return 'light-room-v1' not in actions and pv.valid('transport-v1','capabilities'/" "$stage/server.py"; grep -q "'light-room-v1' not in actions" "$stage/server.py"; resum
                                                                            refuses 'a server.py that does not know the capability' "$entity"
host; staging; printf '%s' "$tv" > "$work/running";                        refuses 'a gateway without room controls' "$entity"
host; staging; printf '%s --light-group-entity light.other' "$base" > "$work/running"; refuses 'a room entity already configured' "$entity"
host; staging; rm /opt/rupert-gateway/tv.py;                               refuses 'a TV gateway whose adapter is missing' "$entity"
host; staging; rm /opt/rupert-gateway/light_groups.py;                     refuses 'a room gateway whose module is missing' "$entity"
host; staging; echo root > "$work/user";                                   refuses 'a gateway running as root' "$entity"
host; staging; mkdir /opt/rupert-gateway/before-light-room;                refuses 'an existing backup' "$entity"
host; staging; : > "$dropins/zz tv.conf";                                  refuses 'a drop-in with an unexpected name' "$entity"
host; staging; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model"; refuses 'another host model' "$entity"
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
host; staging; room "$entity" off room 2; install "$stage" "$entity" >/dev/null || fail 'refused a Cync room that is off'
rm -rf /opt/rupert-gateway /etc/rupert-gateway /etc/systemd/system/rupert-gateway.service.d "${work:?}"
echo 'gateway room installer sandbox: OK'
