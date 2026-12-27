#!/bin/sh
# Not accepted in time: accepted module back on disk, disarm, restart once.
set -eu
root=/var/lib/rupert-kernel-charge-guard-update
[ -e "$root/armed" ] || exit 0
sh "$root/update-restore.sh"
rm "$root/armed"
date -u +%FT%TZ > "$root/recovery-reboot"
systemctl reboot
