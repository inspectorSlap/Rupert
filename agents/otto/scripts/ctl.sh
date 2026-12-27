#!/usr/bin/env bash
# Change a day in the local database scripts/harness.sh started, to see how the kiosk reacts.
#   scripts/ctl.sh show wed        scripts/ctl.sh holiday tomorrow        scripts/ctl.sh help
set -euo pipefail
cd "$(dirname "$0")/../functions"
export FIRESTORE_EMULATOR_HOST="${FIRESTORE_EMULATOR_HOST:-127.0.0.1:8080}"
export FIREBASE_AUTH_EMULATOR_HOST="${FIREBASE_AUTH_EMULATOR_HOST:-127.0.0.1:9099}"
export NODE_NO_WARNINGS=1   # hush the punycode/deprecation noise on every call
exec npx ts-node src/scripts/ottoctl.ts "$@"
