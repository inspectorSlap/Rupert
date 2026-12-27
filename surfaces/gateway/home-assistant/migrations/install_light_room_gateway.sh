#!/bin/sh
# Guarded switch of the gateway's room commands to ONE request for the whole room, and room
# power on and off.
#
#   sh install_light_room_gateway.sh STAGE ENTITY
#
# For a gateway that already runs room level, tone and scenes (--light-group). STAGE holds
# the reviewed server.py and light_groups.py with their SHA256SUMS. ENTITY is the one Home
# Assistant light that is all of the configured lamps as a group; install_cync_group_light.sh
# creates it. It is checked before anything changes: it must be on or off right now, say that
# it addresses a Cync group or room of exactly as many lamps as lights.json binds, and not
# be one of those lamps.
#
# Replaces server.py and light_groups.py and adds one systemd drop-in that appends
# --light-group-entity to the command the gateway already runs. Both files are backed up and
# a 300-second rollback is armed before anything changes. The gateway restarts once. The
# installer then watches the gateway itself and stops the rollback only if it stays up with
# the option; otherwise it says NOT KEPT and the rollback restores the previous gateway.
#
# Install this before a tablet runtime that advertises light-room-v1, and roll that tablet
# back before this: the previous server.py refuses a client that advertises it. The restore
# script refuses while a later drop-in still depends on this one.
set -eu
stage=${1:?reviewed staging directory required}
entity=${2:?the Home Assistant light that is all of the lamps as a group}
wait_seconds=${RUPERT_WAIT:-30}
case "$entity" in light.*) ;; *) echo 'the room entity must be a light' >&2; exit 2 ;; esac
name=${entity#light.}
case "$name" in ''|*[!abcdefghijklmnopqrstuvwxyz0123456789_]*) echo 'the room entity must be light. followed by lower-case letters, digits and underscores' >&2; exit 2 ;; esac
test "${#name}" -le 64
case "$wait_seconds" in ''|*[!0-9]*) echo 'RUPERT_WAIT must be whole seconds' >&2; exit 2 ;; esac
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
account=$(systemctl show rupert-gateway -p User --value)
test -n "$account"; test "$account" != root; id "$account" >/dev/null
systemctl is-active --quiet rupert-gateway
(cd "$stage" && sha256sum -c SHA256SUMS)
for file in server.py light_groups.py; do test -f "$stage/$file"; grep -q "  $file\$" "$stage/SHA256SUMS"; done
for file in server.py light_groups.py lighting.py light_actions.py light_trace.py; do test -f "/opt/rupert-gateway/$file"; done
lights=/etc/rupert-gateway/lights.json
test -f "$lights"
dropins=/etc/systemd/system/rupert-gateway.service.d
test -d "$dropins"
# The command the gateway runs now, as systemd resolved it from every drop-in.
running=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')
case "$running" in
 '/usr/bin/python3 -u /opt/rupert-gateway/server.py '*' --home-assistant-config /etc/rupert-gateway/lights.json'*' --light-group '*) ;;
 *) echo 'the running gateway command is not the lighting gateway with room controls' >&2; exit 1 ;;
esac
case "$running" in *--light-group-entity*) echo 'a room entity is already configured' >&2; exit 1 ;; esac
case "$running" in *"
"*|*%*|*\\*|*\$*|*\"*|*\'*) echo 'unexpected character in the running command' >&2; exit 1 ;; esac
# Whatever the gateway runs with now must still be installed beside the new files.
case "$running" in *--tv-config*) test -f /opt/rupert-gateway/tv.py ;; esac
# The staged code must import on this Python beside the modules already installed, and take
# every option the gateway already runs with plus the new one.
python3 - "$stage" "$entity" <<'PY'
import sys
sys.path[:0]=[sys.argv[1],'/opt/rupert-gateway']
import server,light_groups,inspect
source=inspect.getsource(server)
for option in ('--light-group-entity','--light-group','--light-min-interval','--tv-config'):assert option in source,option
assert server.valid_actions(['light-state-v1','light-group-v1','light-room-v1','tv-key-v1'])
assert server.valid_actions(['light-state-v1','light-group-v1','tv-key-v1'])        # the tablet as it is today
assert light_groups.valid_request('power',True)
class Adapter:bindings={}
class Lighting:adapter=Adapter();actions=None
assert light_groups.LightGroups(Lighting(),'room',sys.argv[2]).entity==sys.argv[2]
PY
# The room entity, as Home Assistant reports it right now. Nothing here prints the token.
python3 - "$lights" "$entity" <<'PY' || { echo 'the room entity is not ready in Home Assistant: nothing was changed' >&2; exit 1; }
import json,sys,urllib.request
try:
    config=json.load(open(sys.argv[1]));entity=sys.argv[2];lamps=list(config['bindings'].values())
    assert lamps and entity not in lamps
    request=urllib.request.Request(config['base_url'].rstrip('/')+'/api/states/'+entity,headers={'Authorization':'Bearer '+config['token']})
    with urllib.request.urlopen(request,timeout=10) as reply:state=json.load(reply)
    attributes=state.get('attributes') or {}
    assert state.get('entity_id')==entity and state.get('state') in ('on','off')
    assert attributes.get('cync_target') in ('group','room') and attributes.get('member_count')==len(lamps)
except Exception as error:
    print('room entity check failed: '+type(error).__name__,file=sys.stderr);sys.exit(1)
PY
# The new drop-in must be the last one systemd reads, whatever is there already.
for path in "$dropins"/*; do
 case "${path##*/}" in *[!A-Za-z0-9._-]*) echo 'unexpected drop-in name' >&2; exit 1 ;; *.conf) ;; *) echo 'unexpected drop-in name' >&2; exit 1 ;; esac
done
last=$(ls "$dropins" | LC_ALL=C sort | tail -n1)
test -n "$last"
dropin="${last%.conf}_light-room.conf"
test "$(printf '%s\n%s\n' "$last" "$dropin" | LC_ALL=C sort | tail -n1)" = "$dropin"
backup=/opt/rupert-gateway/before-light-room
test ! -e "$backup"; test ! -e "$dropins/$dropin"
install -d -o root -g root -m700 "$backup"
for file in server.py light_groups.py; do cp -p "/opt/rupert-gateway/$file" "$backup/$file"; done
printf '%s\n' "$dropin" > "$backup/dropin"
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=/opt/rupert-gateway/before-light-room
dropins=/etc/systemd/system/rupert-gateway.service.d
dropin=$(cat "$backup/dropin")
case "$dropin" in ''|*/*) echo 'unexpected drop-in name' >&2; exit 1 ;; esac
# A drop-in installed after this one repeats this one's option and needs these files.
last=$(ls "$dropins" | LC_ALL=C sort | tail -n1)
if [ -e "$dropins/$dropin" ] && [ "$last" != "$dropin" ]; then
 echo "refusing: $last was installed after the room entity; roll that back first" >&2; exit 1
fi
rm -f "$dropins/$dropin"
for file in light_groups.py server.py; do
 install -o root -g root -m644 "$backup/$file" "/opt/rupert-gateway/$file.restore"
 mv "/opt/rupert-gateway/$file.restore" "/opt/rupert-gateway/$file"
done
systemctl daemon-reload
systemctl restart rupert-gateway
ROLLBACK
chmod 700 "$backup/restore.sh"
systemd-run --unit=rupert-gateway-light-room-rollback --on-active=300s /bin/sh "$backup/restore.sh"
# light_groups.py first: the new server.py passes it an argument the old one does not take.
for file in light_groups.py server.py; do
 install -o root -g root -m644 "$stage/$file" "/opt/rupert-gateway/$file.next"
 mv "/opt/rupert-gateway/$file.next" "/opt/rupert-gateway/$file"
done
printf '[Service]\nExecStart=\nExecStart=%s --light-group-entity %s\n' "$running" "$entity" > "$dropins/$dropin"
chmod 644 "$dropins/$dropin"
systemctl daemon-reload
systemd-analyze verify rupert-gateway.service
systemctl restart rupert-gateway
echo "Installed. Watching the gateway for $wait_seconds seconds before keeping it."
# Kept only if it is up with the option at every look and systemd never had to restart it.
restarts=$(systemctl show rupert-gateway -p NRestarts --value)
elapsed=0; healthy=1
while :; do
 systemctl is-active --quiet rupert-gateway || healthy=
 systemctl show rupert-gateway -p ExecStart --value | grep -q -- " --light-group-entity $entity " || healthy=
 [ "$(systemctl show rupert-gateway -p NRestarts --value)" = "$restarts" ] || healthy=
 [ -n "$healthy" ] || break
 [ "$elapsed" -lt "$wait_seconds" ] || break
 sleep 2; elapsed=$((elapsed + 2))
done
if [ -z "$healthy" ]; then
 echo 'NOT KEPT. The gateway did not stay up with the room entity.'
 echo 'The rollback is still armed and will restore the previous gateway by itself.'
 exit 1
fi
systemctl stop rupert-gateway-light-room-rollback.timer
echo 'KEPT. The gateway stayed up: room commands are one request to the room entity.'
echo "Manual rollback later: sh $backup/restore.sh"
