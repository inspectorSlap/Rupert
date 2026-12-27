#!/bin/sh
# Guarded trial of paced lamp requests on the home gateway.
#
#   sh install_light_pacing_gateway.sh STAGE SECONDS
#
# STAGE holds the reviewed server.py with its SHA256SUMS. SECONDS is the least time between
# two lamp service requests, from 0.5 to 5 (for example 3.5). It replaces server.py and adds
# one systemd drop-in that appends --light-min-interval to the command the gateway already
# runs. A lamp request that arrives sooner than SECONDS after the previous one is held, shown
# as pending on the tablet, and sent once when the time is up; nothing is queued behind it,
# nothing is sent twice, and a request whose tablet has gone is dropped unsent.
#
# The previous server.py is backed up and a 300-second rollback is armed before anything
# changes. The gateway restarts once. Roll back in the reverse order of installation: the
# restore script refuses while a later drop-in still depends on this one.
set -eu
stage=${1:?reviewed staging directory required}
seconds=${2:?least seconds between lamp requests required}
case "$seconds" in
 [1-5]|[0-5].[0-9]|[0-5].[0-9][0-9]) ;;
 *) echo 'seconds must be a plain number from 0.5 to 5, such as 3.5' >&2; exit 2 ;;
esac
case "$seconds" in 0.[0-4]*) echo 'seconds must be at least 0.5' >&2; exit 2 ;; esac
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
account=$(systemctl show rupert-gateway -p User --value)
test -n "$account"; test "$account" != root; id "$account" >/dev/null
systemctl is-active --quiet rupert-gateway
(cd "$stage" && sha256sum -c SHA256SUMS)
test -f "$stage/server.py"; grep -q "  server.py\$" "$stage/SHA256SUMS"
for name in server.py lighting.py light_actions.py light_trace.py; do test -f "/opt/rupert-gateway/$name"; done
dropins=/etc/systemd/system/rupert-gateway.service.d
test -d "$dropins"
# The command the gateway runs now, as systemd resolved it from every drop-in.
running=$(systemctl show rupert-gateway -p ExecStart --value | sed -n 's/^.*argv\[\]=\(.*\) ; ignore_errors=.*$/\1/p')
case "$running" in
 '/usr/bin/python3 -u /opt/rupert-gateway/server.py '*' --home-assistant-config /etc/rupert-gateway/lights.json'*) ;;
 *) echo 'the running gateway command is not the lighting gateway' >&2; exit 1 ;;
esac
case "$running" in *--light-min-interval*) echo 'lamp pacing is already active' >&2; exit 1 ;; esac
case "$running" in *"
"*|*%*|*\\*|*\$*|*\"*|*\'*) echo 'unexpected character in the running command' >&2; exit 1 ;; esac
# Whatever the gateway runs with now must still be installed beside the new server.py.
case "$running" in *--tv-config*) test -f /opt/rupert-gateway/tv.py ;; esac
case "$running" in *--light-group*) test -f /opt/rupert-gateway/light_groups.py ;; esac
# The staged code must import on this Python beside the modules already installed, and take
# every option the gateway already runs with plus the new one.
python3 - "$stage" "$seconds" <<'PY'
import sys
sys.path[:0]=[sys.argv[1],'/opt/rupert-gateway']
import server,inspect
source=inspect.getsource(server)
for option in ('--light-min-interval','--tv-config','--light-group'):assert option in source,option
assert hasattr(server.Gateway,'light_hold')
assert 0.5<=float(sys.argv[2])<=server.LIGHT_PACE_MAX
server.light_pace(float(sys.argv[2]))
PY
# The new drop-in must be the last one systemd reads, whatever is there already.
for path in "$dropins"/*; do
 case "${path##*/}" in *[!A-Za-z0-9._-]*) echo 'unexpected drop-in name' >&2; exit 1 ;; *.conf) ;; *) echo 'unexpected drop-in name' >&2; exit 1 ;; esac
done
last=$(ls "$dropins" | LC_ALL=C sort | tail -n1)
test -n "$last"
dropin="${last%.conf}_light-pacing.conf"
test "$(printf '%s\n%s\n' "$last" "$dropin" | LC_ALL=C sort | tail -n1)" = "$dropin"
backup=/opt/rupert-gateway/before-light-pacing
test ! -e "$backup"; test ! -e "$dropins/$dropin"
install -d -o root -g root -m700 "$backup"
cp -p /opt/rupert-gateway/server.py "$backup/server.py"
printf '%s\n' "$dropin" > "$backup/dropin"
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
backup=/opt/rupert-gateway/before-light-pacing
dropins=/etc/systemd/system/rupert-gateway.service.d
dropin=$(cat "$backup/dropin")
case "$dropin" in ''|*/*) echo 'unexpected drop-in name' >&2; exit 1 ;; esac
# A drop-in installed after this one repeats this one's option and needs this server.py.
last=$(ls "$dropins" | LC_ALL=C sort | tail -n1)
if [ -e "$dropins/$dropin" ] && [ "$last" != "$dropin" ]; then
 echo "refusing: $last was installed after lamp pacing; roll that back first" >&2; exit 1
fi
rm -f "$dropins/$dropin"
install -o root -g root -m644 "$backup/server.py" /opt/rupert-gateway/server.py.restore
mv /opt/rupert-gateway/server.py.restore /opt/rupert-gateway/server.py
systemctl daemon-reload
systemctl restart rupert-gateway
ROLLBACK
chmod 700 "$backup/restore.sh"
systemd-run --unit=rupert-gateway-light-pacing-rollback --on-active=300s /bin/sh "$backup/restore.sh"
install -o root -g root -m644 "$stage/server.py" /opt/rupert-gateway/server.py.next
mv /opt/rupert-gateway/server.py.next /opt/rupert-gateway/server.py
printf '[Service]\nExecStart=\nExecStart=%s --light-min-interval %s\n' "$running" "$seconds" > "$dropins/$dropin"
chmod 644 "$dropins/$dropin"
systemctl daemon-reload
systemd-analyze verify rupert-gateway.service
systemctl restart rupert-gateway
printf 'Installed: lamp requests at least %s seconds apart. Rollback is armed for 300 seconds:\n' "$seconds"
printf 'run the checks, then\n  systemctl stop rupert-gateway-light-pacing-rollback.timer\n'
printf 'to keep it. Manual rollback later: sh %s/restore.sh\n' "$backup"
