#!/bin/sh
# Guarded additive binary/power-mailbox upgrade on the development tablet.
set -eu
stage=${1:?reviewed staging directory required}
test "$(id -u)" = 0
test "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
test -e /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
(cd "$stage" && sha256sum -c SHA256SUMS)
systemctl is-active --quiet greetd rupert-surface-watchdog rupert-surface-power
backup=/var/lib/rupert-bedroom-bindings-backup
test ! -e "$backup"
install -d -m700 "$backup"
cp -p /opt/rupert-surface/rupert-surface "$backup/rupert-surface"
cp -p /opt/rupert-surface/power.py "$backup/power.py"
cat > "$backup/restore.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface power.py; do
 install -m755 "/var/lib/rupert-bedroom-bindings-backup/$f" "/opt/rupert-surface/$f.restore"
 mv "/opt/rupert-surface/$f.restore" "/opt/rupert-surface/$f"
done
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
ROLLBACK
chmod 700 "$backup/restore.sh"
systemd-run --unit=rupert-bedroom-bindings-rollback --on-active=180s /bin/sh "$backup/restore.sh"
systemctl stop rupert-surface-watchdog rupert-surface-power
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
for f in rupert-surface power.py; do
 install -m755 "$stage/$f" "/opt/rupert-surface/$f.next"
 mv "/opt/rupert-surface/$f.next" "/opt/rupert-surface/$f"
done
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd rupert-surface-watchdog rupert-surface-power
printf 'Upgrade installed; verify rendering, feed, phase and services before disarming the 180-second rollback.\n'
