#!/bin/sh
# End a live trial: guard out, stock driver in, then restart. Removing the guard
# leaves the charge-enable line held inactive, and only a restart hands the line
# back to the boot stage, so the restart is part of the recovery.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); . "$here/common.sh"
[ -e "$root/live-armed" ] || exit 0
[ "$(sha "$module")" = "$stock_module_sha" ]
if [ -d /sys/module/sm5703_charger ]; then modprobe -r sm5703_charger; fi
modprobe sm5703_charger
[ "$(cat /sys/module/sm5703_charger/srcversion)" = "$stock_srcversion" ]
rm "$root/live-armed"
date -u +%FT%TZ > "$root/live-recovered"
sync
[ "${1:-}" = no-restart ] || systemctl reboot
