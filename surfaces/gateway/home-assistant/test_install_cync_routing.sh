#!/bin/sh
# Runs install_cync_routing.sh and the restore script it writes against a fake Pi, a fake
# docker and a fake Home Assistant. For a throwaway root container only: it creates
# /var/lib/rupert-cync-routing and /etc/rupert-gateway, and refuses to run where either exists.
# The library files are stand-ins, so the installer's recorded hashes are replaced by theirs in
# the copy under test; test_cync_routing.py ties the recorded hashes to the real files.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /var/lib/rupert-cync-routing /etc/rupert-gateway; do
 [ ! -e "$d" ] || { echo "refusing: $d exists" >&2; exit 2; }
done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; inside=$work/inside; mkdir -p "$stubs" "$inside"; : > "$calls"
# A fake docker. The container's three library files are plain files under $inside, named
# by their last path component. `restart` brings Home Assistant back with whatever the
# scenario prepared, or not at all.
cat > "$stubs/docker" <<STUB
#!/bin/sh
case "\$1" in
 inspect) [ -e $work/running ] && echo true || echo false ;;
 cp) echo "docker \$*" >> $calls
     case "\$2" in
      *:*) cp "$inside/\$(basename "\$2")" "\$3" ;;
      *) [ -e $work/cp-fails ] || cp "\$2" "$inside/\$(basename "\$3")" ;;
     esac ;;
 exec) case "\$2 \$3 \$4" in
        '-i '*' python3') shift 3; exec "\$@" ;;
        *' sha256sum '*) sha256sum "$inside/\$(basename "\$4")" ;;
        *) echo "docker \$*" >> $calls ;;
       esac ;;
 restart) echo "docker \$*" >> $calls; if [ -e $work/after.json ]; then cp $work/after.json $work/states.json; else rm -f $work/states.json; fi
          [ ! -e $work/entries-after.json ] || cp $work/entries-after.json $work/entries.json ;;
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
chmod +x "$stubs"/*; export PATH="$stubs:$PATH"
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
sum() { sha256sum "$1" | cut -d' ' -f1; }
# A fake Home Assistant: states and config entries only with the right token.
cat > "$work/ha.py" <<PY
import http.server
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        if self.headers.get('Authorization')!='Bearer secret-token':self.send_response(401);self.end_headers();return
        name={'/api/states':'states.json','/api/config/config_entries/entry':'entries.json'}.get(self.path)
        try:
            open('$work/states.json').close();body=open('$work/'+name,'rb').read()
        except (OSError,TypeError):self.send_response(503);self.end_headers();return
        self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(body)
http.server.HTTPServer(('127.0.0.1',8123),H).serve_forever()
PY
python3 "$work/ha.py" & ha=$!; trap 'kill $ha 2>/dev/null' EXIT; sleep 1
fail() { echo "FAIL: $1" >&2; exit 1; }
all='[{"entity_id":"light.lamp_a","state":"on"},{"entity_id":"light.lamp_b","state":"off"},{"entity_id":"light.rupert_bedroom_lamps","state":"on"},{"entity_id":"light.elsewhere","state":"unavailable"},{"entity_id":"sun.sun","state":"above_horizon"}]'
loaded='[{"domain":"sun","state":"loaded"},{"domain":"cync","state":"loaded"}]'
stage=$work/stage
# A fresh fake Pi: the pinned library with the frame-buffer repair, everything reporting.
host() {
 rm -rf /var/lib/rupert-cync-routing /etc/rupert-gateway "$stage"
 rm -f "$work/pending" "$work/after.json" "$work/entries-after.json" "$work/cp-fails"; : > "$calls"; : > "$work/running"
 printf 'original_command_client = 1\n' > "$inside/command_client.py"; printf 'original_cync = 1\n' > "$inside/cync.py"; printf 'frame_buffer_repair = 1\n' > "$inside/tcp_manager.py"
 mkdir -p /etc/rupert-gateway "$stage/tcp"
 printf 'patched_command_client = 1\n' > "$stage/tcp/command_client.py"; printf 'patched_cync = 1\n' > "$stage/cync.py"
 (cd "$stage" && sha256sum tcp/command_client.py cync.py > SHA256SUMS)
 printf '%s' "$all" > "$work/states.json"; printf '%s' "$loaded" > "$work/entries.json"
 printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"bedroom_left":"light.lamp_b","bedroom_right":"light.lamp_a"},"labels":{},"allowed_devices":["d"],"allow_local_http":true}' > /etc/rupert-gateway/lights.json
 sed -e "s#/proc/device-tree/model#$work/model#" \
  -e "s/^want_command_client_in=.*/want_command_client_in=$(sum "$inside/command_client.py")/" -e "s/^want_command_client_out=.*/want_command_client_out=$(sum "$stage/tcp/command_client.py")/" \
  -e "s/^want_cync_in=.*/want_cync_in=$(sum "$inside/cync.py")/" -e "s/^want_cync_out=.*/want_cync_out=$(sum "$stage/cync.py")/" \
  -e "s/^want_tcp_manager=.*/want_tcp_manager=$(sum "$inside/tcp_manager.py")/" "$here/install_cync_routing.sh" > "$work/install.sh"
 grep -q "$work/model" "$work/install.sh"; [ "$(grep -c '^want_' "$work/install.sh")" = 5 ]
 cp "$inside/command_client.py" "$work/first-command_client.py"; cp "$inside/cync.py" "$work/first-cync.py"; cp "$inside/tcp_manager.py" "$work/first-tcp_manager.py"
}
count() { grep -c "$1" "$calls" || true; }
lib=/usr/local/lib/python3.14/site-packages/pycync
untouched() { cmp -s "$inside/command_client.py" "$work/first-command_client.py" && cmp -s "$inside/cync.py" "$work/first-cync.py"; }

# 1. A healthy install is kept, in the right order; the repair beside it is never written.
host; cp "$work/states.json" "$work/after.json"
out=$(RUPERT_WAIT=5 sh "$work/install.sh" "$stage" 2>&1) || fail "healthy install not kept: $out"
echo "$out" | grep -q '^KEPT' || fail "not announced as kept: $out"
echo "$out" | grep -q -E 'light\.|secret-token' && fail 'an entity id or the token was printed'
echo "$out" | grep -q '3 of 3 watched entities report now' || fail "watched count: $out"
echo "$out" | grep -q 'lights listed: 4 before, 4 now' || fail "light count: $out"
cmp -s "$inside/command_client.py" "$stage/tcp/command_client.py" && cmp -s "$inside/cync.py" "$stage/cync.py" || fail 'the patched files are not in the container'
cmp -s "$inside/tcp_manager.py" "$work/first-tcp_manager.py" || fail 'the frame-buffer repair was changed'
grep -q "^docker cp .* rupert-home-assistant:$lib/tcp/tcp_manager.py" "$calls" && fail 'something was copied over the frame-buffer repair'
cmp -s /var/lib/rupert-cync-routing/command_client.original.py "$work/first-command_client.py" && cmp -s /var/lib/rupert-cync-routing/cync.original.py "$work/first-cync.py" || fail 'the originals were not kept'
[ "$(stat -c %a /var/lib/rupert-cync-routing)" = 700 ] && [ "$(stat -c %a /var/lib/rupert-cync-routing/command_client.original.py)" = 600 ] || fail 'kept files are not private'
order=$(cut -d' ' -f1-2 "$calls" | tr '\n' ',')
[ "$order" = 'docker cp,docker cp,docker cp,systemd-run --unit=rupert-cync-routing-rollback,docker cp,docker cp,docker exec,docker restart,systemctl stop,' ] || fail "order: $order"
grep -q '^systemd-run --unit=rupert-cync-routing-rollback --on-active=900s /bin/sh /var/lib/rupert-cync-routing/restore.sh$' "$calls" || fail 'rollback not armed as expected'
grep -q "^docker cp $stage/tcp/command_client.py rupert-home-assistant:$lib/tcp/command_client.py$" "$calls" || fail 'command_client.py not put in place'
grep -q "^docker cp $stage/cync.py rupert-home-assistant:$lib/cync.py$" "$calls" || fail 'cync.py not put in place'
[ "$(count 'docker restart')" = 1 ] || fail 'not exactly one restart'
grep -q '^systemctl stop rupert-cync-routing-rollback.timer$' "$calls" || fail 'rollback not stopped after a kept install'
# A second run refuses and changes nothing.
: > "$calls"; if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail 'second run accepted'; fi
[ ! -s "$calls" ] || fail 'second run did something'

# 2. The manual rollback puts back exactly what was there, with one restart.
: > "$calls"; sh /var/lib/rupert-cync-routing/restore.sh
untouched || fail 'rollback did not restore the two files exactly'
cmp -s "$inside/tcp_manager.py" "$work/first-tcp_manager.py" || fail 'rollback changed the frame-buffer repair'
order=$(cut -d' ' -f1-2 "$calls" | tr '\n' ',')
[ "$order" = 'docker cp,docker cp,docker exec,docker restart,systemctl stop,' ] || fail "rollback order: $order"
[ -s /var/lib/rupert-cync-routing/rolled-back ] || fail 'rollback left no record'
# A rollback whose kept originals were altered refuses rather than install something else.
host; cp "$work/states.json" "$work/after.json"; RUPERT_WAIT=5 sh "$work/install.sh" "$stage" >/dev/null 2>&1 || fail 'setup for altered-original case'
echo '# altered' >> /var/lib/rupert-cync-routing/cync.original.py; : > "$calls"
if sh /var/lib/rupert-cync-routing/restore.sh >/dev/null 2>&1; then fail 'rollback used an altered original'; fi
[ ! -s "$calls" ] || fail 'rollback with an altered original did something'

# 3. --check verifies and changes nothing.
host; out=$(sh "$work/install.sh" "$stage" --check 2>&1) || fail "check failed: $out"
echo "$out" | grep -q '^Check only' || fail "check not announced: $out"
untouched || fail 'check changed the container'
[ "$(count 'docker restart\|systemd-run\|docker cp [^ ]* rupert-home-assistant:')" = 0 ] || fail 'check acted'
[ ! -e /var/lib/rupert-cync-routing ] || fail 'check left a state directory'

# 4. Not kept, and the rollback left armed, when Home Assistant does not come back, the Cync
# integration does not load, something that reported before does not report again, or the
# files did not reach the container. The armed rollback then restores exactly.
unhealthy() {
 if out=$(RUPERT_WAIT=2 sh "$work/install.sh" "$stage" 2>&1); then fail "kept: $1"; fi
 echo "$out" | grep -q '^NOT KEPT' || fail "$1: $out"
 [ "$(count 'systemctl stop')" = 0 ] || fail "rollback disarmed: $1"
 [ "$(count 'systemd-run')" = 1 ] || fail "rollback not armed: $1"
 rm -f "$work/cp-fails"; sh /var/lib/rupert-cync-routing/restore.sh
 untouched || fail "rollback incomplete: $1"
}
host; unhealthy 'Home Assistant never answered'
host; cp "$work/states.json" "$work/after.json"; printf '[{"domain":"cync","state":"setup_retry"}]' > "$work/entries-after.json"; unhealthy 'the Cync integration did not load'
host; printf '%s' "$all" | sed 's/"light.lamp_a","state":"on"/"light.lamp_a","state":"unavailable"/' > "$work/after.json"; unhealthy 'a lamp did not come back'
host; printf '%s' "$all" | sed 's/"light.rupert_bedroom_lamps","state":"on"/"light.rupert_bedroom_lamps","state":"unavailable"/' > "$work/after.json"; unhealthy 'the group light did not come back'
host; cp "$work/states.json" "$work/after.json"; : > "$work/cp-fails"; unhealthy 'the files did not reach the container'
# Something that was already not reporting before is not required afterwards.
host; printf '%s' "$all" | sed 's/"light.rupert_bedroom_lamps","state":"on"/"light.rupert_bedroom_lamps","state":"unavailable"/' > "$work/states.json"; cp "$work/states.json" "$work/after.json"
RUPERT_WAIT=5 sh "$work/install.sh" "$stage" >/dev/null 2>&1 || fail 'an entity already unavailable blocked the install'
# A light that appears afterwards (the bulb that had none) does not block it either.
host; printf '%s' "$all" | sed 's/^\[/[{"entity_id":"light.new_bulb","state":"unavailable"},/' > "$work/after.json"
out=$(RUPERT_WAIT=5 sh "$work/install.sh" "$stage" 2>&1) || fail "a new light blocked the install: $out"
echo "$out" | grep -q 'lights listed: 4 before, 5 now' || fail "new light not counted: $out"

# 5. Refusals: nothing is copied into the container, nothing restarts, nothing is left behind.
refuses() {
 : > "$calls"
 if sh "$work/install.sh" "$stage" ${2:-} >/dev/null 2>&1; then fail "accepted: $1"; fi
 [ "$(count 'docker restart\|systemd-run\|docker cp [^ ]* rupert-home-assistant:')" = 0 ] || fail "acted before refusing: $1"
 untouched || fail "container changed: $1"
}
host; echo '# tampered' >> "$stage/cync.py"; refuses 'checksum mismatch'
host; echo '# another build' >> "$stage/tcp/command_client.py"; (cd "$stage" && sha256sum tcp/command_client.py cync.py > SHA256SUMS); refuses 'a staged command_client.py that is not the reviewed one'
host; echo '# another build' >> "$stage/cync.py"; (cd "$stage" && sha256sum tcp/command_client.py cync.py > SHA256SUMS); refuses 'a staged cync.py that is not the reviewed one'
host; rm "$stage/cync.py"; (cd "$stage" && sha256sum tcp/command_client.py > SHA256SUMS); refuses 'a stage without cync.py'
host; echo '# upgraded' >> "$inside/command_client.py"; cp "$inside/command_client.py" "$work/first-command_client.py"; refuses 'an unexpected installed command_client.py'
host; echo '# upgraded' >> "$inside/cync.py"; cp "$inside/cync.py" "$work/first-cync.py"; refuses 'an unexpected installed cync.py'
host; printf 'unrepaired = 1\n' > "$inside/tcp_manager.py"; refuses 'the frame-buffer repair missing'
host; : > "$work/pending"; refuses 'another rollback pending'
host; rm "$work/running"; refuses 'a stopped container'
host; printf '%s' "$all" | sed 's/"light.lamp_b","state":"off"/"light.lamp_b","state":"unavailable"/' > "$work/states.json"; refuses 'a lamp not reporting beforehand'
host; printf '[{"domain":"cync","state":"setup_retry"}]' > "$work/entries.json"; refuses 'the Cync integration not loaded beforehand'
host; rm "$work/states.json"; refuses 'Home Assistant not answering beforehand'
host; refuses 'an unknown option' --force
[ ! -e /var/lib/rupert-cync-routing ] || fail 'state directory left after a refusal'
host; mkdir /var/lib/rupert-cync-routing; refuses 'an earlier run left its state'
echo 'install_cync_routing: all checks passed'
