#!/bin/sh
# drop_gateway_option.sh against a made-up root, with stand-ins for systemctl and journalctl.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
work=$(mktemp -d); trap 'rm -rf "$work"' EXIT
bad() { echo "FAIL: $*" >&2; exit 1; }
cat > "$work/systemctl" <<STUB
#!/bin/sh
echo "\$*" >> "$work/calls"
case "\$1" in restart) [ ! -e "$work/restart-fails" ] ;; is-active) [ ! -e "$work/dead" ] ;; esac
STUB
printf '#!/bin/sh\n[ -e "%s/dead" ] || echo "{\\"event\\": \\"gateway_listening\\"}"\n' "$work" > "$work/journalctl"
chmod +x "$work/systemctl" "$work/journalctl"

fresh() {
  rm -rf "$work/root" "$work/calls" "$work/dead" "$work/restart-fails"
  units=$work/root/etc/systemd/system; d=$units/rupert-gateway.service.d; mkdir -p "$d"
  printf '[Unit]\nDescription=x\n[Service]\nExecStart=/usr/bin/python3 server.py --port 9443 --feed /etc/a.json --cache /var/c.json\nRestart=on-failure\n' > "$units/rupert-gateway.service"
  printf '[Service]\nExecStart=\nExecStart=/usr/bin/python3 server.py --port 9443 --feed /etc/a.json --cache /var/c.json --tv /etc/tv.json\n' > "$d/zz-tv.conf"
  printf '# why\n[Service]\nExecStart=\nExecStart=/usr/bin/python3 server.py --port 9443 --feed /etc/a.json --cache /var/c.json --tv /etc/tv.json --switch --last 1\n' > "$d/zzz-switch.conf"
  printf '[Service]\nNice=5\n' > "$d/other.conf"
  cp -R "$units" "$work/before"
}
run() { ROOT=$work/root SYSTEMCTL=$work/systemctl JOURNALCTL=$work/journalctl WAIT=0 sh "$here/drop_gateway_option.sh" "$@"; }
same() { diff -r "$work/before" "$units" >/dev/null || bad "$1: the units are not as they were"; }
reset() { rm -rf "$work/before"; fresh; }

# Off every layer, with their values; everything else exactly as it was; the undo puts all back.
reset
run rupert-gateway feed --feed --cache > "$work/out" || bad "refused"
grep -q '^KEPT' "$work/out" || bad "not kept"
grep -rq -e '--feed\|--cache\|a\.json\|c\.json' "$units" && bad "still named somewhere"
[ "$(grep '^ExecStart=.' "$d/zzz-switch.conf")" = 'ExecStart=/usr/bin/python3 server.py --port 9443 --tv /etc/tv.json --switch --last 1' ] || bad "winning command"
[ "$(grep '^ExecStart=.' "$units/rupert-gateway.service")" = 'ExecStart=/usr/bin/python3 server.py --port 9443' ] || bad "unit file command"
[ "$(grep -c '^ExecStart=' "$d/zz-tv.conf")" = 2 ] || bad "the clearing line went"
grep -q '^# why' "$d/zzz-switch.conf" && cmp -s "$d/other.conf" "$work/before/rupert-gateway.service.d/other.conf" || bad "touched another line"
sh "$work"/root/var/backups/rupert-gateway-drop-feed-*/restore.sh; same "restore"

# A switch takes no value with it.
reset
run rupert-gateway switch --switch > /dev/null
[ "$(grep '^ExecStart=.' "$d/zzz-switch.conf" | sed 's/.*tv.json //')" = '--last 1' ] || bad "a switch took the next option"

# Undone by itself: it does not listen, or does not restart.
reset; : > "$work/dead"
run rupert-gateway feed --feed > /dev/null 2>&1 && bad "kept a dead gateway"; same "dead"
reset; : > "$work/restart-fails"
run rupert-gateway feed --feed > /dev/null 2>&1 && bad "kept a failed restart"; same "failed restart"

# Refused with nothing changed and nothing restarted.
for args in "rupert-gateway feed --nothing" "rupert-gateway feed --feed --nothing" "rupert-gateway feed /etc/a.json" "rupert-gateway feed" "other feed --feed" "rupert-gateway Feed --feed"; do
  reset
  # shellcheck disable=SC2086
  run $args > /dev/null 2>&1 && bad "took: $args"
  same "$args"; [ ! -e "$work/calls" ] || bad "restarted for: $args"
done
echo "drop_gateway_option: OK"
