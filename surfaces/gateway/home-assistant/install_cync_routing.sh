#!/bin/sh
# Guarded install of the Cync routing and availability repair into the single Home Assistant
# instance. Sends no lamp command and adds no Cync login.
#
#   sudo sh install_cync_routing.sh STAGE [--check]
#
# STAGE is what `python3 cync_routing.py ORIGINALS STAGE` wrote: tcp/command_client.py, cync.py
# and SHA256SUMS. Two library files inside the container are replaced; the retained
# frame-buffer repair (tcp/tcp_manager.py) is required to be in place and is not touched.
#
# What changes for the lamps is in cync_routing.py. In short: a command goes through the lamp
# it is for (or a member of the group it is for) instead of through one lamp for the whole
# house; the state query goes to every lamp with its own link; one lamp's answer no longer
# marks the others offline; and a lamp that is in the home's record but not among the
# account's devices gets a Home Assistant light of its own, reached through its neighbour.
#
# The two files being replaced are kept, a 15-minute rollback is armed before anything
# changes, and Home Assistant is restarted once: lamps and TV are unavailable for a few
# minutes. The repair is kept only if Home Assistant answers, the Cync integration is loaded,
# everything watched that reported before reports again and the three library files are the
# expected ones. Otherwise the rollback puts the two files back and restarts by itself.
# --check verifies the staged files against the installed ones and changes nothing.
set -eu
stage=${1:?staging directory required}
mode=${2:-install}
case "$mode" in install|--check) ;; *) echo "Unknown option: $mode" >&2; exit 2 ;; esac
wait_seconds=${RUPERT_WAIT:-600}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
container=rupert-home-assistant
library=/usr/local/lib/python3.14/site-packages/pycync
state=/var/lib/rupert-cync-routing
lights=${RUPERT_WATCH_LIGHTS:-/etc/rupert-gateway/lights.json}   # a new house's is a room's own
# pycync 0.6.1 as installed (in), and what cync_routing.py makes of it (out).
want_command_client_in=a9f97cc54350e13be3ba028689e17a29fefe2624bb0e7e5193dfce66cf5560a0
want_command_client_out=43e30821818ac32e7c639c8811534659f2447fb36f3da51d2de9fbbc7f9ae6ae
want_cync_in=8bbc80dfb2c21671333be8a73bbaf6758c7fcd270c3e11cbb7aa5ab6777e5197
want_cync_out=c51c051fbfbaabc32c1c7f615a3a2c98daa6de4d4c8d98344b87bdbbae797e28
# The retained frame-buffer repair (cync_frame_buffer.py). Required, never written here.
want_tcp_manager=ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16
sum() { sha256sum "$1" | cut -d' ' -f1; }
inside() { docker exec "$container" sha256sum "$library/$1" | cut -d' ' -f1; }
(cd "$stage" && sha256sum -c SHA256SUMS >/dev/null)
for f in tcp/command_client.py cync.py; do test -f "$stage/$f"; grep -q "  $f\$" "$stage/SHA256SUMS"; done
[ "$(sum "$stage/tcp/command_client.py")" = "$want_command_client_out" ] || { echo 'the staged command_client.py is not the reviewed one' >&2; exit 1; }
[ "$(sum "$stage/cync.py")" = "$want_cync_out" ] || { echo 'the staged cync.py is not the reviewed one' >&2; exit 1; }
test -f "$lights"
test "$(docker inspect -f '{{.State.Running}}' "$container")" = true
for pending in rupert-cync-routing-rollback.timer rupert-home-assistant-lan-rollback.timer rupert-cync-trace-rollback.timer rupert-cync-frame-rollback.timer rupert-cync-group-light-rollback.timer rupert-cync-group-light-update-rollback.timer; do
 if systemctl is-active --quiet "$pending"; then echo "another rollback guard is pending: $pending" >&2; exit 1; fi
done
if [ -e "$state" ]; then echo "$state exists: the repair is installed or was rolled back. Nothing changed." >&2; exit 1; fi
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
docker cp "$container:$library/tcp/command_client.py" "$work/command_client.py"
docker cp "$container:$library/cync.py" "$work/cync.py"
docker cp "$container:$library/tcp/tcp_manager.py" "$work/tcp_manager.py"
[ "$(sum "$work/command_client.py")" = "$want_command_client_in" ] || { echo 'Unexpected installed command_client.py. Nothing changed.' >&2; exit 1; }
[ "$(sum "$work/cync.py")" = "$want_cync_in" ] || { echo 'Unexpected installed cync.py. Nothing changed.' >&2; exit 1; }
[ "$(sum "$work/tcp_manager.py")" = "$want_tcp_manager" ] || { echo 'The frame-buffer repair is not the installed tcp_manager.py. Nothing changed.' >&2; exit 1; }
for f in tcp/command_client.py cync.py; do
 docker exec -i "$container" python3 -c 'import sys; compile(sys.stdin.read(), "candidate.py", "exec")' <"$stage/$f"
done
if [ "$mode" = --check ]; then
 echo 'Check only: the installed files are the pinned ones and the staged files are the reviewed ones. Nothing changed.'
 exit 0
fi
group=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.* --light-group-entity \(light\.[a-z0-9_]*\) .*$/\1/p')
# What reports now, so the same can be required afterwards. Entity ids stay in a root-only
# directory and are never printed.
python3 - "$lights" "$group" "$work/before.json" <<'PY' || { echo 'Nothing changed.' >&2; exit 1; }
import json,sys,urllib.request
lights,group,out=sys.argv[1:4]
c=json.load(open(lights));want=list(c['bindings'].values())
if group:want.append(group)
def get(path):
    req=urllib.request.Request(c['base_url'].rstrip('/')+path,headers={'Authorization':'Bearer '+c['token']})
    with urllib.request.urlopen(req,timeout=20) as r:return json.load(r)
by={s['entity_id']:s['state'] for s in get('/api/states')}
if not any(e.get('domain')=='cync' and e.get('state')=='loaded' for e in get('/api/config/config_entries/entry')):
    raise SystemExit('the Cync integration is not loaded now; not a moment to change its library')
lamps=[i for i in c['bindings'].values() if by.get(i) in ('on','off')]
if len(lamps)!=len(c['bindings']):raise SystemExit('not every lamp is reporting now; not a moment to restart Home Assistant')
keep=[i for i in want if by.get(i) not in (None,'unavailable','unknown')]
json.dump({'keep':keep,'lights':sum(1 for i in by if i.startswith('light.'))},open(out,'w'))
print('%d of %d watched entities report now and must report again'%(len(keep),len(want)))
PY
install -d -m700 "$state"
install -m600 "$work/command_client.py" "$state/command_client.original.py"
install -m600 "$work/cync.py" "$state/cync.original.py"
install -m600 "$work/before.json" "$state/before.json"
printf '%s  command_client.original.py\n%s  cync.original.py\n' "$want_command_client_in" "$want_cync_in" > "$state/ORIGINALS.sha256"
cat > "$state/restore.sh" <<'ROLLBACK'
#!/bin/sh
# Put back exactly the two library files that were installed before the routing repair and
# restart Home Assistant once. The frame-buffer repair is not touched.
set -eu
state=/var/lib/rupert-cync-routing
library=/usr/local/lib/python3.14/site-packages/pycync
(cd "$state" && sha256sum -c ORIGINALS.sha256 >/dev/null)
docker cp "$state/command_client.original.py" "rupert-home-assistant:$library/tcp/command_client.py"
docker cp "$state/cync.original.py" "rupert-home-assistant:$library/cync.py"
docker exec rupert-home-assistant chmod 644 "$library/tcp/command_client.py" "$library/cync.py"
docker restart --time 30 rupert-home-assistant
date -u +%Y-%m-%dT%H:%M:%SZ > "$state/rolled-back"
systemctl stop rupert-cync-routing-rollback.timer 2>/dev/null || true
ROLLBACK
chmod 700 "$state/restore.sh"
systemd-run --unit=rupert-cync-routing-rollback --on-active=900s /bin/sh "$state/restore.sh"
docker cp "$stage/tcp/command_client.py" "$container:$library/tcp/command_client.py"
docker cp "$stage/cync.py" "$container:$library/cync.py"
docker exec "$container" chmod 644 "$library/tcp/command_client.py" "$library/cync.py"
docker restart --time 30 "$container"
echo "Installed. Waiting up to $wait_seconds seconds for Home Assistant, the Cync integration and everything that reported before."
if python3 - "$lights" "$state/before.json" "$wait_seconds" <<'PY'
import json,sys,time,urllib.request
c=json.load(open(sys.argv[1]));before=json.load(open(sys.argv[2]));keep=before['keep'];deadline=time.monotonic()+float(sys.argv[3])
def get(path):
    req=urllib.request.Request(c['base_url'].rstrip('/')+path,headers={'Authorization':'Bearer '+c['token']})
    with urllib.request.urlopen(req,timeout=10) as r:return json.load(r)
why='Home Assistant did not answer'
while True:
    try:
        by={s['entity_id']:s['state'] for s in get('/api/states')}
        back=[i for i in keep if by.get(i) not in (None,'unavailable','unknown')]
        if not any(e.get('domain')=='cync' and e.get('state')=='loaded' for e in get('/api/config/config_entries/entry')):why='the Cync integration is not loaded'
        elif len(back)!=len(keep):why='%d of %d watched entities are reporting'%(len(back),len(keep))
        else:
            now=sum(1 for i in by if i.startswith('light.'))
            print('Home Assistant is up, the Cync integration is loaded, %d watched entities report; lights listed: %d before, %d now'%(len(keep),before['lights'],now));sys.exit(0)
    except SystemExit:raise
    except Exception as exc:why='Home Assistant did not answer (%s)'%type(exc).__name__
    if time.monotonic()>=deadline:
        print('not ready: '+why);sys.exit(1)
    time.sleep(min(10,max(0.2,float(sys.argv[3])/20)))
PY
then
 if [ "$(inside tcp/command_client.py)" = "$want_command_client_out" ] && [ "$(inside cync.py)" = "$want_cync_out" ] && [ "$(inside tcp/tcp_manager.py)" = "$want_tcp_manager" ]; then
  systemctl stop rupert-cync-routing-rollback.timer
  echo 'KEPT. The routing repair is installed beside the frame-buffer repair.'
  echo "Manual rollback: sudo sh $state/restore.sh"
  exit 0
 fi
 echo 'the library files in the container are not the expected ones'
fi
echo 'NOT KEPT. The rollback is still armed and will put the two files back by itself.'
exit 1
