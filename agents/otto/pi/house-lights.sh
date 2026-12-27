#!/usr/bin/env bash
# The room's lights through a house system (Rupert's house gateway), instead of the bulb maker's cloud. Run on the kiosk's
# computer. README.md, "Lights through the house", has the steps.
#
#   sudo ./house-lights.sh pair HOST PORT SERVER_NAME DEVICE CA_FILE   # this computer's own new key, kept here
#   sudo ./house-lights.sh key | …                                     # the key, into a pipe, for the house to take
#   sudo ./house-lights.sh on                                          # try it, then start it now and at every boot
#   sudo ./house-lights.sh check                                       # say whether it is connected; sends no light anything
#   sudo ./house-lights.sh off                                         # stop and remove it; the key stays
#   sudo ./house-lights.sh forget                                      # off, and the key goes too
set -euo pipefail
umask 077

ROOT="${OTTO_ROOT:-}"            # tests only
HERE="$(cd "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
SETTINGS="$ROOT/etc/otto/house-lights"
PROGRAM="$ROOT/usr/local/lib/otto/house-lights.py"
UNIT="$ROOT/etc/systemd/system/house-lights.service"
POLICY="$ROOT/etc/chromium/policies/managed/otto-house-lights.json"
die() { echo "$*" >&2; exit 1; }

[ -n "$ROOT" ] || [ "$(id -u)" = 0 ] || die 'Run this with sudo.'

# The kiosk page's own address, without a path: the one page the helper answers.
page() {
  local url
  url="$(sed -n 's/^OTTO_URL=//p' "$ROOT/etc/otto/kiosk.env")"
  [[ "$url" =~ ^https://[A-Za-z0-9.-]+(:[0-9]+)? ]] || die 'No OTTO_URL in /etc/otto/kiosk.env: run provision-otto.sh first.'
  echo "${BASH_REMATCH[0]}"
}
paired() { [ -f "$SETTINGS/settings.json" ] || die 'Not paired yet: run pair first.'; }
off() {
  systemctl disable --now house-lights.service 2>/dev/null || true
  rm -f "$UNIT" "$POLICY" "$PROGRAM"
  systemctl daemon-reload
}

case "${1:-}" in
  pair)
    [ $# = 6 ] || die 'usage: house-lights.sh pair HOST PORT SERVER_NAME DEVICE CA_FILE'
    [ ! -e "$SETTINGS/settings.json" ] || die 'Already paired. To start over, run forget first, and take the old key out of the house.'
    origin="$(page)"
    grep -q 'BEGIN CERTIFICATE' "$6" && ! grep -q 'PRIVATE KEY' "$6" || die "The house's certificate should be a .pem file, with no private key in it."
    install -d -m 700 "$SETTINGS"
    install -m 600 "$6" "$SETTINGS/ca.pem"
    python3 - "$SETTINGS/settings.json" "$2" "$3" "$4" "$5" "$origin" <<'PY'
import json, os, secrets, sys
path, host, port, name, device, origin = sys.argv[1:]
with os.fdopen(os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600), 'w') as f:
    json.dump({'host': host, 'port': int(port), 'server_name': name, 'ca': 'ca.pem', 'device_id': device,
               'token': secrets.token_urlsafe(32), 'origin': origin}, f, indent=2)
PY
    echo "Paired. This computer has a key of its own as $5. Give it to the house with: sudo $0 key | …" ;;
  key)
    paired
    [ ! -t 1 ] || die 'The key goes into a pipe, never onto a screen.'
    python3 -c 'import json, sys; print(json.load(open(sys.argv[1]))["token"])' "$SETTINGS/settings.json" ;;
  check)
    paired
    if systemctl is-active --quiet house-lights.service; then
      python3 - "$SETTINGS/settings.json" <<'PY'
import json, sys, urllib.request
origin = json.load(open(sys.argv[1]))['origin']
with urllib.request.urlopen(urllib.request.Request('http://127.0.0.1:4917/lights', headers={'Origin': origin}), timeout=5) as r:
    told = json.load(r)
print('%s: %d bulbs, %d there now; scenes: %s' % ('CONNECTED' if told['connected'] else 'NOT CONNECTED', len(told['bulbs']),
      sum(b['available'] for b in told['bulbs']), ', '.join(s['id'] for s in told['scenes']) or 'none'))
sys.exit(not told['connected'])
PY
    else
      python3 -I "$HERE/house-lights.py" check "$SETTINGS/settings.json"
    fi ;;
  on)
    paired
    origin="$(page)"
    systemctl stop house-lights.service 2>/dev/null || true
    python3 -I "$HERE/house-lights.py" check "$SETTINGS/settings.json" || die 'Nothing was changed.'
    install -d -m 755 "$(dirname "$PROGRAM")" "$(dirname "$UNIT")" "$(dirname "$POLICY")"
    install -m 755 "$HERE/house-lights.py" "$PROGRAM"
    install -m 644 "$HERE/house-lights.service" "$UNIT"
    # Chromium asks before a web page may reach a program on its own computer, and nobody can answer on a kiosk.
    printf '{ "LoopbackNetworkAllowedForUrls": ["%s"] }\n' "$origin" > "$POLICY"
    chmod 644 "$POLICY"
    systemctl daemon-reload
    systemctl enable house-lights.service
    systemctl restart house-lights.service      # the check's session is over by now
    echo 'On. It starts with the computer. Turn it off again with: sudo ./house-lights.sh off' ;;
  off) off; echo 'Off, and out of the way. The key is still here.' ;;
  forget) off; rm -rf "$SETTINGS"; echo "Off, and this computer's key is gone. Take it out of the house too." ;;
  *) sed -n '2,12s/^# \{0,1\}//p' "${BASH_SOURCE[0]}"; exit 2 ;;
esac
