#!/bin/sh
# drop_gateway_option.sh UNIT LABEL OPTION...
#
# Take options off a gateway instance that runs on command-line options (the bedroom's
# rupert-gateway): the opposite of add_gateway_option.sh. Run on the Pi as root
# (sudo -n sh -s -- UNIT LABEL OPTION... < this file).
#
#   sh drop_gateway_option.sh rupert-gateway life-feed --rupertlife-config --rupertlife-cache
#
# Each drop-in of such an instance repeats the whole ExecStart, so an option taken off the last one
# only would come back with the undo of any later change. It is taken off every one of them, the
# unit file included, each option with its value. An option is named by itself (--name); one that
# is not on the command that wins now is refused, nothing changed.
#
# The files as they were go to /var/backups/UNIT-drop-LABEL-STAMP with a restore.sh. The instance is
# restarted, and the change undone by itself if the gateway does not come up listening.
# Private files an option named are left where they are: remove them by hand once this is kept.
# For tests: ROOT (a directory standing for /) and SYSTEMCTL/JOURNALCTL (commands to run instead).
set -eu
fail() { echo "drop_gateway_option: $*" >&2; exit 1; }
[ $# -ge 3 ] || fail "usage: drop_gateway_option.sh UNIT LABEL OPTION..."
unit=$1; label=$2; shift 2
case "$unit" in rupert-gateway|rupert-gateway-[a-z]*) ;; *) fail "not a gateway unit: $unit" ;; esac
case "$label" in *[!a-z0-9-]*|'') fail "the label is lower-case letters, digits and hyphens" ;; esac
for word in "$@"; do
  case "$word" in --*[!a-z-]*|--) fail "an option is --name, without its value" ;; --[a-z]*) ;; *) fail "an option is --name, without its value" ;; esac
done
root=${ROOT:-}
systemctl=${SYSTEMCTL:-systemctl}
journalctl=${JOURNALCTL:-journalctl}
units=$root/etc/systemd/system
main=$units/$unit.service
[ -f "$main" ] || fail "no such unit file: $unit.service"

# The files with a start command, and the one that wins now (the last).
set -- "$@" --
for file in "$main" "$units/$unit.service.d"/*.conf; do
  [ -f "$file" ] && grep -q '^ExecStart=.' "$file" || continue
  case "$(grep '^ExecStart=.' "$file")" in *\\) fail "a start command continues over lines in $file: edit it by hand" ;; esac
  set -- "$@" "$file"; winner=$file
done
[ -n "${winner:-}" ] || fail "no start command found for $unit"
current=$(grep '^ExecStart=.' "$winner" | tail -n 1)
drop=
while [ "$1" != -- ]; do
  case " $current " in *" $1 "*) ;; *) fail "$1 is not on $unit" ;; esac
  drop="$drop $1"; shift
done
shift   # what is left is the files

backup=$root/var/backups/$unit-drop-$label-$(date -u +%Y%m%dT%H%M%SZ)
mkdir -p "$root/var/backups"
mkdir -m 700 "$backup" || fail "cannot make the backup"
{
  echo '#!/bin/sh'
  echo 'set -eu'
  echo 'cd "$(dirname "$0")"'
  for file in "$@"; do
    name=${file#"$units"/}
    mkdir -p "$backup/$(dirname "$name")"
    cp -p "$file" "$backup/$name"
    echo "cp -p '$name' '$file'"
  done
  echo "$systemctl daemon-reload"
  echo "$systemctl restart $unit"
} > "$backup/restore.sh"

# An option goes with the word after it, unless that word is itself an option (a switch).
for file in "$@"; do
  awk -v drop="$drop " '
    /^ExecStart=./ {
      n = split($0, word, " "); line = word[1]
      for (i = 2; i <= n; i++) {
        if (index(drop, " " word[i] " ")) { if (i < n && word[i + 1] !~ /^--/) i++; continue }
        line = line " " word[i]
      }
      print line; next
    }
    { print }' "$backup/${file#"$units"/}" > "$backup/new"
  cat "$backup/new" > "$file"      # in place: the file keeps its owner and mode
done
rm -f "$backup/new"

undo() { sh "$backup/restore.sh" || true; }
since=$(date '+%Y-%m-%d %H:%M:%S')
$systemctl daemon-reload
if ! $systemctl restart "$unit"; then undo; fail "the unit did not restart: undone"; fi
# Up to 30 s for the gateway to say it listens.
tries=0
until $journalctl -u "$unit" --since "$since" --no-pager 2>/dev/null | grep -q gateway_listening; do
  tries=$((tries + 1))
  if [ "$tries" -ge 15 ] || ! $systemctl is-active --quiet "$unit"; then
    undo; fail "the gateway did not come up listening without$drop: undone"
  fi
  sleep "${WAIT:-2}"
done
echo "KEPT: $unit now runs without:$drop"
echo "Undo: sudo sh ${backup#"$root"}/restore.sh"
