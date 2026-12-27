#!/bin/sh
# Put the accepted guard module file back. Refuses a file it does not know.
set -eu
root=/var/lib/rupert-kernel-charge-guard-update
module=/lib/modules/7.1.3-msm89x7/kernel/drivers/power/supply/sm5703-charger.ko.zst
cd "$root"
sha256sum -c files.sha256
old=$(sha256sum previous.module | cut -d ' ' -f1)
new=$(sha256sum candidate.module | cut -d ' ' -f1)
actual=$(sha256sum "$module" | cut -d ' ' -f1)
[ "$old" = 7a7feb04c8b82b6fe06e0a6c08886415497cd8891524e918cac3b5f70151b88e ]
[ "$actual" = "$old" ] || [ "$actual" = "$new" ] || { echo 'Unexpected module change; refusing overwrite' >&2; exit 1; }
cp -p previous.module "$module.restore"
mv "$module.restore" "$module"
depmod -a 7.1.3-msm89x7
sync
date -u +%FT%TZ > files-restored
