#!/bin/sh
# One agent's checks, from the repository root after `npm run build`. All but life, exchange, shared and phone need Java 21 and
# the Firebase CLI, for a local database; life-database needs Docker too. phone needs Java 17 or later and the Android SDK.
# check-agent.sh <life|pm|home|otto|otto-kiosk|exchange|life-database|shared|phone>
set -eu
case "$1" in
  life) for t in lint test; do npm --prefix agents/life run "$t"; done ;;
  pm) for t in lint test test:rules test:operations; do npm --prefix agents/pm/functions run "$t"; done ;;
  home)
    for t in lint test test:emulator; do npm --prefix agents/home/functions run "$t"; done
    (cd agents/home/analysis && python3 -m unittest) ;;
  otto)
    for t in lint test test:rules test:integration; do npm --prefix agents/otto/functions run "$t"; done
    npm --prefix agents/otto/kiosk run verify
    (cd agents/otto/pi && python3 -m unittest)
    if command -v sshd >/dev/null; then PATH=$PATH:/usr/sbin bash agents/otto/scripts/test/ssh-policy.test.sh; else echo 'Skipped: the kiosk computer'"'"'s SSH settings need sshd'; fi ;;
  otto-kiosk) npm --prefix agents/otto/kiosk run verify ;;
  exchange) npm --prefix agents/exchange test -w functions ;;
  shared) npm --prefix agents/life test -- test/swarm-contract.test.ts test/self-lookup.test.ts test/scheduled-jobs.test.ts test/one-clock.test.ts ;; # read every agent's code
  phone)
    cd phone
    [ -f local.properties ] || cp local.properties.example local.properties # invented settings; git ignores the copy
    ./gradlew --no-daemon :app:assembleDebug :app:testDebugUnitTest ;;
  life-database)
    docker build -q -t rupert-life-compute:local agents/life/sandbox
    for f in profile analysis tick wake summaries ingestion exchange chat contact rules status judges; do
      firebase emulators:exec --only firestore --project demo-rupert-local "node --test agents/life/test/$f-emulator.cjs"
    done ;;
  *) echo "Unknown agent: $1" >&2; exit 2 ;;
esac
