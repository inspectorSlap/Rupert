#!/bin/sh
set -eu
test "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'
root=/var/lib/rupert-thermistor-trial
file=/boot/msm8917-samsung-gta2slte.dtb
test ! -e "$root"
test "$(sha256sum "$file" | cut -d ' ' -f1)" = 0ca53d106f4fd54468fa6ce0e8fa448852b51dc771537624a008db932d7f95ba
test "$(sha256sum /var/tmp/thermistor-candidate.dtb | cut -d ' ' -f1)" = 6d739667b5334977dcb38efe256d52ee768aa093f661dafffcb1557646183a53
install -d -m700 "$root"
cp -p "$file" "$root/original.dtb"
install -m700 /var/tmp/thermistor-restore-boot.sh "$root/restore-boot.sh"
cat > /etc/systemd/system/rupert-thermistor-revert.service <<'UNIT'
[Unit]
Description=Restore original DTB after one sensor diagnostic boot
After=local-fs.target
Before=greetd.service
ConditionPathExists=/var/lib/rupert-thermistor-trial/armed
[Service]
Type=oneshot
ExecStart=/bin/sh /var/lib/rupert-thermistor-trial/restore-boot.sh
RemainAfterExit=yes
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload
systemctl enable rupert-thermistor-revert.service
touch "$root/armed"
# Independent pre-reboot rollback if installation is abandoned.
systemd-run --unit=rupert-thermistor-preboot-restore --on-active=3min /bin/sh "$root/restore-boot.sh"
cp -p "$file" "$file.trial"
cat /var/tmp/thermistor-candidate.dtb > "$file.trial"
mv "$file.trial" "$file"
sync
sha256sum "$file"
systemd-run --unit=rupert-thermistor-reboot --on-active=5s /usr/bin/systemctl reboot
