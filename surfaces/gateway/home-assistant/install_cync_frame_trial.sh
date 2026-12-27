#!/bin/sh
# Authorized single-HA-instance trial; preserve original package and arm rollback.
set -eu
[ "$(id -u)" = 0 ]
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
candidate=${1:?tested candidate file required}
container=rupert-home-assistant
target=/usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py
backup=/var/lib/rupert-cync-frame-trial
install -d -m700 "$backup"
test ! -e "$backup/tcp_manager.original.py"
docker cp "$container:$target" "$backup/tcp_manager.original.py"
chmod 600 "$backup/tcp_manager.original.py"
[ "$(sha256sum "$backup/tcp_manager.original.py" | cut -d' ' -f1)" = 69ae781716517829089c16e9a59dc2920e9a21b24e632b884b9c963b0413ff6d ]
[ "$(sha256sum "$candidate" | cut -d' ' -f1)" = ad9fe69e5809ee917afff85226f3b8c7e7fc5ba8349dad5b02a323f906fe7b16 ]
python3 - "$candidate" <<'PY'
from pathlib import Path
import sys
s=Path(sys.argv[1]).read_text();compile(s,'tcp_manager.py','exec')
assert 'self._receive_buffer = bytearray()' in s and '1048576' in s
PY
cat > "$backup/rollback.sh" <<'ROLLBACK'
#!/bin/sh
set -eu
docker cp /var/lib/rupert-cync-frame-trial/tcp_manager.original.py rupert-home-assistant:/usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py
docker exec rupert-home-assistant chmod 644 /usr/local/lib/python3.14/site-packages/pycync/tcp/tcp_manager.py
docker restart --time 30 rupert-home-assistant
ROLLBACK
chmod 700 "$backup/rollback.sh"
systemd-run --unit=rupert-cync-frame-rollback --on-active=300s /bin/sh "$backup/rollback.sh"
docker cp "$candidate" "$container:$target"
docker exec "$container" chmod 644 "$target"
docker restart --time 30 "$container"
printf 'Frame-buffer trial installed; five-minute rollback guard is armed.\n'
