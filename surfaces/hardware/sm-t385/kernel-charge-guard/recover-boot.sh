#!/bin/sh
set -eu
root=/var/lib/rupert-kernel-charge-guard
[ -e "$root/armed" ] || exit 0
sh "$root/restore-files.sh"
rm "$root/armed"
systemctl reboot
