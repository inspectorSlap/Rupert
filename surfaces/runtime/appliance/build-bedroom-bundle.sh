#!/bin/sh
# The old name of build-bundle.sh (renamed 2026-12-10: the bundle serves every tablet, single-room
# assumption 8). Kept so what names it still works.
exec sh "$(cd "$(dirname "$0")" && pwd)/build-bundle.sh" "$@"
