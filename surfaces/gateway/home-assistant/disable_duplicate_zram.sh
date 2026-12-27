#!/bin/sh
# Retain the active Raspberry Pi swap owner; disable only the failed legacy owner.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run with sudo on the gateway Pi.' >&2; exit 1; }
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
systemctl is-active --quiet systemd-zram-setup@zram0.service
systemctl is-active --quiet dev-zram0.swap
case "$(systemctl show zramswap.service -p ActiveState --value)" in failed|inactive) ;; *) echo 'Legacy unit is active; inspect ownership before changing it.' >&2; exit 1;; esac
awk '$1=="/dev/zram0" && $3>0 {ok=1} END{exit !ok}' /proc/swaps
install -d -m700 /var/lib/rupert-swap-repair
test ! -e /var/lib/rupert-swap-repair/before.txt
(systemctl is-enabled zramswap.service || true; cat /proc/swaps) > /var/lib/rupert-swap-repair/before.txt
chmod 600 /var/lib/rupert-swap-repair/before.txt
before=$(awk '$1=="/dev/zram0" {print $1,$2,$3,$5}' /proc/swaps)
# Intentionally omit --now: the legacy ExecStop would swapoff the working device.
systemctl disable zramswap.service
systemctl mask zramswap.service
systemctl reset-failed zramswap.service
systemctl is-active --quiet systemd-zram-setup@zram0.service
systemctl is-active --quiet dev-zram0.swap
after=$(awk '$1=="/dev/zram0" {print $1,$2,$3,$5}' /proc/swaps)
[ "$before" = "$after" ]
[ "$(systemctl is-enabled zramswap.service)" = masked ]
printf 'Legacy swap unit masked; active swap device, size and priority preserved. No restart or swapoff performed.\n'
