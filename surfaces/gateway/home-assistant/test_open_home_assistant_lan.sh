#!/bin/sh
# Runs open_home_assistant_lan.sh and the restore script it writes against a fake Pi, a fake
# docker and a fake Home Assistant. For a throwaway root container only: it creates
# /var/lib/rupert-home-assistant*, /opt/rupert-home-assistant and /etc/rupert-gateway, and
# refuses to run where any of those exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /var/lib/rupert-home-assistant /var/lib/rupert-home-assistant-lan /opt/rupert-home-assistant /etc/rupert-gateway; do
 [ ! -e "$d" ] || { echo "refusing: $d exists" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
# A fake docker: which names exist is a file per name; `run` and `start` bring Home Assistant up
# with whatever states the scenario has prepared.
cat > "$stubs/docker" <<STUB
#!/bin/sh
case "\$1" in
 inspect) [ -e "$work/c-\$2" ] || exit 1; case "\$*" in *'.Config.Env'*) cat $work/env ;; esac ;;
 diff) cat $work/diff ;;
 cp) echo "docker \$*" >> $calls
     case "\$2" in
      *:*) if [ -e "$work/odd-\$(basename "\$2")" ]; then printf 'something else\n' > "\$3"; else printf 'repaired %s\n' "\$(basename "\$2")" > "\$3"; fi ;;
      *) [ -e "$work/cp-fails-\$(basename "\$3")" ] || cp "\$2" "$work/new/\$(basename "\$3")" ;;
     esac ;;
 exec) sha256sum "$work/new/\$(basename "\$4")" 2>/dev/null || echo 'none  x' ;;
 create) echo "docker \$*" >> $calls; : > "$work/c-rupert-home-assistant"; : > $work/new-created ;;
 stop) echo "docker \$*" >> $calls; rm -f $work/states.json ;;
 rename) echo "docker \$*" >> $calls; mv "$work/c-\$2" "$work/c-\$3" ;;
 rm) echo "docker \$*" >> $calls; rm -f "$work/c-\$2" $work/new-created ;;
 start) echo "docker \$*" >> $calls; if [ -e $work/new-created ]; then [ ! -e $work/after-run.json ] || cp $work/after-run.json $work/states.json; else cp $work/before.json $work/states.json; fi ;;
 *) echo "docker \$*" >> $calls ;;
esac
STUB
cat > "$stubs/systemctl" <<STUB
#!/bin/sh
case "\$*" in
 'is-active --quiet '*) [ -e "$work/pending" ] ;;
 'show rupert-gateway -p ExecStart --value') echo '{ path=/usr/bin/python3 ; argv[]=/usr/bin/python3 server.py --light-group bedroom --light-group-entity light.rupert_bedroom_lamps ; ignore_errors=no }' ;;
 *) echo "systemctl \$*" >> $calls ;;
esac
STUB
printf '#!/bin/sh\necho "systemd-run $*" >> %s\n' "$calls" > "$stubs/systemd-run"
printf '#!/bin/sh\ncat %s/addresses\n' "$work" > "$stubs/ip"
printf '#!/bin/sh\necho fakepi\n' > "$stubs/hostname"
chmod +x "$stubs"/*; export PATH="$stubs:$PATH"
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
# The library files are stand-ins, so the recorded repair hashes are replaced by theirs in the
# copy under test; test_cync_routing.py ties the recorded hashes to the real files.
known() { printf 'repaired %s\n' "$1" | sha256sum | cut -d' ' -f1; }
sed -e "s#/proc/device-tree/model#$work/model#" -e "s/^known_tcp_manager=.*/known_tcp_manager=$(known tcp_manager.py)/" \
 -e "s/^known_command_client=.*/known_command_client=$(known command_client.py)/" -e "s/^known_cync=.*/known_cync=$(known cync.py)/" "$here/open_home_assistant_lan.sh" > "$work/install.sh"
grep -q "$work/model" "$work/install.sh"; [ "$(grep -c '^known_' "$work/install.sh")" = 3 ]
# A fake Home Assistant: states only with the right token, the manifest to anyone.
cat > "$work/ha.py" <<PY
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        try:body=open('$work/states.json','rb').read()
        except OSError:self.send_response(503);self.end_headers();return
        if self.path=='/manifest.json':body=b'{}'
        elif self.path!='/api/states' or self.headers.get('Authorization')!='Bearer secret-token':self.send_response(401);self.end_headers();return
        self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(body)
http.server.HTTPServer(('127.0.0.1',8123),H).serve_forever()
PY
python3 "$work/ha.py" & ha=$!; trap 'kill $ha 2>/dev/null' EXIT; sleep 1
fail() { echo "FAIL: $1" >&2; exit 1; }
all='[{"entity_id":"light.lamp_a","state":"on"},{"entity_id":"light.lamp_b","state":"off"},{"entity_id":"light.rupert_bedroom_lamps","state":"on"},{"entity_id":"media_player.tv","state":"off"},{"entity_id":"remote.tv","state":"off"}]'
digest="ghcr.io/home-assistant/home-assistant@sha256:$(printf 'a%.0s' $(seq 64))"
stage=$work/stage
# A fresh fake Pi: the loopback container running, its starter accepting it, everything reporting.
host() {
 rm -rf /var/lib/rupert-home-assistant /var/lib/rupert-home-assistant-lan /opt/rupert-home-assistant /etc/rupert-gateway "$stage"
 rm -rf "$work/new"; mkdir "$work/new"
 rm -f "$work"/c-* "$work/pending" "$work/after-run.json" "$work/new-created" "$work"/cp-fails-* "$work"/odd-*; : > "$calls"
 # What a real container shows: caches, its own runtime files, and the one repaired file.
 printf '%s\n' 'C /usr' 'C /usr/local' 'C /usr/local/lib' 'C /usr/local/lib/python3.14' 'C /usr/local/lib/python3.14/site-packages' \
  'C /usr/local/lib/python3.14/site-packages/pycync' 'C /usr/local/lib/python3.14/site-packages/pycync/tcp' \
  'C /usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py' 'A /usr/local/lib/python3.14/site-packages/pycync/tcp/__pycache__' \
  'A /usr/local/lib/python3.14/site-packages/pycync/tcp/__pycache__/tcp_manager.cpython-314.pyc' \
  'C /usr/local/lib/python3.14/site-packages/jinja2' 'A /usr/local/lib/python3.14/site-packages/jinja2/__pycache__' \
  'A /usr/local/lib/python3.14/site-packages/jinja2/__pycache__/x.cpython-314.pyc' 'A /root/.config' 'C /run' 'A /run/s6/x' 'C /tmp' > "$work/diff"
 mkdir -p /var/lib/rupert-home-assistant /opt/rupert-home-assistant /etc/rupert-gateway "$stage"
 printf '%s\n' "$digest" > /var/lib/rupert-home-assistant/image-digest.txt
 : > "$work/c-rupert-home-assistant"; printf 'TZ=America/New_York\nPATH=/usr/bin\n' > "$work/env"
 printf '2: wlan0    inet 127.0.0.1/24 brd 127.0.0.255 scope global wlan0\n4: docker0    inet 127.0.0.7/16 scope global docker0\n' > "$work/addresses"
 printf '%s' "$all" > "$work/before.json"; cp "$work/before.json" "$work/states.json"
 printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"bedroom_left":"light.lamp_b","bedroom_right":"light.lamp_a"},"labels":{},"allowed_devices":["d"],"allow_local_http":true}' > /etc/rupert-gateway/lights.json
 printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","allow_local_http":true,"allowed_devices":["d"],"tv":{"id":"bedroom_tv","keys":["up"],"media_player":"media_player.tv","remote":"remote.tv"}}' > /etc/rupert-gateway/tv.json
 # The installed starter accepts the loopback container; the staged one accepts the new one
 # only once the publish setting is written.
 printf '#!/usr/bin/env python3\n# old starter\nimport os,sys\nsys.exit(0 if not os.path.exists("/var/lib/rupert-home-assistant/publish") else 1)\n' > /opt/rupert-home-assistant/start_on_boot.py
 chmod 755 /opt/rupert-home-assistant/start_on_boot.py
 { printf "ADDRESSES = {'loopback': '127.0.0.1', 'lan': '0.0.0.0'}\n"; printf 'import os,sys\nsys.exit(0 if open("/var/lib/rupert-home-assistant/publish").read()=="lan\\n" and not os.path.exists("%s/starter-refuses") else 1)\n' "$work"; } > "$stage/start_on_boot.py"
 (cd "$stage" && sha256sum start_on_boot.py > SHA256SUMS)
 rm -f "$work/starter-refuses"
}
count() { grep -c "$1" "$calls" || true; }

# 1. A healthy change is kept, in the right order, and the old container is kept stopped.
host; cp "$work/before.json" "$work/after-run.json"
out=$(RUPERT_WAIT=5 sh "$work/install.sh" "$stage" 2>&1) || fail "healthy change not kept: $out"
echo "$out" | grep -q '^KEPT. Home Assistant is at http://fakepi.local:8123' || fail "address not announced: $out"
echo "$out" | grep -q -E 'light\.|media_player\.|remote\.|secret-token' && fail 'an entity id or the token was printed'
[ "$(cat /var/lib/rupert-home-assistant/publish)" = lan ] || fail 'publish setting not written'
grep -q "^ADDRESSES" /opt/rupert-home-assistant/start_on_boot.py || fail 'boot starter not replaced'
[ "$(stat -c %a /opt/rupert-home-assistant/start_on_boot.py)" = 755 ] || fail 'boot starter mode changed'
[ -e "$work/c-rupert-home-assistant-loopback" ] && [ -e "$work/c-rupert-home-assistant" ] || fail 'both containers should exist'
order=$(cut -d' ' -f1-2 "$calls" | tr '\n' ',')
[ "$order" = 'docker cp,systemd-run --unit=rupert-home-assistant-lan-rollback,docker stop,docker rename,docker update,docker create,docker cp,docker start,systemctl stop,' ] || fail "order: $order"
# The repaired file is taken from the old container and is in the new one before it starts.
grep -q '^docker cp rupert-home-assistant:/usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py /var/lib/rupert-home-assistant-lan/carried-tcp_manager.py$' "$calls" || fail 'repaired file not taken'
grep -q '^docker cp /var/lib/rupert-home-assistant-lan/carried-tcp_manager.py rupert-home-assistant:/usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py$' "$calls" || fail 'repaired file not put in the new container'
[ "$(cat "$work/new/tcp_manager.py")" = 'repaired tcp_manager.py' ] || fail 'the new container does not hold the repaired file'
[ "$(ls "$work/new" | wc -l)" = 1 ] || fail 'something else was put in the new container'
run=$(grep '^docker create' "$calls")
for want in '--name rupert-home-assistant ' '--restart=on-failure:3' '--stop-timeout 60' '--memory=576m' '--memory-swap=768m' '--cpus=1.5' '--pids-limit=512' '--log-opt max-size=5m' '--log-opt max-file=2' '-e TZ=America/New_York' '-v /var/lib/rupert-home-assistant:/config' '-p 0.0.0.0:8123:8123' "$digest"; do
 case "$run" in *"$want"*) ;; *) fail "run lacks $want" ;; esac
done
[ "$(grep -c -- '-p ' "$calls")" = 1 ] || fail 'more than one published port'
grep -q '^systemd-run --unit=rupert-home-assistant-lan-rollback --on-active=900s /bin/sh /var/lib/rupert-home-assistant-lan/restore.sh$' "$calls" || fail 'rollback not armed as expected'
# A second run refuses and changes nothing.
: > "$calls"; if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail 'second run accepted'; fi
[ ! -s "$calls" ] || fail 'second run did something'

# 2. The manual rollback puts everything back.
: > "$calls"; sh /var/lib/rupert-home-assistant-lan/restore.sh
[ ! -e /var/lib/rupert-home-assistant/publish ] || fail 'publish setting left after rollback'
grep -q '# old starter' /opt/rupert-home-assistant/start_on_boot.py || fail 'old starter not restored'
[ -e "$work/c-rupert-home-assistant" ] && [ ! -e "$work/c-rupert-home-assistant-loopback" ] || fail 'containers not put back'
order=$(cut -d' ' -f1-2 "$calls" | tr '\n' ',')
[ "$order" = 'docker stop,docker rm,docker rename,docker update,docker start,systemctl stop,' ] || fail "rollback order: $order"
grep -q '^docker update --restart=on-failure:3 rupert-home-assistant$' "$calls" || fail 'retry policy not restored'

# 3. Not kept, and the rollback left armed, when Home Assistant does not come back, when
# something that reported before does not report again, when the port does not answer on a
# network address, and when the boot starter refuses the new container.
unhealthy() {
 if out=$(RUPERT_WAIT=2 sh "$work/install.sh" "$stage" 2>&1); then fail "kept: $1"; fi
 echo "$out" | grep -q '^NOT KEPT' || fail "$1: $out"
 [ "$(count 'systemctl stop')" = 0 ] || fail "rollback disarmed: $1"
 [ "$(count 'systemd-run')" = 1 ] || fail "rollback not armed: $1"
 sh /var/lib/rupert-home-assistant-lan/restore.sh
 [ -e "$work/c-rupert-home-assistant" ] && [ ! -e "$work/c-rupert-home-assistant-loopback" ] && [ ! -e /var/lib/rupert-home-assistant/publish ] || fail "rollback incomplete: $1"
}
host; unhealthy 'Home Assistant never answered'
host; printf '%s' "$all" | sed 's/"entity_id":"remote.tv","state":"off"/"entity_id":"remote.tv","state":"unavailable"/' > "$work/after-run.json"; unhealthy 'the TV remote did not come back'
host; printf '%s' "$all" | sed 's/"light.lamp_a","state":"on"/"light.lamp_a","state":"unavailable"/' > "$work/after-run.json"; unhealthy 'a lamp did not come back'
host; cp "$work/before.json" "$work/after-run.json"; printf '2: wlan0    inet 127.0.0.1/24 scope global wlan0\n3: eth0    inet 127.0.0.9/24 scope global eth0\n' > "$work/addresses"; unhealthy 'the port does not answer on one address'
host; cp "$work/before.json" "$work/after-run.json"; : > "$work/starter-refuses"; unhealthy 'the boot starter refuses the new container'
host; cp "$work/before.json" "$work/after-run.json"; : > "$work/cp-fails-tcp_manager.py"; unhealthy 'the repaired file did not reach the new container'
# With the routing repair installed too, all three files are carried, each to its own place,
# before the new container first starts; one of them not arriving is not kept.
routed() { printf '%s\n' 'C /usr/local/lib/python3.14/site-packages/pycync/tcp/command_client.py' 'C /usr/local/lib/python3.14/site-packages/pycync/cync.py' \
  'A /usr/local/lib/python3.14/site-packages/pycync/__pycache__/cync.cpython-314.pyc' >> "$work/diff"; }
lib=/usr/local/lib/python3.14/site-packages/pycync
host; routed; cp "$work/before.json" "$work/after-run.json"
RUPERT_WAIT=5 sh "$work/install.sh" "$stage" >/dev/null 2>&1 || fail 'a container with both repairs was not kept'
for f in cync.py tcp/command_client.py tcp/tcp_manager.py; do
 b=$(basename "$f")
 grep -q "^docker cp rupert-home-assistant:$lib/$f /var/lib/rupert-home-assistant-lan/carried-$b\$" "$calls" || fail "$b not taken"
 grep -q "^docker cp /var/lib/rupert-home-assistant-lan/carried-$b rupert-home-assistant:$lib/$f\$" "$calls" || fail "$b not put in the new container"
 [ "$(cat "$work/new/$b")" = "repaired $b" ] || fail "the new container does not hold $b"
done
order=$(cut -d' ' -f1-2 "$calls" | tr '\n' ',')
[ "$order" = 'docker cp,docker cp,docker cp,systemd-run --unit=rupert-home-assistant-lan-rollback,docker stop,docker rename,docker update,docker create,docker cp,docker cp,docker cp,docker start,systemctl stop,' ] || fail "order with both repairs: $order"
for b in cync.py command_client.py tcp_manager.py; do
 host; routed; cp "$work/before.json" "$work/after-run.json"; : > "$work/cp-fails-$b"; unhealthy "$b did not reach the new container"
done
# A container with nothing changed inside it carries nothing and is still kept.
host; cp "$work/before.json" "$work/after-run.json"; printf '%s\n' 'C /run' 'A /run/s6/x' > "$work/diff"
RUPERT_WAIT=5 sh "$work/install.sh" "$stage" >/dev/null 2>&1 || fail 'a container with no carried file was not kept'
[ "$(count 'docker cp')" = 0 ] || fail 'copied a file when none was changed'
# Something that was already not reporting before is not required afterwards.
host; printf '%s' "$all" | sed 's/"entity_id":"remote.tv","state":"off"/"entity_id":"remote.tv","state":"unavailable"/' > "$work/before.json"; cp "$work/before.json" "$work/states.json"; cp "$work/before.json" "$work/after-run.json"
RUPERT_WAIT=5 sh "$work/install.sh" "$stage" >/dev/null 2>&1 || fail 'an entity already unavailable blocked the change'

# 4. Refusals: nothing is stopped, renamed or created, and nothing is left behind.
refuses() {
 : > "$calls"
 if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail "accepted: $1"; fi
 [ "$(count 'docker stop\|docker rename\|docker create\|docker start\|docker rm\|systemd-run')" = 0 ] || fail "acted before refusing: $1"
 [ ! -e /var/lib/rupert-home-assistant/publish ] || fail "publish written: $1"
}
host; echo '# tampered' >> "$stage/start_on_boot.py"; refuses 'checksum mismatch'
host; printf 'print(1)\n' > "$stage/start_on_boot.py"; (cd "$stage" && sha256sum start_on_boot.py > SHA256SUMS); refuses 'a starter that does not know the setting'
host; : > "$work/pending"; refuses 'another rollback pending'
host; : > "$work/c-rupert-home-assistant-loopback"; refuses 'a kept container already there'
host; printf 'import sys\nsys.exit(1)\n' > /opt/rupert-home-assistant/start_on_boot.py; refuses 'a container that is not the recorded one'
host; echo 'something:latest' > /var/lib/rupert-home-assistant/image-digest.txt; refuses 'an unusable image digest'
host; printf 'PATH=/usr/bin\n' > "$work/env"; refuses 'no time zone'
host; echo 'C /usr/local/lib/python3.14/site-packages/homeassistant/components/cync/light.py' >> "$work/diff"; refuses 'another file changed inside the container'
host; echo 'A /usr/local/bin/extra-tool' >> "$work/diff"; refuses 'a file added inside the container'
host; echo 'C /usr/local/lib/python3.14/site-packages/pycync/tcp/packet_parser.py' >> "$work/diff"; refuses 'another library file changed inside the container'
# A known file with content that is not the recorded repair, and half of the routing repair.
host; : > "$work/odd-tcp_manager.py"; refuses 'a tcp_manager.py that is not the frame-buffer repair'
[ ! -e /var/lib/rupert-home-assistant-lan ] || fail 'state directory left after refusing an unknown repair'
host; routed; : > "$work/odd-cync.py"; refuses 'a cync.py that is not the routing repair'
host; routed; : > "$work/odd-command_client.py"; refuses 'a command_client.py that is not the routing repair'
[ ! -e /var/lib/rupert-home-assistant-lan ] || fail 'state directory left after refusing an unknown repair'
host; echo 'C /usr/local/lib/python3.14/site-packages/pycync/cync.py' >> "$work/diff"; refuses 'cync.py without command_client.py'
host; echo 'C /usr/local/lib/python3.14/site-packages/pycync/tcp/command_client.py' >> "$work/diff"; refuses 'command_client.py without cync.py'
host; : > "$work/pending"; refuses 'the routing rollback pending'
host; printf '4: docker0    inet 127.0.0.7/16 scope global docker0\n' > "$work/addresses"; refuses 'no network address'
host; printf '%s' "$all" | sed 's/"light.lamp_b","state":"off"/"light.lamp_b","state":"unavailable"/' > "$work/states.json"; refuses 'a lamp not reporting beforehand'
[ ! -e /var/lib/rupert-home-assistant-lan ] || fail 'state directory left after a refusal'
host; mkdir /var/lib/rupert-home-assistant-lan; refuses 'an earlier run left its state'
echo 'open_home_assistant_lan: all checks passed'
