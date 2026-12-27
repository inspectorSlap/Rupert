#!/bin/sh
# The gateway's shared base in a house that has no gateway yet: the code, a certificate authority
# of the house's own with the certificate its tablets check, the daily renewal, and the anchor
# unit the rooms run beside. No room yet: each is added with install_room_instance.sh.
#
#   sudo sh install_new_house.sh ACCOUNT INTERFACE TLS_NAME HOME_ASSISTANT_URL
#
# Run by pi/bootstrap/bootstrap.py when pi.json says "house": "new". It is run from a staging
# directory that holds this script, every module of the gateway code and their SHA256SUMS.
# Refused where any part of a gateway is there already; it never changes one.
#
# rupert-gateway.service runs nothing here (it is what `install_room_instance.sh --adopt-existing`
# leaves of an older gateway): the rooms are PartOf it, so whatever restarts it, a code refresh
# or a renewed certificate, restarts every room. /etc/rupert-gateway names no tablet and no light;
# it says which Home Assistant every room uses.
#
# Undo, while no room is installed:
#   sudo systemctl disable --now rupert-gateway.service rupert-gateway-renew.timer
#   sudo rm -r /etc/systemd/system/rupert-gateway.service* /etc/systemd/system/rupert-gateway-renew.*
#   sudo rm -r /opt/rupert-gateway /etc/rupert-gateway
# and /var/lib/rupert-gateway, which holds the house's certificate authority: without it every
# tablet needs the new ca.pem.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run with sudo.' >&2; exit 1; }
[ "$#" = 4 ] || { echo 'usage: install_new_house.sh ACCOUNT INTERFACE TLS_NAME HOME_ASSISTANT_URL' >&2; exit 2; }
account=$1; interface=$2; tls_name=$3; url=$4
case "$account" in ''|*[!abcdefghijklmnopqrstuvwxyz0123456789_-]*) echo 'the account is a plain lower-case name' >&2; exit 2 ;; esac
case "$interface" in ''|[!a-zA-Z0-9]*|*[!a-zA-Z0-9._-]*) echo 'the interface is a name such as wlan0 or eth0' >&2; exit 2 ;; esac
case "$tls_name" in ''|*[!abcdefghijklmnopqrstuvwxyz0123456789.-]*) echo 'the certificate name is lower-case, such as panels.local' >&2; exit 2 ;; esac
[ "$url" = http://127.0.0.1:8123 ] || { echo 'the rooms use the Home Assistant on this Pi, http://127.0.0.1:8123' >&2; exit 2; }
id "$account" >/dev/null
[ "$(id -u "$account")" != 0 ] || { echo 'the gateway never runs as root' >&2; exit 2; }
group=$(id -gn "$account")
[ -d "/sys/class/net/$interface" ] || { echo "no network interface $interface" >&2; exit 1; }
stage=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)
units=/etc/systemd/system
for path in /opt/rupert-gateway /etc/rupert-gateway "$units/rupert-gateway.service" "$units/rupert-gateway.service.d" "$units/rupert-gateway-renew.service" "$units/rupert-gateway-renew.timer"; do
 if [ -e "$path" ] || [ -L "$path" ]; then echo "refusing: $path is there already; this is only for a Pi with no gateway" >&2; exit 1; fi
done
# A certificate authority may be there: one restored from a backup is kept, and the tablets with it.
[ ! -L /var/lib/rupert-gateway ] || { echo 'refusing: /var/lib/rupert-gateway is a link' >&2; exit 1; }
(cd "$stage" && sha256sum -c SHA256SUMS >/dev/null) || { echo 'the staged files are not the ones in SHA256SUMS' >&2; exit 1; }
modules=$(sed -n 's/^[0-9a-f]*  //p' "$stage/SHA256SUMS" | grep -v '\.sh$')
for name in $modules; do
 case "$name" in /*|*..*|*[!a-zA-Z0-9_./-]*) echo 'unexpected name in SHA256SUMS' >&2; exit 1 ;; esac
done
for name in server.py room.py protocol_validators.py lighting.py light_actions.py light_trace.py light_groups.py room_lights.py tv.py network.py renew_certificate.py capabilities/__init__.py; do
 printf '%s\n' "$modules" | grep -qxF "$name" || { echo "the stage has no $name" >&2; exit 1; }
done
started=; finished=
finish() {
 status=$?
 trap - EXIT HUP INT TERM
 if [ -n "$started" ] && [ -z "$finished" ]; then
  echo 'NOT KEPT. Taking out what this run put in (the certificate authority stays).' >&2
  systemctl disable --now rupert-gateway.service rupert-gateway-renew.timer >/dev/null 2>&1 || true
  rm -rf /opt/rupert-gateway /etc/rupert-gateway "$units/rupert-gateway.service" "$units/rupert-gateway.service.d" "$units/rupert-gateway-renew.service" "$units/rupert-gateway-renew.timer"
  systemctl daemon-reload || true
  [ "$status" != 0 ] || status=1
 fi
 exit "$status"
}
trap finish EXIT
trap 'exit 1' HUP INT TERM
started=1
install -d -o root -g root -m755 /opt/rupert-gateway /etc/rupert-gateway /var/lib/rupert-gateway "$units/rupert-gateway.service.d"
for name in $modules; do
 case "$name" in */*) install -d -o root -g root -m755 "/opt/rupert-gateway/${name%/*}" ;; esac
 install -o root -g root -m644 "$stage/$name" "/opt/rupert-gateway/$name"
done
# The code as installed imports on this Python, before anything is started with it.
(cd / && PYTHONDONTWRITEBYTECODE=1 python3 -c 'import sys;sys.path.insert(0,"/opt/rupert-gateway");import server,room,room_lights,light_groups,lighting,tv')
python3 /opt/rupert-gateway/renew_certificate.py --base /var/lib/rupert-gateway --name "$tls_name" --group "$group" --initialize
printf '{}\n' > /etc/rupert-gateway/devices.json
printf '{"base_url":"%s","allow_local_http":true}\n' "$url" > /etc/rupert-gateway/lights.json
chown "$account:$group" /etc/rupert-gateway/devices.json /etc/rupert-gateway/lights.json
chmod 600 /etc/rupert-gateway/devices.json /etc/rupert-gateway/lights.json
cat > "$units/rupert-gateway.service" <<UNIT
[Unit]
Description=Rupert home gateway: what every room runs beside
Wants=network-online.target
After=network-online.target
[Service]
User=$account
Group=$group
ExecStart=/bin/true
[Install]
WantedBy=multi-user.target
UNIT
# The same drop-in an adopted gateway has, with a word no room can be waiting under.
cat > "$units/rupert-gateway.service.d/zzzz-room-instance-anchor.conf" <<UNIT
# Created by install_new_house.sh: this unit runs nothing; the rooms run beside it.
# room=none
# interface=$interface
[Service]
Type=oneshot
RemainAfterExit=yes
Restart=no
ExecStart=
ExecStart=/bin/true
UNIT
cat > "$units/rupert-gateway-renew.service" <<UNIT
[Unit]
Description=Renew the gateway's certificate if needed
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
cat > "$units/rupert-gateway-renew.timer" <<'UNIT'
[Unit]
Description=Daily check of the gateway's certificate
[Timer]
OnCalendar=daily
RandomizedDelaySec=15m
Persistent=true
[Install]
WantedBy=timers.target
UNIT
chmod 644 "$units/rupert-gateway.service" "$units/rupert-gateway.service.d/zzzz-room-instance-anchor.conf" "$units/rupert-gateway-renew.service" "$units/rupert-gateway-renew.timer"
systemd-analyze verify "$units/rupert-gateway.service" "$units/rupert-gateway-renew.service" "$units/rupert-gateway-renew.timer"
systemctl daemon-reload
systemctl enable rupert-gateway.service rupert-gateway-renew.timer
systemctl restart rupert-gateway.service
systemctl start rupert-gateway-renew.timer
systemctl is-active --quiet rupert-gateway
finished=1
echo 'KEPT. The gateway is ready for its first room (install_room_instance.sh).'
echo 'Every tablet needs this file to know the gateway: /var/lib/rupert-gateway/ca.pem (not secret).'
