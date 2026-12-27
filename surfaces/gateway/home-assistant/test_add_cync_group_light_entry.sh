#!/bin/sh
# Runs add_cync_group_light_entry.sh and the restore script it writes against a fake Pi, a
# fake docker and a fake Home Assistant API. For a throwaway container only: it must be
# root, it creates /var/lib/rupert-cync-group-light-familyroom and /etc/rupert-gateway-familyroom,
# and it refuses to run where those exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
S=/var/lib/rupert-cync-group-light-familyroom; E=/etc/rupert-gateway-familyroom
for d in $S $E; do [ ! -e "$d" ] || { echo "refusing: $d exists" >&2; exit 2; }; done
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; conf=$work/config; mkdir -p "$stubs" "$conf"; : > "$calls"
cat > "$stubs/docker" <<STUB
#!/bin/sh
case "\$*" in
 *'{{.State.Running}}'*) cat $work/running ;;
 *'{{range .Mounts}}'*) echo $conf ;;
 restart*) echo "docker \$*" >> $calls; [ ! -e $work/after-restart.json ] || cp $work/after-restart.json $work/states.json ;;
 *) echo "docker \$*" >> $calls ;;
esac
STUB
cat > "$stubs/systemctl" <<STUB
#!/bin/sh
case "\$*" in 'is-active --quiet '*) [ -e "$work/pending" ] ;; *) echo "systemctl \$*" >> $calls ;; esac
STUB
printf '#!/bin/sh\necho "systemd-run $*" >> %s\n' "$calls" > "$stubs/systemd-run"
chmod +x "$stubs"/*; export PATH="$stubs:$PATH"
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
sed "s#/proc/device-tree/model#$work/model#" "$here/add_cync_group_light_entry.sh" > "$work/add.sh"; grep -q "$work/model" "$work/add.sh"
cat > "$work/ha.py" <<PY
import http.server,json
class H(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_GET(self):
        if self.headers.get('Authorization')!='Bearer secret-token' or self.path!='/api/states':self.send_response(401);self.end_headers();return
        try:body=open('$work/states.json','rb').read()
        except OSError:self.send_response(503);self.end_headers();return
        self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(body)
http.server.HTTPServer(('127.0.0.1',8123),H).serve_forever()
PY
python3 "$work/ha.py" & ha=$!; trap 'kill $ha 2>/dev/null' EXIT; sleep 1
fail() { echo "FAIL: $1" >&2; exit 1; }
bed='{"entity_id":"light.lamp_a","state":"off","attributes":{}},{"entity_id":"light.lamp_b","state":"on","attributes":{}}'
fam='{"entity_id":"light.fam_y","state":"on","attributes":{}},{"entity_id":"light.fam_x","state":"off","attributes":{}}'
old='{"entity_id":"light.rupert_bedroom_lamps","state":"on","attributes":{"cync_target":"group","friendly_name":"Rupert bedroom lamps"}}'
new='{"entity_id":"light.rupert_family_room_lamps","state":"on","attributes":{"cync_target":"room","friendly_name":"Rupert family room lamps"}}'
base='default_config:

# >>> rupert_cync_groups: one light for the two lamps as a Cync group (install_cync_group_light.sh)
light rupert_cync_groups:
  - platform: rupert_cync_groups
    name: "Rupert bedroom lamps"
    members:
      - light.lamp_a
      - light.lamp_b
# <<< rupert_cync_groups'
host() {  # a fresh fake Pi with the platform installed; $1 = what Home Assistant reports after its restart
 rm -rf $S $E "$conf" "$work/pending" "$work/after-restart.json"; mkdir -p $E "$conf/custom_components/rupert_cync_groups"
 : > "$conf/custom_components/rupert_cync_groups/light.py"
 printf '%s' "$base" > "$conf/configuration.yaml"      # no final newline, on purpose
 printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"familyroom_left":"light.fam_y","familyroom_right":"light.fam_x"}}' > $E/lights.json
 echo true > "$work/running"; printf '[%s,%s,%s]' "$bed" "$fam" "$old" > "$work/states.json"; printf '%s' "$1" > "$work/after-restart.json"; : > "$calls"
}
export RUPERT_WAIT=3
ok="[$bed,$fam,$old,$new]"
# 1. Healthy: one item added inside the block, rollback armed before the single restart, kept.
host "$ok"; before=$(sha256sum "$conf/configuration.yaml" | cut -d' ' -f1)
out=$(sh "$work/add.sh" familyroom 'Rupert family room lamps' 2>&1) || fail "healthy add not kept: $out"
echo "$out" | grep -q '^KEPT' || fail 'no KEPT line'
echo "$out" | grep -q 'new light: light.rupert_family_room_lamps (on, addressing a Cync room); 1 earlier light(s) still reporting' || fail "new light line: $out"
if echo "$out" | grep -q 'secret-token\|fam_x\|fam_y'; then fail 'the token or a lamp was printed'; fi
expected='default_config:

# >>> rupert_cync_groups: one light for the two lamps as a Cync group (install_cync_group_light.sh)
light rupert_cync_groups:
  - platform: rupert_cync_groups
    name: "Rupert bedroom lamps"
    members:
      - light.lamp_a
      - light.lamp_b
  - platform: rupert_cync_groups
    name: "Rupert family room lamps"
    members:
      - light.fam_x
      - light.fam_y
# <<< rupert_cync_groups'
[ "$(cat "$conf/configuration.yaml")" = "$expected" ] || fail "configuration block: $(cat "$conf/configuration.yaml")"
[ -z "$(tail -c1 "$conf/configuration.yaml" | tr -d '_')" ] && fail 'a final newline was added' || true
arm=$(grep -n 'systemd-run --unit=rupert-cync-group-light-familyroom-rollback --on-active=900s' "$calls" | cut -d: -f1)
restart=$(grep -n 'docker restart' "$calls" | head -n1 | cut -d: -f1); stop=$(grep -n 'systemctl stop rupert-cync-group-light-familyroom-rollback.timer' "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$restart" ] && [ "$restart" -lt "$stop" ] || fail 'order of arm, restart, keep'
[ "$(grep -c 'docker restart' "$calls")" = 1 ] || fail 'restarted more than once'
[ "$(stat -c %a $S/existing-lights)" = 600 ] || fail 'list of earlier lights is not private'
[ -z "$(ls "$conf" | grep -v '^configuration.yaml$\|^custom_components$')" ] || fail "left a stray file in the configuration directory: $(ls "$conf")"
# 2. Restore: configuration byte-identical, the platform untouched.
sh $S/restore.sh
[ "$(sha256sum "$conf/configuration.yaml" | cut -d' ' -f1)" = "$before" ] || fail 'configuration.yaml not restored exactly'
[ -f "$conf/custom_components/rupert_cync_groups/light.py" ] || fail 'the restore removed the platform'
[ -e $S/rolled-back ] || fail 'no rollback marker'
# 2b. A room that also binds a light that is not a lamp (a wall dimmer): only the two lamps
#     named go into the group, the dimmer is never written or printed, and it need not be
#     reporting for the change to be kept.
three='{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"familyroom_left":"light.fam_y","familyroom_dimmer":"light.fam_wall","familyroom_right":"light.fam_x"}}'
host "$ok"; printf '%s' "$three" > $E/lights.json
out=$(sh "$work/add.sh" familyroom 'Rupert family room lamps' familyroom_left,familyroom_right 2>&1) || fail "named lamps not kept: $out"
echo "$out" | grep -q '^KEPT' || fail 'no KEPT line with named lamps'
if echo "$out" | grep -q 'secret-token\|fam_x\|fam_y\|fam_wall\|familyroom_'; then fail 'the token, a lamp or a control id was printed'; fi
[ "$(cat "$conf/configuration.yaml")" = "$expected" ] || fail "configuration block with named lamps: $(cat "$conf/configuration.yaml")"
grep -q 'fam_wall' "$conf/configuration.yaml" && fail 'the dimmer was put in the group' || true
[ "$(grep -c 'docker restart' "$calls")" = 1 ] || fail 'restarted more than once with named lamps'
#     The same lamps named in the other order: the same block.
host "$ok"; printf '%s' "$three" > $E/lights.json
sh "$work/add.sh" familyroom 'Rupert family room lamps' familyroom_right,familyroom_left >/dev/null 2>&1 || fail 'named lamps in the other order not kept'
[ "$(cat "$conf/configuration.yaml")" = "$expected" ] || fail 'configuration block with the lamps named in the other order'
#     Two lamps and nothing else bound: naming both is the same as naming neither.
host "$ok"
sh "$work/add.sh" familyroom 'Rupert family room lamps' familyroom_left,familyroom_right >/dev/null 2>&1 || fail 'both lamps of a two-lamp room named, not kept'
[ "$(cat "$conf/configuration.yaml")" = "$expected" ] || fail 'configuration block with both lamps of a two-lamp room named'
#     The wait is for the named lamps: one of them not reporting is not kept.
notkept_three() {  # $1 = description, $2 = states after restart, $3 = expected reason
 host "$2"; printf '%s' "$three" > $E/lights.json
 if out=$(sh "$work/add.sh" familyroom 'Rupert family room lamps' familyroom_left,familyroom_right 2>&1); then fail "kept: $1"; fi
 echo "$out" | grep -q "$3" || fail "reason for $1: $out"
}
notkept_three 'a named lamp unavailable' "[$bed,{\"entity_id\":\"light.fam_y\",\"state\":\"unavailable\",\"attributes\":{}},{\"entity_id\":\"light.fam_x\",\"state\":\"off\",\"attributes\":{}},$old,$new]" '1 of 2 lamps are reporting'
# 3. Not kept, and the timer left armed, when Home Assistant comes back wrong.
notkept() {  # $1 = description, $2 = states after restart, $3 = expected reason
 host "$2"
 if out=$(sh "$work/add.sh" familyroom 'Rupert family room lamps' 2>&1); then fail "kept: $1"; fi
 echo "$out" | grep -q 'NOT KEPT' || fail "no NOT KEPT line: $1"
 echo "$out" | grep -q "$3" || fail "reason for $1: $out"
 if grep -q 'systemctl stop rupert-cync-group-light-familyroom-rollback.timer' "$calls"; then fail "timer stopped: $1"; fi
}
notkept 'no new light' "[$bed,$fam,$old]" 'the new light is not there'
notkept 'the earlier light gone' "[$bed,$fam,$new]" '0 of 1 lights that existed before are back'
notkept 'the earlier light unavailable' "[$bed,$fam,$(echo "$old" | sed 's/"state":"on"/"state":"unavailable"/'),$new]" '0 of 1 lights that existed before are back'
notkept 'a room lamp unavailable' "[$bed,{\"entity_id\":\"light.fam_y\",\"state\":\"unavailable\",\"attributes\":{}},{\"entity_id\":\"light.fam_x\",\"state\":\"off\",\"attributes\":{}},$old,$new]" '1 of 2 lamps are reporting'
notkept 'new light unavailable' "[$bed,$fam,$old,$(echo "$new" | sed 's/"state":"on"/"state":"unavailable"/')]" 'the new light is unavailable'
notkept 'the name landed on the earlier light' "[$bed,$fam,$(echo "$old" | sed 's/Rupert bedroom lamps/Rupert family room lamps/')]" 'the new light is one that existed before'
# 4. Every refusal changes nothing.
refuses() {  # $1 = description; the caller prepared the host; remaining = arguments
 what=$1; shift; sum=$(sha256sum "$conf/configuration.yaml"); : > "$calls"
 if sh "$work/add.sh" "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
 [ "$(sha256sum "$conf/configuration.yaml")" = "$sum" ] || fail "changed configuration.yaml: $what"
 [ ! -s "$calls" ] || fail "touched services: $what"
 [ -z "$(ls "$conf" | grep -v '^configuration.yaml$\|^custom_components$')" ] || fail "left a stray file: $what"
}
host "$ok"; refuses 'no name' familyroom
host "$ok"; refuses 'a room word with a slash' 'family/room' 'Rupert family room lamps'
host "$ok"; refuses 'a room word with a capital' 'Familyroom' 'Rupert family room lamps'
host "$ok"; refuses 'a name with a quote' familyroom 'Rupert "lamps"'
host "$ok"; refuses 'a name with a colon' familyroom 'lamps: x'
host "$ok"; refuses 'a name that is already configured' familyroom 'Rupert bedroom lamps'
host "$ok"; refuses 'a room with no gateway configuration' kitchen 'Rupert kitchen lamps'
host "$ok"; echo false > "$work/running"; refuses 'a stopped container' familyroom 'Rupert family room lamps'
host "$ok"; : > "$work/pending"; refuses 'another rollback pending' familyroom 'Rupert family room lamps'
host "$ok"; rm -rf "$conf/custom_components"; refuses 'platform not installed' familyroom 'Rupert family room lamps'; mkdir -p "$conf/custom_components"
host "$ok"; printf 'default_config:\n' > "$conf/configuration.yaml"; refuses 'no platform block' familyroom 'Rupert family room lamps'
host "$ok"; printf '%s\n%s' "$base" "$base" > "$conf/configuration.yaml"; refuses 'two platform blocks' familyroom 'Rupert family room lamps'
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"a":"light.fam_x","b":"light.fam_y","c":"light.fam_z"}}' > $E/lights.json; refuses 'three lamps' familyroom 'Rupert family room lamps'
# The lamps named: exactly two bindings of the room's own configuration, each once, plainly written.
for bad in '' familyroom_left familyroom_left,familyroom_right,familyroom_dimmer familyroom_left,familyroom_left familyroom_left,familyroom_other \
           familyroom_left,bedroom_left 'familyroom_left, familyroom_right' familyroom_left,familyroom_right, ,familyroom_left,familyroom_right familyroom_left,,familyroom_right \
           Familyroom_left,familyroom_right 'familyroom_left;familyroom_right' 'familyroom_left,familyroom_right"' light.fam_x,light.fam_y 'familyroom_left,familyroom_right
' _familyroom,familyroom_left; do
 host "$ok"; printf '%s' "$three" > $E/lights.json; refuses "lamps named as '$bad'" familyroom 'Rupert family room lamps' "$bad"
done
host "$ok"; printf '%s' "$three" > $E/lights.json; refuses 'a fourth argument' familyroom 'Rupert family room lamps' familyroom_left,familyroom_right more
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"familyroom_left":"light.lamp_a","familyroom_dimmer":"light.fam_wall","familyroom_right":"light.fam_x"}}' > $E/lights.json
refuses 'a named lamp that is already in another light' familyroom 'Rupert family room lamps' familyroom_left,familyroom_right
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"familyroom_left":"light.fam_y","familyroom_dimmer":"switch.fam_wall","familyroom_right":"light.fam_x"}}' > $E/lights.json
refuses 'a named lamp that is not a plain light id' familyroom 'Rupert family room lamps' familyroom_left,familyroom_dimmer
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"a":"light.fam_x","b":"switch.plug\\n  - evil"}}' > $E/lights.json; refuses 'a binding that is not a plain light id' familyroom 'Rupert family room lamps'
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"a":"light.fam_x","b":"light.lamp_a"}}' > $E/lights.json; refuses 'a lamp that is already in another light' familyroom 'Rupert family room lamps'
host "$ok"; printf '[%s,%s]' "$bed" "$fam" > "$work/states.json"; refuses 'no group light reporting before the change' familyroom 'Rupert family room lamps'
host "$ok"; mkdir $S; refuses 'an existing backup' familyroom 'Rupert family room lamps'
host "$ok"; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model"; refuses 'another host model' familyroom 'Rupert family room lamps'
rm -rf $S $E "$work"
echo 'group light entry installer sandbox: OK'
