#!/bin/sh
# Guarded update of an already installed Rupert Cync group light.
#
#   sudo sh update_cync_group_light.sh STAGE "Name of the light"
#
# For a Home Assistant where install_cync_group_light.sh has been run and kept. Replaces the
# platform's three files and nothing else: configuration.yaml is not touched. The files
# being replaced are kept, a 15-minute rollback is armed, Home Assistant is restarted once,
# and the update is kept only if Home Assistant, both lamps and the light come back.
set -eu
stage=${1:?staging directory required}
name=${2:?the name the light was installed with}
case "$name" in ''|' '*|*' '|*[!A-Za-z0-9\ ]*) echo 'the name is letters, digits and single spaces' >&2; exit 2 ;; esac
wait_seconds=${RUPERT_WAIT:-600}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
container=rupert-home-assistant
state=/var/lib/rupert-cync-group-light
lights=/etc/rupert-gateway/lights.json
(cd "$stage" && sha256sum -c SHA256SUMS)
for f in __init__.py light.py manifest.json; do test -f "$stage/rupert_cync_groups/$f"; grep -q "  rupert_cync_groups/$f\$" "$stage/SHA256SUMS"; done
test "$(docker inspect -f '{{.State.Running}}' "$container")" = true
test -d "$state"; test ! -e "$state/rolled-back"
config=$(cat "$state/config-dir")
platform="$config/custom_components/rupert_cync_groups"
test -d "$platform"; test -f "$lights"
grep -q "name: \"$name\"" "$config/configuration.yaml"
for pending in rupert-cync-trace-rollback.timer rupert-cync-frame-rollback.timer rupert-cync-group-light-rollback.timer rupert-cync-group-light-update-rollback.timer rupert-cync-routing-rollback.timer; do
 if systemctl is-active --quiet "$pending"; then echo "another rollback guard is pending: $pending" >&2; exit 1; fi
done
same=yes; for f in __init__.py light.py manifest.json; do cmp -s "$stage/rupert_cync_groups/$f" "$platform/$f" || same=no; done
if [ "$same" = yes ]; then echo 'the installed platform is already this one' >&2; exit 1; fi
previous="$state/previous-$(date +%s)"
install -d -m700 "$previous"
for f in __init__.py light.py manifest.json; do cp -p "$platform/$f" "$previous/$f"; done
cat > "$previous/restore.sh" <<'ROLLBACK'
#!/bin/sh
# Put back the platform files that were installed before this update; restart once.
set -eu
previous=$(cd "$(dirname "$0")" && pwd)
case "$previous" in /var/lib/rupert-cync-group-light/previous-*) ;; *) echo 'not an update backup' >&2; exit 1 ;; esac
platform="$(cat /var/lib/rupert-cync-group-light/config-dir)/custom_components/rupert_cync_groups"
test -d "$platform"
for f in __init__.py light.py manifest.json; do
 install -m644 "$previous/$f" "$platform/$f.restore"; mv "$platform/$f.restore" "$platform/$f"
done
rm -rf "$platform/__pycache__"
docker restart --time 30 rupert-home-assistant
date -u +%Y-%m-%dT%H:%M:%SZ > "$previous/rolled-back"
systemctl stop rupert-cync-group-light-update-rollback.timer 2>/dev/null || true
ROLLBACK
chmod 700 "$previous/restore.sh"
systemd-run --unit=rupert-cync-group-light-update-rollback --on-active=900s /bin/sh "$previous/restore.sh"
for f in __init__.py light.py manifest.json; do
 install -m644 "$stage/rupert_cync_groups/$f" "$platform/$f.next"; mv "$platform/$f.next" "$platform/$f"
done
rm -rf "$platform/__pycache__"
docker restart --time 30 "$container"
echo "Updated. Waiting up to $wait_seconds seconds for Home Assistant, both lamps and the light."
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
        elif len(group)!=1:why='the light is not there' if not group else 'more than one light has that name'
        elif group[0]['state'] not in ('on','off'):why='the light is %s'%group[0]['state']
        else:
            a=group[0]['attributes']
            print('light: %s (%s, a Cync %s, offers %s)'%(group[0]['entity_id'],group[0]['state'],a['cync_target'],','.join(sorted(a.get('supported_color_modes') or []))));sys.exit(0)
    except SystemExit:raise
    except Exception as exc:why='Home Assistant did not answer (%s)'%type(exc).__name__
    if time.monotonic()>=deadline:
        print('not ready: '+why);sys.exit(1)
    time.sleep(min(10,max(0.2,float(sys.argv[3])/20)))
PY
then
 systemctl stop rupert-cync-group-light-update-rollback.timer
 echo 'KEPT. Home Assistant is up, both lamps report, and the group light exists.'
 echo "Manual rollback of this update: sudo sh $previous/restore.sh"
else
 echo 'NOT KEPT. The rollback is still armed and will restore the previous platform files by itself.'
 exit 1
fi
