#!/bin/sh
# Guarded activation of the one-TV adapter on the home gateway.
#
#   sh install_tv_gateway.sh STAGE
#
# STAGE holds the reviewed server.py and tv.py with their SHA256SUMS, and the private tv.json
# (owner-only, never in Git). Replaces server.py, adds tv.py and tv.json, and adds one systemd
# drop-in that appends --tv-config to the command the gateway already runs. Lights, the feed,
# credentials, certificates and the light ledger are not touched. The previous server.py is
# backed up and a 300-second rollback is armed before anything changes. The gateway restarts
# once, so tablets reconnect.
set -eu
stage=${1:?reviewed staging directory required}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
account=$(systemctl show rupert-gateway -p User --value)
test -n "$account"; test "$account" != root; id "$account" >/dev/null
systemctl is-active --quiet rupert-gateway
(cd "$stage" && sha256sum -c SHA256SUMS)
for name in server.py tv.py; do test -f "$stage/$name"; grep -q "  $name\$" "$stage/SHA256SUMS"; done
test -f "$stage/tv.json"
for name in server.py lighting.py light_actions.py light_trace.py; do test -f "/opt/rupert-gateway/$name"; done
test -f /etc/rupert-gateway/devices.json; test -f /etc/rupert-gateway/lights.json
dropins=/etc/systemd/system/rupert-gateway.service.d
test -d "$dropins"
# The command the gateway runs now, as systemd resolved it from every drop-in.
running=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')
case "$running" in
 '/usr/bin/python3 -u /opt/rupert-gateway/server.py '*' --home-assistant-config /etc/rupert-gateway/lights.json'*) ;;
 *) echo 'the running gateway command is not the lighting gateway' >&2; exit 1 ;;
esac
case "$running" in *--tv-config*) echo 'the TV adapter is already active' >&2; exit 1 ;; esac
case "$running" in *"
"*|*%*|*\\*|*\$*|*\"*|*\'*) echo 'unexpected character in the running command' >&2; exit 1 ;; esac
# The private mapping must be owner-only, valid for the staged adapter, name exactly one
# tablet the gateway already knows, and point at the Home Assistant the lights already use.
python3 - "$stage" <<'PY'
import json,stat,sys
from pathlib import Path
stage=Path(sys.argv[1]);sys.path[:0]=[str(stage),'/opt/rupert-gateway']
import server,tv                                   # the staged code imports on this Python
p=stage/'tv.json'
assert not stat.S_IMODE(p.stat().st_mode)&0o077,'tv.json must be owner-only'
c=json.loads(p.read_text())
tv.Tv(c).close()
lights=json.loads(Path('/etc/rupert-gateway/lights.json').read_text())
assert c['base_url']==lights['base_url'] and c['allow_local_http'] is lights['allow_local_http'],'not the existing Home Assistant'
devices=json.loads(Path('/etc/rupert-gateway/devices.json').read_text())
assert len(c['allowed_devices'])==1 and set(c['allowed_devices'])<=set(devices),'exactly one known tablet'
PY
# Everything that can refuse has been checked. Nothing exists yet, so a refused run leaves
# nothing behind.
backup=/opt/rupert-gateway/before-tv
test ! -e "$backup"; test ! -e "$dropins/zz-tv.conf"
install -d -o root -g root -m700 "$backup"
cp -p /opt/rupert-gateway/server.py "$backup/server.py"
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=/opt/rupert-gateway/before-tv
rm -f /etc/systemd/system/rupert-gateway.service.d/zz-tv.conf
install -o root -g root -m644 "$backup/server.py" /opt/rupert-gateway/server.py.restore
mv /opt/rupert-gateway/server.py.restore /opt/rupert-gateway/server.py
rm -f /opt/rupert-gateway/tv.py /etc/rupert-gateway/tv.json
systemctl daemon-reload
systemctl restart rupert-gateway
ROLLBACK
chmod 700 "$backup/restore.sh"
systemd-run --unit=rupert-gateway-tv-rollback --on-active=300s /bin/sh "$backup/restore.sh"
for name in server.py tv.py; do
 install -o root -g root -m644 "$stage/$name" "/opt/rupert-gateway/$name.next"
 mv "/opt/rupert-gateway/$name.next" "/opt/rupert-gateway/$name"
done
install -o "$account" -g "$(id -gn "$account")" -m600 "$stage/tv.json" /etc/rupert-gateway/tv.json
# zz- sorts after every other drop-in, so this is the command that runs.
printf '[Service]\nExecStart=\nExecStart=%s --tv-config /etc/rupert-gateway/tv.json\n' "$running" > "$dropins/zz-tv.conf"
chmod 644 "$dropins/zz-tv.conf"
systemctl daemon-reload
systemd-analyze verify rupert-gateway.service
systemctl restart rupert-gateway
printf 'Installed. Rollback is armed for 300 seconds: run the checks, then\n'
printf '  systemctl stop rupert-gateway-tv-rollback.timer\n'
printf 'to keep it. Manual rollback later: sh %s/restore.sh\n' "$backup"
