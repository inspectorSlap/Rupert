#!/bin/sh
# Guarded change: publish Home Assistant's port 8123 on the Pi's home-network addresses, so
# it has one fixed address at home (http://<this Pi's name>.local:8123) instead of being
# reachable only from the Pi itself.
#
#   sudo sh open_home_assistant_lan.sh STAGE
#
# STAGE holds start_on_boot.py and its SHA256SUMS.
#
# Docker fixes a container's published ports when the container is created, so this makes a
# new container from the same image, limits, time zone and configuration directory, with the
# one difference -p 0.0.0.0:8123:8123. A new container starts from the image, so the library
# files changed inside the existing container are copied into the new one before it first
# starts: the retained Cync frame-buffer repair (cync_frame_buffer.py: tcp/tcp_manager.py)
# and, when installed, the routing repair (cync_routing.py: tcp/command_client.py and
# cync.py, always as a pair). Each must be exactly the repair recorded below. Any other file
# changed inside the existing container, or one of these with other content, is a refusal,
# not a silent loss. The existing container is stopped and kept under the
# name rupert-home-assistant-loopback; nothing in /var/lib/rupert-home-assistant is changed
# except the one-word file `publish`, which tells the boot starter what to expect.
#
# Home Assistant is down for a few minutes: lamps and TV are unavailable until it is back.
# A 15-minute rollback is armed before anything changes. It is stopped only if Home
# Assistant answers, everything that reported before reports again, the port answers on the
# Pi's network addresses and the boot starter accepts the new container. Otherwise the
# rollback puts the old container back by itself.
#
# What this opens: anyone on the home network can reach Home Assistant's login page. It does
# not change Home Assistant's own accounts, and it touches no router, tunnel or firewall.
set -eu
stage=${1:?staging directory required}
wait_seconds=${RUPERT_WAIT:-600}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
name=rupert-home-assistant
old=rupert-home-assistant-loopback
data=/var/lib/rupert-home-assistant
state=/var/lib/rupert-home-assistant-lan
boot=/opt/rupert-home-assistant/start_on_boot.py
lights=${RUPERT_WATCH_LIGHTS:-/etc/rupert-gateway/lights.json}   # a new house's shared files name no lamp and no token
tv=/etc/rupert-gateway/tv.json
# The repairs a new container must be given, by the content they have when installed.
known_tcp_manager=ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16
known_command_client=43e30821818ac32e7c639c8811534659f2447fb36f3da51d2de9fbbc7f9ae6ae
known_cync=c51c051fbfbaabc32c1c7f615a3a2c98daa6de4d4c8d98344b87bdbbae797e28
(cd "$stage" && sha256sum -c SHA256SUMS)
test -f "$stage/start_on_boot.py"; grep -q '  start_on_boot.py$' "$stage/SHA256SUMS"
grep -q "^ADDRESSES = {'loopback': '127.0.0.1', 'lan': '0.0.0.0'}\$" "$stage/start_on_boot.py" || { echo 'the staged boot starter does not know the home-network setting' >&2; exit 1; }
test -f "$boot"; test -f "$lights"; test -f "$data/image-digest.txt"
if [ -e "$data/publish" ]; then echo 'Home Assistant is already set to another publish setting' >&2; exit 1; fi
if [ -e "$state" ]; then echo "an earlier run left $state" >&2; exit 1; fi
for pending in rupert-home-assistant-lan-rollback.timer rupert-cync-trace-rollback.timer rupert-cync-frame-rollback.timer rupert-cync-group-light-rollback.timer rupert-cync-routing-rollback.timer; do
 if systemctl is-active --quiet "$pending"; then echo "another rollback guard is pending: $pending" >&2; exit 1; fi
done
if docker inspect "$old" >/dev/null 2>&1; then echo "a container named $old already exists" >&2; exit 1; fi
# The existing container is running and is exactly the recorded loopback profile.
python3 "$boot" --check-running >/dev/null || { echo 'the existing container is not the recorded, running one' >&2; exit 1; }
digest=$(cat "$data/image-digest.txt")
case "$digest" in ghcr.io/home-assistant/home-assistant@sha256:????????????????????????????????????????????????????????????????) ;; *) echo 'recorded image digest is not usable' >&2; exit 1 ;; esac
zone=$(docker inspect "$name" --format '{{range .Config.Env}}{{println .}}{{end}}' | sed -n 's/^TZ=//p')
case "$zone" in ''|*[!A-Za-z0-9_/+-]*) echo 'the existing container has no usable time zone' >&2; exit 1 ;; esac
group=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.* --light-group-entity \(light\.[a-z0-9_]*\) .*$/\1/p')
addresses=$(ip -4 -o addr show scope global | awk '$2!="docker0" && $2!~/^veth/ && $2!~/^br-/{sub(/\/.*/,"",$4); print $4}')
test -n "$addresses" || { echo 'the Pi has no home-network address to publish on' >&2; exit 1; }
# Files changed inside the existing container, apart from caches and what a running
# container writes for itself. Only the Cync library repairs are expected and carried over.
carry=$(docker diff "$name" | python3 -c '
import re,sys
paths=[l.split(" ",1)[1].rstrip("\n") for l in sys.stdin if l[:2] in ("A ","C ")]
leaves=[p for p in paths if not any(q.startswith(p+"/") for q in paths)]
own=re.compile(r"^/(run|tmp|root|data|config|var/(log|run|cache|tmp))(/|$)")
files=[p for p in leaves if "__pycache__" not in p and not p.endswith(".pyc") and not own.match(p)]
known=re.compile(r"^/usr/local/lib/python3\.[0-9]+/site-packages/pycync/(tcp/tcp_manager|tcp/command_client|cync)\.py$")
other=[p for p in files if not known.match(p)]
if other:
    sys.stderr.write("the existing container has changes a new one would lose:\n"+"\n".join(other)+"\n");sys.exit(1)
print("\n".join(sorted(files)))
') || exit 1
test "$(printf '%s\n' "$carry" | grep -c .)" -le 3
# The routing repair is two files that only work together.
if [ "$(printf '%s\n' "$carry" | grep -c '/pycync/tcp/command_client\.py$' || true)" != "$(printf '%s\n' "$carry" | grep -c '/pycync/cync\.py$' || true)" ]; then
 echo 'the existing container holds only half of the routing repair' >&2; exit 1
fi

install -d -m700 "$state"
cp -p "$boot" "$state/start_on_boot.py"
for path in $carry; do
 kept="$state/carried-$(basename "$path")"
 docker cp "$name:$path" "$kept"; chmod 644 "$kept"
 case "$(basename "$path")" in
  tcp_manager.py) want=$known_tcp_manager ;;
  command_client.py) want=$known_command_client ;;
  cync.py) want=$known_cync ;;
  *) want=none ;;
 esac
 if [ "$(sha256sum "$kept" | cut -d' ' -f1)" != "$want" ]; then
  echo "a library file changed inside the existing container is not the repair this installer knows: $(basename "$path")" >&2
  # Nothing has been changed yet; leave nothing behind that would block the next run.
  rm -rf /var/lib/rupert-home-assistant-lan
  exit 1
 fi
done
# What reports now, so the same can be required afterwards. Entity ids stay in this
# root-only directory and are never printed.
if ! python3 - "$lights" "$tv" "$group" "$state/before.json" <<'PY'
import json,os,sys,urllib.request
lights,tv,group,out=sys.argv[1:5]
c=json.load(open(lights));want=list(c['bindings'].values())
if group:want.append(group)
if os.path.exists(tv):
    t=json.load(open(tv))['tv'];want+=[t['media_player'],t['remote']]
req=urllib.request.Request(c['base_url'].rstrip('/')+'/api/states',headers={'Authorization':'Bearer '+c['token']})
with urllib.request.urlopen(req,timeout=20) as r:by={s['entity_id']:s['state'] for s in json.load(r)}
lamps=[i for i in c['bindings'].values() if by.get(i) in ('on','off')]
if len(lamps)!=len(c['bindings']):raise SystemExit('not every lamp is reporting now; not a moment to restart Home Assistant')
keep=[i for i in want if by.get(i) not in (None,'unavailable','unknown')]
json.dump(keep,open(out,'w'))
print('%d of %d watched entities report now and must report again'%(len(keep),len(want)))
PY
then
 # Nothing has been changed yet; leave nothing behind that would block the next run.
 rm -rf /var/lib/rupert-home-assistant-lan
 exit 1
fi
cat > "$state/restore.sh" <<'ROLLBACK'
#!/bin/sh
# Put the loopback-only container back, with the boot starter that expects it.
set -eu
state=/var/lib/rupert-home-assistant-lan
name=rupert-home-assistant
old=rupert-home-assistant-loopback
if docker inspect "$old" >/dev/null 2>&1; then
 if docker inspect "$name" >/dev/null 2>&1; then
  docker stop --time 60 "$name" >/dev/null 2>&1 || true
  docker rm "$name" >/dev/null
 fi
 docker rename "$old" "$name"
fi
rm -f /var/lib/rupert-home-assistant/publish
cp -p "$state/start_on_boot.py" /opt/rupert-home-assistant/start_on_boot.py.restore
mv /opt/rupert-home-assistant/start_on_boot.py.restore /opt/rupert-home-assistant/start_on_boot.py
docker update --restart=on-failure:3 "$name" >/dev/null
docker start "$name" >/dev/null
date -u +%Y-%m-%dT%H:%M:%SZ > "$state/rolled-back"
systemctl stop rupert-home-assistant-lan-rollback.timer 2>/dev/null || true
ROLLBACK
chmod 700 "$state/restore.sh"
systemd-run --unit=rupert-home-assistant-lan-rollback --on-active=900s /bin/sh "$state/restore.sh"

docker stop --time 60 "$name" >/dev/null
docker rename "$name" "$old"
docker update --restart=no "$old" >/dev/null
docker create --name "$name" \
 --restart=on-failure:3 --stop-timeout 60 \
 --memory=576m --memory-swap=768m --cpus=1.5 --pids-limit=512 \
 --log-driver=json-file --log-opt max-size=5m --log-opt max-file=2 \
 -e "TZ=$zone" \
 -v /var/lib/rupert-home-assistant:/config \
 -p 0.0.0.0:8123:8123 "$digest" >/dev/null
for path in $carry; do docker cp "$state/carried-$(basename "$path")" "$name:$path"; done
docker start "$name" >/dev/null
printf 'lan\n' > "$data/publish"; chmod 644 "$data/publish"
install -m "$(stat -c %a "$boot")" "$stage/start_on_boot.py" "$boot.new"; mv "$boot.new" "$boot"
echo "New container started. Waiting up to $wait_seconds seconds for Home Assistant and everything that reported before."
if python3 - "$lights" "$state/before.json" "$wait_seconds" $addresses <<'PY'
import json,sys,time,urllib.request
c=json.load(open(sys.argv[1]));keep=json.load(open(sys.argv[2]));deadline=time.monotonic()+float(sys.argv[3]);addresses=sys.argv[4:]
why='Home Assistant did not answer'
while True:
    try:
        req=urllib.request.Request(c['base_url'].rstrip('/')+'/api/states',headers={'Authorization':'Bearer '+c['token']})
        with urllib.request.urlopen(req,timeout=10) as r:by={s['entity_id']:s['state'] for s in json.load(r)}
        back=[i for i in keep if by.get(i) not in (None,'unavailable','unknown')]
        if len(back)!=len(keep):why='%d of %d watched entities are reporting'%(len(back),len(keep))
        else:
            closed=0
            for a in addresses:
                try:
                    with urllib.request.urlopen('http://%s:8123/manifest.json'%a,timeout=10) as r:
                        if r.status!=200:closed+=1
                except Exception:closed+=1
            if closed:why='the port does not answer on %d of %d network addresses'%(closed,len(addresses))
            else:
                print('Home Assistant is up, %d watched entities report, the port answers on %d network address(es)'%(len(keep),len(addresses)));sys.exit(0)
    except SystemExit:raise
    except Exception as exc:why='Home Assistant did not answer (%s)'%type(exc).__name__
    if time.monotonic()>=deadline:
        print('not ready: '+why);sys.exit(1)
    time.sleep(min(10,max(0.2,float(sys.argv[3])/20)))
PY
then
 same=yes
 for path in $carry; do
  [ "$(docker exec "$name" sha256sum "$path" | cut -d' ' -f1)" = "$(sha256sum "$state/carried-$(basename "$path")" | cut -d' ' -f1)" ] || same=
 done
 if [ -z "$same" ]; then echo 'a carried-over file is not in the new container'
 elif python3 "$boot" --check-running >/dev/null; then
  systemctl stop rupert-home-assistant-lan-rollback.timer
  echo "KEPT. Home Assistant is at http://$(hostname).local:8123 on the home network."
  echo "The previous container is kept, stopped, as $old."
  echo "Manual rollback: sudo sh $state/restore.sh"
  exit 0
 fi
 echo 'the boot starter does not accept the new container'
fi
echo 'NOT KEPT. The rollback is still armed and will put the previous container back by itself.'
exit 1
