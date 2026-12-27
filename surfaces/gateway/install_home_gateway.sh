#!/bin/sh
# Run as root from a reviewed staging directory containing gateway code,
# devices.json and room.json. No network settings are modified.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run with sudo'; exit 1; }
[ "$#" = 3 ] || { echo 'Usage: install_home_gateway.sh ACCOUNT INTERFACE TLS_DNS_NAME'; exit 2; }
account=$1; interface=$2; tls_name=$3
case "$account" in ''|*[!a-z0-9_-]*) exit 2;; esac
case "$interface" in ''|*[!a-zA-Z0-9_.:-]*) exit 2;; esac
case "$tls_name" in ''|*[!a-z0-9.-]*) exit 2;; esac
id "$account" >/dev/null
[ "$(id -u "$account")" != 0 ] || { echo "Gateway account must be unprivileged"; exit 2; }
group=$(id -gn "$account")
[ -d "/sys/class/net/$interface" ]
stage=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
for path in /opt/rupert-gateway /etc/rupert-gateway /var/lib/rupert-gateway; do
 [ ! -L "$path" ] || { echo 'Refusing symlink installation root'; exit 1; }
 if [ -e "$path" ]; then
  [ "$(stat -c %u "$path")" = 0 ] || { echo 'Installation root must be root-owned'; exit 1; }
 fi
 install -d -o root -g root -m 755 "$path"
done
for name in protocol_validators.py room.py server.py light_trace.py network.py rupertlife.py display_cache.py renew_certificate.py; do
 install -o root -g root -m 644 "$stage/$name" "/opt/rupert-gateway/$name"
done
# The capability registry server.py dispatches to (staged as capabilities/NAME.py).
install -d -o root -g root -m 755 /opt/rupert-gateway/capabilities
for name in __init__.py transport.py lights.py light_groups.py room_lights.py tv.py rupertlife.py doorbell.py; do
 install -o root -g root -m 644 "$stage/capabilities/$name" "/opt/rupert-gateway/capabilities/$name"
done
# Only the gateway account can read its device credentials.
install -o "$account" -g "$group" -m 600 "$stage/devices.json" /etc/rupert-gateway/devices.json
install -o root -g root -m 644 "$stage/room.json" /etc/rupert-gateway/room.json
/usr/bin/python3 /opt/rupert-gateway/renew_certificate.py --base /var/lib/rupert-gateway --name "$tls_name" --group "$group" --initialize
cat > /etc/systemd/system/rupert-gateway.service <<UNIT
[Unit]
Description=Rupert home gateway (development)
Wants=network-online.target
After=network-online.target
StartLimitIntervalSec=0
[Service]
Type=simple
User=$account
Group=$group
WorkingDirectory=/opt/rupert-gateway
ExecStart=/usr/bin/python3 -u /opt/rupert-gateway/server.py --credentials /etc/rupert-gateway/devices.json --interface /etc/rupert-gateway/room.json --cert /var/lib/rupert-gateway/current/server.pem --key /var/lib/rupert-gateway/current/server.key --bind-interface $interface --port 9443
Restart=on-failure
RestartSec=5
UMask=0077
StateDirectory=rupert-gateway-cache
StateDirectoryMode=0700
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
[Install]
WantedBy=multi-user.target
UNIT
cat > /etc/systemd/system/rupert-gateway-renew.service <<UNIT
[Unit]
Description=Renew Rupert gateway leaf certificate if needed
After=network-online.target
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 /opt/rupert-gateway/renew_certificate.py --base /var/lib/rupert-gateway --name $tls_name --group $group --restart-service rupert-gateway.service
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=/var/lib/rupert-gateway
UNIT
cat > /etc/systemd/system/rupert-gateway-renew.timer <<'UNIT'
[Unit]
Description=Daily Rupert gateway certificate check
[Timer]
OnCalendar=daily
RandomizedDelaySec=15m
Persistent=true
[Install]
WantedBy=timers.target
UNIT
systemd-analyze verify /etc/systemd/system/rupert-gateway.service /etc/systemd/system/rupert-gateway-renew.service /etc/systemd/system/rupert-gateway-renew.timer
systemctl daemon-reload
systemctl enable rupert-gateway.service rupert-gateway-renew.timer
systemctl restart rupert-gateway.service
systemctl start rupert-gateway-renew.timer
printf 'Installed. Provision /var/lib/rupert-gateway/ca.pem as tablet trust before qualifying connections.\n'
