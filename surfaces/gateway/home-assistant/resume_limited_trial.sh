#!/bin/sh
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
export PATH
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
grep -qw memory /sys/fs/cgroup/cgroup.controllers
# Docker may restore the existing container before this boot service runs.
# Stop it deterministically before reapplying and checking its limits.
trap 'docker stop rupert-home-assistant >/dev/null 2>&1 || true' EXIT
docker stop rupert-home-assistant
docker update --memory=576m --memory-swap=768m --cpus=1.5 --pids-limit=512 rupert-home-assistant
docker start rupert-home-assistant
if ! python3 - <<'CHECK'
import json,subprocess
from pathlib import Path
pid=int(subprocess.check_output(['docker','inspect','rupert-home-assistant','--format','{{.State.Pid}}'],text=True))
assert pid>0
entry=next(l[3:] for l in Path(f'/proc/{pid}/cgroup').read_text().splitlines() if l.startswith('0::'))
p=Path('/sys/fs/cgroup')/entry.lstrip('/')
r={'memory_max_bytes':int((p/'memory.max').read_text()),'swap_max_bytes':int((p/'memory.swap.max').read_text()),'pids_max':int((p/'pids.max').read_text())}
assert r=={'memory_max_bytes':603979776,'swap_max_bytes':201326592,'pids_max':512},r
Path('/run/rupert-ha-limit-check.json').write_text(json.dumps(r))
print(json.dumps(r))
CHECK
then
 docker stop rupert-home-assistant
 exit 1
fi
rm -f /var/lib/rupert-home-assistant/needs-memcg-resume
systemctl disable rupert-ha-resume.service
trap - EXIT
