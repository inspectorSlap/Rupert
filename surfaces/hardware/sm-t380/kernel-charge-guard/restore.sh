#!/bin/sh
# Put back the file a trial replaced. Refuses a file it does not recognise.
set -eu
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd); . "$here/common.sh"
[ -e "$root/armed" ] || exit 0
kind=$(cat "$root/trial-kind"); kind_values "$kind"
[ "$(sha "$root/previous.$kind")" = "$old_sha" ]
actual=$(sha "$target")
[ "$actual" = "$old_sha" ] || [ "$actual" = "$new_sha" ] || { echo 'unexpected file; not overwriting' >&2; exit 1; }
replace_file "$root/previous.$kind" "$target"
[ "$(sha "$target")" = "$old_sha" ]
[ "$kind" = tree ] || depmod -a "$release"
sync
date -u +%FT%TZ > "$root/files-restored"
