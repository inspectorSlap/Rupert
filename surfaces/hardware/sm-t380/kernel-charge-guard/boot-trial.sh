#!/bin/sh
# Bounded restart trial of one file on SM-T380 unit A: the device tree with the guard
# lines (tree) or the guard module (module). The previous file comes back by itself
# 90 seconds after the restart unless accept.sh has run, and the tablet restarts again
# at 200 seconds, so a bad file needs nobody present. One trial at a time.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); . "$here/common.sh"
kind=${1:?tree or module}; kind_values "$kind"
identity
[ ! -e "$root/armed" ] && [ ! -e "$root/live-armed" ]
[ "$(sha "$stage/candidate.$kind")" = "$new_sha" ]
[ "$(sha "$target")" = "$old_sha" ]
[ "$(sha "$module")" = "$stock_module_sha" ]
case "$kind" in
 tree) [ "$(sha "$dtb")" = "$stock_dtb_sha" ]; [ "$(cat /sys/module/sm5703_charger/srcversion)" = "$stock_srcversion" ];;
 module) [ "$(sha "$dtb")" = "$guard_dtb_sha" ]; [ -e "$root/accepted-tree" ]
  [ "$(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile)" = "$profile" ];;
esac
[ "$(cat /sys/class/power_supply/sm5703-battery/capacity)" -ge 15 ]
systemctl is-active --quiet sshd
install -d -m700 "$root"
for f in common.sh restore.sh recover.sh; do install -m700 "$stage/$f" "$root/$f"; done
cp -p "$target" "$root/previous.$kind"
cp "$stage/candidate.$kind" "$root/candidate.$kind"
[ "$(sha "$root/previous.$kind")" = "$old_sha" ] && [ "$(sha "$root/candidate.$kind")" = "$new_sha" ]
echo "$kind" > "$root/trial-kind"
for job in restore recover; do
 case "$job" in restore) seconds=90;; recover) seconds=200;; esac
 cat > "/etc/systemd/system/rupert-charge-guard-t380-$job.service" <<UNIT
[Unit]
Description=SM-T380 charge guard trial $job
After=local-fs.target
ConditionPathExists=$root/armed
[Service]
Type=oneshot
ExecStart=/bin/sh $root/$job.sh
UNIT
 cat > "/etc/systemd/system/rupert-charge-guard-t380-$job.timer" <<UNIT
[Unit]
Description=SM-T380 charge guard trial $job timer
[Timer]
OnBootSec=${seconds}s
Unit=rupert-charge-guard-t380-$job.service
[Install]
WantedBy=timers.target
UNIT
done
systemctl daemon-reload
systemctl enable rupert-charge-guard-t380-restore.timer rupert-charge-guard-t380-recover.timer
cat /proc/sys/kernel/random/boot_id > "$root/boot-before"
rm -f "$root/files-restored" "$root/recovery-reboot"
touch "$root/armed"
# If the restart itself never happens, put the file back in three minutes.
systemd-run --unit="rupert-charge-guard-t380-preboot-$(date +%s)" --on-active=3min /bin/sh "$root/restore.sh"
replace_file "$root/candidate.$kind" "$target"
[ "$kind" = tree ] || depmod -a "$release"
sync
echo "trial of $kind armed: $(sha "$target")"
systemd-run --unit="rupert-charge-guard-t380-reboot-$(date +%s)" --on-active=5s /usr/bin/systemctl reboot
