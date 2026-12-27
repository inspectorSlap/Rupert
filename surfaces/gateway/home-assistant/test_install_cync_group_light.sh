#!/bin/sh
# Runs install_cync_group_light.sh and the restore script it writes against a fake Pi, a
# fake docker and a fake Home Assistant API. For a throwaway container only: it must be
# root, it creates /var/lib/rupert-cync-group-light and /etc/rupert-gateway, and it refuses
# to run where those exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /var/lib/rupert-cync-group-light /etc/rupert-gateway; do [ ! -e "$d" ] || { echo "refusing: $d exists" >&2; exit 2; }; done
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
sed "s#/proc/device-tree/model#$work/model#" "$here/install_cync_group_light.sh" > "$work/install.sh"; grep -q "$work/model" "$work/install.sh"
# A fake Home Assistant: /api/states from a file, only with the right bearer token.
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
lamps='{"entity_id":"light.lamp_b","state":"on","attributes":{}},{"entity_id":"light.lamp_a","state":"off","attributes":{}}'
group='{"entity_id":"light.rupert_bedroom_lamps","state":"on","attributes":{"cync_target":"group","friendly_name":"Rupert bedroom lamps"}}'
stage=$work/stage
host() {  # a fresh fake Pi; \$1 = what Home Assistant reports after its restart
 rm -rf /var/lib/rupert-cync-group-light /etc/rupert-gateway "$conf" "$stage" "$work/pending" "$work/after-restart.json"; mkdir -p /etc/rupert-gateway "$conf" "$stage"
 printf 'default_config:\n\nautomation: !include automations.yaml' > "$conf/configuration.yaml"      # no final newline, on purpose
 printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"bedroom_left":"light.lamp_b","bedroom_right":"light.lamp_a"}}' > /etc/rupert-gateway/lights.json
 cp -R "$here/custom_components/rupert_cync_groups" "$stage/"; rm -rf "$stage/rupert_cync_groups/__pycache__"
 (cd "$stage" && sha256sum rupert_cync_groups/__init__.py rupert_cync_groups/light.py rupert_cync_groups/manifest.json > SHA256SUMS)
 echo true > "$work/running"; printf '[%s]' "$lamps" > "$work/states.json"; printf '%s' "$1" > "$work/after-restart.json"; : > "$calls"
}
export RUPERT_WAIT=3
# 1. Healthy: files placed, block appended exactly, rollback armed before the restart, kept.
host "[$lamps,$group]"; before=$(sha256sum "$conf/configuration.yaml" | cut -d' ' -f1)
out=$(sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' 2>&1) || fail "healthy install not kept: $out"
echo "$out" | grep -q '^KEPT' || fail 'no KEPT line'
echo "$out" | grep -q 'new light: light.rupert_bedroom_lamps' || fail 'new light not named'
if echo "$out" | grep -q 'secret-token'; then fail 'the token was printed'; fi
for f in __init__.py light.py manifest.json; do cmp -s "$stage/rupert_cync_groups/$f" "$conf/custom_components/rupert_cync_groups/$f" || fail "$f not installed"; done
expected='

# >>> rupert_cync_groups: one light for the two lamps as a Cync group (install_cync_group_light.sh)
light rupert_cync_groups:
  - platform: rupert_cync_groups
    name: "Rupert bedroom lamps"
    members:
      - light.lamp_a
      - light.lamp_b
# <<< rupert_cync_groups'
[ "$(cat "$conf/configuration.yaml")" = "$(printf 'default_config:\n\nautomation: !include automations.yaml\n')$expected" ] || fail "configuration block: $(cat "$conf/configuration.yaml")"
arm=$(grep -n 'systemd-run --unit=rupert-cync-group-light-rollback --on-active=900s' "$calls" | cut -d: -f1)
restart=$(grep -n 'docker restart' "$calls" | head -n1 | cut -d: -f1); stop=$(grep -n 'systemctl stop rupert-cync-group-light-rollback.timer' "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$restart" ] && [ "$restart" -lt "$stop" ] || fail 'order of arm, restart, keep'
[ "$(grep -c 'docker restart' "$calls")" = 1 ] || fail 'restarted more than once'
# 2. Restore: configuration byte-identical, platform and the directory it created gone.
sh /var/lib/rupert-cync-group-light/restore.sh
[ "$(sha256sum "$conf/configuration.yaml" | cut -d' ' -f1)" = "$before" ] || fail 'configuration.yaml not restored exactly'
[ ! -e "$conf/custom_components" ] || fail 'platform or its directory left behind'
[ -e /var/lib/rupert-cync-group-light/rolled-back ] || fail 'no rollback marker'
# 2b. A custom_components directory that was already there is left alone by the restore.
host "[$lamps,$group]"; mkdir -p "$conf/custom_components/other"; sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1 || fail 'install beside another component'
sh /var/lib/rupert-cync-group-light/restore.sh; [ -d "$conf/custom_components/other" ] || fail 'removed somebody else'"'"'s component'
# 3. Not kept, and the timer left armed, when Home Assistant comes back wrong.
notkept() {  # $1 = description, $2 = states after restart, $3 = expected reason
 host "$2"
 if out=$(sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' 2>&1); then fail "kept: $1"; fi
 echo "$out" | grep -q 'NOT KEPT' || fail "no NOT KEPT line: $1"
 echo "$out" | grep -q "$3" || fail "reason for $1: $out"
 if grep -q 'systemctl stop rupert-cync-group-light-rollback.timer' "$calls"; then fail "timer stopped: $1"; fi
}
notkept 'no group light' "[$lamps]" 'the new light is not there'
notkept 'a lamp unavailable' "[{\"entity_id\":\"light.lamp_b\",\"state\":\"unavailable\",\"attributes\":{}},{\"entity_id\":\"light.lamp_a\",\"state\":\"off\",\"attributes\":{}},$group]" '1 of 2 lamps are reporting'
notkept 'group light unavailable' "[$lamps,$(echo "$group" | sed 's/"state":"on"/"state":"unavailable"/')]" 'the new light is unavailable'
host "[$lamps,$group]"; rm "$work/after-restart.json"; printf '#!/bin/sh\ncase "$*" in *Running*) echo true;; *Mounts*) echo %s;; restart*) rm -f %s/states.json;; esac\n' "$conf" "$work" > "$work/down"; cp "$stubs/docker" "$work/docker.ok"; cp "$work/down" "$stubs/docker"; chmod +x "$stubs/docker"
if out=$(sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' 2>&1); then fail 'kept while Home Assistant was down'; fi
echo "$out" | grep -q 'did not answer' || fail "reason when down: $out"; cp "$work/docker.ok" "$stubs/docker"; chmod +x "$stubs/docker"
# 4. Every refusal changes nothing.
refuses() {  # $1 = description; the caller prepared the host; remaining = name argument(s)
 what=$1; shift; sum=$(sha256sum "$conf/configuration.yaml"); : > "$calls"
 if sh "$work/install.sh" "$stage" "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
 [ "$(sha256sum "$conf/configuration.yaml")" = "$sum" ] || fail "changed configuration.yaml: $what"
 [ ! -e "$conf/custom_components/rupert_cync_groups" ] || fail "installed files: $what"
 [ ! -s "$calls" ] || fail "touched services: $what"
}
ok="[$lamps,$group]"
host "$ok"; refuses 'no name'
host "$ok"; refuses 'a name with a quote' 'Rupert "lamps"'
host "$ok"; refuses 'a name with a newline' 'Rupert
lamps'
host "$ok"; refuses 'a name with a colon' 'lamps: x'
host "$ok"; echo '# tampered' >> "$stage/rupert_cync_groups/light.py"; refuses 'checksum mismatch' 'Rupert bedroom lamps'
host "$ok"; echo false > "$work/running"; refuses 'a stopped container' 'Rupert bedroom lamps'
host "$ok"; : > "$work/pending"; refuses 'another rollback pending' 'Rupert bedroom lamps'
host "$ok"; echo '# rupert_cync_groups was here' >> "$conf/configuration.yaml"; refuses 'already configured' 'Rupert bedroom lamps'
host "$ok"; mkdir -p "$conf/custom_components/rupert_cync_groups.x" && mv "$conf/custom_components/rupert_cync_groups.x" "$conf/custom_components/rupert_cync_groups"; sum=$(sha256sum "$conf/configuration.yaml"); if sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1; then fail 'ran over an existing platform'; fi; [ "$(sha256sum "$conf/configuration.yaml")" = "$sum" ] || fail 'changed configuration over an existing platform'
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"a":"light.lamp_a","b":"light.lamp_b","c":"light.lamp_c"}}' > /etc/rupert-gateway/lights.json; refuses 'three lamps' 'Rupert bedroom lamps'
host "$ok"; printf '{"base_url":"http://127.0.0.1:8123","token":"secret-token","bindings":{"a":"light.lamp_a","b":"switch.plug\\n  - evil"}}' > /etc/rupert-gateway/lights.json; refuses 'a binding that is not a plain light id' 'Rupert bedroom lamps'
host "$ok"; mkdir /var/lib/rupert-cync-group-light; refuses 'an existing backup' 'Rupert bedroom lamps'
host "$ok"; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model"; refuses 'another host model' 'Rupert bedroom lamps'
# 5. Update of an installed platform: three files replaced, configuration untouched, the
#    replaced files kept, and its own rollback puts them back.
sed "s#/proc/device-tree/model#$work/model#" "$here/update_cync_group_light.sh" > "$work/update.sh"; grep -q "$work/model" "$work/update.sh"
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
host "$ok"; sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1 || fail 'install before update'
installed=$(sha256sum "$conf/custom_components/rupert_cync_groups/light.py" | cut -d' ' -f1); yaml=$(sha256sum "$conf/configuration.yaml")
: > "$calls"
if sh "$work/update.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1; then fail 'updated to the same files'; fi
[ ! -s "$calls" ] || fail 'same-files refusal touched services'
echo '# a newer build' >> "$stage/rupert_cync_groups/light.py"; (cd "$stage" && sha256sum rupert_cync_groups/__init__.py rupert_cync_groups/light.py rupert_cync_groups/manifest.json > SHA256SUMS)
out=$(sh "$work/update.sh" "$stage" 'Rupert bedroom lamps' 2>&1) || fail "healthy update not kept: $out"
echo "$out" | grep -q '^KEPT' || fail 'update: no KEPT line'
if echo "$out" | grep -q 'secret-token'; then fail 'update printed the token'; fi
cmp -s "$stage/rupert_cync_groups/light.py" "$conf/custom_components/rupert_cync_groups/light.py" || fail 'update did not install light.py'
[ "$(sha256sum "$conf/configuration.yaml")" = "$yaml" ] || fail 'update touched configuration.yaml'
arm=$(grep -n 'systemd-run --unit=rupert-cync-group-light-update-rollback --on-active=900s' "$calls" | cut -d: -f1)
restart=$(grep -n 'docker restart' "$calls" | head -n1 | cut -d: -f1); stop=$(grep -n 'systemctl stop rupert-cync-group-light-update-rollback.timer' "$calls" | cut -d: -f1)
[ -n "$arm" ] && [ "$arm" -lt "$restart" ] && [ "$restart" -lt "$stop" ] || fail 'update: order of arm, restart, keep'
sh /var/lib/rupert-cync-group-light/previous-*/restore.sh
[ "$(sha256sum "$conf/custom_components/rupert_cync_groups/light.py" | cut -d' ' -f1)" = "$installed" ] || fail 'update rollback did not restore light.py'
[ "$(sha256sum "$conf/configuration.yaml")" = "$yaml" ] || fail 'update rollback touched configuration.yaml'
# 5b. Not kept when the light does not come back; refused with a wrong name, a tampered
#     stage, or where nothing is installed.
host "$ok"; sh "$work/install.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1; echo '# newer' >> "$stage/rupert_cync_groups/light.py"; (cd "$stage" && sha256sum rupert_cync_groups/__init__.py rupert_cync_groups/light.py rupert_cync_groups/manifest.json > SHA256SUMS)
printf '[%s]' "$lamps" > "$work/after-restart.json"; : > "$calls"
if out=$(sh "$work/update.sh" "$stage" 'Rupert bedroom lamps' 2>&1); then fail 'kept an update whose light is missing'; fi
echo "$out" | grep -q 'NOT KEPT' || fail 'update: no NOT KEPT line'
if grep -q 'systemctl stop rupert-cync-group-light-update-rollback.timer' "$calls"; then fail 'update timer stopped despite a failed check'; fi
printf '%s' "$ok" > "$work/after-restart.json"; rm -rf /var/lib/rupert-cync-group-light/previous-*; : > "$calls"; sum=$(sha256sum "$conf/custom_components/rupert_cync_groups/light.py")
if sh "$work/update.sh" "$stage" 'Some other name' >/dev/null 2>&1; then fail 'update accepted a wrong name'; fi
echo '# tampered' >> "$stage/rupert_cync_groups/__init__.py"
if sh "$work/update.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1; then fail 'update accepted a tampered stage'; fi
[ "$(sha256sum "$conf/custom_components/rupert_cync_groups/light.py")" = "$sum" ] && [ ! -s "$calls" ] || fail 'a refused update changed something'
host "$ok"; echo '# newer' >> "$stage/rupert_cync_groups/light.py"; (cd "$stage" && sha256sum rupert_cync_groups/__init__.py rupert_cync_groups/light.py rupert_cync_groups/manifest.json > SHA256SUMS)
if sh "$work/update.sh" "$stage" 'Rupert bedroom lamps' >/dev/null 2>&1; then fail 'updated where nothing is installed'; fi
rm -rf /var/lib/rupert-cync-group-light /etc/rupert-gateway "$work"
echo 'group light installer sandbox: OK'
