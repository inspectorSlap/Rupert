#!/bin/sh
# Put the accepted guard on disk back in the running kernel. The guard decides
# by itself whether to charge; nothing here enables charging.
set -eu
root=/var/lib/rupert-kernel-charge-guard-update
[ -e "$root/live-armed" ] || exit 0
if [ -d /sys/module/sm5703_charger ]; then modprobe -r sm5703_charger; fi
modprobe sm5703_charger
[ "$(cat /sys/module/sm5703_charger/srcversion)" = 04AE642EF79D8AE4BE741F5 ]
rm "$root/live-armed"
date -u +%FT%TZ > "$root/live-recovered"
