#!/bin/sh
# 200 seconds into an unaccepted trial: previous file back, disarm, restart.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); . "$here/common.sh"
[ -e "$root/armed" ] || exit 0
sh "$root/restore.sh"
rm "$root/armed"
date -u +%FT%TZ > "$root/recovery-reboot"
sync
systemctl reboot
