#!/bin/sh
# Fresh install of the surface appliance on ONE tablet that has never had it.
# Run as root on the tablet: sh install-unit.sh STAGE
#
# Unlike install.sh and the upgrade-*.sh chain (which brought the first SM-T385 to its
# present state step by step), this installs the present state in one step on a new unit of
# a listed model. It refuses a tablet that already has /opt/rupert-surface.
#
# STAGE must hold, with a SHA256SUMS covering every file:
#   rupert-surface session.sh unit.py watchdog.py power.py restore-login.sh status.sh
#   greetd.toml startup.json power.json ca.pem client.json
#   rupert-surface-watchdog.service rupert-surface-power.service
# and the unit's room, either
#   unit.json: its unit manifest (unit.py; the surface, renderer, gateway and features), or
#   words: one line "surface render tv lightgroups" values, e.g. "bedroom software enabled enabled",
#          turned into the same manifest, with the gateway taken from client.json.
# The tablet gets /etc/rupert-surface/unit.json, not one-word files. client.json is this unit's
# OWN gateway credential. It is never another tablet's, and never part of a manifest.
#
# Before anything is replaced it arms a 10-minute rescue that restores the normal login.
# accept-unit.sh disarms it once the surface is seen running. Nothing here touches firmware,
# boot files, the charger or another tablet.
set -eu
stage=${1:?staging directory required}
test "$(id -u)" = 0
case "$(tr -d '\000' </proc/device-tree/model)" in
 'Samsung Galaxy Tab A 8.0 (2017) LTE (SM-T385)'|'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)') ;;
 *) echo 'install-unit: this model is not listed' >&2; exit 1 ;;
esac
test ! -e /opt/rupert-surface || { echo 'install-unit: /opt/rupert-surface exists; this is not a fresh unit' >&2; exit 1; }
test ! -e /etc/rupert-surface || { echo 'install-unit: /etc/rupert-surface exists; this is not a fresh unit' >&2; exit 1; }
test ! -e /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf

# ---- the staged files are exactly the reviewed ones
( cd "$stage" && sha256sum -c SHA256SUMS >/dev/null ) || { echo 'install-unit: staged files do not match SHA256SUMS' >&2; exit 1; }
room=words; if [ -e "$stage/unit.json" ]; then room=unit.json; fi
for f in rupert-surface session.sh unit.py watchdog.py power.py restore-login.sh status.sh greetd.toml startup.json power.json ca.pem client.json rupert-surface-watchdog.service rupert-surface-power.service $room; do
 test -f "$stage/$f" || { echo "install-unit: $f missing from the stage" >&2; exit 1; }
 grep -q " [*]\{0,1\}$f\$" "$stage/SHA256SUMS" || { echo "install-unit: $f is not covered by SHA256SUMS" >&2; exit 1; }
done
grep -q "^ *if unit=.*/opt/rupert-surface/unit.py session /etc/rupert-surface/unit.json" "$stage/session.sh" || { echo 'install-unit: the staged session.sh does not read unit.json' >&2; exit 1; }
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
if [ "$room" = words ]; then
 # A last line without a newline is still read.
 read -r surface render tv lightgroups < "$stage/words" || [ -n "${lightgroups:-}" ] || { echo 'install-unit: words needs four values' >&2; exit 1; }
 case "$surface" in ''|*[!a-z]*) echo 'install-unit: surface word' >&2; exit 1 ;; esac
 case "$render" in software|opengl) ;; *) echo 'install-unit: render word' >&2; exit 1 ;; esac
 case "$tv" in enabled|disabled) ;; *) echo 'install-unit: tv word' >&2; exit 1 ;; esac
 case "$lightgroups" in enabled|disabled) ;; *) echo 'install-unit: lightgroups word' >&2; exit 1 ;; esac
 mkdir "$work/words"
 printf '%s\n' "$surface" > "$work/words/surface"; printf '%s\n' "$render" > "$work/words/render"
 if [ "$tv" = enabled ]; then echo enabled > "$work/words/tv"; fi
 if [ "$lightgroups" = enabled ]; then echo enabled > "$work/words/lightgroups"; fi
 /usr/bin/python3 "$stage/unit.py" from-words "$work/words" "$stage/client.json" > "$work/unit.json" || { echo 'install-unit: client.json' >&2; exit 1; }
else
 cp "$stage/unit.json" "$work/unit.json"
fi
/usr/bin/python3 "$stage/unit.py" check "$work/unit.json" >/dev/null || { echo 'install-unit: the unit manifest' >&2; exit 1; }
[ -n "$(/usr/bin/python3 "$stage/unit.py" get "$work/unit.json" surface)" ] || { echo 'install-unit: the unit manifest names no surface' >&2; exit 1; }
if [ -n "$(/usr/bin/python3 "$stage/unit.py" get "$work/unit.json" gateway)" ]; then
 /usr/bin/python3 "$stage/unit.py" client-matches "$stage/client.json" "$work/unit.json" || { echo 'install-unit: client.json is not for the gateway the manifest names' >&2; exit 1; }
fi

# ---- what the appliance needs is already on the tablet
test -f /etc/phrog/greetd-config.toml
test -x /usr/bin/python3
getent passwd greetd >/dev/null
command -v swayidle >/dev/null || { echo 'install-unit: swayidle is not installed' >&2; exit 1; }
command -v wlopm >/dev/null || { echo 'install-unit: wlopm is not installed' >&2; exit 1; }
test -d /sys/class/backlight/1a94000.dsi.0 || { echo 'install-unit: the backlight the power policy drives is not here' >&2; exit 1; }
chmod 755 "$stage/rupert-surface"
if ldd "$stage/rupert-surface" 2>&1 | grep -q 'not found'; then
 echo 'install-unit: the runtime has unresolved libraries on this tablet:' >&2
 ldd "$stage/rupert-surface" 2>&1 | grep 'not found' >&2; exit 1
fi
# A runtime that can say what it carries must carry this unit's room and features.
if supported=$(QT_QPA_PLATFORM=offscreen timeout 20 "$stage/rupert-surface" --features 2>/dev/null) \
   && bundled=$(QT_QPA_PLATFORM=offscreen timeout 20 "$stage/rupert-surface" --surfaces 2>/dev/null); then
 /usr/bin/python3 "$stage/unit.py" check "$work/unit.json" --supported "$supported" --surfaces "$bundled" >/dev/null || { echo 'install-unit: the runtime does not carry this unit' >&2; exit 1; }
fi
# A runtime that can say which way up each pack is: the manifest's orientation is its pack's.
if orients=$(QT_QPA_PLATFORM=offscreen timeout 20 "$stage/rupert-surface" --orientations 2>/dev/null) \
   && /usr/bin/python3 "$stage/unit.py" orientation-of "$(/usr/bin/python3 "$stage/unit.py" get "$work/unit.json" surface)" >/dev/null 2>&1 <<EOF
$orients
EOF
then
 /usr/bin/python3 "$stage/unit.py" check "$work/unit.json" --orientations "$orients" >/dev/null || { echo "install-unit: the manifest's orientation is not its pack's" >&2; exit 1; }
fi
python3 - "$stage/client.json" <<'PY'
import json,sys
c=json.load(open(sys.argv[1]))
for k in ('ca_file','device_id','host','port','server_name','token'):
    assert k in c and c[k] not in ('',None), 'client.json: '+k
assert c['ca_file']=='/etc/rupert-surface/ca.pem', 'client.json must name /etc/rupert-surface/ca.pem'
PY

# ---- the rescue is armed before anything is replaced
install -d -m 755 /opt/rupert-surface /etc/systemd/system/greetd.service.d /etc/tmpfiles.d
install -o root -g root -m 755 "$stage/restore-login.sh" /opt/rupert-surface/restore-login.sh
cat > /etc/systemd/system/rupert-surface-install-rescue.service <<'UNIT'
[Unit]
Description=Restore login if the Rupert appliance install is not accepted
[Service]
Type=oneshot
ExecStart=/opt/rupert-surface/restore-login.sh
UNIT
cat > /etc/systemd/system/rupert-surface-install-rescue.timer <<'UNIT'
[Unit]
Description=Bounded Rupert appliance installation trial
[Timer]
OnActiveSec=10min
AccuracySec=1s
Unit=rupert-surface-install-rescue.service
[Install]
WantedBy=timers.target
UNIT
systemctl daemon-reload
systemctl enable --now rupert-surface-install-rescue.timer

# ---- files
install -d -o root -g greetd -m 750 /etc/rupert-surface
install -d -o greetd -g greetd -m 700 /var/lib/rupert-surface /run/rupert-surface
for f in session.sh unit.py watchdog.py power.py status.sh; do install -o root -g root -m 755 "$stage/$f" "/opt/rupert-surface/$f"; done
install -o root -g root -m 755 "$stage/rupert-surface" /opt/rupert-surface/rupert-surface
install -o root -g root -m 644 "$stage/greetd.toml" /etc/rupert-surface/greetd.toml
install -o root -g root -m 644 "$stage/startup.json" /etc/rupert-surface/startup.json
install -o root -g root -m 644 "$stage/ca.pem" /etc/rupert-surface/ca.pem
install -o root -g root -m 600 "$stage/power.json" /etc/rupert-surface/power.json
# The application requires its configuration to be owned by its unprivileged account.
install -o greetd -g greetd -m 600 "$stage/client.json" /etc/rupert-surface/client.json
install -o root -g root -m 644 "$work/unit.json" /etc/rupert-surface/unit.json
install -o root -g root -m 644 "$stage/rupert-surface-watchdog.service" /etc/systemd/system/rupert-surface-watchdog.service
install -o root -g root -m 644 "$stage/rupert-surface-power.service" /etc/systemd/system/rupert-surface-power.service
printf 'd /run/rupert-surface 0700 greetd greetd -\n' > /etc/tmpfiles.d/rupert-surface.conf

# ---- switch the greeter to the appliance session and start
cat > /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf <<'UNIT'
[Service]
ExecStart=
ExecStart=greetd -c /etc/rupert-surface/greetd.toml
UMask=0077
UNIT
systemctl daemon-reload
systemctl show greetd -p ExecStart --value | grep -q /etc/rupert-surface/greetd.toml
systemctl enable rupert-surface-watchdog.service rupert-surface-power.service
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
rm -f /run/rupert-surface/heartbeat.json
systemctl start greetd
systemctl restart rupert-surface-watchdog.service
systemctl restart rupert-surface-power.service
echo 'install-unit: installed; the rescue restores the normal login in 10 minutes unless accept-unit.sh runs'
