#!/bin/sh
set -eu
root=/var/lib/rupert-kernel-charge-guard
stage=/var/tmp/rupert-kernel-charge-stage
module=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst
dtb=/boot/msm8917-samsung-gta2slte.dtb
[ "$(uname -r)" = 7.1.3-msm89x7 ]
[ "$(zcat /proc/config.gz | sha256sum | cut -d ' ' -f1)" = 1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7 ]
[ "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)' ]
[ "$(sha256sum "$dtb" | cut -d ' ' -f1)" = 0ca53d106f4fd54468fa6ce0e8fa448852b51dc771537624a008db932d7f95ba ]
[ "$(sha256sum "$stage/candidate.module" | cut -d ' ' -f1)" = 7a7feb04c8b82b6fe06e0a6c08886415497cd8891524e918cac3b5f70151b88e ]
[ "$(sha256sum "$stage/candidate.dtb" | cut -d ' ' -f1)" = 7802277eaf97ed41aa7406e73ddab199ff94d88364d1ad5efe84b55dcb262f9f ]
[ ! -e "$root" ]
python3 - <<'PY'
from pathlib import Path
assert Path('/proc/device-tree/qcom,board-id').read_bytes()==bytes.fromhex('0000000800000005')
raw=int(Path('/sys/bus/iio/devices/iio:device0/in_voltage19_raw').read_text())
assert 31787<=raw<=36974
assert 0<=int(Path('/sys/class/power_supply/sm5703-battery/temp').read_text())<=350
assert int(Path('/sys/class/power_supply/sm5703-battery/capacity').read_text())>=50
assert 'DCP=1' in Path('/sys/class/extcon/extcon0/state').read_text()
PY
install -d -m700 "$root"
cp -p "$module" "$root/original.module"
cp -p "$dtb" "$root/original.dtb"
cp "$stage/candidate.module" "$stage/candidate.dtb" "$root/"
install -m700 "$stage/restore-files.sh" "$stage/recover-boot.sh" "$root/"
(cd "$root" && sha256sum original.module original.dtb > backup.sha256)
for job in restore recover; do
 case "$job" in restore) script=restore-files.sh; seconds=75;; recover) script=recover-boot.sh; seconds=180;; esac
 cat > "/etc/systemd/system/rupert-charge-$job.service" <<EOF
[Unit]
Description=Bounded kernel charge guard trial $job
After=local-fs.target
ConditionPathExists=$root/armed
[Service]
Type=oneshot
ExecStart=/bin/sh $root/$script
EOF
 cat > "/etc/systemd/system/rupert-charge-$job.timer" <<EOF
[Unit]
Description=Bounded kernel charge guard trial $job timer
[Timer]
OnBootSec=${seconds}s
Unit=rupert-charge-$job.service
[Install]
WantedBy=timers.target
EOF
 systemctl enable "rupert-charge-$job.timer"
done
systemctl daemon-reload
touch "$root/armed"
systemd-run --unit=rupert-charge-preboot-restore --on-active=3min /bin/sh "$root/restore-files.sh"
cp -p "$module" "$module.trial"
cat "$root/candidate.module" > "$module.trial"
mv "$module.trial" "$module"
cp -p "$dtb" "$dtb.trial"
cat "$root/candidate.dtb" > "$dtb.trial"
mv "$dtb.trial" "$dtb"
depmod -a 7.1.3-msm89x7
sync
sha256sum "$module" "$dtb"
systemd-run --unit=rupert-charge-trial-reboot --on-active=5s /usr/bin/systemctl reboot
