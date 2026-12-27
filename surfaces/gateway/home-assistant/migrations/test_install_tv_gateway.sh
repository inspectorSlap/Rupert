#!/bin/sh
# Runs install_tv_gateway.sh and the restore script it writes against a fake gateway host.
# For a throwaway container only: it must be root, it creates /opt/rupert-gateway and
# /etc/rupert-gateway and a user, and it refuses to run where those already exist.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
[ "$(id -u)" = 0 ] || { echo 'needs a throwaway root container' >&2; exit 2; }
for d in /opt/rupert-gateway /etc/rupert-gateway; do
    [ ! -e "$d" ] || { echo "refusing: $d exists; this is not a throwaway container" >&2; exit 2; }
done
id gw >/dev/null 2>&1 || adduser -D gw
work=$(mktemp -d); stubs=$work/bin; calls=$work/calls; mkdir -p "$stubs"; : > "$calls"
base='/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface wlan0 --port 9443 --rupertlife-config /etc/rupert-gateway/adapter.json --rupertlife-cache /var/lib/rupert-gateway-cache/display.json --home-assistant-config /etc/rupert-gateway/lights.json --light-ledger /var/lib/rupert-gateway-cache/light-actions.sqlite3'
printf '%s' "$base" > "$work/running"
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
sed "s#/proc/device-tree/model#$work/model#" "$here/install_tv_gateway.sh" > "$work/install.sh"
grep -q "$work/model" "$work/install.sh"
fail() { echo "FAIL: $1" >&2; exit 1; }
dropins=/etc/systemd/system/rupert-gateway.service.d
state() { (cd / && for f in opt/rupert-gateway/server.py opt/rupert-gateway/tv.py etc/rupert-gateway/tv.json etc/rupert-gateway/lights.json etc/rupert-gateway/devices.json \
    etc/systemd/system/rupert-gateway.service.d/lighting.conf etc/systemd/system/rupert-gateway.service.d/zz-tv.conf opt/rupert-gateway/before-tv; do
    if [ -d "$f" ]; then echo "directory  $f"; elif [ -e "$f" ]; then sha256sum "$f"; else echo "absent  $f"; fi; done); }
host() {  # a fresh fake gateway host
    rm -rf /opt/rupert-gateway /etc/rupert-gateway "$dropins"
    mkdir -p /opt/rupert-gateway /etc/rupert-gateway "$dropins"
    echo '# the server that was running' > /opt/rupert-gateway/server.py
    # The generated validators server.py imports, as on a gateway refreshed with them.
    for f in protocol_validators.py room.py lighting.py light_actions.py light_trace.py; do cp "$here/../../$f" "/opt/rupert-gateway/$f"; done
    mkdir -p /opt/rupert-gateway/capabilities; cp "$here/../../capabilities/"*.py /opt/rupert-gateway/capabilities/   # the capability registry, as installed
    echo '{"example-tablet":"x"}' > /etc/rupert-gateway/devices.json
    echo '{"base_url":"http://127.0.0.1:8123","allow_local_http":true}' > /etc/rupert-gateway/lights.json
    printf '[Service]\nExecStart=\nExecStart=%s\n' "$base" > "$dropins/lighting.conf"
    echo gw > "$work/user"; printf '%s' "$base" > "$work/running"; : > "$calls"
}
stage=$work/stage
staging() {  # a fresh staging directory with the real code and a valid private mapping
    rm -rf "$stage"; mkdir "$stage"
    cp "$here/../../server.py" "$here/../../tv.py" "$stage/"
    sed 's/REPLACE-WITH-THE-PRIVATE-HOME-ASSISTANT-TOKEN/test-token/' "$here/../../examples/tv.example.json" > "$stage/tv.json"
    chmod 600 "$stage/tv.json"
    (cd "$stage" && sha256sum server.py tv.py > SHA256SUMS)
}

# 1. Install: files placed, private mapping owned by the gateway account, command extended.
host; staging; before=$(state)
sh "$work/install.sh" "$stage" >/dev/null
cmp -s "$stage/server.py" /opt/rupert-gateway/server.py || fail 'server.py not installed'
cmp -s "$stage/tv.py" /opt/rupert-gateway/tv.py || fail 'tv.py not installed'
[ "$(stat -c '%U %a' /etc/rupert-gateway/tv.json)" = 'gw 600' ] || fail 'tv.json owner or mode'
[ "$(stat -c '%U %a' /opt/rupert-gateway/tv.py)" = 'root 644' ] || fail 'tv.py owner or mode'
[ "$(sed -n 3p "$dropins/zz-tv.conf")" = "ExecStart=$base --tv-config /etc/rupert-gateway/tv.json" ] || fail 'drop-in command'
[ "$(sed -n 2p "$dropins/zz-tv.conf")" = 'ExecStart=' ] || fail 'drop-in does not clear the old command'
[ "$(stat -c %a /opt/rupert-gateway/before-tv)" = 700 ] || fail 'backup mode'
arm=$(grep -n 'systemd-run --unit=rupert-gateway-tv-rollback --on-active=300s' "$calls" | cut -d: -f1)
restart=$(grep -n 'systemctl restart rupert-gateway' "$calls" | head -n1 | cut -d: -f1)
[ -n "$arm" ] && [ -n "$restart" ] && [ "$arm" -lt "$restart" ] || fail 'rollback not armed before the restart'
[ "$(grep -c 'systemctl restart rupert-gateway' "$calls")" = 1 ] || fail 'restarted more than once'
cmp -s "$dropins/lighting.conf" /dev/null && fail 'lighting drop-in emptied' || true
# 2. Restore returns exactly the previous files and restarts once more.
sh /opt/rupert-gateway/before-tv/restore.sh
rm -rf /opt/rupert-gateway/before-tv
[ "$(state)" = "$before" ] || fail 'restore did not return the previous state'
[ "$(grep -c 'systemctl restart rupert-gateway' "$calls")" = 2 ] || fail 'restore did not restart the gateway'
# 3. Every refusal leaves nothing behind and restarts nothing.
refuses() {  # $1 = description; the caller has prepared host and staging
    what=$1; before=$(state); : > "$calls"
    if sh "$work/install.sh" "$stage" >/dev/null 2>&1; then fail "accepted: $what"; fi
    [ "$(state)" = "$before" ] || fail "changed something: $what"
    [ ! -s "$calls" ] || fail "touched services: $what"
}
host; staging; echo '# tampered' >> "$stage/tv.py";                                   refuses 'checksum mismatch'
host; staging; chmod 644 "$stage/tv.json";                                        refuses 'world-readable private mapping'
host; staging; rm "$stage/tv.json";                                               refuses 'no private mapping'
host; staging; sed -i 's/"up", //' "$stage/tv.json"; sed -i 's/"down"/"KEY_DOWN"/' "$stage/tv.json"; chmod 600 "$stage/tv.json"; refuses 'a key that is not in the fixed list'
host; staging; sed -i 's/example-tablet/unknown-tablet/' "$stage/tv.json";        refuses 'a tablet the gateway does not know'
host; staging; sed -i 's#127.0.0.1:8123#192.0.2.9:8123#' "$stage/tv.json";        refuses 'a different Home Assistant'
host; staging; sed -i 's/media_player.example_tv/light.example/' "$stage/tv.json"; refuses 'an entity that is not a media player'
host; staging; echo 'syntax error (' >> "$stage/server.py"; (cd "$stage" && sha256sum server.py tv.py > SHA256SUMS); refuses 'code that does not import'
host; staging; printf '%s --tv-config /etc/rupert-gateway/tv.json' "$base" > "$work/running"; refuses 'TV already active'
host; staging; printf '/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json' > "$work/running"; refuses 'a gateway without lighting'
host; staging; echo root > "$work/user";                                          refuses 'a gateway running as root'
host; staging; mkdir /opt/rupert-gateway/before-tv;                               refuses 'an existing backup'
host; staging; printf 'Raspberry Pi 4 Model B Rev 1.4\000' > "$work/model";       refuses 'another host model'
printf 'Raspberry Pi 3 Model B Rev 1.2\000' > "$work/model"
rm -rf /opt/rupert-gateway /etc/rupert-gateway "$dropins" "$work"
echo 'gateway TV installer sandbox: OK'
