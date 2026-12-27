#!/usr/bin/env bash
# Otto alone, for working on the kiosk's page: a local database with an invented week, his functions, and the page
# reloading as you edit. A bar along the bottom freezes and moves the clock. scripts/ctl.sh changes the day.
#
#   agents/otto/scripts/harness.sh         # then open http://localhost:5173
#
# Ctrl-C stops everything. It uses the Firebase emulators' own ports: 4000, 4400, 4500, 5001, 8080, 9099 and 9150.
set -euo pipefail
cd "$(dirname "$0")/.."

export FIRESTORE_EMULATOR_HOST=127.0.0.1:8080
export FIREBASE_AUTH_EMULATOR_HOST=127.0.0.1:9099
export NODE_NO_WARNINGS=1   # hush the punycode/deprecation noise from seed/ctl
LOG="$(mktemp -t otto-emu.XXXX)"

echo "▶ building functions…"
(cd functions && npm run build >/dev/null)

echo "▶ starting emulators (firestore, auth, functions) — log: $LOG"
firebase emulators:start --only firestore,auth,functions --project demo-otto >"$LOG" 2>&1 &
EMU_PID=$!
cleanup() { echo; echo "▶ stopping emulators…"; kill "$EMU_PID" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

echo -n "▶ waiting for functions to load"
for _ in $(seq 1 90); do
  if grep -q "us-central1-markDone" "$LOG" 2>/dev/null; then echo " — ready"; break; fi
  if ! kill -0 "$EMU_PID" 2>/dev/null; then echo; echo "✗ emulators exited early — see $LOG"; tail -20 "$LOG"; exit 1; fi
  echo -n "."; sleep 1
done

echo "▶ writing an invented week…"
(cd functions && npx ts-node src/scripts/seed.ts >/dev/null)
(cd functions && npx ts-node src/scripts/ottoctl.ts engine v2 >/dev/null)

cat <<'EOF'

  ✅ Ready.
     Kiosk:      http://localhost:5173
     The clock:  the bar along the bottom (freeze / step / jump to a phase),
                 or add ?t=19:30 (or ?t=2026-09-23T19:30&run=1) to the address.
     The day:    agents/otto/scripts/ctl.sh show wed
                 agents/otto/scripts/ctl.sh holiday tomorrow
                 agents/otto/scripts/ctl.sh event Dentist 15:30 60 wed
                 agents/otto/scripts/ctl.sh done shower
                 agents/otto/scripts/ctl.sh help
     (Ctrl-C stops the kiosk AND the emulators.)

EOF

echo "▶ starting kiosk…"
cd kiosk && npm run dev
