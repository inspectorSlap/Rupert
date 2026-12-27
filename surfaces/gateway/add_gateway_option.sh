#!/bin/sh
# add_gateway_option.sh UNIT LABEL OPTION...
#
# One more option on a gateway instance that still runs on command-line options (the bedroom's
# rupert-gateway): a new systemd drop-in that repeats the instance's current start command with
# OPTION... added, the instance restarted, and the change undone by itself if the gateway does
# not come up listening. Run on the Pi as root (sudo -n sh -s -- UNIT LABEL OPTION... < this file).
#
#   sh add_gateway_option.sh rupert-gateway tv-direct-power --tv-direct-power
#
# Each drop-in of such an instance repeats the whole ExecStart, so the last name wins: the new
# file is named one "z" deeper than the deepest there (zzzzzzz-LABEL.conf). The current command
# is read from the drop-in that wins now (the unit file itself where there is none). Options are
# words without spaces or quotes; an option already on the command is refused, nothing changed.
#
# Undo: remove the drop-in it names, `systemctl daemon-reload`, restart the unit (printed).
# For tests: ROOT (a directory standing for /) and SYSTEMCTL/JOURNALCTL (commands to run instead).
set -eu
fail() { echo "add_gateway_option: $*" >&2; exit 1; }
[ $# -ge 3 ] || fail "usage: add_gateway_option.sh UNIT LABEL OPTION..."
unit=$1; label=$2; shift 2
case "$unit" in rupert-gateway|rupert-gateway-[a-z]*) ;; *) fail "not a gateway unit: $unit" ;; esac
case "$label" in *[!a-z0-9-]*|'') fail "the label is lower-case letters, digits and hyphens" ;; esac
for word in "$@"; do
  case "$word" in *[!A-Za-z0-9_./=,:-]*|'') fail "an option is one plain word (no spaces or quotes)" ;; esac
done
root=${ROOT:-}
systemctl=${SYSTEMCTL:-systemctl}
journalctl=${JOURNALCTL:-journalctl}
dir=$root/etc/systemd/system/$unit.service.d
main=$root/etc/systemd/system/$unit.service
[ -f "$main" ] || fail "no such unit file: $unit.service"

# The start command that wins now: the last ExecStart= with a command, in the last drop-in that has one.
source=$main
if [ -d "$dir" ]; then
  for file in "$dir"/*.conf; do
    [ -f "$file" ] || continue
    if grep -q '^ExecStart=.' "$file"; then source=$file; fi
  done
fi
current=$(grep '^ExecStart=.' "$source" | tail -n 1 | sed 's/^ExecStart=//')
[ -n "$current" ] || fail "no start command found in $source"
case "$current" in *\\) fail "the start command continues over lines: edit it by hand" ;; esac
for word in "$@"; do
  case "$word" in --*) case " $current " in *" $word "*) fail "$word is already on $unit" ;; esac ;; esac
done

# One "z" deeper than the deepest drop-in name there.
deepest=
if [ -d "$dir" ]; then
  for file in "$dir"/*.conf; do
    [ -f "$file" ] || continue
    zs=$(basename "$file" | sed 's/^\(z*\).*/\1/')
    [ ${#zs} -gt ${#deepest} ] && deepest=$zs
  done
fi
new=$dir/z$deepest-$label.conf
[ -e "$new" ] && fail "$new already exists"
mkdir -p "$dir"
umask 022
{
  echo "# Added $(date -u +%Y-%m-%dT%H:%M:%SZ) by add_gateway_option.sh ($label): the command of $(basename "$source") plus: $*"
  echo "[Service]"
  echo "ExecStart="
  echo "ExecStart=$current $*"
} > "$new"

undo() {
  rm -f "$new"
  $systemctl daemon-reload
  $systemctl restart "$unit" || true
}
since=$(date '+%Y-%m-%d %H:%M:%S')
$systemctl daemon-reload
if ! $systemctl restart "$unit"; then undo; fail "the unit did not restart: undone"; fi
# Up to 30 s for the gateway to say it listens (the whole journal since the restart: other lines
# come before and after it).
tries=0
until $journalctl -u "$unit" --since "$since" --no-pager 2>/dev/null | grep -q gateway_listening; do
  tries=$((tries + 1))
  if [ "$tries" -ge 15 ] || ! $systemctl is-active --quiet "$unit"; then
    undo; fail "the gateway did not come up listening with $*: undone"
  fi
  sleep 2
done
echo "KEPT: $unit now runs with: $*"
echo "Drop-in: ${new#"$root"}"
echo "Undo: rm ${new#"$root"} && systemctl daemon-reload && systemctl restart $unit"
