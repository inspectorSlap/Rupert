#!/bin/sh
# Accept a restart trial after checking it on the running tablet. Anything that
# fails leaves the trial armed, so the previous file returns by itself.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); . "$here/common.sh"
kind=${1:?tree or module}; kind_values "$kind"
identity
[ -e "$root/armed" ] && [ "$(cat "$root/trial-kind")" = "$kind" ]
[ "$(cat /proc/sys/kernel/random/boot_id)" != "$(cat "$root/boot-before")" ]
[ "$(sha "$root/candidate.$kind")" = "$new_sha" ]
[ "$(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile)" = "$profile" ]
case "$kind" in
 tree) [ "$(cat /sys/module/sm5703_charger/srcversion)" = "$stock_srcversion" ]; python3 "$here/check.py" tree;;
 module) [ "$(cat /sys/module/sm5703_charger/srcversion)" = "$guard_srcversion" ]; python3 "$here/check.py" guard;;
esac
systemctl is-active --quiet sshd
if journalctl -b -k --no-pager | grep -E 'Unknown symbol|CFI failure|disagrees about version|failed to validate module|charge protection prerequisites missing'; then exit 1; fi
systemctl stop rupert-charge-guard-t380-restore.timer rupert-charge-guard-t380-recover.timer rupert-charge-guard-t380-restore.service rupert-charge-guard-t380-recover.service
# The 90-second restore may already have run; put the checked file back in place.
replace_file "$root/candidate.$kind" "$target"
[ "$(sha "$target")" = "$new_sha" ]
if [ "$kind" = tree ]; then replace_file "$root/candidate.tree" "$dtb_copy"; [ "$(sha "$dtb_copy")" = "$new_sha" ]; else depmod -a "$release"; fi
sync
rm "$root/armed"
systemctl disable rupert-charge-guard-t380-restore.timer rupert-charge-guard-t380-recover.timer
date -u +%FT%TZ > "$root/accepted-$kind"
echo "accepted $kind: $(sha "$target")"
