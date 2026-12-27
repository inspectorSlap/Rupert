#!/bin/sh
# Guarded addition of ONE more light to the Rupert Cync group light platform that is already
# installed: another room's two lamps as one Cync group, beside the light that exists.
#
#   sudo sh add_cync_group_light_entry.sh ROOM "Name of the light" [ID,ID]
#
# The room's two lamps are read from that room's own private gateway configuration,
# /etc/rupert-gateway-ROOM/lights.json, and are never printed. Without ID,ID they are every
# light that file binds, which must then be exactly two. With it they are the bindings of
# that file with those control ids, exactly two, for a room whose configuration also binds a
# light that is not one of the lamps (a wall dimmer): that light is never put in the group. One list item is added inside
# the marked block install_cync_group_light.sh wrote in configuration.yaml. No file of the
# platform is changed, no Cync login or credential is added, no other Home Assistant file is
# touched, and nothing is sent to any lamp.
#
# configuration.yaml is backed up and a 15-minute rollback is armed before anything changes.
# Home Assistant is restarted once; expect every lamp and TV to be unavailable for a few
# minutes. The installer then waits for Home Assistant, the room's two lamps, every group
# light that existed before, and the new light, and stops the rollback only if all are
# there. Otherwise the rollback restores configuration.yaml and restarts by itself.
set -eu
room=${1:?room word required}
name=${2:?a name for the light is required}
[ "$#" -le 3 ] || { echo 'usage: add_cync_group_light_entry.sh ROOM "Name of the light" [ID,ID]' >&2; exit 2; }
# Optional: which bindings of the room's lights.json are the group's lamps, by control id.
chosen=${3-}
if [ "$#" = 3 ]; then
 case "$chosen" in ''|,*|*,|*,,*|*[!abcdefghijklmnopqrstuvwxyz0123456789_,-]*) echo 'the lamps are control ids, as id,id' >&2; exit 2 ;; esac
fi
case "$room" in ''|*[!a-z]*) echo 'the room word is lower-case letters' >&2; exit 2 ;; esac
test "${#room}" -le 24
case "$name" in ''|' '*|*' '|*[!A-Za-z0-9\ ]*) echo 'the name is letters, digits and single spaces' >&2; exit 2 ;; esac
test "${#name}" -le 40
wait_seconds=${RUPERT_WAIT:-600}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
container=rupert-home-assistant
state=/var/lib/rupert-cync-group-light-$room
lights=/etc/rupert-gateway-$room/lights.json
unit=rupert-cync-group-light-$room-rollback
test "$(docker inspect -f '{{.State.Running}}' "$container")" = true
config=$(docker inspect -f '{{range .Mounts}}{{if eq .Destination "/config"}}{{.Source}}{{end}}{{end}}' "$container")
test -n "$config"; test -f "$config/configuration.yaml"; test -f "$lights"
for pending in rupert-cync-trace-rollback.timer rupert-cync-frame-rollback.timer rupert-cync-group-light-rollback.timer rupert-cync-group-light-update-rollback.timer rupert-cync-routing-rollback.timer "$unit.timer"; do
 if systemctl is-active --quiet "$pending"; then echo "another rollback guard is pending: $pending" >&2; exit 1; fi
done
test ! -e "$state"
test -f "$config/custom_components/rupert_cync_groups/light.py" || { echo 'the group light platform is not installed' >&2; exit 1; }
yaml=$config/configuration.yaml
test "$(grep -c '^# >>> rupert_cync_groups' "$yaml")" = 1 || { echo 'configuration.yaml does not hold exactly one platform block' >&2; exit 1; }
test "$(grep -c '^# <<< rupert_cync_groups$' "$yaml")" = 1 || { echo 'configuration.yaml does not hold exactly one platform block' >&2; exit 1; }
test "$(grep -c '^light rupert_cync_groups:$' "$yaml")" = 1
if grep -qF "name: \"$name\"" "$yaml"; then echo 'a light of that name is already configured' >&2; exit 1; fi
# The room's two lamps. Printed only into the configuration block.
members=$(python3 - "$lights" "$yaml" "$chosen" <<'PY'
import json,re,sys
bindings=json.load(open(sys.argv[1]))['bindings']
if sys.argv[3]:
    # Only the lamps named, each a binding of the room's own configuration, none twice.
    named=sys.argv[3].split(',')
    if len(named)!=len(set(named)) or not all(re.fullmatch('[a-z][a-z0-9_-]{0,31}',n) and n in bindings for n in named):
        raise SystemExit('the lamps named are not bindings of the room gateway')
    bindings={n:bindings[n] for n in named}
ids=sorted(bindings.values())
if len(ids)!=2 or len(set(ids))!=2 or not all(isinstance(i,str) and re.fullmatch(r'light\.[a-z0-9_]{1,80}',i) for i in ids):
    raise SystemExit('the room gateway does not control exactly two plainly named lamps')
present=set(re.findall(r'^\s+- (light\.[a-z0-9_]+)\s*$',open(sys.argv[2]).read(),re.M))
if present & set(ids):
    raise SystemExit('one of these lamps is already a member of a configured light')
print('\n'.join(ids))
PY
)
test "$(printf '%s\n' "$members" | wc -l)" = 2
# The group lights that exist now must all still be there afterwards.
existing=$(python3 - "$lights" <<'PY'
import json,sys,urllib.request
c=json.load(open(sys.argv[1]))
req=urllib.request.Request(c['base_url'].rstrip('/')+'/api/states',headers={'Authorization':'Bearer '+c['token']})
with urllib.request.urlopen(req,timeout=10) as r:states=json.load(r)
ids=sorted(s['entity_id'] for s in states if s['entity_id'].startswith('light.') and (s.get('attributes') or {}).get('cync_target') in ('group','room') and s['state'] in ('on','off'))
if not ids:raise SystemExit('no group light is reporting now; this adds to a working platform only')
print('\n'.join(ids))
PY
)
test -n "$existing"
install -d -m700 "$state"
( umask 077; printf '%s\n' "$existing" > "$state/existing-lights" )
cp -p "$yaml" "$state/configuration.yaml"
printf '%s\n' "$config" > "$state/config-dir"
cat > "$state/restore.sh" <<ROLLBACK
#!/bin/sh
# Put configuration.yaml back exactly and restart Home Assistant once.
set -eu
state=$state
config=\$(cat "\$state/config-dir")
test -d "\$config"
cp -p "\$state/configuration.yaml" "\$config/configuration.yaml.restore"
mv "\$config/configuration.yaml.restore" "\$config/configuration.yaml"
docker restart --time 30 rupert-home-assistant
date -u +%Y-%m-%dT%H:%M:%SZ > "\$state/rolled-back"
systemctl stop $unit.timer 2>/dev/null || true
ROLLBACK
chmod 700 "$state/restore.sh"
systemd-run --unit="$unit" --on-active=900s /bin/sh "$state/restore.sh"
python3 - "$yaml" "$name" "$members" <<'PY'
import os,sys
path,name,members=sys.argv[1],sys.argv[2],sys.argv[3].split('\n')
lines=open(path).read().split('\n')
end=[i for i,l in enumerate(lines) if l=='# <<< rupert_cync_groups']
assert len(end)==1
item=['  - platform: rupert_cync_groups','    name: "%s"'%name,'    members:']+['      - '+m for m in members]
lines[end[0]:end[0]]=item
st=os.stat(path)
with open(path+'.rupert-new','w') as f:f.write('\n'.join(lines))
os.chown(path+'.rupert-new',st.st_uid,st.st_gid); os.chmod(path+'.rupert-new',st.st_mode&0o777)
os.replace(path+'.rupert-new',path)
PY
docker restart --time 30 "$container"
echo "Added. Waiting up to $wait_seconds seconds for Home Assistant, the room's lamps, the lights that existed and the new light."
if python3 - "$lights" "$name" "$wait_seconds" "$state/existing-lights" "$members" <<'PY'
import json,sys,time,urllib.request
c=json.load(open(sys.argv[1]));name=sys.argv[2];deadline=time.monotonic()+float(sys.argv[3])
existing=[l for l in open(sys.argv[4]).read().split('\n') if l]
lamps=set(sys.argv[5].split('\n'));why='Home Assistant did not answer'
while True:
    try:
        req=urllib.request.Request(c['base_url'].rstrip('/')+'/api/states',headers={'Authorization':'Bearer '+c['token']})
        with urllib.request.urlopen(req,timeout=10) as r:states=json.load(r)
        by={s['entity_id']:s for s in states}
        ready=[i for i in lamps if by.get(i,{}).get('state') in ('on','off')]
        back=[i for i in existing if by.get(i,{}).get('state') in ('on','off') and (by[i].get('attributes') or {}).get('cync_target') in ('group','room')]
        group=[s for s in states if s['entity_id'].startswith('light.') and (s.get('attributes') or {}).get('cync_target') in ('group','room')
               and (s.get('attributes') or {}).get('friendly_name')==name]
        if len(ready)!=len(lamps):why='%d of %d lamps are reporting'%(len(ready),len(lamps))
        elif len(back)!=len(existing):why='%d of %d lights that existed before are back'%(len(back),len(existing))
        elif len(group)!=1:why='the new light is not there' if not group else 'more than one light has that name'
        elif group[0]['state'] not in ('on','off'):why='the new light is %s'%group[0]['state']
        elif group[0]['entity_id'] in existing:why='the new light is one that existed before'
        else:
            print('new light: %s (%s, addressing a Cync %s); %d earlier light(s) still reporting'%(group[0]['entity_id'],group[0]['state'],group[0]['attributes']['cync_target'],len(back)));sys.exit(0)
    except SystemExit:raise
    except Exception as exc:why='Home Assistant did not answer (%s)'%type(exc).__name__
    if time.monotonic()>=deadline:
        print('not ready: '+why);sys.exit(1)
    time.sleep(min(10,max(0.2,float(sys.argv[3])/20)))
PY
then
 systemctl stop "$unit.timer"
 echo 'KEPT. Home Assistant is up, the lamps report, the earlier lights are back, and the new light exists.'
 echo "Manual rollback: sudo sh $state/restore.sh"
else
 echo 'NOT KEPT. The rollback is still armed and will restore Home Assistant by itself.'
 exit 1
fi
