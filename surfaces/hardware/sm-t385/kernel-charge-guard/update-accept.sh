#!/bin/sh
# Run on the trial boot. Checks first, and only if every one passes makes the
# candidate the module on disk and disarms the recovery restart. Any failure
# exits before that, and the tablet restarts on the accepted guard by itself.
set -eu
root=/var/lib/rupert-kernel-charge-guard-update
module=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst
expected=ce64d82e3b041f5a50cc3984cbca43fb121740d8c8a35eee922f6cfc5c92255f
[ -e "$root/armed" ]
[ "$(cat /proc/sys/kernel/random/boot_id)" != "$(cat "$root/boot-before")" ]
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 4B3CDEED5B43325A7FEDA2A ]
[ "$(sha256sum /boot/msm8917-samsung-gta2slte.dtb | cut -d ' ' -f1)" = 7802277eaf97ed41aa7406e73ddab199ff94d88364d1ad5efe84b55dcb262f9f ]
python3 - <<'PY'
import time
from pathlib import Path
c=Path('/sys/class/power_supply/sm5703-charger');b=Path('/sys/class/power_supply/sm5703-battery')
want='reason=8 enabled=1 input_ceiling_ma=1500'
for _ in range(40):
 if want in Path('/sys/bus/i2c/devices/7-0049/protection').read_text():break
 time.sleep(1)
rows=[]
for _ in range(5):
 p=Path('/sys/bus/i2c/devices/7-0049/protection').read_text().strip()
 row={'protection':p,'charger':(c/'status').read_text().strip(),'battery':(b/'status').read_text().strip(),
  'input_limit_ua':int((c/'current_max').read_text()),'charge_setting_ua':int((c/'constant_charge_current').read_text()),
  'battery_current_ua':int((b/'current_now').read_text()),'gauge_decic':int((b/'temp').read_text())}
 print(row);rows.append(row)
 assert want in p,'guard not ready'
 assert row['charger']=='Charging','charger chip not charging'
 assert row['input_limit_ua']==1500000,'input limit is not 1.5 A'
 assert row['charge_setting_ua']<=2000000,'charge setting above 2 A'
 assert row['battery_current_ua']>0,'battery current not positive'
 time.sleep(1)
PY
systemctl is-active greetd rupert-surface-power rupert-surface-watchdog sshd
if journalctl -k -b --no-pager | grep -E 'Unknown symbol|CFI failure|disagrees about version|failed to validate module|charge protection prerequisites missing'; then exit 1; fi
systemctl stop rupert-charge-update-restore.timer rupert-charge-update-recover.timer rupert-charge-update-restore.service rupert-charge-update-recover.service
# The 75-second file restoration may already have run; promote the verified
# running module again.
(cd "$root" && sha256sum -c files.sha256)
[ "$(sha256sum "$root/candidate.module" | cut -d ' ' -f1)" = "$expected" ]
cp -p "$module" "$module.accepted"
cat "$root/candidate.module" > "$module.accepted"
mv "$module.accepted" "$module"
[ "$(sha256sum "$module" | cut -d ' ' -f1)" = "$expected" ]
depmod -a 7.1.3-msm89x7
sync
rm "$root/armed"
systemctl disable rupert-charge-update-restore.timer rupert-charge-update-recover.timer
date -u +%FT%TZ > "$root/accepted"
cat /sys/bus/i2c/devices/7-0049/protection
systemctl --failed --no-legend
