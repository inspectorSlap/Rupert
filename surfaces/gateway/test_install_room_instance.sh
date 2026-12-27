#!/bin/sh
# Runs install_room_instance.sh, and its --remove, against a fake gateway host: a fake
# existing gateway, a stubbed systemctl, and a fake Home Assistant API on loopback. Unless a
# case says otherwise, the stubbed "systemctl start" really runs the ExecStart line the
# installer wrote, as the gateway account, so a kept instance is the real server.py serving
# TLS with the files and modes the installer left. Nothing here reaches any network but
# loopback, and nothing here says anything about a real lamp, TV, Pi or tablet.
#
# For a throwaway container only: it must be root, it creates /opt/rupert-gateway,
# /etc/rupert-gateway, /var/lib/rupert-gateway and a user, and it refuses to run where those
# exist. Needs python3 with either the openssl command or the cryptography module (for a
# test certificate), and port 8123 free on loopback.
#
#   sh gateway/test_install_room_instance.sh
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-gateway /etc/rupert-gateway /var/lib/rupert-gateway /etc/rupert-gateway-familyroom; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
id gw >/dev/null 2>&1 || adduser -D gw
export PYTHONDONTWRITEBYTECODE=1
work=$(mktemp -d); chmod 755 "$work"; stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs" "$work/states"; : > "$calls"; : > "$work/ha-posts"
fail() { echo "FAIL: $1" >&2; exit 1; }
room=familyroom; port=9444
unit=rupert-gateway-$room.service; unit_file=/etc/systemd/system/$unit; config=/etc/rupert-gateway-$room; cache=/var/lib/rupert-gateway-$room-cache
bedroom_token=bedroomBEDROOMbedroomBEDROOMbedroomBEDROOMbedroom
room_token=familyFAMILYfamilyFAMILYfamilyFAMILYfamilyFAMILY
ha_token=secret-home-assistant-token
entity=light.rupert_familyroom_lamps
scenes=movie=25,game_day=80,bright=100,all_off=0
extra=rewind,fast_forward,play_pause
bell_device=0123456789abcdef0123456789abcdef
bedroom='/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface wlan0 --port 9443 --rupertlife-config /etc/rupert-gateway/adapter.json --rupertlife-cache /var/lib/rupert-gateway-cache/display.json --home-assistant-config /etc/rupert-gateway/lights.json --light-ledger /var/lib/rupert-gateway-cache/light-actions.sqlite3 --tv-config /etc/rupert-gateway/tv.json --light-group bedroom --light-group-entity light.rupert_bedroom_lamps'
# The command the installer must write for the full family room (the test binds lo, not wlan0),
# in the options its room file stands for (command_of renders an installed instance that way).
start="/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials $config/devices.json --interface $config/interface.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface lo --port $port"
tail_="--home-assistant-config $config/lights.json --light-ledger $cache/light-actions.sqlite3 --tv-config $config/tv.json"
full="$start $tail_ --light-group $room --light-group-entity $entity --light-scenes $scenes --tv-extra-keys $extra"

# systemctl: the existing gateway is answered from files; a room instance is a real process.
# The family room's process is $work/pid with its output in $work/service.log; any other
# room's is $work/pid-ROOM and $work/service-ROOM.log. Flags: fails (started, and gone at the
# first look), deaf (up, listening on nothing), plain (a bare listener), next-fails and
# next-deaf (the same, for the next start only), start-refused, unstoppable, looping.
cat > "$stubs/systemctl" <<'STUB'
#!/bin/sh
W=__WORK__
base() { b=${1%.service}; echo "${b#rupert-gateway-}"; }
pidfile() { if [ "$(base "$1")" = familyroom ]; then echo $W/pid; else echo "$W/pid-$(base "$1")"; fi; }
logfile() { if [ "$(base "$1")" = familyroom ]; then echo $W/service.log; else echo "$W/service-$(base "$1").log"; fi; }
alive() { p=$(pidfile "$1"); [ -e "$p" ] && kill -0 "$(cat "$p")" 2>/dev/null; }
halt() {
   p=$(pidfile "$1")
   if alive "$1"; then kill "$(cat "$p")"; n=0; while alive "$1" && [ $n -lt 50 ]; do sleep .1; n=$((n + 1)); done; fi
   rm -f "$p"
}
launch() {
   [ ! -e $W/start-refused ] || exit 1
   file=/etc/systemd/system/rupert-gateway-$(base "$1").service
   command=$(sed -n 's/^ExecStart=//p' "$file" | sed 's#^/usr/bin/python3 #python3 #'); user=$(sed -n 's/^User=//p' "$file")
   if [ -e $W/next-fails ]; then rm -f $W/next-fails; return 0; fi
   if [ -e $W/fails ]; then return 0                    # started, and gone at the first look
   elif [ -e $W/deaf ] || [ -e $W/next-deaf ]; then rm -f $W/next-deaf; su -s /bin/sh "$user" -c 'exec sleep 300' >/dev/null 2>&1 &
   elif [ -e $W/plain ]; then python3 $W/listener.py "$(printf '%s\n' "$command" | sed -n 's/^.* --port \([0-9]*\).*$/\1/p')" >/dev/null 2>&1 &
   else su -s /bin/sh "$user" -c "umask 077; cd /opt/rupert-gateway && exec $command" > "$(logfile "$1")" 2>&1 &
   fi
   echo $! > "$(pidfile "$1")"
}
case "$*" in
 'show rupert-gateway -p User --value') cat $W/user ;;
 'show rupert-gateway -p ExecStart --value')
   # Adopted (--adopt-existing): the anchor drop-in makes the existing gateway's unit run /bin/true.
   if [ -f /etc/systemd/system/rupert-gateway.service.d/zzzz-room-instance-anchor.conf ]; then running=/bin/true; else running=$(cat $W/running); fi
   printf '{ path=/usr/bin/python3 ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n' "$running" ;;
 # The room instances are PartOf the existing gateway: its stop stops them, its restart restarts
 # the ones that run.
 'stop rupert-gateway')
   echo "systemctl $*" >> $W/calls
   for p in $W/pid $W/pid-*; do [ -e "$p" ] || continue; n=${p##*/}; if [ "$n" = pid ]; then u=familyroom; else u=${n#pid-}; fi; halt "rupert-gateway-$u.service"; done ;;
 'restart rupert-gateway')
   echo "systemctl $*" >> $W/calls
   for p in $W/pid $W/pid-*; do [ -e "$p" ] || continue; n=${p##*/}; if [ "$n" = pid ]; then u=familyroom; else u=${n#pid-}; fi
     if alive "rupert-gateway-$u.service"; then halt "rupert-gateway-$u.service"; launch "rupert-gateway-$u.service"; else rm -f "$p"; fi; done ;;
 'is-active --quiet rupert-gateway') [ ! -e $W/bedroom-down ] ;;
 'show rupert-gateway-'*' -p LoadState --value') if [ -e "/etc/systemd/system/$2" ] || [ -e $W/known ]; then echo loaded; else echo not-found; fi ;;
 'show rupert-gateway-'*' -p NRestarts --value') n=$(cat $W/restarts); echo "$n"; [ ! -e $W/looping ] || echo $((n + 1)) > $W/restarts ;;
 'is-active --quiet rupert-gateway-'*) alive "$3" ;;
 'is-enabled --quiet rupert-gateway-'*) [ ! -e "$W/disabled-$(base "$3")" ] ;;
 'start rupert-gateway-'*) echo "systemctl $*" >> $W/calls; launch "$2" ;;
 'restart rupert-gateway-'*) echo "systemctl $*" >> $W/calls; halt "$2"; launch "$2" ;;
 'enable rupert-gateway-'*) echo "systemctl $*" >> $W/calls; rm -f "$W/disabled-$(base "$2")" ;;
 'disable --now rupert-gateway-'*)
   echo "systemctl $*" >> $W/calls
   [ ! -e $W/unstoppable ] || exit 1
   halt "$3"; : > "$W/disabled-$(base "$3")" ;;
 *) echo "systemctl $*" >> $W/calls ;;
esac
STUB
# journalctl -u UNIT ...: what that room's process wrote, then anything a case adds.
cat > "$stubs/journalctl" <<'STUB'
#!/bin/sh
W=__WORK__
b=${2%.service}; b=${b#rupert-gateway-}
if [ "$b" = familyroom ]; then cat $W/service.log 2>/dev/null; else cat "$W/service-$b.log" 2>/dev/null; fi
cat $W/journal-extra 2>/dev/null
exit 0
STUB
sed -i "s#__WORK__#$work#" "$stubs/journalctl"
printf '#!/bin/sh\necho "systemd-run $*" >> %s\n' "$calls" > "$stubs/systemd-run"
sed -i "s#__WORK__#$work#" "$stubs/systemctl"
printf '#!/bin/sh\necho "systemd-analyze $*" >> %s\n[ ! -e %s/bad-unit ]\n' "$calls" "$work" > "$stubs/systemd-analyze"
chmod +x "$stubs"/*
export PATH="$stubs:$PATH" RUPERT_WAIT=6
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
# The installer under test, with the two things a container does not have: the Pi's model
# file and a wlan0. Everything else is the installer as it is.
grep -q '^interface=wlan0$' "$here/install_room_instance.sh" || fail 'the installer does not bind wlan0'
sed -e "s#/proc/device-tree/model#$work/model#" -e 's/^interface=wlan0$/interface=lo/' "$here/install_room_instance.sh" > "$work/install.sh"
grep -q "$work/model" "$work/install.sh"; grep -q '^interface=lo$' "$work/install.sh"

# A fake Home Assistant: one state per entity from a directory, only with the right token.
# Every service request is written down; there must never be one.
cat > "$work/ha.py" <<PY
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        name=self.path.rsplit('/',1)[1]
        if self.headers.get('Authorization')!='Bearer $ha_token' or not self.path.startswith('/api/states/') or '..' in name:self.send_response(401);self.end_headers();return
        try:body=open('$work/states/'+name,'rb').read()
        except OSError:self.send_response(404);self.end_headers();return
        self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(body)));self.end_headers();self.wfile.write(body)
    def do_POST(self):
        open('$work/ha-posts','a').write(self.path+'\n');self.send_response(200);self.send_header('Content-Length','2');self.end_headers();self.wfile.write(b'[]')
http.server.ThreadingHTTPServer(('127.0.0.1',8123),H).serve_forever()
PY
cat > "$work/listener.py" <<'PY'
import socket,sys,time
s=socket.socket();s.setsockopt(socket.SOL_SOCKET,socket.SO_REUSEADDR,1);s.bind(('127.0.0.1',int(sys.argv[1])));s.listen(8)
time.sleep(300)
PY
# A test certificate for localhost, laid out as the renewal leaves it: current -> a leaf directory.
cat > "$work/cert.py" <<'PY'
import datetime,os,shutil,subprocess,sys
leaf=sys.argv[1];key,pem=leaf+'/server.key',leaf+'/server.pem'
if shutil.which('openssl'):
    subprocess.run(['openssl','req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:prime256v1','-nodes','-keyout',key,'-out',pem,'-days','1','-subj','/CN=localhost',
                    '-addext','subjectAltName=DNS:localhost','-addext','basicConstraints=critical,CA:TRUE'],check=True,stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
else:
    from cryptography import x509
    from cryptography.hazmat.primitives import hashes,serialization
    from cryptography.hazmat.primitives.asymmetric import ec
    from cryptography.x509.oid import NameOID
    private=ec.generate_private_key(ec.SECP256R1());name=x509.Name([x509.NameAttribute(NameOID.COMMON_NAME,'localhost')])
    now=datetime.datetime.now(datetime.timezone.utc)
    cert=(x509.CertificateBuilder().subject_name(name).issuer_name(name).public_key(private.public_key()).serial_number(x509.random_serial_number())
          .not_valid_before(now-datetime.timedelta(minutes=5)).not_valid_after(now+datetime.timedelta(days=1))
          .add_extension(x509.SubjectAlternativeName([x509.DNSName('localhost')]),critical=False)
          .add_extension(x509.BasicConstraints(ca=True,path_length=None),critical=True).sign(private,hashes.SHA256()))
    open(key,'wb').write(private.private_bytes(serialization.Encoding.PEM,serialization.PrivateFormat.PKCS8,serialization.NoEncryption()))
    open(pem,'wb').write(cert.public_bytes(serialization.Encoding.PEM))
PY
# The room's tablet, in a few lines: what a kept instance tells it, over TLS.
cat > "$work/tablet.py" <<'PY'
import json,socket,ssl,sys
port,token,mode=int(sys.argv[1]),sys.argv[2],(sys.argv[3] if len(sys.argv)>3 else '')
context=ssl.create_default_context(cafile='/var/lib/rupert-gateway/current/server.pem')
raw=socket.create_connection(('127.0.0.1',port),timeout=15);s=context.wrap_socket(raw,server_hostname='localhost');f=s.makefile('rwb')
def send(o):f.write(json.dumps(o).encode()+b'\n');f.flush()
import os
send({'v':1,'type':'hello','device_id':os.environ.get('TABLET_ID','familyroom-tablet'),'token':token})
# kitchen: a room-lights tablet (room-lights-v1), told the room's lights and scenes. doorbell: the
# same tablet with the doorbell (doorbell-v1) as well.
actions=['light-state-v1','tv-key-v1','room-lights-v1'] if mode=='kitchen' else ['light-state-v1','tv-key-v1','room-lights-v1','doorbell-v1'] if mode=='doorbell' else ['light-state-v1','light-group-v1','light-room-v1','tv-key-v1']
send({'v':1,'type':'capabilities','runtime':'rupert-surface/0.1-dev','schema_versions':[1],'controls':['toggle'],'actions':actions})
seen={}
def ready():
    if mode=='kitchen':return 'room_lights' in seen and 'tv' in seen and bool(seen['tv']['tvs'][0]['keys'])
    if mode=='doorbell':return 'room_lights' in seen and 'tv' in seen and 'doorbell' in seen
    # lamps, lampgroup: a room without a TV, before and after its bulbs are one light.
    if mode=='lamps':return 'lighting' in seen and bool(seen['lighting']['lights'])
    if mode=='lampgroup':return 'light_groups' in seen and seen['light_groups']['scenes'][0]['available']
    # hold: stay connected until the gateway goes. plain: an instance without room controls.
    if mode=='hold' or not ('lighting' in seen and seen['lighting']['lights'] and 'tv' in seen and seen['tv']['tvs'][0]['keys']):return False
    return mode=='plain' or 'light_groups' in seen and seen['light_groups']['scenes'][0]['available']
try:
    while not ready():
        line=f.readline()
        if not line:break
        frame=json.loads(line);seen[frame['type']]=frame
except OSError:pass
if mode=='doorbell':
    print(json.dumps({'room_lights':[r['id'] for r in seen.get('room_lights',{}).get('lights',[])],'doorbell':seen.get('doorbell',{}).get('doorbell')}));sys.exit(0)
if mode=='kitchen':
    print(json.dumps({'room_lights':[r['id'] for r in seen.get('room_lights',{}).get('lights',[])],'scenes':[r['id'] for r in seen.get('room_lights',{}).get('scenes',[])],
                      'lighting':'lighting' in seen,'light_groups':'light_groups' in seen,'tv':[t['id'] for t in seen.get('tv',{}).get('tvs',[])]}));sys.exit(0)
print(json.dumps({'lights':[r['id'] for r in seen.get('lighting',{}).get('lights',[])],
                  'group':[g['id'] for g in seen.get('light_groups',{}).get('groups',[])],
                  'scenes':[r['id'] for r in seen.get('light_groups',{}).get('scenes',[])],
                  'tv':[(t['id'],t['keys']) for t in seen.get('tv',{}).get('tvs',[])]}))
PY
python3 "$work/ha.py" & ha=$!
stop_all() { kill "$ha" 2>/dev/null || true; for p in "$work"/pid "$work"/pid-*; do [ ! -e "$p" ] || kill "$(cat "$p")" 2>/dev/null || true; done; [ -z "${busy:-}" ] || kill "$busy" 2>/dev/null || true; }
trap stop_all EXIT
sleep 1

lamp() { printf '{"entity_id":"%s","state":"on","attributes":{"brightness":128,"color_mode":"color_temp","color_temp_kelvin":2700}}' "$1" > "$work/states/$1"; }
group() { printf '{"entity_id":"%s","state":"%s","attributes":{"cync_target":"%s","member_count":%s}}' "$1" "$2" "$3" "$4" > "$work/states/$1"; }
# Everything of the existing gateway, by content, owner and mode. It must never change.
existing() { (cd / && find opt/rupert-gateway etc/rupert-gateway var/lib/rupert-gateway etc/systemd/system/rupert-gateway.service etc/systemd/system/rupert-gateway.service.d etc/systemd/system/rupert-gateway-renew.service \
    -exec stat -c '%n %U %G %a %F' {} \; | LC_ALL=C sort; find opt/rupert-gateway etc/rupert-gateway var/lib/rupert-gateway etc/systemd/system/rupert-gateway.service etc/systemd/system/rupert-gateway.service.d -type f -exec sha256sum {} \; | LC_ALL=C sort); }
# Everything any room instance could have left.
rooms() { (cd / && ls -d etc/rupert-gateway-* var/lib/rupert-gateway-* etc/systemd/system/rupert-gateway-*.service etc/systemd/system/multi-user.target.wants/rupert-gateway-* 2>/dev/null | grep -v '^etc/systemd/system/rupert-gateway-renew.service$' || true); }
host() {  # a fresh fake host: the existing gateway, its files, its certificate, Home Assistant's entities
    for p in "$work"/pid "$work"/pid-*; do [ ! -e "$p" ] || { kill "$(cat "$p")" 2>/dev/null || true; rm -f "$p"; }; done
    rm -rf /opt/rupert-gateway /etc/rupert-gateway /etc/rupert-gateway-* /var/lib/rupert-gateway /var/lib/rupert-gateway-* /etc/systemd/system/rupert-gateway* /var/backups/rupert-gateway-*
    for flag in bedroom-down known looping fails deaf plain start-refused unstoppable bad-unit next-fails next-deaf journal-extra; do rm -f "${work:?}/$flag"; done
    rm -f "$work"/disabled-*
    mkdir -p /opt/rupert-gateway /etc/rupert-gateway /etc/systemd/system/rupert-gateway.service.d /var/lib/rupert-gateway/leaf-test
    # Every gateway module in this directory, so that a module added later is never missing
    # here (doorbell_call.py once was). A case that needs older code removes what it must.
    for module in "$here"/*.py; do case "${module##*/}" in test_*) ;; *) install -o root -g root -m644 "$module" "/opt/rupert-gateway/${module##*/}" ;; esac; done
    # The capability registry (gateway/capabilities), as refresh_gateway.sh installs it.
    install -d -o root -g root -m755 /opt/rupert-gateway/capabilities
    for module in "$here"/capabilities/*.py; do install -o root -g root -m644 "$module" "/opt/rupert-gateway/capabilities/${module##*/}"; done
    printf '{"bedroom-tablet":"%s"}' "$bedroom_token" > /etc/rupert-gateway/devices.json
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["bedroom-tablet"],"bindings":{"bedroom_left":"light.bed_left","bedroom_right":"light.bed_right"},"labels":{"bedroom_left":"Left","bedroom_right":"Right"}}' "$ha_token" > /etc/rupert-gateway/lights.json
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["bedroom-tablet"],"tv":{"id":"bedroom_tv","media_player":"media_player.bed_tv","remote":"remote.bed_tv","keys":["up","down"]}}' "$ha_token" > /etc/rupert-gateway/tv.json
    chown gw /etc/rupert-gateway/*.json; chmod 600 /etc/rupert-gateway/*.json
    printf '[Service]\nUser=gw\nExecStart=/usr/bin/python3 -u /opt/rupert-gateway/server.py\n' > /etc/systemd/system/rupert-gateway.service
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$bedroom" > /etc/systemd/system/rupert-gateway.service.d/zzz-light-group_light-room.conf
    printf '[Service]\nExecStart=/usr/bin/python3 /opt/rupert-gateway/renew_certificate.py\n' > /etc/systemd/system/rupert-gateway-renew.service
    cp "$work/leaf/server.key" "$work/leaf/server.pem" /var/lib/rupert-gateway/leaf-test/
    chgrp -R gw /var/lib/rupert-gateway/leaf-test; chmod 750 /var/lib/rupert-gateway/leaf-test; chmod 640 /var/lib/rupert-gateway/leaf-test/*
    ln -s leaf-test /var/lib/rupert-gateway/current
    rm -rf "${work:?}/states"; mkdir "$work/states"
    lamp light.fam_left; lamp light.fam_right; lamp light.bed_left; lamp light.bed_right; lamp light.fam_wall
    group "$entity" on group 2; group light.rupert_bedroom_lamps on group 2
    for e in media_player.fam_tv remote.fam_tv; do printf '{"entity_id":"%s","state":"on","attributes":{}}' "$e" > "$work/states/$e"; done
    echo gw > "$work/user"; printf '%s' "$bedroom" > "$work/running"; echo 0 > "$work/restarts"; : > "$calls"
}
stage=$work/stage
resum() { (cd "$stage" && sha256sum $(ls | grep -v SHA256SUMS) > SHA256SUMS); }
staging() {  # the family room's files as they would be staged, private ones owner-only
    rm -rf "${work:?}/stage"; mkdir "$stage"
    printf '{"familyroom-tablet":"%s"}' "$room_token" > "$stage/devices.json"
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["familyroom-tablet"],"bindings":{"familyroom_left":"light.fam_left","familyroom_right":"light.fam_right"},"labels":{"familyroom_left":"LEFT","familyroom_right":"RIGHT"}}' "$ha_token" > "$stage/lights.json"
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["familyroom-tablet"],"tv":{"id":"familyroom_tv","media_player":"media_player.fam_tv","remote":"remote.fam_tv","keys":["power_on","power_off","volume_up","volume_down","rewind","fast_forward","play_pause"]}}' "$ha_token" > "$stage/tv.json"
    printf '{"version":1,"title":"Family room","controls":[{"id":"status","type":"text","label":"Ready"}]}' > "$stage/room.json"
    printf '# the family room\nLIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\n\nTV_EXTRA_KEYS=%s\n' "$entity" "$scenes" "$extra" > "$stage/instance.env"
    chmod 600 "$stage/devices.json" "$stage/lights.json" "$stage/tv.json"; chmod 644 "$stage/room.json" "$stage/instance.env"
    resum
}
env_() { printf "$@" > "$stage/instance.env"; resum; }
# An installed instance's command in the options its room file stands for, in the order the
# installer wrote them before room.json, so that every case below says what the instance runs.
# The unit itself has the transport options and --room, nothing else (checked here too).
command_of() {
    python3 - "${1:-$unit_file}" <<'PY'
import json,os,sys
lines=[l[len('ExecStart='):] for l in open(sys.argv[1]).read().split('\n') if l.startswith('ExecStart=')]
assert len(lines)==1,'one command'
words=lines[0].split()
if '--room' not in words:print(lines[0]);sys.exit(0)
assert words[-2]=='--room' and words.count('--room')==1,'--room comes last, once'
for option in ('--home-assistant-config','--light-group','--tv-config','--doorbell','--room-lights','--rupertlife-config'):assert option not in words,option
path=words[-1];here=os.path.dirname(path)
room=json.load(open(path));caps=room['capabilities'];state=room['state']
out=words[:-2]
if 'rupertlife' in caps:out+=['--rupertlife-config',here+'/adapter.json','--rupertlife-cache',state+'/display.json']
out+=['--home-assistant-config',here+'/lights.json','--light-ledger',state+'/light-actions.sqlite3','--tv-config',here+'/tv.json']
group=caps.get('light-groups')
if group:
    out+=['--light-group',group['id'],'--light-group-entity',json.load(open(here+'/lights.json'))['group_entity']]
    if 'members' in group:out+=['--light-group-members',','.join(group['members'])]
    if 'scenes' in group:out+=['--light-scenes',','.join('%s=%d'%i for i in group['scenes'].items())]
    if 'ceiling' in group:out+=['--light-ceiling-group',group['ceiling']]
if caps['tv'].get('extra_keys'):out+=['--tv-extra-keys',','.join(caps['tv']['extra_keys'])]
if group and 'room_scenes' in group:out+=['--room-scenes',here+'/room-scenes.json']
if 'room-lights' in caps:out+=['--room-lights',here+'/room-lights.json']
if 'doorbell' in caps:out+=['--doorbell',here+'/doorbell.json']
if caps['tv'].get('recents'):out+=['--tv-recents',state+'/tv-recents.json']
if caps['tv'].get('tv_text'):out+=['--tv-text',here+'/tvtext.json']
print(' '.join(out))
PY
}
# The private lights file as staged, but for the room entity the installer adds to it.
same_lights() { python3 -c 'import json,sys;a=json.load(open(sys.argv[1]));b=json.load(open(sys.argv[2]));b.pop("group_entity",None);sys.exit(a!=b)' "$1" "$2"; }
install_() { sh "$work/install.sh" "$@"; }
gone() {  # $1 = what happened: no trace of the room, its process stopped, the existing gateway as it was
    [ -z "$(rooms)" ] || fail "left something behind after $1: $(rooms)"
    [ ! -e "$work/pid" ] || fail "left the instance running after $1"
    [ "$(existing)" = "$before" ] || fail "changed the existing gateway: $1"
    if grep -v "$unit" "$calls" | grep -q 'rupert-gateway'; then fail "touched another unit: $1"; fi
}
private() {  # nothing private in what the installer printed
    for word in "$ha_token" "$room_token" "$bedroom_token" "$bell_device" event.k_door light.fam_ light.rupert_ light.k_ input_select. script.k_ media_player. remote.fam 127.0.0.1 192.0.2.44 tv-text-pairing; do
        if printf '%s' "$1" | grep -qF -- "$word"; then fail "printed something private ($2)"; fi
    done
}

mkdir "$work/leaf"; python3 "$work/cert.py" "$work/leaf"

# 1. Healthy, the whole family room: the files, owners and modes; the one command; the order
#    of the systemd steps; the existing gateway untouched; and the instance itself answering.
host; staging; before=$(existing)
out=$(install_ $room $port "$stage" 2>&1) || fail "healthy install not kept: $out $(cat "$work/service.log" 2>/dev/null)"
echo "$out" | grep -q '^KEPT' || fail 'no KEPT line'
private "$out" 'healthy install'
[ "$(sed -n 1p "$unit_file")" = "# Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $room" ] || fail 'unit marker'
[ "$(grep -c '^ExecStart=' "$unit_file")" = 1 ] || fail 'more than one command'
[ "$(command_of)" = "$full" ] || fail "command: $(command_of)"
for line in 'User=gw' 'Group=gw' 'PartOf=rupert-gateway.service' 'WorkingDirectory=/opt/rupert-gateway' 'Restart=on-failure' 'UMask=0077' "StateDirectory=rupert-gateway-$room-cache" \
            'StateDirectoryMode=0700' 'NoNewPrivileges=true' 'ProtectSystem=strict' 'ProtectHome=true' 'PrivateTmp=true' 'WantedBy=multi-user.target'; do
    grep -qx -- "$line" "$unit_file" || fail "unit lacks $line"
done
[ "$(stat -c '%U %G %a' "$unit_file")" = 'root root 644' ] || fail 'unit owner or mode'
[ "$(stat -c '%U %G %a' "$config")" = 'root gw 750' ] || fail 'private directory owner or mode'
for f in devices.json lights.json tv.json; do
    [ "$(stat -c '%U %G %a' "$config/$f")" = 'gw gw 600' ] || fail "$f owner or mode"
    [ "$f" = lights.json ] || cmp -s "$stage/$f" "$config/$f" || fail "$f content"
done
#    The room file: the unit runs the transport options and --room, the room entity is in
#    lights.json, the interface the staged room.json under its own name.
[ "$(sed -n 's/^ExecStart=//p' "$unit_file")" = "$start --room $config/room.json" ] || fail "the unit command: $(sed -n 's/^ExecStart=//p' "$unit_file")"
same_lights "$stage/lights.json" "$config/lights.json" || fail 'lights.json content'
[ "$(python3 -c 'import json,sys;print(json.load(open(sys.argv[1]))["group_entity"])' "$config/lights.json")" = "$entity" ] || fail 'the room entity is not in lights.json'
[ "$(stat -c '%U %G %a' "$config/interface.json")" = 'root root 644' ] || fail 'interface.json owner or mode'; cmp -s "$stage/room.json" "$config/interface.json" || fail 'interface.json content'
[ "$(stat -c '%U %G %a' "$config/room.json")" = 'root root 644' ] || fail 'room.json owner or mode'
python3 -c 'import json,sys;r=json.load(open(sys.argv[1]));assert r["room"]==sys.argv[2] and r["state"]==sys.argv[3] and r["version"]==1' "$config/room.json" $room "$cache" || fail 'room.json is not this room'
if grep -qF "$entity" "$config/room.json" || grep -qF "$ha_token" "$config/room.json"; then fail 'room.json holds an entity id or a token'; fi
[ ! -e "$config/instance.env" ] && [ ! -e "$config/adapter.json" ] || fail 'installed a file the instance does not read'
[ "$(stat -c '%U %G %a' "$cache")" = 'gw gw 700' ] || fail 'cache directory owner or mode'
[ "$(stat -c '%U %a' "$cache/light-actions.sqlite3")" = 'gw 600' ] || fail 'the instance did not open its own ledger'
[ "$(existing)" = "$before" ] || fail 'the existing gateway changed'
[ ! -e /opt/rupert-gateway/__pycache__ ] || fail 'left a bytecode cache in the code directory'
verify=$(grep -n "systemd-analyze verify $unit_file" "$calls" | cut -d: -f1); reload=$(grep -n 'systemctl daemon-reload' "$calls" | head -n1 | cut -d: -f1)
enable=$(grep -n "systemctl enable $unit" "$calls" | cut -d: -f1); started=$(grep -n "systemctl start $unit" "$calls" | cut -d: -f1)
[ -n "$verify" ] && [ -n "$reload" ] && [ -n "$enable" ] && [ -n "$started" ] && [ "$verify" -lt "$reload" ] && [ "$reload" -lt "$enable" ] && [ "$enable" -lt "$started" ] || fail 'order of the systemd steps'
[ "$(grep -c "systemctl start $unit" "$calls")" = 1 ] || fail 'started more than once'
if grep -v "$unit" "$calls" | grep -q 'rupert-gateway'; then fail 'a systemd step named another gateway unit'; fi
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the instance did not answer its tablet'
[ "$told" = '{"lights": ["familyroom_left", "familyroom_right"], "group": ["familyroom"], "scenes": ["movie", "game_day", "bright", "all_off"], "tv": [["familyroom_tv", ["power_on", "power_off", "volume_up", "volume_down", "rewind", "fast_forward", "play_pause"]]]}' ] || fail "what the tablet was told: $told"
if python3 "$work/tablet.py" $port "$bedroom_token" 2>/dev/null | grep -q familyroom_left; then fail 'the instance took the bedroom tablet credential'; fi

# 2. A second install of the same room is refused and leaves the first exactly as it is.
kept=$(cd / && find "etc/rupert-gateway-$room" "$unit_file" -exec stat -c '%n %U %G %a' {} \; ; sha256sum "$unit_file" "$config"/*); : > "$calls"
if install_ $room 9445 "$stage" >/dev/null 2>&1; then fail 'installed a room that exists'; fi
[ "$(cd / && find "etc/rupert-gateway-$room" "$unit_file" -exec stat -c '%n %U %G %a' {} \; ; sha256sum "$unit_file" "$config"/*)" = "$kept" ] || fail 'a refused second install changed the first'
[ ! -s "$calls" ] || fail 'a refused second install touched services'
kill -0 "$(cat "$work/pid")" || fail 'a refused second install stopped the instance'

# 3. --remove, while its tablet is connected: only what the installer created, all of it.
python3 "$work/tablet.py" $port "$room_token" hold >/dev/null 2>&1 & busy=$!; sleep 1; : > "$calls"
out=$(install_ --remove $room 2>&1) || fail "remove failed: $out"
echo "$out" | grep -q '^Removed' || fail 'no Removed line'
grep -q "systemctl disable --now $unit" "$calls" || fail 'remove did not stop and disable the unit'
gone 'remove'
#    ... a root-only copy kept first: the unit, the private files, the ledger.
saved=$(ls -d /var/backups/rupert-gateway-$room-removed-* 2>/dev/null)
[ -n "$saved" ] && [ "$(stat -c '%U %a' "$saved")" = 'root 700' ] || fail 'remove kept no root-only copy'
cmp -s "$saved/config/devices.json" "$stage/devices.json" && [ -f "$saved/unit" ] && [ -f "$saved/state/light-actions.sqlite3" ] || fail 'the copy kept by remove is not whole'
echo "$out" | grep -q "A root-only copy of them is in $saved" || fail 'remove did not say where the copy is'
wait "$busy" 2>/dev/null || true; busy=
# ... and the same room installs again at once on the same port, though it was only just closed.
out=$(install_ $room $port "$stage" 2>&1) || fail "could not install again after a remove: $out"
install_ --remove $room >/dev/null; gone 'the second remove'
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a lamp or a TV'

# 4. Without a room entity: the lamps one by one and the TV, and no scene at all.
host; staging; env_ '# no lamp group yet\nTV_EXTRA_KEYS=%s\n' "$extra"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused a room without a lamp group'
[ "$(command_of)" = "$start $tail_ --tv-extra-keys $extra" ] || fail "command without a room entity: $(command_of)"
told=$(python3 "$work/tablet.py" $port "$room_token" plain) || fail 'the plain instance did not answer'
[ "$told" = '{"lights": ["familyroom_left", "familyroom_right"], "group": [], "scenes": [], "tv": [["familyroom_tv", ["power_on", "power_off", "volume_up", "volume_down", "rewind", "fast_forward", "play_pause"]]]}' ] || fail "what the plain instance told its tablet: $told"
install_ --remove $room >/dev/null; gone 'removing the plain instance'
#    Nothing in instance.env at all: no option beyond the files.
host; staging; env_ ''; sed -i 's/,"rewind","fast_forward","play_pause"//' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused an empty instance.env'
[ "$(command_of)" = "$start $tail_" ] || fail 'command with an empty instance.env'
install_ --remove $room >/dev/null; gone 'removing the bare instance'
#    A room entity and the default scenes: no --light-scenes.
host; staging; env_ 'LIGHT_GROUP_ENTITY=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$extra"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused a room with the default scenes'
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --tv-extra-keys $extra" ] || fail 'command with the default scenes'
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the default-scene instance did not answer'
echo "$told" | grep -qF '"scenes": ["morning", "evening", "night", "all_off"]' || fail "default scenes: $told"
install_ --remove $room >/dev/null; gone 'removing the default-scene instance'

# 4b. A room with a third light that is not a lamp (a wall dimmer). With the room entity the
#     lamp group is named in instance.env, the entity is checked as a group of that many, and
#     the tablet is shown three lights and a group of the two lamps.
members=familyroom_left,familyroom_right
dimmer() {  # lights.json binds the two lamps and the dimmer
    sed -i 's/"familyroom_right":"light.fam_right"}/"familyroom_right":"light.fam_right","familyroom_dimmer":"light.fam_wall"}/; s/"familyroom_right":"RIGHT"}/"familyroom_right":"RIGHT","familyroom_dimmer":"WALL"}/' "$stage/lights.json"
    grep -q familyroom_dimmer "$stage/lights.json" || fail 'the test could not add the dimmer'; chmod 600 "$stage/lights.json"; resum
}
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$scenes" "$extra"; before=$(existing)
out=$(install_ $room $port "$stage" 2>&1) || fail "refused a room with a dimmer and its lamps named: $out $(cat "$work/service.log" 2>/dev/null)"
private "$out" 'the room with a dimmer'; if printf '%s' "$out" | grep -qF familyroom_; then fail 'printed a control id'; fi
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --light-group-members $members --light-scenes $scenes --tv-extra-keys $extra" ] || fail "command with the lamps named: $(command_of)"
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the instance with a dimmer did not answer'
[ "$told" = '{"lights": ["familyroom_left", "familyroom_right", "familyroom_dimmer"], "group": ["familyroom"], "scenes": ["movie", "game_day", "bright", "all_off"], "tv": [["familyroom_tv", ["power_on", "power_off", "volume_up", "volume_down", "rewind", "fast_forward", "play_pause"]]]}' ] || fail "what the instance with a dimmer told its tablet: $told"
install_ --remove $room >/dev/null; gone 'removing the instance with a dimmer'
#    The dimmer reported unavailable (the hub not added yet) does not stop the room's group.
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\n' "$entity" "$members"; sed -i 's/,"rewind","fast_forward","play_pause"//' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum
rm "$work/states/light.fam_wall"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused a room whose dimmer is not reporting'
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --light-group-members $members" ] || fail 'command with the dimmer not reporting'
install_ --remove $room >/dev/null; gone 'removing the instance whose dimmer is not reporting'
#    Without a room entity three lights need nothing more: each its own on/off, no group.
host; staging; dimmer; env_ 'TV_EXTRA_KEYS=%s\n' "$extra"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused three lights without a lamp group'
[ "$(command_of)" = "$start $tail_ --tv-extra-keys $extra" ] || fail 'command for three lights without a lamp group'
told=$(python3 "$work/tablet.py" $port "$room_token" plain) || fail 'the plain instance with a dimmer did not answer'
echo "$told" | grep -qF '"lights": ["familyroom_left", "familyroom_right", "familyroom_dimmer"], "group": [], "scenes": []' || fail "three lights without a group: $told"
install_ --remove $room >/dev/null; gone 'removing the plain instance with a dimmer'
#    Two lamps, both named: the same room as without the line, with the option given.
host; staging; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$scenes" "$extra"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused both lamps of a two-lamp room named'
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --light-group-members $members --light-scenes $scenes --tv-extra-keys $extra" ] || fail 'command with both lamps of two named'
install_ --remove $room >/dev/null; gone 'removing the two-lamp instance with its lamps named'

# 4c. Whole-room scenes from room-scenes.json and the dimmer as the ceiling group. A season of
#     every day, so that what the tablet is shown does not depend on the date of the run.
ceiling=familyroom_ceiling
room_scenes() {  # $1 = with or without the ceiling
    if [ "${1:-}" = ceiling ]; then c=',"ceiling":{"level":50}'; z=',"ceiling":{"level":0}'; else c=; z=; fi
    printf '{"version":1,"seasons":{"always":{"from":"01-01","to":"12-31"}},"scenes":[{"id":"chill","lamps":{"level":60,"tone":"warm"}%s},{"id":"all_off","lamps":{"level":0}%s},{"id":"holiday","season":"always","lamps":{"level":100,"tones":{"familyroom_left":"red","familyroom_right":"green"}}%s}]}' "$c" "$z" "$z" > "$stage/room-scenes.json"
    chmod 644 "$stage/room-scenes.json"; resum
}
whole='LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nROOM_SCENES=room-scenes.json\nLIGHT_CEILING_GROUP=%s\nTV_EXTRA_KEYS=%s\n'
host; staging; dimmer; room_scenes ceiling; env_ "$whole" "$entity" "$members" "$ceiling" "$extra"; before=$(existing)
out=$(install_ $room $port "$stage" 2>&1) || fail "refused the whole room: $out $(cat "$work/service.log" 2>/dev/null)"
private "$out" 'the whole room'; if printf '%s' "$out" | grep -qF familyroom_; then fail 'printed a control id'; fi
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --light-group-members $members --light-ceiling-group $ceiling --tv-extra-keys $extra --room-scenes $config/room-scenes.json" ] || fail "command for the whole room: $(command_of)"
[ "$(stat -c '%U %G %a' "$config/room-scenes.json")" = 'root root 644' ] || fail 'room-scenes.json owner or mode'; cmp -s "$stage/room-scenes.json" "$config/room-scenes.json" || fail 'room-scenes.json content'
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the whole room did not answer'
[ "$told" = '{"lights": ["familyroom_left", "familyroom_right", "familyroom_dimmer"], "group": ["familyroom", "familyroom_ceiling"], "scenes": ["chill", "all_off", "holiday"], "tv": [["familyroom_tv", ["power_on", "power_off", "volume_up", "volume_down", "rewind", "fast_forward", "play_pause"]]]}' ] || fail "what the whole room told its tablet: $told"
install_ --remove $room >/dev/null; gone 'removing the whole room'
#    The example file as it is in the repository, its lamps named as this room names them.
host; staging; dimmer; cp "$here/examples/familyroom-scenes.json" "$stage/room-scenes.json"; chmod 644 "$stage/room-scenes.json"; env_ "$whole" "$entity" "$members" "$ceiling" "$extra"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused the example scene file'
install_ --remove $room >/dev/null; gone 'removing the room with the example scenes'
#    Whole-room scenes in a room of two lamps: no ceiling group.
host; staging; room_scenes; env_ 'LIGHT_GROUP_ENTITY=%s\nROOM_SCENES=room-scenes.json\nTV_EXTRA_KEYS=%s\n' "$entity" "$extra"; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused whole-room scenes in a room of two lamps'
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --tv-extra-keys $extra --room-scenes $config/room-scenes.json" ] || fail 'command for whole-room scenes without a ceiling'
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the two-lamp room with whole-room scenes did not answer'
echo "$told" | grep -qF '"group": ["familyroom"], "scenes": ["chill", "all_off", "holiday"]' || fail "whole-room scenes without a ceiling: $told"
install_ --remove $room >/dev/null; gone 'removing the two-lamp room with whole-room scenes'
#    Installed code from before these options still installs a room that does not use them.
host; staging; sed -i "s/'--room-scenes'/'--room-scene-file'/" /opt/rupert-gateway/server.py; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'older installed code refused a room without whole-room scenes'
install_ --remove $room >/dev/null; gone 'removing the room on older code'

# 4d. A room of independent lights (room-lights-v1), as the kitchen: five lights, one with modes,
#     scenes that set every light, no lamp group. lights.json binds the five and names the
#     ceiling's mode select and script.
kitchen_() {
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["familyroom-tablet"],"bindings":{"kitchen":"light.k_ceiling","counter":"light.k_counter","table":"light.k_table","corner_lamp":"light.k_corner_lamp","hall":"light.k_hall"},"labels":{"kitchen":"K","counter":"I","table":"D","corner_lamp":"L","hall":"F"},"modes":{"kitchen":{"select":"input_select.k_mode","script":"script.k_mode"}}}' "$ha_token" > "$stage/lights.json"
    chmod 600 "$stage/lights.json"; cp "$here/examples/kitchen-room-lights.json" "$stage/room-lights.json"; chmod 644 "$stage/room-lights.json"
    for e in light.k_ceiling light.k_counter light.k_table light.k_corner_lamp light.k_hall; do lamp $e; done
    printf '{"entity_id":"input_select.k_mode","state":"bright","attributes":{}}' > "$work/states/input_select.k_mode"
    resum
}
host; staging; kitchen_; env_ 'ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\n' "$extra"; before=$(existing)
out=$(install_ $room $port "$stage" 2>&1) || fail "refused the kitchen: $out $(cat "$work/service.log" 2>/dev/null)"
private "$out" 'the kitchen'; if printf '%s' "$out" | grep -qF -e corner_lamp -e counter; then fail 'printed a light id'; fi
[ "$(command_of)" = "$start $tail_ --tv-extra-keys $extra --room-lights $config/room-lights.json" ] || fail "command for the kitchen: $(command_of)"
[ "$(stat -c '%U %G %a' "$config/room-lights.json")" = 'root root 644' ] || fail 'room-lights.json owner or mode'; cmp -s "$stage/room-lights.json" "$config/room-lights.json" || fail 'room-lights.json content'
[ "$(stat -c '%U %G %a' "$config/lights.json")" = 'gw gw 600' ] || fail 'the kitchen lights.json owner or mode'
told=$(python3 "$work/tablet.py" $port "$room_token" kitchen) || fail 'the kitchen did not answer'
[ "$told" = '{"room_lights": ["kitchen", "counter", "table", "corner_lamp", "hall"], "scenes": ["morning", "cooking", "dinner", "evening", "full_on"], "lighting": false, "light_groups": false, "tv": ["familyroom_tv"]}' ] || fail "what the kitchen told its tablet: $told"
install_ --remove $room >/dev/null; gone 'removing the kitchen'
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a light or a TV'

# 4e. The kitchen with its doorbell (doorbell-v1): doorbell.json owner-only like tv.json, and
#     --doorbell. The fake Home Assistant has no WebSocket API, so the instance keeps trying, with
#     its back-off, and tells its tablet the doorbell is not available; it stays up all the same.
doorbell_() {  # $1, optional: the allowed tablet
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["%s"],"doorbell":{"id":"front_door","label":"Front door","device_id":"%s","events":{"chime":"event.k_door_chime","motion":"event.k_door_motion"}}}' "$ha_token" "${1:-familyroom-tablet}" "$bell_device" > "$stage/doorbell.json"
    chmod 600 "$stage/doorbell.json"; resum
}
kitchen_bell='ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\nDOORBELL=doorbell.json\n'
host; staging; kitchen_; doorbell_; env_ "$kitchen_bell" "$extra"; before=$(existing)
out=$(install_ $room $port "$stage" 2>&1) || fail "refused the kitchen with its doorbell: $out $(cat "$work/service.log" 2>/dev/null)"
private "$out" 'the kitchen with its doorbell'
[ "$(command_of)" = "$start $tail_ --tv-extra-keys $extra --room-lights $config/room-lights.json --doorbell $config/doorbell.json" ] || fail "command for the doorbell: $(command_of)"
[ "$(stat -c '%U %G %a' "$config/doorbell.json")" = 'gw gw 600' ] || fail 'doorbell.json owner or mode'; cmp -s "$stage/doorbell.json" "$config/doorbell.json" || fail 'doorbell.json content'
told=$(python3 "$work/tablet.py" $port "$room_token" doorbell) || fail 'the kitchen with its doorbell did not answer'
[ "$told" = '{"room_lights": ["kitchen", "counter", "table", "corner_lamp", "hall"], "doorbell": {"id": "front_door", "label": "Front door", "available": false}}' ] || fail "what the kitchen told its tablet of the doorbell: $told"
grep -q '"stage":"reconnect_wait"' "$work/service.log" || fail 'the doorbell did not back off'
if grep -qF -e "$bell_device" -e "$ha_token" -e event.k_door "$work/service.log"; then fail 'the instance logged something private'; fi
install_ --remove $room >/dev/null; gone 'removing the kitchen with its doorbell'
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a light or a TV'

# 4f. The keyboard path to the TV (tv-text-v1): tvtext.json owner-only like tv.json, never
#     printed, and --tv-text; the instance takes it (it logs tv_text on, nothing of the file).
#     Nothing is asked of the TV: no tablet opens the keyboard here.
tvtext_() {  # $1, optional: the pairing file's path
    printf '{"host":"192.0.2.44","pairing_file":"%s"}' "${1:-$cache/tv-text-pairing.json}" > "$stage/tvtext.json"
    chmod 600 "$stage/tvtext.json"; resum
}
host; staging; tvtext_; env_ '# the family room\nLIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\nTV_TEXT=tvtext.json\n' "$entity" "$scenes" "$extra"; before=$(existing)
out=$(install_ $room $port "$stage" 2>&1) || fail "refused the family room with its keyboard path: $out $(cat "$work/service.log" 2>/dev/null)"
private "$out" 'the keyboard path'
[ "$(command_of)" = "$full --tv-text $config/tvtext.json" ] || fail "command with the keyboard path: $(command_of)"
[ "$(stat -c '%U %G %a' "$config/tvtext.json")" = 'gw gw 600' ] || fail 'tvtext.json owner or mode'; cmp -s "$stage/tvtext.json" "$config/tvtext.json" || fail 'tvtext.json content'
python3 -c 'import json,sys;assert json.load(open(sys.argv[1]))["capabilities"]["tv"]["tv_text"] is True' "$config/room.json" || fail 'room.json has no tv_text'
grep -q '"event": "tv_text", "state": "on"' "$work/service.log" || fail "the instance did not take its keyboard file: $(grep tv_text "$work/service.log")"
if grep -qF -e 192.0.2.44 -e tv-text-pairing "$work/service.log"; then fail 'the instance logged the keyboard file'; fi
install_ --remove $room >/dev/null; gone 'removing the family room with its keyboard path'
#    Installed again, then --update without it: tvtext.json goes, and the update's restore puts it back.
host; staging; tvtext_; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\nTV_TEXT=tvtext.json\n' "$entity" "$scenes" "$extra"
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused the keyboard path a second time'
env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$scenes" "$extra"; rm "$stage/tvtext.json"; resum
out=$(install_ --update $room "$stage" 2>&1) || fail "the update without the keyboard path not kept: $out"
[ ! -e "$config/tvtext.json" ] || fail 'the update left tvtext.json'
[ "$(command_of)" = "$full" ] || fail "command after the update: $(command_of)"
sh /var/backups/rupert-gateway-$room-update-*/restore.sh >/dev/null 2>&1 || fail 'the restore of the update did not run'
[ -f "$config/tvtext.json" ] && [ "$(stat -c '%U %G %a' "$config/tvtext.json")" = 'gw gw 600' ] || fail 'the restore did not put tvtext.json back'
rm -rf /var/backups/rupert-gateway-$room-update-*; : > "$calls"
install_ --remove $room >/dev/null; gone 'removing the family room after the keyboard path'

# 5. With the optional read-only adapter: its file, its options, its own display cache path.
#    The stub runs a plain listener here, so nothing asks the adapter's upstream anything.
host; staging; : > "$work/plain"; before=$(existing)
printf '{"base_url":"https://example-rupert-life.cloudfunctions.net","token":"upstream-test-token-0123456789","contract":"rupert-surface-v1"}' > "$stage/adapter.json"; chmod 600 "$stage/adapter.json"; resum
out=$(install_ $room $port "$stage" 2>&1) || fail "refused the optional adapter: $out"
[ "$(command_of)" = "$start --rupertlife-config $config/adapter.json --rupertlife-cache $cache/display.json $tail_ --light-group $room --light-group-entity $entity --light-scenes $scenes --tv-extra-keys $extra" ] || fail 'command with the adapter'
[ "$(stat -c '%U %G %a' "$config/adapter.json")" = 'gw gw 600' ] || fail 'adapter.json owner or mode'
if printf '%s' "$out" | grep -q 'upstream-test-token'; then fail 'printed the upstream credential'; fi
install_ --remove $room >/dev/null; gone 'removing the instance with an adapter'

# 6. An instance that does not come up, is not listening, has to be restarted by systemd, or
#    whose unit systemd will not take, is NOT KEPT, and everything is removed again.
for trouble in fails deaf looping start-refused bad-unit; do
    host; staging; : > "$work/$trouble"; before=$(existing)
    if out=$(install_ $room $port "$stage" 2>&1); then fail "kept an instance that $trouble"; fi
    echo "$out" | grep -q '^NOT KEPT' || fail "no NOT KEPT line when the instance $trouble: $out"
    if echo "$out" | grep -q '^KEPT'; then fail "said KEPT when the instance $trouble"; fi
    private "$out" "$trouble"; gone "an instance that $trouble"
done
#    The real server.py refusing its own files: here a key the gateway account cannot read.
host; staging; before=$(existing); chmod 600 /var/lib/rupert-gateway/leaf-test/server.key; before=$(existing)
if out=$(install_ $room $port "$stage" 2>&1); then fail 'kept an instance that cannot read its key'; fi
echo "$out" | grep -q '^NOT KEPT' || fail 'no NOT KEPT line for an unreadable key'; gone 'an unreadable key'
#    The existing gateway going down during the watch.
host; staging; before=$(existing)
( sleep 3; : > "$work/bedroom-down" ) & later=$!
if out=$(install_ $room $port "$stage" 2>&1); then fail 'kept an instance while the existing gateway went down'; fi
wait "$later"; echo "$out" | grep -q '^NOT KEPT' || fail 'no NOT KEPT line when the existing gateway went down'; gone 'the existing gateway going down'
#    Interrupted during the watch (a closed terminal, a kill).
for signal in TERM HUP; do
    host; staging; before=$(existing)
    RUPERT_WAIT=40 sh "$work/install.sh" $room $port "$stage" > "$work/interrupted" 2>&1 & job=$!
    n=0; while [ ! -e "$work/pid" ] && [ $n -lt 100 ]; do sleep .1; n=$((n + 1)); done; sleep 1
    kill -$signal "$job"; if wait "$job"; then fail "an interrupted install ($signal) reported success"; fi
    grep -q '^NOT KEPT' "$work/interrupted" || fail "no NOT KEPT line after $signal"; gone "an install interrupted by $signal"
done
#    An instance that cannot be stopped is not deleted from under itself.
host; staging; : > "$work/looping"; : > "$work/unstoppable"; before=$(existing)
if out=$(install_ $room $port "$stage" 2>&1); then fail 'kept a restarting instance'; fi
echo "$out" | grep -q 'REMOVAL INCOMPLETE' || fail 'did not say that removal was incomplete'
[ -e "$unit_file" ] && [ -e "$config/devices.json" ] || fail 'deleted files under a running instance'
rm -f "$work/unstoppable"; install_ --remove $room >/dev/null || fail 'could not remove it afterwards'; gone 'a later remove'

# 7. Every refusal leaves nothing behind and touches no service.
refuses() {  # $1 = description; remaining = the installer's arguments. $why, if set, is what it must say.
    what=$1; shift; before=$(existing); : > "$calls"
    if out=$(install_ "$@" 2>&1); then fail "accepted: $what"; fi
    private "$out" "$what"
    if [ -n "${why:-}" ]; then printf '%s' "$out" | grep -qF -- "$why" || fail "refused for another reason: $what: $out"; fi
    printf '%s' "$out" | grep -q 'Traceback' && fail "a traceback instead of a refusal: $what" || true
    [ -z "$(rooms)" ] || fail "created something: $what ($(rooms))"
    [ "$(existing)" = "$before" ] || fail "changed the existing gateway: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
    [ ! -e "$work/pid" ] || fail "started something: $what"
}
ok() { why=${2:-}; refuses "$1" $room $port "$stage"; why=; }
host; staging; refuses 'no arguments'
host; staging; refuses 'no staging directory' $room $port
host; staging; refuses 'an extra argument' $room $port "$stage" more
host; staging; refuses 'a staging directory that does not exist' $room $port "$work/absent"
for bad in '' Family 'family room' family-room family_room fam1 ../x a/b 'a;b' renew abcdefghijklmnopqrstuvwxyz --remove; do
    host; staging; refuses "room word '$bad'" "$bad" $port "$stage"
done
for bad in '' abc 80 1023 65536 9443 8123 09444 '9444 ' -1 9444x 99999999999 '9444;id'; do
    host; staging; refuses "port '$bad'" $room "$bad" "$stage"
done
host; staging; python3 "$work/listener.py" $port & busy=$!; sleep 1; ok 'a port something is listening on' 'something is already listening on that port'; kill "$busy"; wait "$busy" 2>/dev/null || true; busy=
host; staging; printf '[Service]\nExecStart=/usr/bin/python3 -u /opt/rupert-gateway/server.py --port %s\n' $port > /etc/systemd/system/rupert-gateway-other.service
before=$(existing); : > "$calls"
if install_ $room $port "$stage" >/dev/null 2>&1; then fail 'took the port of another configured instance'; fi
[ ! -e "$unit_file" ] && [ ! -e "$config" ] && [ ! -s "$calls" ] || fail 'changed something while refusing a configured port'
host; staging; mkdir "$config"; before=$(existing); : > "$calls"
if install_ $room $port "$stage" >/dev/null 2>&1; then fail 'installed over an existing private directory'; fi
[ -z "$(ls -A "$config")" ] && [ ! -e "$unit_file" ] && [ ! -s "$calls" ] || fail 'changed something while refusing an existing private directory'
host; staging; mkdir "$cache"; : > "$calls"
if install_ $room $port "$stage" >/dev/null 2>&1; then fail 'installed over an existing cache directory'; fi
[ ! -e "$config" ] && [ ! -e "$unit_file" ] && [ ! -s "$calls" ] || fail 'changed something while refusing an existing cache directory'
host; staging; echo '# someone else wrote this' > "$unit_file"; : > "$calls"
if install_ $room $port "$stage" >/dev/null 2>&1; then fail 'installed over an existing unit'; fi
[ "$(cat "$unit_file")" = '# someone else wrote this' ] && [ ! -e "$config" ] && [ ! -s "$calls" ] || fail 'changed something while refusing an existing unit'
host; staging; : > "$work/known";                                                          ok 'a unit systemd already knows' 'systemd already knows'
host; staging; echo root > "$work/user";                                                   ok 'an existing gateway running as root'
host; staging; : > "$work/bedroom-down";                                                   ok 'an existing gateway that is not active'
host; staging; printf '/usr/bin/python3 -u /opt/other/server.py --port 1' > "$work/running"; ok 'another service command'
host; staging; printf '%s --x $(id)' "$bedroom" > "$work/running";                         ok 'an unexpected character in the running command'
host; staging; printf '/usr/bin/python3 -u /opt/rupert-gateway/server.py --port 9443' > "$work/running"; ok 'an existing gateway without a certificate'
host; staging; printf '%s' "$bedroom" | sed 's#/var/lib/rupert-gateway/current/server.key#/home/gw/server.key#' > "$work/running"; ok 'a key outside the certificate directory'
host; staging; rm /var/lib/rupert-gateway/leaf-test/server.pem;                            ok 'a certificate that is not there'
host; staging; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model";                ok 'another host model'
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
host; staging; rm /opt/rupert-gateway/tv.py;                                               ok 'installed code with a module missing'
host; staging; rm /opt/rupert-gateway/protocol_validators.py;                              ok 'installed code without its validators' 'needs protocol_validators.py beside it; refresh it first'
host; staging; sed -i "s/'--light-scenes'/'--light-scene-set'/" /opt/rupert-gateway/server.py; ok 'installed code older than --light-scenes' 'refresh it first'
host; staging; sed -i "s/'--tv-extra-keys'/'--tv-more-keys'/" /opt/rupert-gateway/server.py; ok 'installed code older than --tv-extra-keys' 'refresh it first'
host; staging; echo 'syntax error (' >> /opt/rupert-gateway/light_groups.py;               ok 'installed code that does not import' 'refresh it first'
# the staged files
host; staging; echo ' ' >> "$stage/room.json";                                             ok 'checksum mismatch'
host; staging; rm "$stage/SHA256SUMS";                                                     ok 'no checksums'
for f in devices.json lights.json tv.json room.json instance.env; do
    host; staging; rm "$stage/$f"; resum;                                                  ok "no $f"
    host; staging; sed -i "/  $f\$/d" "$stage/SHA256SUMS";                                 ok "$f not named in the checksums"
    host; staging; mv "$stage/$f" "$work/moved"; ln -s "$work/moved" "$stage/$f";          ok "$f is a link"
    rm -f "$work/moved"
done
for f in devices.json lights.json tv.json; do
    host; staging; chmod 640 "$stage/$f";                                                  ok "a group-readable $f" 'a private one is not owner-only'
    host; staging; chmod 604 "$stage/$f";                                                  ok "a world-readable $f" 'a private one is not owner-only'
    host; staging; echo '{' > "$stage/$f"; chmod 600 "$stage/$f"; resum;                   ok "a $f that is not JSON" 'not a configuration the gateway starts with'
done
host; staging; printf '{"version":2,"title":"x","controls":[]}' > "$stage/room.json"; resum; ok 'an interface the gateway does not take' 'not a configuration the gateway starts with'
host; staging; printf '{"familyroom-tablet":"short"}' > "$stage/devices.json"; chmod 600 "$stage/devices.json"; resum; ok 'a credential the gateway does not take' 'not a configuration the gateway starts with'
host; staging; sed -i 's/"familyroom-tablet"\]/"another-tablet"]/' "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum; ok 'lamps for a tablet the room does not have' 'not a configuration the gateway starts with'
host; staging; sed -i 's/"familyroom-tablet"\]/"another-tablet"]/' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum; ok 'a TV for a tablet the room does not have' 'not a configuration the gateway starts with'
host; staging; sed -i 's/"volume_up"/"KEY_VOLUP"/' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum; ok 'a TV key that is not in the fixed list' 'not a configuration the gateway starts with'
host; staging; printf '{"base_url":"http://example.invalid","token":"t"}' > "$stage/adapter.json"; chmod 600 "$stage/adapter.json"; resum; ok 'an adapter the gateway does not take' 'not a configuration the gateway starts with'
host; staging; printf '{"base_url":"https://example-rupert-life.cloudfunctions.net","token":"upstream-test-token-0123456789"}' > "$stage/adapter.json"; chmod 644 "$stage/adapter.json"; resum; ok 'a world-readable adapter' 'a private one is not owner-only'
# the room against the existing gateway
host; staging; printf '{"bedroom-tablet":"%s"}' "$room_token" > "$stage/devices.json"; chmod 600 "$stage/devices.json"; sed -i 's/familyroom-tablet/bedroom-tablet/' "$stage/lights.json" "$stage/tv.json"; chmod 600 "$stage"/*.json; chmod 644 "$stage/room.json"; resum; ok 'the name of the bedroom tablet' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; printf '{"familyroom-tablet":"%s"}' "$bedroom_token" > "$stage/devices.json"; chmod 600 "$stage/devices.json"; resum; ok 'the credential of the bedroom tablet' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; sed -i 's/light.fam_left/light.bed_left/' "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum; ok 'a bedroom lamp' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; sed -i 's/media_player.fam_tv/media_player.bed_tv/' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum; ok 'the bedroom TV' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; sed -i 's/remote.fam_tv/remote.bed_tv/' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum; ok 'the bedroom remote' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; env_ 'LIGHT_GROUP_ENTITY=light.rupert_bedroom_lamps\nTV_EXTRA_KEYS=%s\n' "$extra";                     ok 'the bedroom lamp group as the room entity' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; env_ 'LIGHT_GROUP_ENTITY=light.fam_left\nTV_EXTRA_KEYS=%s\n' "$extra";                                 ok 'one of the lamps as the room entity' 'not a configuration the gateway starts with'
host; staging; sed -i 's#127.0.0.1:8123#127.0.0.1:8124#' "$stage/lights.json" "$stage/tv.json"; chmod 600 "$stage/lights.json" "$stage/tv.json"; resum; ok 'another Home Assistant' 'not on the Home Assistant the existing gateway uses'
host; staging; sed -i 's#127.0.0.1:8123#127.0.0.1:8124#' "$stage/tv.json"; chmod 600 "$stage/tv.json"; resum; ok 'a TV on another Home Assistant' 'not on the Home Assistant the existing gateway uses'
# instance.env: read as text, strictly, and never run. The TV here lists no opt-in key, so
# each line below is the only thing wrong.
rm -f /tmp/room-instance-ran
plain_tv() { sed -i 's/,"rewind","fast_forward","play_pause"//' "$stage/tv.json"; chmod 600 "$stage/tv.json"; }
tried() {  # $1 = what the installer must say; $2 = the file, as a printf format
    host; staging; plain_tv; printf "$2" > "$stage/instance.env"; resum
    ok "instance.env: $(printf "$2" | tr -d '\r' | tr '\n' ' ' | cut -c1-70)" "$1"
}
for bad in 'LIGHT_GROUP_ENTITY=$(touch /tmp/room-instance-ran)\n' 'LIGHT_GROUP_ENTITY=`touch /tmp/room-instance-ran`\n' 'LIGHT_GROUP_ENTITY=light.a; touch /tmp/room-instance-ran\n' \
           'touch /tmp/room-instance-ran\n' "LIGHT_GROUP_ENTITY=$entity\nLIGHT_SCENES=movie=25 --bind 0.0.0.0\n" 'LIGHT_GROUP_ENTITY=light.a --port 1\n' 'PORT=1\n' 'light_group_entity=light.a\n' \
           'export LIGHT_GROUP_ENTITY=light.a\n' 'LIGHT_GROUP_ENTITY="light.a"\n' 'LIGHT_GROUP_ENTITY=light.a \n' ' LIGHT_GROUP_ENTITY=light.a\n' 'LIGHT_GROUP_ENTITY=switch.a\n' \
           'LIGHT_GROUP_ENTITY=light.A\n' 'LIGHT_GROUP_ENTITY=\n' 'LIGHT_GROUP_ENTITY\n' "LIGHT_GROUP_ENTITY=$entity\r\n" "LIGHT_GROUP_ENTITY=$entity\nLIGHT_GROUP_ENTITY=$entity\n" \
           "LIGHT_GROUP_ENTITY=$entity\nLIGHT_SCENES=Movie=25\n" "LIGHT_GROUP_ENTITY=$entity\nLIGHT_SCENES=\n" "LIGHT_GROUP_ENTITY=$entity\nTV_EXTRA_KEYS=\n" \
           "LIGHT_GROUP_ENTITY=$entity\nTV_EXTRA_KEYS=KEY_REWIND\n" 'LIGHT_GROUP_ENTITY=light.caf\303\251\n' "LIGHT_GROUP_ENTITY=$entity\n\tLIGHT_SCENES=a=1\n"; do
    tried 'instance.env is not plain KEY=value lines' "$bad"
done
[ ! -e /tmp/room-instance-ran ] || fail 'instance.env was run'
for bad in 'movie=101' 'movie=25,movie=30' 'movie' 'movie=025' 'a=1,b=2,c=3,d=4,e=5,f=6,g=7,h=8,i=9' 'abcdefghijklmnopqrstuvwxy=5' 'movie=25,' '1movie=5'; do
    tried 'LIGHT_SCENES is not a scene set the gateway takes' "LIGHT_GROUP_ENTITY=$entity\nLIGHT_SCENES=$bad\n"
done
tried 'LIGHT_SCENES needs LIGHT_GROUP_ENTITY' "LIGHT_SCENES=$scenes\n"
for bad in stop rewind,rewind up play 'rewind,' rewind,stop; do
    tried 'TV_EXTRA_KEYS is not a list of opt-in keys the gateway has' "LIGHT_GROUP_ENTITY=$entity\nTV_EXTRA_KEYS=$bad\n"
done
# The option and the TV configuration must say the same thing.
tried 'not a configuration the gateway starts with' "LIGHT_GROUP_ENTITY=$entity\nTV_EXTRA_KEYS=rewind\n"
host; staging; env_ 'LIGHT_GROUP_ENTITY=%s\n' "$entity";                                   ok 'opt-in keys listed for the TV and not opted in' 'not a configuration the gateway starts with'
host; staging; env_ 'LIGHT_GROUP_ENTITY=%s\nTV_EXTRA_KEYS=rewind\n' "$entity";             ok 'only one of the listed opt-in keys opted in' 'not a configuration the gateway starts with'
# the room entity, as Home Assistant reports it now
host; staging; rm "$work/states/$entity";                                                  ok 'a room entity Home Assistant does not have' 'the room entity is not ready in Home Assistant'
host; staging; group "$entity" unavailable group 2;                                        ok 'an unavailable room entity' 'the room entity is not ready in Home Assistant'
host; staging; group "$entity" on group 3;                                                 ok 'a group of a different number of lamps' 'the room entity is not ready in Home Assistant'
host; staging; group "$entity" on none 2;                                                  ok 'a light that is not a Cync group or room' 'the room entity is not ready in Home Assistant'
host; staging; printf '{"entity_id":"%s","state":"on","attributes":{}}' "$entity" > "$work/states/$entity"; ok 'an ordinary light' 'the room entity is not ready in Home Assistant'
host; staging; printf '{"entity_id":"light.other","state":"on","attributes":{"cync_target":"group","member_count":2}}' > "$work/states/$entity"; ok 'an answer about another light' 'the room entity is not ready in Home Assistant'
host; staging; sed -i "s/$ha_token/wrong-token/" "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum; ok 'a Home Assistant that turns the room away' 'the room entity is not ready in Home Assistant'
# the lamp group named in instance.env
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$scenes" "$extra"; ok 'three lights and a room entity without the lamps named' 'LIGHT_GROUP_MEMBERS is required with three lights'
host; staging; dimmer; group "$entity" on group 3; env_ 'LIGHT_GROUP_ENTITY=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$extra"; ok 'three lights and a group of three, the lamps not named' 'LIGHT_GROUP_MEMBERS is required with three lights'
host; staging; dimmer; env_ 'LIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$members" "$extra";                     ok 'the lamps named without a room entity' 'LIGHT_GROUP_MEMBERS needs LIGHT_GROUP_ENTITY'
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=familyroom_left,familyroom_other\nTV_EXTRA_KEYS=%s\n' "$entity" "$extra"; ok 'a named lamp that lights.json does not bind' 'names only lights of lights.json'
host; staging; dimmer; group "$entity" on group 3; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$extra"; ok 'a group of three for two named lamps' 'the room entity is not ready in Home Assistant'
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=familyroom_left\nTV_EXTRA_KEYS=%s\n' "$entity" "$extra"; ok 'a group of two for one named lamp' 'the room entity is not ready in Home Assistant'
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=light.fam_wall\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$members" "$extra"; ok 'the dimmer as the room entity' 'not a configuration the gateway starts with'
for bad in familyroom_left,familyroom_left 'familyroom_left,' ',familyroom_left' familyroom_left,,familyroom_right 1lamp,familyroom_left -lamp; do
    host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$bad" "$extra"; ok "members '$bad'" 'LIGHT_GROUP_MEMBERS is not a list of control ids the gateway takes'
done
for bad in 'familyroom_left, familyroom_right' 'Familyroom_left' 'familyroom_left;familyroom_right' 'light.fam_left' ''; do
    host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$bad" "$extra"; ok "members '$bad'" 'instance.env is not plain KEY=value lines'
done
host; staging; dimmer; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$members" "$extra"; ok 'the members line twice' 'instance.env is not plain KEY=value lines'
host; staging; dimmer; sed -i 's/"familyroom_dimmer":"light.fam_wall"}/"familyroom_dimmer":"light.fam_wall","familyroom_more":"light.fam_more"}/; s/"familyroom_dimmer":"WALL"}/"familyroom_dimmer":"WALL","familyroom_more":"MORE"}/' "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum
env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$extra";                       ok 'four lights' 'not a configuration the gateway starts with'
host; staging; dimmer; sed -i 's/light.fam_wall/light.bed_left/' "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum
env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$extra";                       ok 'a bedroom lamp as the third light' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
host; staging; dimmer; sed -i "s/'--light-group-members'/'--light-group-lamps'/" /opt/rupert-gateway/server.py
env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n' "$entity" "$members" "$extra";                       ok 'installed code older than --light-group-members' 'does not know --light-group-members; refresh it first'
# whole-room scenes and the ceiling group named in instance.env
whole_ok() {  # $1 = description; $2 = what it must say; the room with a dimmer and its scenes, then $3 run on it
    host; staging; dimmer; room_scenes ceiling; env_ "$whole" "$entity" "$members" "$ceiling" "$extra"; eval "$3"; ok "$1" "$2"
}
whole_ok 'ROOM_SCENES without the file' 'ROOM_SCENES and a staged room-scenes.json go together' 'rm "$stage/room-scenes.json"; resum'
whole_ok 'the file without ROOM_SCENES' 'ROOM_SCENES and a staged room-scenes.json go together' 'env_ "LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nTV_EXTRA_KEYS=%s\n" "$entity" "$members" "$extra"'
whole_ok 'ROOM_SCENES naming another file' 'instance.env is not plain KEY=value lines' 'env_ "$(printf "$whole" "$entity" "$members" "$ceiling" "$extra" | sed s/=room-scenes.json/=scenes.json/)\n"'
whole_ok 'ROOM_SCENES naming a path' 'instance.env is not plain KEY=value lines' 'env_ "$(printf "$whole" "$entity" "$members" "$ceiling" "$extra" | sed "s#=room-scenes.json#=/etc/room-scenes.json#")\n"'
whole_ok 'ROOM_SCENES without a room entity' 'ROOM_SCENES needs LIGHT_GROUP_ENTITY' 'env_ "ROOM_SCENES=room-scenes.json\nTV_EXTRA_KEYS=%s\n" "$extra"'
whole_ok 'ROOM_SCENES and LIGHT_SCENES' 'ROOM_SCENES needs LIGHT_GROUP_ENTITY and replaces LIGHT_SCENES' 'env_ "$whole""LIGHT_SCENES=movie=25\n" "$entity" "$members" "$ceiling" "$extra"'
whole_ok 'a ceiling group without ROOM_SCENES' 'LIGHT_CEILING_GROUP needs ROOM_SCENES' 'rm "$stage/room-scenes.json"; env_ "LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nLIGHT_CEILING_GROUP=%s\nTV_EXTRA_KEYS=%s\n" "$entity" "$members" "$ceiling" "$extra"'
whole_ok 'the room word as the ceiling group' 'LIGHT_CEILING_GROUP is not a group id of its own' 'env_ "$whole" "$entity" "$members" "$room" "$extra"'
whole_ok 'a ceiling group id the gateway does not take' 'instance.env is not plain KEY=value lines' 'env_ "$whole" "$entity" "$members" Ceiling "$extra"'
whole_ok 'the ceiling line twice' 'instance.env is not plain KEY=value lines' 'env_ "$whole""LIGHT_CEILING_GROUP=%s\n" "$entity" "$members" "$ceiling" "$extra" "$ceiling"'
whole_ok 'a scene the gateway does not take' 'room-scenes.json is not a scene file the gateway takes' 'sed -i "s/\"level\":60/\"level\":101/" "$stage/room-scenes.json"; resum'
whole_ok 'a scene file that is not JSON' 'room-scenes.json is not a scene file the gateway takes' 'echo "{" > "$stage/room-scenes.json"; resum'
whole_ok 'a scene file others may write' 'room-scenes.json is not a scene file the gateway takes' 'chmod 664 "$stage/room-scenes.json"'
whole_ok 'scenes that set a ceiling without a ceiling group' 'room-scenes.json is not a scene file the gateway takes' 'env_ "LIGHT_GROUP_ENTITY=%s\nLIGHT_GROUP_MEMBERS=%s\nROOM_SCENES=room-scenes.json\nTV_EXTRA_KEYS=%s\n" "$entity" "$members" "$extra"'
whole_ok 'a ceiling group and scenes that do not set it' 'room-scenes.json is not a scene file the gateway takes' 'room_scenes'
whole_ok 'a tone for a lamp outside the lamp group' 'does not fit the lamps of lights.json' 'sed -i s/familyroom_right/familyroom_dimmer/ "$stage/room-scenes.json"; resum'
whole_ok 'no light outside the lamp group' 'does not fit the lamps of lights.json' 'printf "{\"version\":1,\"scenes\":[{\"id\":\"a\",\"lamps\":{\"level\":1},\"ceiling\":{\"level\":1}}]}" > "$stage/room-scenes.json"; resum; env_ "$whole" "$entity" familyroom_left,familyroom_right,familyroom_dimmer "$ceiling" "$extra"'
whole_ok 'room-scenes.json not named in the checksums' '' 'sed -i "/  room-scenes.json\$/d" "$stage/SHA256SUMS"'
whole_ok 'room-scenes.json a link' '' 'mv "$stage/room-scenes.json" "$work/moved"; ln -s "$work/moved" "$stage/room-scenes.json"'
rm -f "$work/moved"
whole_ok 'installed code older than --room-scenes' 'does not know --room-scenes and --light-ceiling-group; refresh it first' "sed -i \"s/'--room-scenes'/'--room-scene-file'/\" /opt/rupert-gateway/server.py"
whole_ok 'installed code older than --light-ceiling-group' 'does not know --room-scenes and --light-ceiling-group; refresh it first' "sed -i \"s/'--light-ceiling-group'/'--light-ceiling'/\" /opt/rupert-gateway/server.py"
# room lights named in instance.env
kitchen_ok() {  # $1 = description; $2 = what it must say; the kitchen with ROOM_LIGHTS, then $3 run on it
    host; staging; kitchen_; env_ 'ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\n' "$extra"; eval "$3"; ok "$1" "$2"
}
kitchen_ok 'ROOM_LIGHTS without the file' 'ROOM_LIGHTS and a staged room-lights.json go together' 'rm "$stage/room-lights.json"; resum'
kitchen_ok 'the file without ROOM_LIGHTS' 'ROOM_LIGHTS and a staged room-lights.json go together' 'env_ "TV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS naming another file' 'instance.env is not plain KEY=value lines' 'env_ "ROOM_LIGHTS=lights.json\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS naming a path' 'instance.env is not plain KEY=value lines' 'env_ "ROOM_LIGHTS=/etc/room-lights.json\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS twice' 'instance.env is not plain KEY=value lines' 'env_ "ROOM_LIGHTS=room-lights.json\nROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS and a room entity' 'ROOM_LIGHTS replaces the lamp group' 'env_ "ROOM_LIGHTS=room-lights.json\nLIGHT_GROUP_ENTITY=%s\nTV_EXTRA_KEYS=%s\n" "$entity" "$extra"'
kitchen_ok 'ROOM_LIGHTS and LIGHT_SCENES' 'ROOM_LIGHTS replaces the lamp group' 'env_ "ROOM_LIGHTS=room-lights.json\nLIGHT_SCENES=movie=25\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS and LIGHT_GROUP_MEMBERS' 'ROOM_LIGHTS replaces the lamp group' 'env_ "ROOM_LIGHTS=room-lights.json\nLIGHT_GROUP_MEMBERS=kitchen,counter\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS and a ceiling group' 'ROOM_LIGHTS replaces the lamp group' 'env_ "ROOM_LIGHTS=room-lights.json\nLIGHT_CEILING_GROUP=ceiling\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'ROOM_LIGHTS and ROOM_SCENES' 'ROOM_LIGHTS replaces the lamp group' 'room_scenes; env_ "ROOM_LIGHTS=room-lights.json\nROOM_SCENES=room-scenes.json\nTV_EXTRA_KEYS=%s\n" "$extra"'
kitchen_ok 'a light level the gateway does not take' 'room-lights.json is not a room-lights file the gateway takes' 'sed -i "s/\"level\": 80/\"level\": 101/" "$stage/room-lights.json"; resum'
kitchen_ok 'a room-lights file that is not JSON' 'room-lights.json is not a room-lights file the gateway takes' 'echo "{" > "$stage/room-lights.json"; resum'
kitchen_ok 'a room-lights file others may write' 'room-lights.json is not a room-lights file the gateway takes' 'chmod 664 "$stage/room-lights.json"'
kitchen_ok 'a light of the file lights.json does not bind' 'lights.json does not bind exactly the lights of room-lights.json' 'sed -i "s/,\"hall\":\"light.k_hall\"//; s/,\"hall\":\"F\"//" "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum'
kitchen_ok 'the ceiling without its mode select and script' 'lights.json does not bind exactly the lights of room-lights.json' 'sed -i "s/,\"modes\":.*}}}/}/" "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum'
kitchen_ok 'room-lights.json not named in the checksums' '' 'sed -i "/  room-lights.json\$/d" "$stage/SHA256SUMS"'
kitchen_ok 'room-lights.json a link' '' 'mv "$stage/room-lights.json" "$work/moved"; ln -s "$work/moved" "$stage/room-lights.json"'
rm -f "$work/moved"
kitchen_ok 'installed code older than --room-lights' 'does not know --room-lights; refresh it first' "sed -i \"s/'--room-lights'/'--room-light-file'/\" /opt/rupert-gateway/server.py"
kitchen_ok 'installed code without room_lights.py' 'does not know --room-lights; refresh it first' 'rm /opt/rupert-gateway/room_lights.py'
# the doorbell named in instance.env
bell_ok() {  # $1 = description; $2 = what it must say; the kitchen with its doorbell, then $3 run on it
    host; staging; kitchen_; doorbell_; env_ "$kitchen_bell" "$extra"; eval "$3"; ok "$1" "$2"
}
bell_ok 'DOORBELL without the file' 'DOORBELL and a staged doorbell.json go together' 'rm "$stage/doorbell.json"; resum'
bell_ok 'the file without DOORBELL' 'DOORBELL and a staged doorbell.json go together' 'env_ "ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\n" "$extra"'
bell_ok 'DOORBELL naming another file' 'instance.env is not plain KEY=value lines' 'env_ "ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\nDOORBELL=tv.json\n" "$extra"'
bell_ok 'DOORBELL naming a path' 'instance.env is not plain KEY=value lines' 'env_ "ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\nDOORBELL=/etc/doorbell.json\n" "$extra"'
bell_ok 'DOORBELL twice' 'instance.env is not plain KEY=value lines' 'env_ "$kitchen_bell""DOORBELL=doorbell.json\n" "$extra"'
bell_ok 'a group-readable doorbell.json' 'a private one is not owner-only' 'chmod 640 "$stage/doorbell.json"'
bell_ok 'a world-readable doorbell.json' 'a private one is not owner-only' 'chmod 604 "$stage/doorbell.json"'
bell_ok 'a doorbell.json that is not JSON' 'doorbell.json is not a doorbell configuration the gateway takes' 'echo "{" > "$stage/doorbell.json"; chmod 600 "$stage/doorbell.json"; resum'
bell_ok 'a doorbell device id the gateway does not take' 'doorbell.json is not a doorbell configuration the gateway takes' 'sed -i "s/$bell_device/camera.front_door/" "$stage/doorbell.json"; chmod 600 "$stage/doorbell.json"; resum'
bell_ok 'doorbell events without the motion entity' 'doorbell.json is not a doorbell configuration the gateway takes' 'sed -i "s/,\"motion\":\"event.k_door_motion\"//" "$stage/doorbell.json"; chmod 600 "$stage/doorbell.json"; resum'
bell_ok 'a doorbell event that is not an event entity' 'doorbell.json is not a doorbell configuration the gateway takes' 'sed -i "s/event.k_door_chime/binary_sensor.k_door/" "$stage/doorbell.json"; chmod 600 "$stage/doorbell.json"; resum'
bell_ok 'a doorbell id the gateway does not take' 'doorbell.json is not a doorbell configuration the gateway takes' 'sed -i "s/front_door/Front-Door/" "$stage/doorbell.json"; chmod 600 "$stage/doorbell.json"; resum'
bell_ok 'a doorbell for a tablet the room does not have' 'not a configuration the gateway starts with' 'doorbell_ another-tablet'
bell_ok 'a doorbell on another Home Assistant' 'not on the Home Assistant the existing gateway uses' 'sed -i "s#127.0.0.1:8123#127.0.0.1:8124#" "$stage/doorbell.json"; chmod 600 "$stage/doorbell.json"; resum'
bell_ok 'doorbell.json not named in the checksums' '' 'sed -i "/  doorbell.json\$/d" "$stage/SHA256SUMS"'
bell_ok 'doorbell.json a link' '' 'mv "$stage/doorbell.json" "$work/moved"; ln -s "$work/moved" "$stage/doorbell.json"'
rm -f "$work/moved"
bell_ok 'installed code older than --doorbell' 'does not know --doorbell; refresh it first' "sed -i \"s/'--doorbell'/'--door-bell'/\" /opt/rupert-gateway/server.py"
bell_ok 'installed code without doorbell.py' 'does not know --doorbell; refresh it first' 'rm /opt/rupert-gateway/doorbell.py'
#    Installed code without doorbell.py still installs a room without a doorbell.
host; staging; kitchen_; env_ 'ROOM_LIGHTS=room-lights.json\nTV_EXTRA_KEYS=%s\n' "$extra"; rm /opt/rupert-gateway/doorbell.py; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'installed code without doorbell.py refused a room without a doorbell'
install_ --remove $room >/dev/null; gone 'removing the room on code without doorbell.py'
# the keyboard path to the TV named in instance.env (tvtext.json, case 4f)
text_ok() {  # $1 = description; $2 = what it must say; the family room with TV_TEXT, then $3 run on it
    host; staging; tvtext_; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\nTV_TEXT=tvtext.json\n' "$entity" "$scenes" "$extra"; eval "$3"; ok "$1" "$2"
}
text_ok 'TV_TEXT without the file' 'TV_TEXT (room.json tv_text) and a staged tvtext.json go together' 'rm "$stage/tvtext.json"; resum'
text_ok 'the file without TV_TEXT' 'TV_TEXT (room.json tv_text) and a staged tvtext.json go together' 'env_ "LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_EXTRA_KEYS=%s\n" "$entity" "$scenes" "$extra"'
text_ok 'TV_TEXT naming another file' 'instance.env is not plain KEY=value lines' 'env_ "LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=%s\nTV_TEXT=tv.json\n" "$entity" "$scenes"'
text_ok 'a group-readable tvtext.json' 'a private one is not owner-only' 'chmod 640 "$stage/tvtext.json"'
text_ok 'a TV that is not an IPv4 address' 'tvtext.json is not a keyboard file the gateway takes' 'sed -i "s/192.0.2.44/tv.local/" "$stage/tvtext.json"; chmod 600 "$stage/tvtext.json"; resum'
text_ok 'a pairing file outside the state directory' 'tvtext.json is not a keyboard file the gateway takes' 'tvtext_ /etc/rupert-gateway-familyroom/pairing.json'
text_ok 'a pairing file in another room' 'tvtext.json is not a keyboard file the gateway takes' 'tvtext_ /var/lib/rupert-gateway-kitchen-cache/tv-text-pairing.json'
text_ok 'a field the gateway does not take' 'tvtext.json is not a keyboard file the gateway takes' 'printf "{\"host\":\"192.0.2.44\",\"pairing_file\":\"%s\",\"port\":8002}" "$cache/p.json" > "$stage/tvtext.json"; chmod 600 "$stage/tvtext.json"; resum'
text_ok 'tvtext.json a link' '' 'mv "$stage/tvtext.json" "$work/moved"; ln -s "$work/moved" "$stage/tvtext.json"'
rm -f "$work/moved"
text_ok 'installed code without tv_text.py' 'no keyboard path to the TV' 'rm /opt/rupert-gateway/tv_text.py'
text_ok 'installed code older than --tv-text' 'no keyboard path to the TV' "sed -i \"s/'--tv-text'/'--tv-txt'/\" /opt/rupert-gateway/server.py"
#    Installed code without room_lights.py still installs a room that does not use it.
host; staging; rm /opt/rupert-gateway/room_lights.py; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'installed code without room_lights.py refused a room without room lights'
install_ --remove $room >/dev/null; gone 'removing the room on code without room_lights.py'
host; staging; group "$entity" off room 2; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'refused a Cync room that is off'
install_ --remove $room >/dev/null; gone 'removing after the Cync room'

# 8. --remove takes only what this installer created, and never the existing gateway.
unremoved() {  # $1 = description; remaining = arguments after --remove
    what=$1; shift; all=$(existing; rooms; cd / && find etc/rupert-gateway-* var/lib/rupert-gateway-* -exec stat -c '%n %a' {} \; 2>/dev/null || true); : > "$calls"
    if install_ --remove "$@" >/dev/null 2>&1; then fail "removed: $what"; fi
    [ "$(existing; rooms; cd / && find etc/rupert-gateway-* var/lib/rupert-gateway-* -exec stat -c '%n %a' {} \; 2>/dev/null || true)" = "$all" ] || fail "changed something: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
}
host; staging; unremoved 'no room word'
host; staging; unremoved 'a room that was never installed' $room
for bad in '' renew cache '../rupert-gateway' rupert-gateway .service Family 'family room' family-room; do
    host; staging; unremoved "room word '$bad'" "$bad"
done
host; staging; unremoved 'two room words' $room other
host; staging; install_ $room $port "$stage" >/dev/null 2>&1 || fail 'install before the remove refusals'
sed -i 1d "$unit_file";                                                unremoved 'a unit without the installer marker' $room
sed -i "1i # Created by install_room_instance.sh. Remove with: install_room_instance.sh --remove $room" "$unit_file"
rm "$config/.install_room_instance";                                   unremoved 'a private directory without the installer marker' $room
echo 'room=kitchen' > "$config/.install_room_instance";                unremoved 'a private directory marked for another room' $room
echo "room=$room" > "$config/.install_room_instance"
: > "$work/unstoppable";                                               if install_ --remove $room >/dev/null 2>&1; then fail 'removed a unit that would not stop'; fi
[ -e "$unit_file" ] && [ -e "$config/devices.json" ] && [ -e "$cache" ] || fail 'deleted files under a unit that would not stop'
rm -f "$work/unstoppable"; before=$(existing)
install_ --remove $room >/dev/null || fail 'the final remove'; gone 'the final remove'
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a lamp or a TV'
# 9. --update: a room is changed without ever being taken away first.
#    The family room installed without its lamp group, as a new room is; it has TV pins.
updated() {  # the whole family room as an update stage
    staging; printf 'Family room' > "$work/title"
}
plain_room() { host; staging; env_ '# no lamp group yet\nTV_EXTRA_KEYS=%s\n' "$extra"; install_ $room $port "$stage" >/dev/null 2>&1 || fail "could not install the plain room: $(cat "$work/service.log" 2>/dev/null)"; printf '{"pins":["app_netflix"]}' > "$cache/tv-recents.json"; chown gw "$cache/tv-recents.json"; chmod 600 "$cache/tv-recents.json"; }
snapshot() { (cd / && find "etc/rupert-gateway-$room" "$unit_file" -exec stat -c '%n %U %G %a' {} \; ; sha256sum "$unit_file" "$config"/*); }
cachesum() { (cd / && find "${cache#/}" -type f -exec sha256sum {} \; | LC_ALL=C sort); }
plain_cmd="$start $tail_ --tv-extra-keys $extra"
update_() { install_ --update "$@"; }
up() {  # $1 = port: wait, at most 15 s, until something listens there (a restarted instance)
    python3 -c 'import socket,sys,time
for _ in range(150):
    try:socket.create_connection(("127.0.0.1",int(sys.argv[1])),timeout=1).close();sys.exit(0)
    except OSError:time.sleep(.1)
sys.exit(1)' "$1" || fail "nothing came to listen on $1"
}
#    Healthy: checked, copied, swapped, restarted, watched, KEPT.
plain_room; before=$(existing); old=$(snapshot); oldpid=$(cat "$work/pid"); oldcache=$(cachesum); staging; : > "$calls"
out=$(update_ $room "$stage" 2>&1) || fail "healthy update not kept: $out $(cat "$work/service.log" 2>/dev/null)"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line for the update: $out"
private "$out" 'the update'
[ "$(command_of)" = "$full" ] || fail "command after the update: $(command_of)"
for f in devices.json lights.json tv.json; do
    [ "$(stat -c '%U %G %a' "$config/$f")" = 'gw gw 600' ] && { [ "$f" = lights.json ] || cmp -s "$stage/$f" "$config/$f"; } || fail "$f after the update"
done
same_lights "$stage/lights.json" "$config/lights.json" || fail 'lights.json after the update'
[ "$(stat -c '%U %G %a' "$config/room.json")" = 'root root 644' ] && [ "$(stat -c '%U %G %a' "$config/interface.json")" = 'root root 644' ] || fail 'room.json or interface.json after the update'
[ "$(stat -c '%U %G %a' "$unit_file")" = 'root root 644' ] || fail 'the unit after the update'
[ -z "$(ls "$config" | grep '\.next$' || true)" ] && [ ! -e "$unit_file.next" ] || fail 'left a .next file'
[ "$(cachesum)" = "$oldcache" ] || fail 'the update wrote the ledger or the TV pins'
newpid=$(cat "$work/pid"); [ "$newpid" != "$oldpid" ] && kill -0 "$newpid" || fail 'the instance was not restarted'
if grep -q 'disable' "$calls"; then fail 'the update took the instance away'; fi
[ "$(existing)" = "$before" ] || fail 'the update changed the existing gateway'
backup=$(echo "$out" | sed -n 's/^Backup of the previous files: //p')
case "$backup" in /var/backups/rupert-gateway-$room-update-*) ;; *) fail "backup path: $backup" ;; esac
[ "$(stat -c '%U %a' "$backup")" = 'root 700' ] && [ "$(stat -c '%a' "$backup/restore.sh")" = 700 ] || fail 'backup owner or mode'
[ "$(sed -n 's/^ExecStart=//p' "$backup/unit")" = "$start --room $config/room.json" ] && ! grep -q light-groups "$backup/config/room.json" || fail 'the old unit and room file were not copied'
[ -f "$backup/state/light-actions.sqlite3" ] && [ -f "$backup/state/tv-recents.json" ] || fail 'the ledger and the TV pins were not copied'
python3 -c 'import sqlite3,sys;sqlite3.connect(sys.argv[1]).execute("SELECT COUNT(*) FROM actions").fetchone()' "$backup/state/light-actions.sqlite3" || fail 'the copied ledger is not a ledger'
arm=$(grep -n "systemd-run --unit=rupert-gateway-$room-update-.*-rollback" "$calls" | cut -d: -f1)
restart=$(grep -n "systemctl restart $unit" "$calls" | cut -d: -f1)
stop=$(grep -n "systemctl stop rupert-gateway-$room-update-.*-rollback.timer" "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ -n "$restart" ] && [ -n "$stop" ] && [ "$arm" -lt "$restart" ] && [ "$restart" -lt "$stop" ] || fail 'order of the rollback timer and the restart'
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the updated instance did not answer'
echo "$told" | grep -qF '"group": ["familyroom"], "scenes": ["movie", "game_day", "bright", "all_off"]' || fail "what the updated instance told its tablet: $told"
#    Its restore.sh undoes it by hand, exactly.
sh "$backup/restore.sh" >/dev/null 2>&1 || fail 'the restore did not run'
[ "$(snapshot)" = "$old" ] || fail 'the restore did not put back the previous files'
up $port; told=$(python3 "$work/tablet.py" $port "$room_token" plain) || fail 'the restored instance did not answer'
echo "$told" | grep -qF '"group": [], "scenes": []' || fail "what the restored instance told its tablet: $told"
#    The same stage again changes nothing.
staging; env_ '# no lamp group yet\nTV_EXTRA_KEYS=%s\n' "$extra"; : > "$calls"; pid=$(cat "$work/pid")
out=$(update_ $room "$stage" 2>&1) || fail "an unchanged update failed: $out"
echo "$out" | grep -q '^UNCHANGED' || fail "no UNCHANGED line: $out"
[ ! -s "$calls" ] && [ "$(cat "$work/pid")" = "$pid" ] || fail 'an unchanged update touched the instance'
#    Every refusal changes nothing, touches no service and leaves no copy.
unchanged() {  # $1 = description, $2 = what it must say; the stage is set
    old=$(snapshot); pid=$(cat "$work/pid"); before=$(existing); copies=$(ls -d /var/backups/rupert-gateway-$room-update-* 2>/dev/null | wc -l); : > "$calls"
    if out=$(update_ $room "$stage" 2>&1); then fail "updated: $1"; fi
    private "$out" "$1"
    [ -z "$2" ] || printf '%s' "$out" | grep -qF -- "$2" || fail "refused for another reason: $1: $out"
    [ -z "$2" ] || printf '%s' "$out" | grep -q 'nothing was changed' || fail "did not say nothing was changed: $1: $out"
    [ "$(snapshot)" = "$old" ] && [ "$(existing)" = "$before" ] || fail "changed something: $1"
    [ "$(cat "$work/pid")" = "$pid" ] && kill -0 "$pid" || fail "touched the running instance: $1"
    if grep -v 'systemd-analyze' "$calls" | grep -q .; then fail "touched services: $1"; fi
    [ "$(ls -d /var/backups/rupert-gateway-$room-update-* 2>/dev/null | wc -l)" = "$copies" ] || fail "left a copy: $1"
}
plain_room
staging; env_ 'LIGHT_GROUP_ENTITY=%s\nLIGHT_SCENES=movie=101\nTV_EXTRA_KEYS=%s\n' "$entity" "$extra";  unchanged 'a scene the gateway does not take' 'LIGHT_SCENES is not a scene set the gateway takes'
staging; group "$entity" unavailable group 2;                                                     unchanged 'a room entity that is not ready' 'the room entity is not ready in Home Assistant'
group "$entity" on group 2
staging; rm "$work/states/remote.fam_tv";                                                          unchanged 'a TV remote Home Assistant does not have' 'Home Assistant does not answer every entity tv.json names with its token (a remote entity: HTTP 404)'
printf '{"entity_id":"remote.fam_tv","state":"on","attributes":{}}' > "$work/states/remote.fam_tv"
staging; env_ 'TV_EXTRA_KEYS=%s\n' "$extra"; sed -i "s/$ha_token/wrong-token/" "$stage/lights.json"; chmod 600 "$stage/lights.json"; resum
                                                                                                   unchanged 'a lamp token Home Assistant refuses' 'Home Assistant does not answer every entity lights.json names with its token (a light entity: HTTP 401)'
staging; printf '{"familyroom-tablet":"%s"}' "$bedroom_token" > "$stage/devices.json"; chmod 600 "$stage/devices.json"; resum
                                                                                                   unchanged 'the credential of the bedroom tablet' 'names a tablet, a credential, a lamp or a TV of the existing gateway'
staging; echo ' ' >> "$stage/room.json";                                                           unchanged 'checksum mismatch' ''
staging; : > "$work/bad-unit";                                                                     unchanged 'a unit systemd does not take' 'systemd does not take the new unit'
rm -f "$work/bad-unit"
host; staging; old=$(rooms); if update_ $room "$stage" >/dev/null 2>&1; then fail 'updated a room that was never installed'; fi; [ "$(rooms)" = "$old" ] || fail 'an update of no room created something'
plain_room; sed -i 1d "$unit_file"; staging; if update_ $room "$stage" >/dev/null 2>&1; then fail 'updated a unit without the marker'; fi
#    The new instance failing in any way is NOT KEPT, and the room is ROLLED BACK at once:
#    the previous files and unit, the instance running them again.
rolled() {  # $1 = description, $2 = the reason it must give; the trouble is set up
    if out=$(update_ $room "$stage" 2>&1); then fail "kept an update when $1"; fi
    private "$out" "$1"
    echo "$out" | grep -q "^NOT KEPT: $2" || fail "no NOT KEPT ($2) when $1: $out"
    echo "$out" | grep -q '^ROLLED BACK. The previous files are back and .* is active again' || fail "not rolled back when $1: $out"
    [ "$(snapshot)" = "$old" ] || fail "the previous files are not back when $1"
    [ "$(cachesum)" = "$oldcache" ] || fail "the ledger or the TV pins changed when $1"
    [ -z "$(ls "$config" | grep '\.next$\|\.restore$' || true)" ] || fail "left a .next or .restore file when $1"
    stop=$(grep -n "systemctl stop rupert-gateway-$room-update-.*-rollback.timer" "$calls" | cut -d: -f1)
    second=$(grep -n "systemctl restart $unit" "$calls" | sed -n 2p | cut -d: -f1)
    [ -n "$stop" ] && [ -n "$second" ] && [ "$second" -lt "$stop" ] || fail "the restore did not run before the rollback timer was stopped when $1"
    up $port; told=$(python3 "$work/tablet.py" $port "$room_token" plain) || fail "the rolled-back instance did not answer when $1"
    echo "$told" | grep -qF '"group": [], "scenes": []' || fail "the rolled-back instance is not the old room when $1: $told"
    rm -f "$work/journal-extra"
}
setup() { plain_room; old=$(snapshot); oldcache=$(cachesum); staging; : > "$calls"; }
setup; : > "$work/next-fails";                                           rolled 'the new instance does not come up' 'it did not stay up'
setup; : > "$work/next-deaf";                                            rolled 'the new instance is not listening' 'it is not listening on its port'
setup; echo '{"event":"tv_trace","stage":"state_error","error":"http","http_status":403}' > "$work/journal-extra"
                                                                         rolled 'Home Assistant refuses the new token' 'Home Assistant refused its token'
setup; ( sleep 4; : > "$work/bedroom-down"; sleep 16; rm -f "$work/bedroom-down" ) & later=$!
                                                                         rolled 'the existing gateway goes down' 'the existing gateway is no longer active'
wait "$later"
#    Interrupted during the watch: rolled back as well.
for signal in TERM HUP; do
    setup; pid=$(cat "$work/pid")
    RUPERT_WAIT=40 sh "$work/install.sh" --update $room "$stage" > "$work/interrupted" 2>&1 & job=$!
    n=0; while [ "$(cat "$work/pid" 2>/dev/null)" = "$pid" ] && [ $n -lt 100 ]; do sleep .1; n=$((n + 1)); done; sleep 1
    kill -$signal "$job"; if wait "$job"; then fail "an interrupted update ($signal) reported success"; fi
    grep -q '^ROLLED BACK' "$work/interrupted" || fail "not rolled back after $signal: $(cat "$work/interrupted")"
    [ "$(snapshot)" = "$old" ] || fail "the previous files are not back after $signal"
done
#    The kitchen with its doorbell: an update is kept only once the doorbell has subscribed.
bell_states() { for e in event.k_door_chime event.k_door_motion script.k_mode; do printf '{"entity_id":"%s","state":"x","attributes":{}}' "$e" > "$work/states/$e"; done; }
host; staging; kitchen_; doorbell_; env_ "$kitchen_bell" "$extra"; bell_states; before=$(existing)
install_ $room $port "$stage" >/dev/null 2>&1 || fail 'could not install the kitchen to update it'
printf '{"version":1,"title":"Kitchen","controls":[{"id":"status","type":"text","label":"Ready"}]}' > "$stage/room.json"; resum
out=$(update_ $room "$stage" 2>&1) && fail "kept a doorbell update that never subscribed: $out"
echo "$out" | grep -q '^NOT KEPT: the doorbell did not subscribe' || fail "the doorbell reason: $out"
echo '{"event":"doorbell_trace","stage":"available","utc":"x","mono_ms":1,"available":true}' > "$work/journal-extra"
out=$(update_ $room "$stage" 2>&1) || fail "a doorbell update that subscribed was not kept: $out"
cmp -s "$stage/room.json" "$config/interface.json" || fail 'the kitchen interface was not updated'
rm -f "$work/journal-extra"
: > "$calls"; install_ --remove $room >/dev/null; gone 'removing the updated kitchen'
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a lamp or a TV'

# 9b. An instance installed before room.json, started with the options (room.json its
#     interface, the room entity on its command line), moves to its room file with --update
#     from the stage the runbook assembles (its own files and instance.env), and back with the
#     update's restore.sh: the options, as they were, still run on this code.
legacy() {
    host; staging; install_ $room $port "$stage" >/dev/null 2>&1 || fail "could not install the room to make it old: $(cat "$work/service.log" 2>/dev/null)"
    mv "$config/interface.json" "$config/room.json"
    python3 -c 'import json,sys;p=sys.argv[1];c=json.load(open(p));c.pop("group_entity");open(p,"w").write(json.dumps(c))' "$config/lights.json"
    chown gw "$config/lights.json"; chmod 600 "$config/lights.json"
    old_cmd=$(printf '%s' "$full" | sed "s#--interface $config/interface.json#--interface $config/room.json#")
    sed -i "s#^ExecStart=.*#ExecStart=$old_cmd#" "$unit_file"
    systemctl restart "$unit"; up $port
    told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the instance on the options did not answer'
    echo "$told" | grep -qF '"group": ["familyroom"], "scenes": ["movie", "game_day", "bright", "all_off"]' || fail "the instance on the options: $told"
}
legacy; old=$(snapshot); oldcache=$(cachesum); before=$(existing)
[ "$(sed -n 's/^ExecStart=//p' "$unit_file")" = "$old_cmd" ] || fail 'the old command was not set up'
staging; : > "$calls"
out=$(update_ $room "$stage" 2>&1) || fail "the move to the room file was not kept: $out $(cat "$work/service.log" 2>/dev/null)"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line for the move to the room file: $out"
private "$out" 'the move to the room file'
[ "$(sed -n 's/^ExecStart=//p' "$unit_file")" = "$start --room $config/room.json" ] || fail "the unit after the move: $(sed -n 's/^ExecStart=//p' "$unit_file")"
[ "$(command_of)" = "$full" ] || fail "the room file does not stand for the options it replaced: $(command_of)"
cmp -s "$stage/room.json" "$config/interface.json" || fail 'the interface did not move to interface.json'
same_lights "$stage/lights.json" "$config/lights.json" && grep -qF "$entity" "$config/lights.json" || fail 'the room entity did not move into lights.json'
[ "$(cachesum)" = "$oldcache" ] && [ "$(existing)" = "$before" ] || fail 'the move wrote the ledger or the existing gateway'
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the instance on its room file did not answer'
echo "$told" | grep -qF '"group": ["familyroom"], "scenes": ["movie", "game_day", "bright", "all_off"]' || fail "the instance on its room file: $told"
backup=$(echo "$out" | sed -n 's/^Backup of the previous files: //p')
sh "$backup/restore.sh" >/dev/null 2>&1 || fail 'the restore of the move did not run'
[ "$(snapshot)" = "$old" ] || fail 'the restore did not put the options back exactly'
up $port; told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the instance put back on its options did not answer'
echo "$told" | grep -qF '"group": ["familyroom"]' || fail "the instance put back on its options: $told"
: > "$calls"; install_ --remove $room >/dev/null; gone 'removing the moved room'

# 9c. A stage of the room file, assembled from the instance's own files as the runbook does:
#     unchanged it is UNCHANGED, edited it is an update, and what the installer never writes
#     into a room file is refused.
roomstage() { rm -rf "$stage"; mkdir "$stage"; cp -p "$config"/* "$stage/"; rm -f "$stage/.install_room_instance"; resum; }
edit_room() { python3 -c 'import json,sys;p=sys.argv[1];r=json.load(open(p));exec(sys.argv[2]);open(p,"w").write(json.dumps(r))' "$stage/room.json" "$1"; resum; }
host; staging; install_ $room $port "$stage" >/dev/null 2>&1 || fail 'could not install the room for its room file'
roomstage; : > "$calls"; pid=$(cat "$work/pid")
out=$(update_ $room "$stage" 2>&1) || fail "an unchanged room-file update failed: $out"
echo "$out" | grep -q '^UNCHANGED' && [ ! -s "$calls" ] && [ "$(cat "$work/pid")" = "$pid" ] || fail "the room file as installed was not UNCHANGED: $out"
roomstage; edit_room 'r["capabilities"]["light-groups"]["scenes"]={"movie":30,"all_off":0}'
out=$(update_ $room "$stage" 2>&1) || fail "an edited room file was not kept: $out"
[ "$(command_of)" = "$start $tail_ --light-group $room --light-group-entity $entity --light-scenes movie=30,all_off=0 --tv-extra-keys $extra" ] || fail "the edited room file: $(command_of)"
told=$(python3 "$work/tablet.py" $port "$room_token") || fail 'the edited room did not answer'
echo "$told" | grep -qF '"scenes": ["movie", "all_off"]' || fail "the edited room told its tablet: $told"
roomstage; edit_room 'r["room"]="den"';                                           unchanged 'a room file for another room' 'room.json is not for this room'
roomstage; edit_room 'r["state"]="/var/lib/elsewhere"';                           unchanged 'a room file with another state directory' 'room.json is not for this room'
roomstage; edit_room 'r["capabilities"]["tv"]["follow_front"]=True';              unchanged 'a room file that polls the TV' 'a TV is never polled'
roomstage; edit_room 'r["capabilities"]["light-groups"]["id"]="den"';             unchanged 'a lamp group that is not the room'"'"'s' 'is not the room'"'"'s own'
roomstage; edit_room 'r["capabilities"]["tv"]["config"]="other.json"';            unchanged 'a room file naming another file' 'does not stage by that name'
roomstage; edit_room 'r["capabilities"]["garage"]={"config":"garage.json"}';      unchanged 'a capability the gateway does not have' 'not a room file the installed gateway code takes'
roomstage; python3 -c 'import json,sys;p=sys.argv[1];c=json.load(open(p));c.pop("group_entity");open(p,"w").write(json.dumps(c))' "$stage/lights.json"; resum
                                                                                  unchanged 'a lamp group without its room entity in lights.json' 'lights.json names no group_entity'
roomstage; printf 'TV_EXTRA_KEYS=%s\n' "$extra" > "$stage/instance.env"; resum;  unchanged 'a stage of both kinds' ''
: > "$calls"; install_ --remove $room >/dev/null; gone 'removing the room of the room-file stage'

# 10. A room never shares a tablet, credential, light, TV or doorbell with ANY other room
#     instance, not only with the existing gateway. The den beside the family room.
den_token=denDENdenDENdenDENdenDENdenDENdenDENdenDENdenDEN
spare_token=spareSPAREspareSPAREspareSPAREspareSPAREspare
den=$work/den
den_staging() {  # the den: two tablets, its lamps for den-tablet only, its TV for both
    rm -rf "$den"; mkdir "$den"
    printf '{"den-tablet":"%s","spare-tablet":"%s"}' "$den_token" "$spare_token" > "$den/devices.json"
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["den-tablet"],"bindings":{"den_left":"light.den_left","den_right":"light.den_right"},"labels":{"den_left":"L","den_right":"R"}}' "$ha_token" > "$den/lights.json"
    printf '{"base_url":"http://127.0.0.1:8123","allow_local_http":true,"token":"%s","allowed_devices":["den-tablet","spare-tablet"],"tv":{"id":"den_tv","media_player":"media_player.den_tv","remote":"remote.den_tv","keys":["power_on","power_off"]}}' "$ha_token" > "$den/tv.json"
    printf '{"version":1,"title":"Den","controls":[{"id":"status","type":"text","label":"Ready"}]}' > "$den/room.json"
    : > "$den/instance.env"
    chmod 600 "$den/devices.json" "$den/lights.json" "$den/tv.json"; chmod 644 "$den/room.json" "$den/instance.env"
    (cd "$den" && sha256sum devices.json lights.json tv.json room.json instance.env > SHA256SUMS)
}
den_resum() { (cd "$den" && sha256sum $(ls | grep -v SHA256SUMS) > SHA256SUMS); chmod 600 "$den/devices.json" "$den/lights.json" "$den/tv.json"; }
den_states() { lamp light.den_left; lamp light.den_right; for e in media_player.den_tv remote.den_tv; do printf '{"entity_id":"%s","state":"on","attributes":{}}' "$e" > "$work/states/$e"; done; }
two_rooms() {  # the family room (no lamp group) on 9444 and the den on 9445, both running
    plain_room; den_states; den_staging
    install_ den 9445 "$den" >/dev/null 2>&1 || fail "could not install the den: $(cat "$work/service-den.log" 2>/dev/null)"
}
den_refused() {  # $1 = description, $2 = what it must say; the den stage is set
    if out=$(install_ den 9445 "$den" 2>&1); then fail "installed a den sharing $1"; fi
    printf '%s' "$out" | grep -qF -- "$2" || fail "refused for another reason: $1: $out"
    [ ! -e /etc/rupert-gateway-den ] && [ ! -e /etc/systemd/system/rupert-gateway-den.service ] || fail "created something: $1"
}
other='names a tablet, a credential, a lamp or a TV of the existing gateway or of another room instance'
plain_room; den_states
den_staging; sed -i 's/light.den_left/light.fam_left/' "$den/lights.json"; den_resum;                 den_refused 'a family room lamp' "$other"
den_staging; sed -i 's/media_player.den_tv/media_player.fam_tv/' "$den/tv.json"; den_resum;            den_refused 'the family room TV' "$other"
den_staging; sed -i 's/remote.den_tv/remote.fam_tv/' "$den/tv.json"; den_resum;                        den_refused 'the family room remote' "$other"
den_staging; sed -i 's/den-tablet/familyroom-tablet/g' "$den/devices.json" "$den/lights.json" "$den/tv.json"; den_resum; den_refused 'the family room tablet' "$other"
den_staging; sed -i "s/$den_token/$room_token/" "$den/devices.json"; den_resum;                        den_refused 'the family room credential' "$other"
#     The lamp group of another room instance, read from that instance's own unit.
host; staging; install_ $room $port "$stage" >/dev/null 2>&1 || fail 'could not install the family room with its group'; den_states
den_staging; printf 'LIGHT_GROUP_ENTITY=%s\n' "$entity" > "$den/instance.env"; den_resum;             den_refused 'the family room lamp group' "$other"
#     Another room instance with the same doorbell.
plain_room; den_states; bell_states
den_staging; (cd "$stage" && doorbell_ && cp doorbell.json "$den/doorbell.json"); sed -i 's/familyroom-tablet/den-tablet/' "$den/doorbell.json"; printf 'DOORBELL=doorbell.json\n' > "$den/instance.env"; den_resum
mkdir -p "$work/bell"; cp "$den/doorbell.json" "$work/bell/"; sed -i 's/den-tablet/familyroom-tablet/' "$work/bell/doorbell.json"; install -o gw -m600 "$work/bell/doorbell.json" "$config/doorbell.json"
den_refused 'the family room doorbell' 'of another room instance'
#     Nothing shared: both rooms run side by side.
two_rooms
told=$(TABLET_ID=den-tablet python3 "$work/tablet.py" 9445 "$den_token" plain) || fail 'the den did not answer'
echo "$told" | grep -qF '"lights": ["den_left", "den_right"]' || fail "what the den told its tablet: $told"

# 11. --switch-device: one tablet moves to another room, never copied, never in neither.
dev_ids() { python3 -c 'import json,sys;print(" ".join(sorted(json.load(open(sys.argv[1])))))' "$1"; }
allowed() { python3 -c 'import json,sys;print(" ".join(json.load(open(sys.argv[1]))["allowed_devices"]))' "$1"; }
switch_() { install_ --switch-device "$@"; }
#     The family room tablet to the den: the den takes it, the family room (its only tablet
#     gone) is parked.
two_rooms; : > "$calls"
out=$(switch_ familyroom-tablet familyroom den 2>&1) || fail "the move was refused: $out"
private "$out" 'the move'
echo "$out" | grep -q '^MOVED' || fail "no MOVED line: $out"
[ "$(dev_ids /etc/rupert-gateway-den/devices.json)" = 'den-tablet familyroom-tablet spare-tablet' ] || fail "the den tablets: $(dev_ids /etc/rupert-gateway-den/devices.json)"
[ "$(allowed /etc/rupert-gateway-den/lights.json)" = 'den-tablet familyroom-tablet' ] && [ "$(allowed /etc/rupert-gateway-den/tv.json)" = 'den-tablet spare-tablet familyroom-tablet' ] || fail 'the den does not allow the tablet'
[ "$(stat -c '%U %a' /etc/rupert-gateway-den/devices.json)" = 'gw 600' ] || fail 'the den devices.json owner or mode'
[ ! -e "$config/devices.json" ] && [ -e "$work/disabled-familyroom" ] && [ ! -e "$work/pid" ] || fail 'the family room was not parked'
[ -f "$config/lights.json" ] && [ -f "$unit_file" ] && [ -d "$cache" ] || fail 'parking took more than the credential'
parked=$(ls -d /var/backups/rupert-gateway-familyroom-parked-*); cmp -s "$parked/config/devices.json" "$stage/devices.json" || fail 'the parked credential was not kept'
told=$(python3 "$work/tablet.py" 9445 "$room_token" plain) || fail 'the moved tablet was not taken by the den'
echo "$told" | grep -qF '"lights": ["den_left", "den_right"]' || fail "what the den told the moved tablet: $told"
TABLET_ID=den-tablet python3 "$work/tablet.py" 9445 "$den_token" plain | grep -qF den_left || fail 'the den tablet lost the den'
#     ... and back: the parked family room takes it again and runs; the den lets it go.
out=$(switch_ familyroom-tablet den familyroom 2>&1) || fail "the move back was refused: $out"
echo "$out" | grep -q '^MOVED' || fail "no MOVED line for the move back: $out"
[ "$(dev_ids "$config/devices.json")" = familyroom-tablet ] && [ "$(dev_ids /etc/rupert-gateway-den/devices.json)" = 'den-tablet spare-tablet' ] || fail 'the tablets after the move back'
[ "$(allowed /etc/rupert-gateway-den/lights.json)" = den-tablet ] || fail 'the den still allows the tablet'
[ ! -e "$work/disabled-familyroom" ] && kill -0 "$(cat "$work/pid")" || fail 'the family room was not brought back'
told=$(python3 "$work/tablet.py" $port "$room_token" plain) || fail 'the family room did not take its tablet back'
echo "$told" | grep -qF '"lights": ["familyroom_left", "familyroom_right"]' || fail "what the family room told its tablet: $told"
#     The room it leaves is not kept (the den without den-tablet would have no tablet for its
#     lamps): the room it went to is put back too, and both run as before.
fam=$(snapshot); denfiles=$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)
out=$(switch_ den-tablet den familyroom 2>&1) && fail "moved a tablet out of a room that cannot do without it: $out"
echo "$out" | grep -q '^NOT MOVED' || fail "no NOT MOVED line: $out"
[ "$(snapshot)" = "$fam" ] || fail 'the family room was not put back'
[ "$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)" = "$denfiles" ] || fail 'the den changed'
kill -0 "$(cat "$work/pid")" && kill -0 "$(cat "$work/pid-den")" || fail 'a room is not running after a refused move'
up $port; up 9445
TABLET_ID=den-tablet python3 "$work/tablet.py" 9445 "$den_token" plain | grep -qF den_left || fail 'the den tablet lost the den after a refused move'
#     The room it goes to not taking it: nothing else happens.
rm "$work/states/remote.den_tv"
out=$(switch_ familyroom-tablet familyroom den 2>&1) && fail "moved into a room that refused it: $out"
echo "$out" | grep -q "^NOT MOVED. den did not take the tablet; familyroom was not changed" || fail "the refusal: $out"
[ "$(snapshot)" = "$fam" ] && [ "$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)" = "$denfiles" ] || fail 'a refused move changed a room'
printf '{"entity_id":"remote.den_tv","state":"on","attributes":{}}' > "$work/states/remote.den_tv"
#     Refused before anything: never a copy, never a room that is not an instance.
switch_refused() {  # $1 = description; the arguments follow
    what=$1; shift; fam=$(snapshot); : > "$calls"
    if switch_ "$@" >/dev/null 2>&1; then fail "moved: $what"; fi
    [ "$(snapshot)" = "$fam" ] && [ "$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)" = "$denfiles" ] || fail "changed a room: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
}
switch_refused 'a tablet the room does not have'        spare-tablet familyroom den
switch_refused 'a tablet the other room has already'    den-tablet familyroom den
switch_refused 'the same room'                          familyroom-tablet familyroom familyroom
switch_refused 'a room that does not exist'             familyroom-tablet familyroom attic
switch_refused 'the existing gateway'                   bedroom-tablet bedroom familyroom
switch_refused 'a device id that is not one'            'Family Tablet' familyroom den
switch_refused 'a room word that is not one'            familyroom-tablet familyroom ../den
switch_refused 'too few arguments'                      familyroom-tablet familyroom
cp /etc/rupert-gateway-den/devices.json "$work/den-devices"
printf '{"den-tablet":"%s","spare-tablet":"%s","other-tablet":"%s"}' "$den_token" "$spare_token" "$room_token" > /etc/rupert-gateway-den/devices.json; denfiles=$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)
switch_refused 'a credential the other room has under another id' familyroom-tablet familyroom den
install -o gw -m600 "$work/den-devices" /etc/rupert-gateway-den/devices.json

# 12. --enrol-device / --unenrol-device: a new tablet into a room instance, its token on
#     standard input only (provisioning, phase 7), and the undo.
new_token=newNEWnewNEWnewNEWnewNEWnewNEWnewNEWnewNEWnew
enrol_() { printf '%s\n' "$2" | install_ --enrol-device "$1" "$3"; }      # $1 device, $2 token, $3 room
denfiles=$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service); fam=$(snapshot); : > "$calls"
out=$(enrol_ new-tablet "$new_token" den 2>&1) || fail "the enrolment was refused: $out"
private "$out" 'the enrolment'; if printf '%s' "$out" | grep -qF "$new_token"; then fail 'printed the new token'; fi
[ "$(echo "$out" | tail -n1)" = 'ENROLLED. new-tablet is enrolled in den.' ] || fail "the last line of the enrolment: $out"
echo "$out" | grep -q 'Undo with: sudo sh install_room_instance.sh --unenrol-device new-tablet den' || fail 'no undo line'
[ "$(dev_ids /etc/rupert-gateway-den/devices.json)" = 'den-tablet new-tablet spare-tablet' ] || fail 'the den tablets after the enrolment'
[ "$(allowed /etc/rupert-gateway-den/lights.json)" = 'den-tablet new-tablet' ] && [ "$(allowed /etc/rupert-gateway-den/tv.json)" = 'den-tablet spare-tablet new-tablet' ] || fail 'the den does not allow the new tablet'
[ "$(snapshot)" = "$fam" ] || fail 'the enrolment changed another room'
if ls /tmp | grep -q .; then for d in /tmp/*; do [ ! -e "$d/token" ] || fail 'left the token behind'; done; fi
told=$(TABLET_ID=new-tablet python3 "$work/tablet.py" 9445 "$new_token" plain) || fail 'the den did not take the new tablet'
echo "$told" | grep -qF den_left || fail "what the den told the new tablet: $told"
#     Never a second enrolment of an id or a token, anywhere; never a malformed token.
denfiles=$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)
enrol_refused() {  # $1 description; $2 device, $3 token, $4 room; $5 must the services be untouched
    fam=$(snapshot); : > "$calls"
    if out=$(enrol_ "$2" "$3" "$4" 2>&1); then fail "enrolled: $1"; fi
    private "$out" "$1"; if [ -n "$3" ] && printf '%s' "$out" | grep -qF -- "$3"; then fail "printed the token: $1"; fi
    echo "$out" | grep -q 'NOT ENROLLED\|nothing was changed\|refusing' || fail "no refusal line: $1: $out"
    [ "$(snapshot)" = "$fam" ] && [ "$(cd / && sha256sum etc/rupert-gateway-den/* etc/systemd/system/rupert-gateway-den.service)" = "$denfiles" ] || fail "changed a room: $1"
    if grep -qv 'systemd-analyze' "$calls"; then fail "touched services: $1"; fi
}
enrol_refused 'an id the room has'                      den-tablet "$new_token" den
enrol_refused 'a token the room has'                    other-tablet "$new_token" den
enrol_refused 'an id another room has'                  familyroom-tablet "$new_token" den
enrol_refused 'a token another room has'                other-tablet "$room_token" den
enrol_refused 'the existing gateway tablet'             bedroom-tablet "$new_token" den
enrol_refused 'the existing gateway credential'         other-tablet "$bedroom_token" den
enrol_refused 'a short token'                           other-tablet short den
enrol_refused 'a token with a space'                    other-tablet "${new_token%?} " den
enrol_refused 'no token'                                other-tablet '' den
enrol_refused 'a room that is not an instance'          other-tablet "$new_token" bedroom
if install_ --enrol-device other-tablet >/dev/null 2>&1 </dev/null; then fail 'enrolled without a room'; fi
#     The undo: the den lets the tablet go again.
out=$(install_ --unenrol-device new-tablet den 2>&1) || fail "the undo was refused: $out"
[ "$(echo "$out" | tail -n1)" = 'UNENROLLED. new-tablet is no longer enrolled in den.' ] || fail "the last line of the undo: $out"
[ "$(dev_ids /etc/rupert-gateway-den/devices.json)" = 'den-tablet spare-tablet' ] && [ "$(allowed /etc/rupert-gateway-den/lights.json)" = den-tablet ] || fail 'the undo left the tablet in the den'
if install_ --unenrol-device new-tablet den >/dev/null 2>&1; then fail 'took out a tablet that is not there'; fi
#     The last tablet of a room: the room is parked, and enrolling a tablet brings it back.
out=$(install_ --unenrol-device familyroom-tablet familyroom 2>&1) || fail "the last tablet could not be taken out: $out"
[ ! -e "$config/devices.json" ] && [ -e "$work/disabled-familyroom" ] && [ ! -e "$work/pid" ] || fail 'the room without a tablet was not parked'
out=$(enrol_ familyroom-tablet "$room_token" familyroom 2>&1) || fail "enrolling into a parked room was refused: $out"
[ "$(dev_ids "$config/devices.json")" = familyroom-tablet ] && [ ! -e "$work/disabled-familyroom" ] && kill -0 "$(cat "$work/pid")" || fail 'the parked room did not come back'
told=$(python3 "$work/tablet.py" $port "$room_token" plain) || fail 'the family room did not take its tablet again'
echo "$told" | grep -qF familyroom_left || fail "what the family room told its tablet again: $told"
install_ --remove den >/dev/null || fail 'could not remove the den'
install_ --remove $room >/dev/null || fail 'could not remove the family room'
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a lamp or a TV'

# 13. --first-device: a new room and its first tablet in one guarded step, the tablet's token
#     on standard input only (provisioning, phase 7). The stage has no devices.json; the
#     installer's private copy of it is gone afterwards, whatever happened.
first_() { printf '%s\n' "$1" | install_ --first-device "${2:-familyroom-tablet}" $room $port "$stage"; }
no_copy() {  # $1 = when: no copy of the stage with a credential left anywhere in /tmp
    for d in /tmp/*; do
        [ "$d" != "$work" ] || continue
        [ ! -e "$d/devices.json" ] && [ ! -e "$d/token" ] || fail "left a copy of the stage behind: $1"
    done
}
host; staging; rm "$stage/devices.json"; resum; before=$(existing)
out=$(first_ "$room_token" 2>&1) || fail "the first-device install was not kept: $out"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line for the first device: $out"
private "$out" 'the first-device install'
python3 -c 'import json,sys;assert json.load(open(sys.argv[1]))=={"familyroom-tablet":sys.argv[2]}' "$config/devices.json" "$room_token" || fail 'devices.json of the first device'
[ "$(stat -c %a "$config/devices.json")" = 600 ] || fail 'devices.json mode for the first device'
[ ! -e "$stage/devices.json" ] || fail 'wrote the credential into the stage'
no_copy 'a kept install'
told=$(TABLET_ID=familyroom-tablet python3 "$work/tablet.py" $port "$room_token" plain) || fail 'the new room did not take its first tablet'
install_ --remove $room >/dev/null || fail 'could not remove the first-device room'
host; staging; why='with --first-device the stage has no devices.json'; refuses 'a first device and a staged devices.json' --first-device familyroom-tablet $room $port "$stage"; why=
no_copy 'a stage with devices.json'
for bad in short 'familyFAMILYfamilyFAMILYfamilyFAMILYfamily FAMILY' "$room_token$room_token$room_token"; do
    host; staging; rm "$stage/devices.json"; resum; before=$(existing); : > "$calls"
    if out=$(first_ "$bad" 2>&1); then fail "took a bad token for the first device"; fi
    printf '%s' "$out" | grep -qF 'not one tablet token' || fail "the reason for a bad first token: $out"
    [ -z "$(rooms)" ] && [ ! -s "$calls" ] && [ "$(existing)" = "$before" ] || fail 'a bad first token left something behind'
    no_copy 'a bad token'
done
host; staging; rm "$stage/devices.json"; resum; before=$(existing); : > "$calls"
if out=$(first_ "$bedroom_token" 2>&1); then fail 'took the existing gateway credential as the first device'; fi
private "$out" 'a credential enrolled elsewhere'
[ -z "$(rooms)" ] && [ ! -s "$calls" ] || fail 'a credential enrolled elsewhere left something behind'
no_copy 'a credential enrolled elsewhere'
host; staging; rm "$stage/devices.json"; resum
if out=$(first_ "$room_token" Family-Tablet 2>&1); then fail 'took a bad first device id'; fi
[ -z "$(rooms)" ] || fail 'a bad first device id left something behind'; no_copy 'a bad device id'

# 14. --adopt-existing (target architecture, step 1): the existing gateway, the bedroom, becomes a
#     room instance like the others, on its port, with its tablet's credential. Kept: its tablet
#     is told the same room by the instance; of the existing gateway only one drop-in is new;
#     --remove refuses the adopted room; another room installs beside it, the bedroom updates as
#     any room; the restore puts the existing gateway back exactly. Not kept: rolled back.
adopted_cmd=$(printf '%s' "$bedroom" | sed 's/--bind-interface wlan0/--bind-interface lo/')
anchor_file=/etc/systemd/system/rupert-gateway.service.d/zzzz-room-instance-anchor.conf
bunit=/etc/systemd/system/rupert-gateway-bedroom.service; bconfig=/etc/rupert-gateway-bedroom; bstate=/var/lib/rupert-gateway-bedroom-cache
bedroom_host() {  # the existing gateway as it runs: its interface, the feed's file, its TV, its ledger
    host
    printf '%s' "$adopted_cmd" > "$work/running"
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$adopted_cmd" > /etc/systemd/system/rupert-gateway.service.d/zzz-light-group_light-room.conf
    printf '{"version":1,"title":"Bedroom","controls":[{"id":"status","type":"text","label":"Ready"}]}' > /etc/rupert-gateway/room.json; chmod 644 /etc/rupert-gateway/room.json
    printf '{"base_url":"https://test-rupert-life.cloudfunctions.net","token":"placeholder-feed-token-0123"}' > /etc/rupert-gateway/adapter.json
    chown gw /etc/rupert-gateway/adapter.json; chmod 600 /etc/rupert-gateway/adapter.json
    for e in media_player.bed_tv remote.bed_tv; do printf '{"entity_id":"%s","state":"on","attributes":{}}' "$e" > "$work/states/$e"; done
    install -d -o gw -m700 /var/lib/rupert-gateway-cache
    python3 -c 'import json,sys;sys.path.insert(0,"/opt/rupert-gateway");from lighting import Lighting;Lighting(json.load(open("/etc/rupert-gateway/lights.json")),sys.argv[1]).close()' /var/lib/rupert-gateway-cache/light-actions.sqlite3
    chown -R gw /var/lib/rupert-gateway-cache
}
oldstate() { (cd / && find etc/rupert-gateway var/lib/rupert-gateway-cache etc/systemd/system/rupert-gateway.service etc/systemd/system/rupert-gateway.service.d -exec stat -c '%n %U %a' {} \; | LC_ALL=C sort
    find etc/rupert-gateway var/lib/rupert-gateway-cache etc/systemd/system/rupert-gateway.service etc/systemd/system/rupert-gateway.service.d -type f ! -name zzzz-room-instance-anchor.conf -exec sha256sum {} \; | LC_ALL=C sort); }
bedroom_host; before=$(oldstate); : > "$calls"
out=$(install_ --adopt-existing bedroom 2>&1) || fail "the adoption was not kept: $out $(cat "$work/service-bedroom.log" 2>/dev/null)"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line for the adoption: $out"
private "$out" 'the adoption'
backup=$(echo "$out" | sed -n 's/^Backup and restore: //p')
[ -f "$anchor_file" ] && [ "$(sed -n 2p "$anchor_file")" = '# room=bedroom' ] && grep -qx 'ExecStart=/bin/true' "$anchor_file" || fail 'the existing gateway is not the anchor'
[ "$(oldstate | grep -v zzzz-room-instance-anchor)" = "$before" ] || fail 'the adoption changed the existing gateway beyond its one drop-in'
[ "$(sed -n 's/^ExecStart=//p' "$bunit")" = "/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials $bconfig/devices.json --interface $bconfig/interface.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface lo --port 9443 --room $bconfig/room.json" ] || fail "the bedroom instance's command: $(sed -n 's/^ExecStart=//p' "$bunit")"
cmp -s /etc/rupert-gateway/devices.json "$bconfig/devices.json" || fail 'the bedroom instance has another credential'
cmp -s /etc/rupert-gateway/room.json "$bconfig/interface.json" && cmp -s /etc/rupert-gateway/tv.json "$bconfig/tv.json" && cmp -s /etc/rupert-gateway/adapter.json "$bconfig/adapter.json" || fail 'the bedroom files were not carried as they are'
grep -qF light.rupert_bedroom_lamps "$bconfig/lights.json" || fail 'the room entity is not in the instance lights.json'
if grep -q 'light\.' "$bconfig/room.json"; then fail 'an entity in the room file'; fi
python3 -c 'import json,sys;r=json.load(open(sys.argv[1]));c=r["capabilities"]
assert r["room"]=="bedroom" and r["state"]=="/var/lib/rupert-gateway-bedroom-cache"
assert c=={"lights":{"config":"lights.json"},"light-groups":{"id":"bedroom","room_entity":True},"tv":{"config":"tv.json"},"rupertlife":{"config":"adapter.json","cache":True}},c' "$bconfig/room.json" || fail 'the bedroom room file'
[ "$(stat -c '%U %a' "$bstate/light-actions.sqlite3")" = 'gw 600' ] || fail 'the ledger was not carried into the instance'
arm=$(grep -n 'systemd-run --unit=rupert-gateway-bedroom-adopt-' "$calls" | cut -d: -f1); stop=$(grep -n '^systemctl stop rupert-gateway$' "$calls" | cut -d: -f1)
start=$(grep -n '^systemctl start rupert-gateway-bedroom.service$' "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ -n "$stop" ] && [ -n "$start" ] && [ "$arm" -lt "$stop" ] && [ "$stop" -lt "$start" ] || fail 'order of the rollback timer, the stop and the start'
told=$(TABLET_ID=bedroom-tablet python3 "$work/tablet.py" 9443 "$bedroom_token") || fail 'the bedroom tablet was not answered by the instance'
echo "$told" | grep -qF '"lights": ["bedroom_left", "bedroom_right"], "group": ["bedroom"]' || fail "the bedroom instance told its tablet: $told"
#    The adopted room is not removed by --remove; it is changed as any room, beside another one.
if install_ --remove bedroom > "$work/out" 2>&1; then fail 'removed the adopted room'; fi
grep -q 'undo that with its restore.sh' "$work/out" && [ -e "$bunit" ] || fail "the refusal to remove the adopted room: $(cat "$work/out")"
if install_ --adopt-existing bedroom > "$work/out" 2>&1; then fail 'adopted twice'; fi
grep -q 'adopted already' "$work/out" || fail "the refusal to adopt twice: $(cat "$work/out")"
staging; out=$(install_ $room $port "$stage" 2>&1) || fail "a room beside the adopted bedroom was not kept: $out"
rm -rf "$stage"; mkdir "$stage"; cp -p "$bconfig"/* "$stage/"; resum
out=$(update_ bedroom "$stage" 2>&1) || fail "the adopted bedroom's --update failed: $out"
echo "$out" | grep -q '^UNCHANGED' || fail "the adopted bedroom as installed was not UNCHANGED: $out"
install_ --remove $room >/dev/null || fail 'could not remove the room beside the adopted bedroom'
#    The restore: the existing gateway exactly as it was, the instance gone, its ledger kept.
sh "$backup/restore.sh" >/dev/null 2>&1 || fail 'the restore of the adoption did not run'
[ ! -e "$anchor_file" ] && [ ! -e "$bunit" ] && [ ! -e "$bconfig" ] && [ ! -e "$bstate" ] || fail 'the restore left the instance or the anchor'
[ "$(oldstate)" = "$before" ] || fail 'the restore did not put the existing gateway back exactly'
[ -f "$backup/instance-state/light-actions.sqlite3" ] || fail 'the restore did not keep the instance ledger'
[ "$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')" = "$adopted_cmd" ] || fail 'the existing gateway does not run its own command again'
#    Not kept: the instance that does not come up is rolled back, the existing gateway as it was.
bedroom_host; before=$(oldstate); : > "$work/next-fails"
if out=$(install_ --adopt-existing bedroom 2>&1); then fail "kept an adoption whose instance did not come up: $out"; fi
echo "$out" | grep -q '^ROLLED BACK' || fail "no ROLLED BACK line: $out"
[ ! -e "$anchor_file" ] && [ ! -e "$bunit" ] && [ ! -e "$bconfig" ] && [ ! -e "$bstate" ] && [ "$(oldstate)" = "$before" ] || fail 'a rolled-back adoption left something'
#    Refused, with nothing created and no service touched: options a room file does not carry
#    the same way, a gateway bound elsewhere, a lamp group without its entity in Home Assistant.
adopt_refuses() {  # $1 = description, $2 = what it must say
    before=$(oldstate); : > "$calls"
    if out=$(install_ --adopt-existing bedroom 2>&1); then fail "adopted: $1"; fi
    echo "$out" | grep -qF -- "$2" || fail "the reason ($1): $out"
    private "$out" "$1"
    [ ! -e "$anchor_file" ] && [ ! -e "$bunit" ] && [ ! -e "$bconfig" ] && [ ! -e "$bstate" ] && [ "$(oldstate)" = "$before" ] || fail "left something: $1"
    if grep -q 'rupert-gateway' "$calls"; then fail "touched a service: $1"; fi
}
bedroom_host; printf '%s' "$adopted_cmd" | sed 's/--light-group bedroom/--light-group den/' > "$work/running"; adopt_refuses 'a lamp group under another id' 'a room file does not carry'
bedroom_host; printf '%s' "$bedroom" > "$work/running"; adopt_refuses 'a gateway bound to another interface' 'bound to the interface of the instances'
bedroom_host; rm "$work/states/light.rupert_bedroom_lamps"; adopt_refuses 'a room entity Home Assistant does not have' 'refused:'
bedroom_host; install_ --adopt-existing Bedroom >/dev/null 2>&1 && fail 'adopted under a bad room word'
rm -rf /var/lib/rupert-gateway-cache

# 15. A room without a TV: two bulbs and one client that is no wall tablet, its stages written by
#     tools/ops/make-lamp-room.py. First the bulbs one by one, then as one light with its scenes
#     and saving; a TV's file and a TV in the room file only ever come together.
lamp_room() { python3 "$here/../tools/ops/make-lamp-room.py" --ha "$work/ha-config" "$@"; }
registry() {  # Home Assistant's own lists: the bedroom's bulbs, the den's, and $1 more group lights
    mkdir -p "$work/ha-config/.storage"
    python3 - "$work/ha-config/.storage" "${1:-}" <<'PY'
import json,sys
where,group=sys.argv[1:3]
light=lambda e,u,d,p='cync':{'entity_id':e,'unique_id':u,'device_id':d,'area_id':None,'platform':p,'disabled_by':None}
found=[light('light.bed_left','u1','d1'),light('light.bed_right','u2','d2'),light('light.den_left','u3','d3'),light('light.den_right','u4','d4')]
if group:found.append(light('light.rupert_den_lamps','rupert_cync_group_u3_u4',None,'rupert_cync_groups'))
json.dump({'data':{'entities':found}},open(where+'/core.entity_registry','w'))
json.dump({'data':{'devices':[{'id':'d%d'%n,'area_id':'bed' if n<3 else 'den'} for n in range(1,5)]}},open(where+'/core.device_registry','w'))
PY
}
client() { TABLET_ID=den-client python3 "$work/tablet.py" 9446 "$den_token" "$1"; }
host; den_states; registry; rm -rf "$work/lamp1" "$work/lamp2" "$work/lamp3"
out=$(printf '%s\n' "$ha_token" | lamp_room first den den-client "$work/lamp1" 2>&1) || fail "the stage of a room without a TV: $out"
private "$out" 'the stage of a room without a TV'; [ ! -e "$work/lamp1/tv.json" ] || fail 'made a tv.json'
before=$(existing)
out=$(printf '%s\n' "$den_token" | install_ --first-device den-client den 9446 "$work/lamp1" 2>&1) || fail "a room without a TV was not kept: $out $(cat "$work/service-den.log" 2>/dev/null)"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line for the room without a TV: $out"
private "$out" 'the room without a TV'; [ "$(existing)" = "$before" ] || fail 'the room without a TV changed the existing gateway'
[ ! -e /etc/rupert-gateway-den/tv.json ] || fail 'installed a tv.json for a room without a TV'
told=$(client lamps) || fail 'the room without a TV did not answer'
echo "$told" | grep -qF '"lights": ["den_left", "den_right"], "group": [], "scenes": [], "tv": []' || fail "what the room without a TV told its client: $told"
if printf '%s\n' "$ha_token" | lamp_room first attic attic-client "$work/lamp3" 2>/dev/null; then fail 'gave the same bulbs to a second room'; fi
if lamp_room group den "$work/lamp2" --scenes "$here/examples/two-bulb-room-scenes.json" 2>/dev/null; then fail 'a group stage without a group light'; fi
registry group; group light.rupert_den_lamps on group 2
out=$(lamp_room group den "$work/lamp2" --scenes "$here/examples/two-bulb-room-scenes.json" 2>&1) || fail "the group stage: $out"
private "$out" 'the group stage'
out=$(update_ den "$work/lamp2" 2>&1) || fail "the room as one light was not kept: $out"
echo "$out" | grep -q '^KEPT' || fail "no KEPT line for the room as one light: $out"
told=$(client lampgroup) || fail 'the room as one light did not answer'
echo "$told" | grep -qF '"group": ["den"], "scenes": ["morning", "homework", "project", "chill", "bedtime", "all_off"], "tv": []' || fail "the room as one light told its client: $told"
out=$(update_ den "$work/lamp2" 2>&1); echo "$out" | grep -q '^UNCHANGED' || fail "the same room again: $out"
#     Not a TV's file without a TV, nor the other way; and never the client in another room.
cp -rp "$work/lamp2" "$work/lamp3"; cp /etc/rupert-gateway/tv.json "$work/lamp3/tv.json"; (cd "$work/lamp3" && rm SHA256SUMS && sha256sum * > SHA256SUMS)
if out=$(update_ den "$work/lamp3" 2>&1); then fail 'took a tv.json the room file does not name'; fi
echo "$out" | grep -qF 'or a staged tv.json and no TV' || fail "the reason for a tv.json too many: $out"
rm "$work/lamp3/tv.json"; python3 -c 'import json,sys;p=sys.argv[1];r=json.load(open(p));r["capabilities"]["tv"]={"config":"tv.json"};open(p,"w").write(json.dumps(r))' "$work/lamp3/room.json"
(cd "$work/lamp3" && rm SHA256SUMS && sha256sum * > SHA256SUMS)
if out=$(update_ den "$work/lamp3" 2>&1); then fail 'took a TV without its tv.json'; fi
echo "$out" | grep -qF 'a TV without a staged tv.json' || fail "the reason for a missing tv.json: $out"
client lampgroup | grep -qF '"group": ["den"]' || fail 'a refused stage changed the room'
install_ --remove den >/dev/null || fail 'could not remove the room without a TV'
[ -z "$(rooms)" ] || fail "the room without a TV left something: $(rooms)"
[ ! -s "$work/ha-posts" ] || fail 'something was sent to a lamp'

stop_all; trap - EXIT
rm -rf /opt/rupert-gateway /etc/rupert-gateway /etc/rupert-gateway-* /var/lib/rupert-gateway /var/lib/rupert-gateway-* /etc/systemd/system/rupert-gateway* /var/backups/rupert-gateway-* /tmp/room-instance-ran "${work:?}"
echo 'gateway room instance installer sandbox: OK'
