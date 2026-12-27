#!/bin/sh
# Module-only update, boot trial. Run after update-live-trial.sh has shown the
# candidate loading and charging in the running kernel. The device tree is not
# touched. Rollback target is the accepted guard, not the unguarded original:
# the module file goes back 75 seconds after boot, and unless update-accept.sh
# has disarmed it the tablet restarts on the accepted guard at 180 seconds.
set -eu
root=/var/lib/rupert-kernel-charge-guard-update
stage=/var/tmp/rupert-kernel-charge-update
module=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst
dtb=/boot/msm8917-samsung-gta2slte.dtb
[ "$(uname -r)" = 7.1.3-msm89x7 ]
[ "$(zcat /proc/config.gz | sha256sum | cut -d ' ' -f1)" = 1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7 ]
[ "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)' ]
[ "$(sha256sum "$dtb" | cut -d ' ' -f1)" = 7802277eaf97ed41aa7406e73ddab199ff94d88364d1ad5efe84b55dcb262f9f ]
[ "$(sha256sum "$module" | cut -d ' ' -f1)" = 7a7feb04c8b82b6fe06e0a6c08886415497cd8891524e918cac3b5f70151b88e ]
[ "$(sha256sum "$stage/candidate.module" | cut -d ' ' -f1)" = ce64d82e3b041f5a50cc3984cbca43fb121740d8c8a35eee922f6cfc5c92255f ]
# Same binary as the live trial, already running and charging.
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 4B3CDEED5B43325A7FEDA2A ]
grep -q 'reason=8 enabled=1 input_ceiling_ma=1500' /sys/bus/i2c/devices/7-0049/protection
[ "$(cat /sys/class/power_supply/sm5703-charger/status)" = Charging ]
[ "$(cat /sys/class/power_supply/sm5703-battery/capacity)" -ge 15 ]
[ ! -e /var/lib/rupert-kernel-charge-guard/armed ]
[ ! -e "$root/armed" ]
[ ! -e "$root/previous.module" ]
systemctl is-active greetd rupert-surface-power rupert-surface-watchdog sshd
# Every check passed: the live trial's own recovery is replaced by the boot
# trial's. Until here a failure leaves it armed.
systemctl stop rupert-charge-update-live-recover.timer 2>/dev/null || true
rm -f "$root/live-armed"
install -d -m700 "$root"
cp -p "$module" "$root/previous.module"
cp "$stage/candidate.module" "$root/candidate.module"
install -m700 "$stage/update-restore.sh" "$stage/update-recover.sh" "$root/"
(cd "$root" && sha256sum previous.module candidate.module > files.sha256)
for job in restore recover; do
 case "$job" in restore) seconds=75;; recover) seconds=180;; esac
 cat > "/etc/systemd/system/rupert-charge-update-$job.service" <<EOF
[Unit]
Description=Bounded kernel charge guard update $job
After=local-fs.target
ConditionPathExists=$root/armed
[Service]
Type=oneshot
ExecStart=/bin/sh $root/update-$job.sh
EOF
 cat > "/etc/systemd/system/rupert-charge-update-$job.timer" <<EOF
[Unit]
Description=Bounded kernel charge guard update $job timer
[Timer]
OnBootSec=${seconds}s
Unit=rupert-charge-update-$job.service
[Install]
WantedBy=timers.target
EOF
done
systemctl daemon-reload
systemctl enable rupert-charge-update-restore.timer rupert-charge-update-recover.timer
cat /proc/sys/kernel/random/boot_id > "$root/boot-before"
touch "$root/armed"
# If the restart below never happens, the file still goes back.
systemd-run --unit=rupert-charge-update-preboot-restore --on-active=3min /bin/sh "$root/update-restore.sh"
cp -p "$module" "$module.trial"
cat "$root/candidate.module" > "$module.trial"
mv "$module.trial" "$module"
depmod -a 7.1.3-msm89x7
sync
sha256sum "$module"
systemd-run --unit=rupert-charge-update-reboot --on-active=5s /usr/bin/systemctl reboot
