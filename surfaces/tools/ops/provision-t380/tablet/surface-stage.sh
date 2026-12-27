#!/bin/sh
# rupert-provision: surface-stage
# Phase 7, run as root. Makes the stage install-unit.sh takes, in
# /var/lib/rupert-provision/stage-ROOM (root only): the reviewed surface files staged in the
# image (/var/lib/rupert-surface-stage), each replaced by a newer copy from OVERLAY when one is
# given (a directory unpacked by surface-bundle.sh); this unit's OWN new gateway credential
# client.json; its unit manifest unit.json; and a SHA256SUMS over all of them. Every file is
# checked against the SHA256SUMS it came with before it is used.
# The token is made here, on the tablet, from the kernel's random source; it is never printed
# and never leaves the tablet except through the enrolment pipe to the gateway host. A second
# run keeps the credential it made the first time.
# Arguments: ROOM DEVICE_ID HOST PORT SERVER_NAME RENDER FEATURES(comma list or -) SOURCE [OVERLAY|- [SURFACE]]
# OVERLAY may be several directories, separated by spaces; a later one's files win.
# SURFACE is the layout that draws the room, when it is not the one of the room's own name.
# Undo: rm -r /var/lib/rupert-provision/stage-ROOM (nothing is installed by this script).
set -eu
room=$1 device=$2 host=$3 port=$4 server=$5 render=$6 features=$7 src=$8 overlay=${9:-} surface=${10:-$1}
[ "$overlay" != - ] || overlay=
case "$surface" in ''|*[!a-z]*) echo "stage=bad-surface"; exit 2 ;; esac
case "$room" in ''|*[!a-z]*) echo "stage=bad-room"; exit 2 ;; esac
stage=/var/lib/rupert-provision/stage-$room
install -d -m 700 /var/lib/rupert-provision
for d in "$src" $overlay; do
  (cd "$d" && sha256sum -c SHA256SUMS >/dev/null 2>&1) || { echo "stage=does-not-verify:$(basename "$d")"; exit 1; }
  [ ! -e "$d/client.json" ] || { echo "stage=source-carries-a-credential"; exit 1; }
done
umask 077
install -d -m 700 "$stage"
for d in "$src" $overlay; do
  for f in $(cut -c67- "$d/SHA256SUMS"); do
    case "$f" in client.json|unit.json|SHA256SUMS|*/*) continue ;; esac
    install -m 600 "$d/$f" "$stage/$f"
  done
done
# what install-unit.sh requires, and a session.sh that reads the unit manifest
for f in rupert-surface session.sh unit.py watchdog.py power.py restore-login.sh status.sh greetd.toml startup.json power.json ca.pem rupert-surface-watchdog.service rupert-surface-power.service install-unit.sh accept-unit.sh; do
  [ -f "$stage/$f" ] || { echo "stage=lacks-$f"; echo "hint=the image's stage predates the unit manifest; give --bundle with the current appliance files"; exit 1; }
done
grep -q "^ *if unit=.*/opt/rupert-surface/unit.py session /etc/rupert-surface/unit.json" "$stage/session.sh" || { echo "stage=session-does-not-read-unit-json"; echo "hint=give --bundle with the current session.sh"; exit 1; }
# An image made before there was a Pi has a note in the certificate's place, not a certificate.
grep -q '^-----BEGIN CERTIFICATE-----' "$stage/ca.pem" || { echo "stage=no-gateway-certificate"; echo "hint=name the Pi's certificate as ca_file under this room in the configuration"; exit 1; }
chmod 755 "$stage/rupert-surface" "$stage/install-unit.sh" "$stage/accept-unit.sh"
if [ -f "$stage/client.json" ]; then
  echo "credential=kept"
else
  python3 - "$stage/client.json" "$device" "$host" "$port" "$server" <<'PY'
import json, os, secrets, sys
path, device, host, port, server = sys.argv[1:]
token = secrets.token_urlsafe(32)
assert len(token) == 43
fd = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_EXCL, 0o600)
with os.fdopen(fd, 'w') as f:
    json.dump({'ca_file': '/etc/rupert-surface/ca.pem', 'device_id': device, 'host': host,
               'port': int(port), 'server_name': server, 'token': token}, f)
    f.write('\n')
PY
  echo "credential=created"
fi
# The room's screen orientation is its pack's, as the staged runtime says (--orientations);
# Left out (portrait, the panel's own way up) when the runtime or the staged unit.py cannot say:
# an older unit.py refuses the key.
orientation=-
if o=$(QT_QPA_PLATFORM=offscreen timeout 20 "$stage/rupert-surface" --orientations 2>/dev/null) \
   && p=$(printf '%s\n' "$o" | /usr/bin/python3 "$stage/unit.py" orientation-of "$surface" 2>/dev/null); then
  orientation=$p
fi
python3 - "$stage/unit.json" "$surface" "$render" "$host" "$port" "$server" "$features" "$orientation" <<'PY'
import json, sys
path, room, render, host, port, server, features, orientation = sys.argv[1:]
feats = [] if features == '-' else features.split(',')
held = {} if orientation == '-' else {'orientation': orientation}
with open(path, 'w') as f:
    json.dump({'version': 1, 'surface': room, 'render': render, **held,
               'gateway': {'host': host, 'port': int(port), 'server_name': server},
               'features': feats}, f, indent=1)
    f.write('\n')
PY
/usr/bin/python3 "$stage/unit.py" check "$stage/unit.json" >/dev/null || { echo "stage=unit-manifest-refused"; exit 1; }
/usr/bin/python3 "$stage/unit.py" client-matches "$stage/client.json" "$stage/unit.json" || { echo "stage=credential-not-for-this-gateway"; exit 1; }
(cd "$stage" && rm -f SHA256SUMS && ls | grep -v '^SHA256SUMS' | xargs sha256sum > SHA256SUMS.new \
  && mv SHA256SUMS.new SHA256SUMS && sha256sum -c SHA256SUMS >/dev/null 2>&1) || { echo "stage=does-not-verify"; exit 1; }
echo "stage=ready"
echo "stage_files=$(wc -l < "$stage/SHA256SUMS")"
echo "unit_summary=$(/usr/bin/python3 "$stage/unit.py" summary "$stage/unit.json")"
