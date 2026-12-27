#!/bin/sh
# Run as root on the authorized development SM-T385 with a reviewed staging dir.
set -eu
stage=${1:?staging directory required}
test "$(id -u)" = 0
test "$(tr -d '\000' < /proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
test ! -e /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf
test -f /etc/phrog/greetd-config.toml
test -x /usr/bin/python3
getent passwd greetd >/dev/null
command -v swayidle >/dev/null
command -v wlopm >/dev/null
test -x "$stage/rupert-surface"
test -f "$stage/client.json"
install -d -m 755 /opt/rupert-surface /etc/systemd/system/greetd.service.d /etc/tmpfiles.d
install -d -o root -g greetd -m 750 /etc/rupert-surface
install -d -o greetd -g greetd -m 700 /var/lib/rupert-surface /run/rupert-surface
for file in session.sh watchdog.py power.py restore-login.sh status.sh; do
 install -o root -g root -m 755 "$stage/$file" "/opt/rupert-surface/$file"
done
install -o root -g root -m 755 "$stage/rupert-surface" /opt/rupert-surface/rupert-surface.next
mv /opt/rupert-surface/rupert-surface.next /opt/rupert-surface/rupert-surface
install -o root -g root -m 644 "$stage/greetd.toml" /etc/rupert-surface/greetd.toml
install -o root -g root -m 644 "$stage/startup.json" /etc/rupert-surface/startup.json
# The application requires its config to be owned by its unprivileged account.
install -o greetd -g greetd -m 600 "$stage/client.json" /etc/rupert-surface/client.json
install -o root -g root -m 644 "$stage/ca.pem" /etc/rupert-surface/ca.pem
install -o root -g root -m 644 "$stage/rupert-surface-watchdog.service" /etc/systemd/system/rupert-surface-watchdog.service
install -o root -g root -m 644 "$stage/rupert-surface-power.service" /etc/systemd/system/rupert-surface-power.service
if [ ! -f /etc/rupert-surface/power.json ]; then
 install -o root -g root -m 600 "$stage/power.json" /etc/rupert-surface/power.json
fi
printf 'd /run/rupert-surface 0700 greetd greetd -\n' > /etc/tmpfiles.d/rupert-surface.conf
# Independent persistent rollback remains armed through the first software boot.
cat > /etc/systemd/system/rupert-surface-install-rescue.service <<'UNIT'
[Unit]
Description=Restore login if Rupert appliance qualification is not confirmed
[Service]
Type=oneshot
ExecStart=/opt/rupert-surface/restore-login.sh
UNIT
cat > /etc/systemd/system/rupert-surface-install-rescue.timer <<'UNIT'
[Unit]
Description=Bounded Rupert appliance installation trial
[Timer]
OnActiveSec=10min
AccuracySec=1s
Unit=rupert-surface-install-rescue.service
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now rupert-surface-install-rescue.timer
systemctl stop rupert-surface-watchdog.service || true
systemctl stop rupert-surface-power.service || true
cat > /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=greetd -c /etc/rupert-surface/greetd.toml
UMask=0077
UNIT
systemctl daemon-reload
systemctl show greetd -p ExecStart --value | grep -q /etc/rupert-surface/greetd.toml
systemctl enable rupert-surface-watchdog.service rupert-surface-power.service
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd
systemctl restart rupert-surface-watchdog.service
systemctl restart rupert-surface-power.service
