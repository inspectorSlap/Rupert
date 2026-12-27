#!/bin/sh
# The old name of upgrade-runtime.sh (renamed 2026-12-10: it serves every room, single-room
# assumption 8). Kept so runbooks, stdin installers and stages that name it still work; it must
# be staged beside upgrade-runtime.sh. Same arguments, same backups and rollback units.
here=$(cd "$(dirname "$0")" && pwd)
exec sh "$here/upgrade-runtime.sh" "$@"
