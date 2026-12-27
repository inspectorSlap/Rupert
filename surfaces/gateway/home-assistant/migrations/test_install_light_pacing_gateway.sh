#!/bin/sh
# Runs install_light_pacing_gateway.sh and the restore script it writes against a fake
# gateway host. For a throwaway container only: it must be root, it creates
# /opt/rupert-gateway, and it refuses to run where that already exists.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
[ ! -e /opt/rupert-gateway ] || { echo 'refusing: /opt/rupert-gateway exists; this is not a throwaway container' >&2; exit 2; }
id gw >/dev/null 2>&1 || adduser -D gw
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
lighting='/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface wlan0 --port 9443 --rupertlife-config /etc/rupert-gateway/adapter.json --rupertlife-cache /var/lib/rupert-gateway-cache/display.json --home-assistant-config /etc/rupert-gateway/lights.json --light-ledger /var/lib/rupert-gateway-cache/light-actions.sqlite3'
base="$lighting --tv-config /etc/rupert-gateway/tv.json"
cat > "$stubs/systemctl" <<STUB
#!/bin/sh
case "\$*" in
 'show rupert-gateway -p User --value') cat $work/user ;;
 'show rupert-gateway -p ExecStart --value') printf '{ path=/usr/bin/python3 ; argv[]=%s ; ignore_errors=no ; start_time=[n/a] ; stop_time=[n/a] ; pid=0 ; code=(null) ; status=0/0 }\n' "\$(cat $work/running)" ;;
 'is-active --quiet rupert-gateway') exit 0 ;;
 *) echo "systemctl \$*" >> $calls ;;
esac
STUB
for c in systemd-run systemd-analyze; do printf '#!/bin/sh\necho "%s $*" >> %s\n' "$c" "$calls" > "$stubs/$c"; done
chmod +x "$stubs"/*
export PATH="$stubs:$PATH"
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
for name in install_light_pacing_gateway.sh install_light_groups_gateway.sh; do
    sed "s#/proc/device-tree/model#$work/model#" "$here/$name" > "$work/$name"; grep -q "$work/model" "$work/$name"
done
fail() { echo "FAIL: $1" >&2; exit 1; }
dropins=/etc/systemd/system/rupert-gateway.service.d
state() { (cd / && for f in opt/rupert-gateway/server.py opt/rupert-gateway/light_groups.py opt/rupert-gateway/tv.py opt/rupert-gateway/before-light-pacing; do
    if [ -d "$f" ]; then echo "directory  $f"; elif [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done
    for f in etc/systemd/system/rupert-gateway.service.d/*; do [ ! -e "$f" ] || sha256sum "$f"; done); }
host() {  # a fresh fake gateway host with the TV adapter already installed
    rm -rf /opt/rupert-gateway "$dropins"; mkdir -p /opt/rupert-gateway "$dropins"
    echo '# the server that was running' > /opt/rupert-gateway/server.py
    # The generated validators server.py imports, as on a gateway refreshed with them.
    for f in protocol_validators.py room.py tv.py lighting.py light_actions.py light_trace.py; do cp "$here/../../$f" "/opt/rupert-gateway/$f"; done
    mkdir -p /opt/rupert-gateway/capabilities; cp "$here/../../capabilities/"*.py /opt/rupert-gateway/capabilities/   # the capability registry, as installed
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$lighting" > "$dropins/lighting.conf"
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$base" > "$dropins/zz-tv.conf"
    echo gw > "$work/user"; printf '%s' "$base" > "$work/running"; : > "$calls"
}
stage=$work/stage
staging() { rm -rf "$stage"; mkdir "$stage"; cp "$here/../../server.py" "$here/../../light_groups.py" "$stage/"; (cd "$stage" && sha256sum server.py light_groups.py > SHA256SUMS); }
install() { sh "$work/install_light_pacing_gateway.sh" "$@"; }
last() { ls "$dropins" | LC_ALL=C sort | tail -n1; }

# 1. Install: server.py replaced, command extended in a drop-in that sorts last, rollback armed first.
host; staging; before=$(state)
install "$stage" 3.5 >/dev/null
cmp -s "$stage/server.py" /opt/rupert-gateway/server.py || fail 'server.py not installed'
[ ! -e /opt/rupert-gateway/light_groups.py ] || fail 'installed a file it does not own'
mine=$(cat /opt/rupert-gateway/before-light-pacing/dropin)
[ "$mine" = zz-tv_light-pacing.conf ] || fail "drop-in name: $mine"
[ "$(last)" = "$mine" ] || fail 'drop-in does not sort last'
[ "$(sed -n 2p "$dropins/$mine")" = 'ExecStart=' ] || fail 'drop-in does not clear the old command'
[ "$(sed -n 3p "$dropins/$mine")" = "ExecStart=$base --light-min-interval 3.5" ] || fail 'drop-in command'
[ "$(stat -c %a /opt/rupert-gateway/before-light-pacing/restore.sh)" = 700 ] || fail 'restore mode'
arm=$(grep -n 'systemd-run --unit=rupert-gateway-light-pacing-rollback --on-active=300s' "$calls" | cut -d: -f1)
restart=$(grep -n 'systemctl restart rupert-gateway' "$calls" | head -n1 | cut -d: -f1)
[ -n "$arm" ] && [ -n "$restart" ] && [ "$arm" -lt "$restart" ] || fail 'rollback not armed before the restart'
# 2. Restore returns exactly the previous files and drop-ins.
sh /opt/rupert-gateway/before-light-pacing/restore.sh
rm -rf /opt/rupert-gateway/before-light-pacing
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'

# 3. Room controls installed afterwards keep the pacing option, and pacing then refuses to
#    roll back underneath them.
host; staging; install "$stage" 3.5 >/dev/null
printf '%s --light-min-interval 3.5' "$base" > "$work/running"
sh "$work/install_light_groups_gateway.sh" "$stage" bedroom >/dev/null
[ "$(last)" = zzz-light-group.conf ] || fail 'the room drop-in does not sort after pacing'
[ "$(sed -n 3p "$dropins/zzz-light-group.conf")" = "ExecStart=$base --light-min-interval 3.5 --light-group bedroom" ] || fail 'room controls dropped the pacing option'
held=$(state)
if sh /opt/rupert-gateway/before-light-pacing/restore.sh >/dev/null 2>&1; then fail 'rolled back underneath a later drop-in'; fi
[ "$(state)" = "$held" ] || fail 'changed something while refusing to roll back'
sh /opt/rupert-gateway/before-light-group/restore.sh
sh /opt/rupert-gateway/before-light-pacing/restore.sh
rm -rf /opt/rupert-gateway/before-light-pacing /opt/rupert-gateway/before-light-group
[ "$(state)" = "$before" ] || fail 'reverse-order rollback did not return the first state'

# 4. Installed after room controls, it still sorts last and keeps their option.
host; staging; cp "$stage/light_groups.py" /opt/rupert-gateway/
printf '[Service]\nExecStart=\nExecStart=%s --light-group bedroom\n' "$base" > "$dropins/zzz-light-group.conf"
printf '%s --light-group bedroom' "$base" > "$work/running"
install "$stage" 4 >/dev/null
mine=$(cat /opt/rupert-gateway/before-light-pacing/dropin)
[ "$mine" = zzz-light-group_light-pacing.conf ] && [ "$(last)" = "$mine" ] || fail "drop-in after room controls: $mine"
[ "$(sed -n 3p "$dropins/$mine")" = "ExecStart=$base --light-group bedroom --light-min-interval 4" ] || fail 'command after room controls'

# 5. Every refusal leaves nothing behind and restarts nothing.
refuses() {  # $1 = description; remaining = arguments after the staging directory
    what=$1; shift; before=$(state); : > "$calls"
    if install "$stage" "$@" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
}
host; staging;                                                             refuses 'no interval'
for bad in 0 0.4 0.49 5.01 5.5 6 10 3.555 -1 3,5 '3.5 --tv-config /x' abc 1e1 ''; do
    host; staging;                                                         refuses "interval '$bad'" "$bad"
done
host; staging; echo '# tampered' >> "$stage/server.py";                        refuses 'checksum mismatch' 3.5
host; staging; echo 'syntax error (' >> "$stage/server.py"; (cd "$stage" && sha256sum server.py light_groups.py > SHA256SUMS); refuses 'code that does not import' 3.5
host; staging; sed -i 's/--light-min-interval/--light-least-interval/' "$stage/server.py"; (cd "$stage" && sha256sum server.py light_groups.py > SHA256SUMS); refuses 'a server.py without the option' 3.5
host; staging; printf '%s' "${lighting%% --home-assistant-config*}" > "$work/running"; refuses 'a gateway without lighting' 3.5
host; staging; printf '%s --light-min-interval 3.5' "$base" > "$work/running"; refuses 'pacing already active' 3.5
host; staging; rm /opt/rupert-gateway/tv.py;                               refuses 'a TV gateway whose adapter is missing' 3.5
host; staging; printf '%s --light-group bedroom' "$base" > "$work/running"; refuses 'a room gateway whose module is missing' 3.5
host; staging; echo root > "$work/user";                                   refuses 'a gateway running as root' 3.5
host; staging; mkdir /opt/rupert-gateway/before-light-pacing;              refuses 'an existing backup' 3.5
host; staging; : > "$dropins/zz tv.conf";                                  refuses 'a drop-in with an unexpected name' 3.5
host; staging; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model"; refuses 'another host model' 3.5
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
# Accepted forms.
for good in 0.5 1 3.25 5 5.0; do host; staging; install "$stage" "$good" >/dev/null || fail "refused interval $good"; done

# 6. An older room-controls bundle must not be laid over a paced gateway.
host; staging; printf '%s --light-min-interval 3.5' "$base" > "$work/running"
sed -i 's/--light-min-interval/--light-least-interval/' "$stage/server.py"; (cd "$stage" && sha256sum server.py light_groups.py > SHA256SUMS)
before=$(state); : > "$calls"
if sh "$work/install_light_groups_gateway.sh" "$stage" bedroom >/dev/null 2>&1; then fail 'room installer accepted a server.py without the pacing option'; fi
[ "$(state)" = "$before" ] && [ ! -s "$calls" ] || fail 'room installer changed something while refusing'
rm -rf /opt/rupert-gateway "$dropins" "$work"
echo 'gateway pacing installer sandbox: OK'
