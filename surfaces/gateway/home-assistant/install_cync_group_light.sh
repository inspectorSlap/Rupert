#!/bin/sh
# Guarded install of the Rupert Cync group light into the single Home Assistant instance.
#
#   sudo sh install_cync_group_light.sh STAGE "Name of the light"
#
# STAGE holds rupert_cync_groups/ and its SHA256SUMS. It adds one custom platform and one
# marked block at the end of configuration.yaml, naming as members the two lamps the gateway
# already controls (read from the gateway's private configuration, never printed). It adds
# no Cync login or credential and touches no other Home Assistant file.
#
# configuration.yaml is backed up and a 15-minute rollback is armed before anything changes.
# Home Assistant is restarted once; expect lamps and TV to be unavailable for a few minutes.
# The installer then waits for Home Assistant, both lamps and the new light, and stops the
# rollback only if all three are there. Otherwise the rollback restores everything by itself.
set -eu
stage=${1:?staging directory required}
name=${2:?a name for the light is required}
case "$name" in ''|' '*|*' '|*[!A-Za-z0-9\ ]*) echo 'the name is letters, digits and single spaces' >&2; exit 2 ;; esac
test "${#name}" -le 40
wait_seconds=${RUPERT_WAIT:-600}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
container=rupert-home-assistant
state=/var/lib/rupert-cync-group-light
lights=/etc/rupert-gateway/lights.json
(cd "$stage" && sha256sum -c SHA256SUMS)
for f in rupert_cync_groups/__init__.py rupert_cync_groups/light.py rupert_cync_groups/manifest.json; do
 test -f "$stage/$f"; grep -q "  $f\$" "$stage/SHA256SUMS"
done
test "$(docker inspect -f '{{.State.Running}}' "$container")" = true
config=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}' "$container")
test -n "$config"; test -f "$config/configuration.yaml"; test -f "$lights"
for pending in rupert-cync-trace-rollback.timer rupert-cync-frame-rollback.timer rupert-cync-group-light-rollback.timer rupert-cync-routing-rollback.timer; do
 if systemctl is-active --quiet "$pending"; then echo "another rollback guard is pending: $pending" >&2; exit 1; fi
done
test ! -e "$state"
test ! -e "$config/custom_components/rupert_cync_groups"
if grep -q 'rupert_cync_groups' "$config/configuration.yaml"; then echo 'configuration.yaml already mentions the platform' >&2; exit 1; fi
# The two lamps the gateway already controls. Printed only into the configuration block.
members=$(python3 - "$lights" <<'PY'
import json,re,sys
bindings=json.load(open(sys.argv[1]))['bindings']
ids=sorted(bindings.values())
if len(ids)!=2 or len(set(ids))!=2 or not all(isinstance(i,str) and re.fullmatch(r'light\.[a-z0-9_]{1,80}',i) for i in ids):
    raise SystemExit('the gateway does not control exactly two plainly named lamps')
print('\n'.join(ids))
PY
)
test "$(printf '%s\n' "$members" | wc -l)" = 2
created_parent=no; test -d "$config/custom_components" || created_parent=yes
install -d -m700 "$state"
cp -p "$config/configuration.yaml" "$state/configuration.yaml"
printf '%s\n' "$config" > "$state/config-dir"
printf '%s\n' "$created_parent" > "$state/created-parent"
cat > "$state/restore.sh" <<'ROLLBACK'
#!/bin/sh
# Remove the platform, put configuration.yaml back exactly, restart Home Assistant once.
set -eu
state=/var/lib/rupert-cync-group-light
config=$(cat "$state/config-dir")
test -d "$config"
rm -rf "$config/custom_components/rupert_cync_groups"
if [ "$(cat "$state/created-parent")" = yes ]; then rmdir "$config/custom_components" 2>/dev/null || true; fi
cp -p "$state/configuration.yaml" "$config/configuration.yaml.restore"
mv "$config/configuration.yaml.restore" "$config/configuration.yaml"
docker restart --time 30 rupert-home-assistant
date -u +%Y-%m-%dT%H:%M:%SZ > "$state/rolled-back"
systemctl stop rupert-cync-group-light-rollback.timer 2>/dev/null || true
ROLLBACK
chmod 700 "$state/restore.sh"
systemd-run --unit=rupert-cync-group-light-rollback --on-active=900s /bin/sh "$state/restore.sh"
install -d -m755 "$config/custom_components" "$config/custom_components/rupert_cync_groups"
for f in __init__.py light.py manifest.json; do
 install -m644 "$stage/rupert_cync_groups/$f" "$config/custom_components/rupert_cync_groups/$f"
done
{
 # A file that does not end in a newline must not have the block glued to its last line.
 [ -z "$(tail -c1 "$state/configuration.yaml")" ] || printf '\n'
 printf '\n# >>> rupert_cync_groups: one light for the two lamps as a Cync group (install_cync_group_light.sh)\n'
 printf 'light rupert_cync_groups:\n  - platform: rupert_cync_groups\n    name: "%s"\n    members:\n' "$name"
 printf '%s\n' "$members" | sed 's/^/      - /'
 printf '# <<< rupert_cync_groups\n'
} >> "$config/configuration.yaml"
docker restart --time 30 "$container"
echo "Installed. Waiting up to $wait_seconds seconds for Home Assistant, both lamps and the new light."
if python3 - "$lights" "$name" "$wait_seconds" <<'PY'
import json,sys,time,urllib.request
c=json.load(open(sys.argv[1]));name=sys.argv[2];deadline=time.monotonic()+float(sys.argv[3])
lamps=set(c['bindings'].values());why='Home Assistant did not answer'
while True:
    try:
        req=urllib.request.Request(c['base_url'].rstrip('/')+'/api/states',headers={'Authorization':'Bearer '+c['token']})
        with urllib.request.urlopen(req,timeout=10) as r:states=json.load(r)
        by={s['entity_id']:s for s in states}
        ready=[i for i in lamps if by.get(i,{}).get('state') in ('on','off')]
        group=[s for s in states if s['entity_id'].startswith('light.') and (s.get('attributes') or {}).get('cync_target') in ('group','room')
               and (s.get('attributes') or {}).get('friendly_name')==name]
        if len(ready)!=len(lamps):why='%d of %d lamps are reporting'%(len(ready),len(lamps))
        elif len(group)!=1:why='the new light is not there' if not group else 'more than one light has that name'
        elif group[0]['state'] not in ('on','off'):why='the new light is %s'%group[0]['state']
        else:
            print('new light: %s (%s, addressing a Cync %s)'%(group[0]['entity_id'],group[0]['state'],group[0]['attributes']['cync_target']));sys.exit(0)
    except SystemExit:raise
    except Exception as exc:why='Home Assistant did not answer (%s)'%type(exc).__name__
    if time.monotonic()>=deadline:
        print('not ready: '+why);sys.exit(1)
    time.sleep(min(10,max(0.2,float(sys.argv[3])/20)))
PY
then
 systemctl stop rupert-cync-group-light-rollback.timer
 echo 'KEPT. Home Assistant is up, both lamps report, and the group light exists.'
 echo "Manual rollback: sudo sh $state/restore.sh"
else
 echo 'NOT KEPT. The rollback is still armed and will restore Home Assistant by itself.'
 exit 1
fi
