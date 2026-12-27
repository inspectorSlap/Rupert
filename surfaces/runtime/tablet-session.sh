#!/bin/sh
# Temporary development session only. Optional argument: accept, reject, drop or tls. Run as root after transferring the two inputs.
set -eu
mock_mode=${1:-none}
case "$mock_mode" in none|accept|reject|drop|tls) ;; *) echo "Invalid mock mode" >&2; exit 2 ;; esac
model=$(tr -d '\000' < /proc/device-tree/model)
test "$model" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
test "$(systemctl is-active greetd)" = active
test ! -e /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf
base=/var/tmp/rupert-runtime
mkdir -p "$base/state"
chmod 755 "$base"
cp /var/tmp/rupert-surface-prototype "$base/rupert-surface"
cp /var/tmp/rupert-room.json "$base/room.json"
chown root:root "$base/rupert-surface" "$base/room.json"
chmod 755 "$base/rupert-surface"
chown root:greetd "$base/room.json"
chmod 640 "$base/room.json"
chown greetd:greetd "$base/state"
chmod 700 "$base/state"
cat > "$base/restore.sh" <<'RESTORE'
set -eu
rm -f /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf
systemctl daemon-reload
systemctl stop greetd
loginctl terminate-user greetd || true
systemctl start greetd
RESTORE
cat > "$base/session.sh" <<'SESSION'
exec > /var/tmp/rupert-runtime/session.log 2>&1
export QT_QPA_PLATFORM=wayland QT_QUICK_CONTROLS_STYLE=Basic QSG_RHI_BACKEND=opengl QSG_INFO=1
exec dbus-run-session -- phoc --no-xwayland -C /usr/share/phosh/phoc.ini -E '/var/tmp/rupert-runtime/rupert-surface --interface /var/tmp/rupert-runtime/room.json --cache /var/tmp/rupert-runtime/state/interface.json'
SESSION
if [ "$mock_mode" = tls ]; then
    test -f /var/tmp/rupert-transport/client.json
    sed -i "s@--cache /var/tmp/rupert-runtime/state/interface.json@--cache /var/tmp/rupert-runtime/state/interface.json --transport-config /var/tmp/rupert-transport/client.json@" "$base/session.sh"
elif [ "$mock_mode" != none ]; then
    sed -i "s@--cache /var/tmp/rupert-runtime/state/interface.json@--cache /var/tmp/rupert-runtime/state/interface.json --mock-gateway $mock_mode --mock-update@" "$base/session.sh"
fi
cat > "$base/greetd.toml" <<'CONFIG'
[terminal]
vt = 7
[default_session]
command = "/bin/sh /var/tmp/rupert-runtime/session.sh"
user = "greetd"
CONFIG
cat > "$base/start.sh" <<'START'
set -eu
mkdir -p /run/systemd/system/greetd.service.d
cat > /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf <<'OVERRIDE'
[Service]
ExecStart=
ExecStart=greetd -c /var/tmp/rupert-runtime/greetd.toml
OVERRIDE
systemctl daemon-reload
systemctl show greetd -p ExecStart --value | grep -q /var/tmp/rupert-runtime/greetd.toml
systemctl stop greetd
loginctl terminate-user greetd || true
systemctl start greetd
START
chmod 644 "$base/restore.sh" "$base/session.sh" "$base/greetd.toml" "$base/start.sh"
: > "$base/session.log"
chown greetd:greetd "$base/session.log"
# Arm independent recovery before changing the session. Unique units permit repeats.
stamp=$(date +%s)
systemd-run --unit="rupert-runtime-rescue-$stamp" --on-active=180s /bin/sh "$base/restore.sh"
systemd-run --unit="rupert-runtime-start-$stamp" --property=RuntimeMaxSec=60 /bin/sh "$base/start.sh"
