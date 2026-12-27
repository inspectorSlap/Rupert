#!/bin/sh
# A house with no gateway, from nothing to a room its tablet can use: install_new_house.sh, a room
# described in one file (make_room_stage.py), and install_room_instance.sh --first-device beside the
# anchor, against a stubbed systemctl and a fake Home Assistant on loopback. The room really runs:
# server.py, started from the unit the installer wrote, answers a tablet over TLS with the
# certificate the house made. Nothing here says anything about a real Pi, lamp, TV or tablet.
#
# For a throwaway container only (root; it creates what the installers create, and refuses to run
# where that exists). Needs openssl, as the Pi has, and port 8123 free on loopback.
#
#   sh gateway/test_install_new_house.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-gateway /etc/rupert-gateway /var/lib/rupert-gateway; do [ ! -e "$d" ] || { echo "refusing: $d exists" >&2; exit 2; }; done
command -v openssl >/dev/null || { echo 'SKIPPED: this container has no openssl'; exit 0; }
id panels >/dev/null 2>&1 || adduser -D panels
export PYTHONDONTWRITEBYTECODE=1 RUPERT_WAIT=4
work=$(mktemp -d); chmod 755 "$work"; mkdir -p "$work/bin" "$work/states" /etc/systemd/system; : > "$work/calls"; : > "$work/posts"
fail() { echo "FAIL: $1" >&2; for l in "$work"/log-*; do [ ! -e "$l" ] || tail -n 5 "$l" >&2; done; exit 1; }
cat > "$work/bin/systemctl" <<'STUB'
#!/bin/sh
W=__WORK__; S=/etc/systemd/system
for last; do :; done
name() { for a; do case "$a" in rupert-gateway*) echo "${a%.service}"; return ;; esac; done; }
u=$(name "$@")
alive() { [ -e "$W/pid-$1" ] && kill -0 "$(cat "$W/pid-$1")" 2>/dev/null; }
halt() { if alive "$1"; then kill "$(cat "$W/pid-$1")"; n=0; while alive "$1" && [ $n -lt 50 ]; do sleep .1; n=$((n + 1)); done; fi; rm -f "$W/pid-$1"; }
launch() { command=$(sed -n 's/^ExecStart=//p' "$S/$1.service" | sed 's#^/usr/bin/python3 #python3 #'); su -s /bin/sh panels -c "umask 077; cd /opt/rupert-gateway && exec $command" > "$W/log-$1" 2>&1 & echo $! > "$W/pid-$1"; }
case "$*" in
 'show rupert-gateway -p User --value') sed -n 's/^User=//p' $S/rupert-gateway.service ;;
 'show rupert-gateway -p ExecStart --value') printf '{ path=/bin/true ; argv[]=%s ; ignore_errors=no ; pid=0 }\n' "$(sed -n 's/^ExecStart=//p' $S/rupert-gateway.service.d/*.conf | tail -n 1)" ;;
 'is-active --quiet rupert-gateway') [ -e $W/anchor-up ] ;;
 *' -p LoadState --value') if [ -e "$S/$u.service" ]; then echo loaded; else echo not-found; fi ;;
 *' -p NRestarts --value') echo 0 ;;
 'is-active --quiet '*) alive "$u" ;;
 'restart rupert-gateway.service') : > $W/anchor-up; echo "$*" >> $W/calls ;;
 'start rupert-gateway-renew.timer') [ ! -e $W/timer-fails ] || exit 1; echo "$*" >> $W/calls ;;
 'start rupert-gateway-'*) echo "$*" >> $W/calls; launch "$u" ;;
 'restart rupert-gateway-'*) echo "$*" >> $W/calls; halt "$u"; launch "$u" ;;
 'disable --now '*) echo "$*" >> $W/calls; halt "$u" ;;
 *) echo "$*" >> $W/calls ;;
esac
STUB
printf '#!/bin/sh\nexit 0\n' > "$work/bin/systemd-analyze"; printf '#!/bin/sh\nexit 0\n' > "$work/bin/systemd-run"
# What an instance logged since its last start, which is all these installers ask for.
cat > "$work/bin/journalctl" <<'STUB'
#!/bin/sh
for a; do case "$a" in rupert-gateway-*) cat "__WORK__/log-${a%.service}" 2>/dev/null || true ;; esac; done
STUB
sed -i "s#__WORK__#$work#" "$work/bin/systemctl" "$work/bin/journalctl"; chmod +x "$work"/bin/*; export PATH="$work/bin:$PATH"
printf 'Raspberry Pi 5 Model B Rev 1.1\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/install_room_instance.sh" > "$work/room.sh"
token=invented-home-assistant-token-0001
cat > "$work/ha.py" <<PY
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        ok=self.headers.get('Authorization')=='Bearer $token'
        try:body=open('$work/states/'+self.path.rsplit('/',1)[1],'rb').read() if ok else b''
        except OSError:body=b''
        self.send_response(200 if body else 404 if ok else 401);self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def do_POST(self):open('$work/posts','a').write(self.path+'\n');self.send_response(200);self.end_headers()
http.server.ThreadingHTTPServer(('127.0.0.1',8123),H).serve_forever()
PY
python3 "$work/ha.py" & ha=$!
trap 'kill $ha 2>/dev/null || true; for p in "$work"/pid-*; do [ ! -e "$p" ] || kill "$(cat "$p")" 2>/dev/null || true; done' EXIT
light() { printf '{"entity_id":"%s","state":"on","attributes":{"brightness":128%s}}' "$1" "${2:-}" > "$work/states/$1"; }
for e in light.kitchen_ceiling light.kitchen_counter light.dining_table_lamp light.den_left light.den_right; do light $e; done
for e in media_player.kitchen_tv remote.kitchen_tv; do printf '{"entity_id":"%s","state":"on","attributes":{}}' $e > "$work/states/$e"; done

# 1. The stage pi/bootstrap makes, and the house from it.
python3 - "$here/.." "$work/house" <<'PY'
import sys
from pathlib import Path
sys.path.insert(0,sys.argv[1]+'/pi/bootstrap')
import bootstrap
bootstrap.new_house_stage().rename(sys.argv[2])
PY
house() { sh "$work/house/install_new_house.sh" "$@"; }
nothing() { [ ! -e /opt/rupert-gateway ] && [ ! -e /etc/rupert-gateway ] && [ -z "$(ls /etc/systemd/system | grep rupert-gateway || true)" ] || fail "left something: $1"; }
for bad in 'root lo panels.local http://127.0.0.1:8123' 'panels nolink0 panels.local http://127.0.0.1:8123' 'panels lo Panels.local http://127.0.0.1:8123' 'panels lo panels.local http://192.0.2.1:8123'; do
    # shellcheck disable=SC2086
    if house $bad > "$work/out" 2>&1; then fail "took: $bad"; fi
    nothing "$bad"
done
: > "$work/timer-fails"
if house panels lo panels.local http://127.0.0.1:8123 > "$work/out" 2>&1; then fail 'kept a house whose renewal timer did not start'; fi
grep -q '^NOT KEPT' "$work/out" || fail "no NOT KEPT: $(cat "$work/out")"; nothing 'a failed start'
rm "$work/timer-fails"; ca=$(sha256sum /var/lib/rupert-gateway/ca.pem)
out=$(house panels lo panels.local http://127.0.0.1:8123 2>&1) || fail "the new house: $out"
[ "$(sha256sum /var/lib/rupert-gateway/ca.pem)" = "$ca" ] || fail 'a certificate authority already there was replaced'
[ "$(stat -c '%U %a' /etc/rupert-gateway/lights.json)" = 'panels 600' ] || fail 'lights.json owner or mode'
if su -s /bin/sh panels -c 'cat /var/lib/rupert-gateway/signer/ca.key' >/dev/null 2>&1; then fail 'the gateway account can read the CA key'; fi
if house panels lo panels.local http://127.0.0.1:8123 > "$work/out" 2>&1; then fail 'installed over a gateway'; fi
grep -q 'only for a Pi with no gateway' "$work/out" && [ -e /opt/rupert-gateway/server.py ] || fail 'the refusal over a gateway'
for name in $(sed -n 's/^known="\(.*\)"$/\1/p' "$here/home-assistant/refresh_gateway.sh"); do cmp -s "$here/$name" "/opt/rupert-gateway/$name" || fail "$name is not installed as it is here"; done

# 2. A room of three lights and a TV, described in one file, with its first tablet.
printf '%s\n' "$token" > "$work/ha-token"; chmod 600 "$work/ha-token"
stage() { python3 "$here/make_room_stage.py" "$1" --token "$work/ha-token" --out "$work/stage-$2" --check; }
sed 's/rupert-t380-kitchen/panel-kitchen/' "$here/room-description.example.json" > "$work/kitchen.json"
stage "$work/kitchen.json" kitchen || fail 'the example description'
tablet_token=$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')
out=$(printf '%s' "$tablet_token" | sh "$work/room.sh" --first-device panel-kitchen kitchen 9444 "$work/stage-kitchen" 2>&1) || fail "the kitchen: $out"
for word in "$token" "$tablet_token" light.kitchen; do if printf '%s' "$out" | grep -qF -- "$word"; then fail 'printed something private'; fi; done
grep -q -- '--bind-interface lo --port 9444 --room' /etc/systemd/system/rupert-gateway-kitchen.service || fail 'the room is not on the interface the anchor names'
cat > "$work/tablet.py" <<'PY'
import json,socket,ssl,sys
port,ident,token,want=int(sys.argv[1]),sys.argv[2],sys.argv[3],sys.argv[4]
context=ssl.create_default_context(cafile='/var/lib/rupert-gateway/ca.pem')
s=context.wrap_socket(socket.create_connection(('127.0.0.1',port),timeout=10),server_hostname='panels.local');f=s.makefile('rwb')
for o in ({'v':1,'type':'hello','device_id':ident,'token':token},
          {'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],
           'actions':['light-state-v1','light-group-v1','light-room-v1'] if want=='light_groups' else ['light-state-v1','tv-key-v1','room-lights-v1'] if want=='tv' else ['light-state-v1','room-lights-v1']}):
    f.write(json.dumps(o).encode()+b'\n')
f.flush();seen={}
while want not in seen or not (seen.get('room_lights') or seen.get('light_groups')):
    frame=json.loads(f.readline());seen[frame['type']]=frame
print([r['id'] for r in (seen.get('room_lights') or seen['light_groups'])['scenes']])
PY
[ "$(python3 "$work/tablet.py" 9444 panel-kitchen "$tablet_token" tv)" = "['cooking', 'dinner']" ] || fail 'what the kitchen told its tablet'

# 2b. The kitchen described again, with the recipes and RupertHome's weather: its tablet stays, the new
#     private file is the gateway's alone, and a second tablet still finds everything.
python3 - "$work/kitchen.json" <<'PY'
import json,sys
d=json.load(open(sys.argv[1]));d['recipes']=True;json.dump(d,open(sys.argv[1],'w'))
PY
printf '{"base_url":"https://us-central1-invented-home.cloudfunctions.net/house","token":"%s"}' "$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')" > "$work/homedata.json"; chmod 600 "$work/homedata.json"
again() { rm -rf "$work/stage-again"; python3 "$here/make_room_stage.py" "$work/kitchen.json" --token "$work/ha-token" --out "$work/stage-again" --check --keep "$@"; }
again --with "$work/homedata.json" || fail 'the kitchen described again'
out=$(sh "$work/room.sh" --update kitchen "$work/stage-again" 2>&1) || fail "the kitchen with weather and recipes: $out"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line: $out"
weather=/etc/rupert-gateway-kitchen/homedata.json
[ "$(stat -c '%U %a' $weather)" = 'panels 600' ] && cmp -s "$weather" "$work/stage-again/homedata.json" || fail 'the weather file'
undo=$(echo "$out" | sed -n 's/^Undo later with: sudo sh //p')
second=$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')
out=$(printf '%s' "$second" | sh "$work/room.sh" --enrol-device panel-second kitchen 2>&1) || fail "a second tablet: $out"
[ -e $weather ] || fail 'a second tablet took the weather away'
[ "$(python3 "$work/tablet.py" 9444 panel-second "$second" tv)" = "['cooking', 'dinner']" ] || fail 'what the kitchen told its second tablet'
again || fail 'described again with two tablets'
out=$(sh "$work/room.sh" --update kitchen "$work/stage-again" 2>&1) || fail "unchanged with two tablets: $out"
[ -e $weather ] || fail 'the weather went away without a word'
#     A file no capability reads is refused, with the room as it was; and the undo takes the weather off.
python3 - "$work/stage-again" <<'PY'
import json,sys
p=sys.argv[1]+'/room.json';r=json.load(open(p));del r['capabilities']['home-data'];json.dump(r,open(p,'w'))
PY
(cd "$work/stage-again" && sha256sum $(ls | grep -v SHA256SUMS) > SHA256SUMS)
if sh "$work/room.sh" --update kitchen "$work/stage-again" > "$work/out" 2>&1; then fail 'took a homedata.json no capability reads'; fi
grep -q 'homedata.json go together' "$work/out" || fail "the reason: $(cat "$work/out")"
sh "$undo" >/dev/null 2>&1 || fail 'the undo of the weather'
[ ! -e $weather ] || fail 'the undo left the weather file'
sleep 3
[ "$(python3 "$work/tablet.py" 9444 panel-kitchen "$tablet_token" tv)" = "['cooking', 'dinner']" ] || fail 'the kitchen after the undo'

# 3. A second room, of two lamps that are one of Home Assistant's own light groups, and no TV.
cat > "$work/den.json" <<'JSON'
{"room":"den","title":"Den","tablet":"panel-den","lamp_group":"light.den_lamps","scenes":{"movie":25,"all_off":0},
 "lights":[{"id":"left","label":"Left","entity":"light.den_left"},{"id":"right","label":"Right","entity":"light.den_right"}]}
JSON
light light.den_lamps ',"entity_id":["light.den_left","light.den_right"]'
stage "$work/den.json" den || fail 'the den description'
den_token=$(python3 -c 'import secrets;print(secrets.token_urlsafe(32))')
#    The group must be exactly the lamps: one more lamp in it is refused, with nothing left.
light light.den_lamps ',"entity_id":["light.den_left","light.den_right","light.kitchen_ceiling"]'
if printf '%s' "$den_token" | sh "$work/room.sh" --first-device panel-den den 9445 "$work/stage-den" > "$work/out" 2>&1; then fail 'took a group of other lamps'; fi
grep -q 'the room entity is not ready' "$work/out" && [ ! -e /etc/rupert-gateway-den ] || fail "a group of other lamps: $(cat "$work/out")"
light light.den_lamps ',"entity_id":["light.den_right","light.den_left"]'
out=$(printf '%s' "$den_token" | sh "$work/room.sh" --first-device panel-den den 9445 "$work/stage-den" 2>&1) || fail "the den: $out"
[ ! -e /etc/rupert-gateway-den/tv.json ] || fail 'a TV file in a room without a TV'
[ "$(python3 "$work/tablet.py" 9445 panel-den "$den_token" light_groups)" = "['movie', 'all_off']" ] || fail 'what the den told its tablet'

# 4. A room without a TV says so in both places, and a room may not take the anchor's word.
rm -rf "$work/bad"; cp -Rp "$work/stage-kitchen" "$work/bad"
python3 - "$work/bad" <<'PY'
import json,sys
p=sys.argv[1]+'/room.json';r=json.load(open(p));r['room']='attic';r['state']='/var/lib/rupert-gateway-attic-cache';del r['capabilities']['tv'];json.dump(r,open(p,'w'))
PY
(cd "$work/bad" && sha256sum $(ls | grep -v SHA256SUMS) > SHA256SUMS)
if printf '%s' "$den_token" | sh "$work/room.sh" --first-device panel-attic attic 9446 "$work/bad" > "$work/out" 2>&1; then fail 'took a tv.json no capability reads'; fi
grep -q 'tv and a staged tv.json go together' "$work/out" || fail "the reason: $(cat "$work/out")"
if sh "$work/room.sh" none 9446 "$work/bad" > "$work/out" 2>&1; then fail 'a room named none'; fi
sh "$work/room.sh" --remove den >/dev/null 2>&1 || fail 'could not remove the den'
[ -e /etc/rupert-gateway-kitchen/room.json ] && [ ! -e /etc/rupert-gateway-den ] || fail 'removing the den'
[ ! -s "$work/posts" ] || fail 'something was sent to a light or a TV'
echo 'new house sandbox: OK'
