#!/bin/sh
# Prepared change: execute only after operator approval of boot setting and reboot.
set -eu
[ "$(id -u)" = 0 ]
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
stage=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
test "$(docker inspect rupert-home-assistant --format '{{.State.Status}}')" = exited
install -d -m755 /opt/rupert-home-assistant
install -m755 "$stage/resume_limited_trial.sh" /opt/rupert-home-assistant/resume_limited_trial.sh
python3 - <<'EDIT'
from pathlib import Path
import shutil
p=Path('/boot/firmware/cmdline.txt');old=p.read_text().strip()
assert '\n' not in old and 'root=' in old
backup=p.with_name('cmdline.txt.before-rupert-memcg')
assert not backup.exists(),'backup already exists; inspect before repeating'
assert not any(t.startswith('cgroup_enable=') for t in old.split()),'existing enable option needs review'
shutil.copy2(p,backup)
p.write_text(old+' cgroup_enable=memory\n')
assert p.read_text().strip().removesuffix(' cgroup_enable=memory')==old
EDIT
cat > /etc/systemd/system/rupert-ha-resume.service <<'UNIT'
[Unit]
Description=Verify memory controls before resuming Rupert Home Assistant trial
After=docker.service network-online.target
Requires=docker.service
ConditionPathExists=/var/lib/rupert-home-assistant/needs-memcg-resume
[Service]
Type=oneshot
ExecStart=/opt/rupert-home-assistant/resume_limited_trial.sh
TimeoutStartSec=180
[Install]
WantedBy=multi-user.target
UNIT
touch /var/lib/rupert-home-assistant/needs-memcg-resume
systemctl daemon-reload
systemctl enable rupert-ha-resume.service
sync
printf 'Memory-controller boot option prepared; reboot still required.\n'
