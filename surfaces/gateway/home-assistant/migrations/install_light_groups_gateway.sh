#!/bin/sh
# Guarded activation of room level, tone and scenes on the home gateway.
#
#   sh install_light_groups_gateway.sh STAGE GROUP
#
# Install it after the TV adapter (install_tv_gateway.sh). STAGE holds the reviewed server.py
# and light_groups.py with their SHA256SUMS. GROUP is the id the tablet's pack looks for
# (bedroom). No private file is added: it works on the lamps of the existing lights.json.
# Replaces server.py, adds light_groups.py and one systemd drop-in that appends --light-group
# to the command the gateway already runs. The previous server.py is backed up and a
# 300-second rollback is armed before anything changes. The gateway restarts once.
# Roll back in reverse order: this one before the TV one.
set -eu
stage=${1:?reviewed staging directory required}
group=${2:?group id required}
case "$group" in ''|*[!abcdefghijklmnopqrstuvwxyz]*) echo 'group id must be lower-case letters' >&2; exit 2 ;; esac
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
account=$(systemctl show rupert-gateway -p User --value)
test -n "$account"; test "$account" != root; id "$account" >/dev/null
systemctl is-active --quiet rupert-gateway
(cd "$stage" && sha256sum -c SHA256SUMS)
for name in server.py light_groups.py; do test -f "$stage/$name"; grep -q "  $name\$" "$stage/SHA256SUMS"; done
for name in server.py tv.py lighting.py light_actions.py light_trace.py; do test -f "/opt/rupert-gateway/$name"; done
dropins=/etc/systemd/system/rupert-gateway.service.d
test -d "$dropins"
# The command the gateway runs now, as systemd resolved it from every drop-in.
running=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')
case "$running" in
 '/usr/bin/python3 -u /opt/rupert-gateway/server.py '*' --home-assistant-config /etc/rupert-gateway/lights.json'*' --tv-config /etc/rupert-gateway/tv.json'*) ;;
 *) echo 'the running gateway command is not the lighting gateway with the TV adapter' >&2; exit 1 ;;
esac
case "$running" in *--light-group*) echo 'room controls are already active' >&2; exit 1 ;; esac
case "$running" in *"
"*|*%*|*\\*|*\$*|*\"*|*\'*) echo 'unexpected character in the running command' >&2; exit 1 ;; esac
# A gateway already running paced lamp requests needs a server.py that takes that option.
case "$running" in *--light-min-interval*)
 grep -q -- '--light-min-interval' "$stage/server.py" || { echo 'the staged server.py is older than the running one: it has no lamp pacing' >&2; exit 1; } ;;
esac
# The staged code must import on this Python beside the modules already installed.
python3 - "$stage" <<'PY'
import sys
sys.path[:0]=[sys.argv[1],'/opt/rupert-gateway']
import server,light_groups
assert server.valid_actions(['light-state-v1','light-group-v1','tv-key-v1'])
PY
backup=/opt/rupert-gateway/before-light-group
test ! -e "$backup"; test ! -e "$dropins/zzz-light-group.conf"
install -d -o root -g root -m700 "$backup"
cp -p /opt/rupert-gateway/server.py "$backup/server.py"
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=/opt/rupert-gateway/before-light-group
rm -f /etc/systemd/system/rupert-gateway.service.d/zzz-light-group.conf
install -o root -g root -m644 "$backup/server.py" /opt/rupert-gateway/server.py.restore
mv /opt/rupert-gateway/server.py.restore /opt/rupert-gateway/server.py
rm -f /opt/rupert-gateway/light_groups.py
systemctl daemon-reload
systemctl restart rupert-gateway
ROLLBACK
chmod 700 "$backup/restore.sh"
systemd-run --unit=rupert-gateway-light-group-rollback --on-active=300s /bin/sh "$backup/restore.sh"
# light_groups.py first: the new server.py imports it.
for name in light_groups.py server.py; do
 install -o root -g root -m644 "$stage/$name" "/opt/rupert-gateway/$name.next"
 mv "/opt/rupert-gateway/$name.next" "/opt/rupert-gateway/$name"
done
# zzz- sorts after the TV drop-in, so this is the command that runs.
printf '[Service]\nExecStart=\nExecStart=%s --light-group %s\n' "$running" "$group" > "$dropins/zzz-light-group.conf"
chmod 644 "$dropins/zzz-light-group.conf"
systemctl daemon-reload
systemd-analyze verify rupert-gateway.service
systemctl restart rupert-gateway
printf 'Installed. Rollback is armed for 300 seconds: run the checks, then\n'
printf '  systemctl stop rupert-gateway-light-group-rollback.timer\n'
printf 'to keep it. Manual rollback later: sh %s/restore.sh\n' "$backup"
