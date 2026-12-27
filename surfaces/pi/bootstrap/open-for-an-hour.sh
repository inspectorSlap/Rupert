#!/bin/sh
# Let this Pi's own account use sudo without a password for ONE HOUR, so that the scripts on your
# computer can finish a tablet's setup or an update. Raspberry Pi OS asks for a password since April
# 2026, and a script has nobody to type it. It ends by itself: the time is in the rule, and sudo
# checks it.
#
#   sudo sh open-for-an-hour.sh           open it, for the account that runs sudo
#   sudo sh open-for-an-hour.sh --close   close it now
#
# While it is open, whoever can sign in to that account can do anything on this Pi.
set -eu
rule=${RUPERT_SUDOERS_DIR:-/etc/sudoers.d}/zz-rupert-one-hour
[ "$(id -u)" = 0 ] || { echo 'run it with sudo' >&2; exit 2; }
case "${1:-}" in
  --close) rm -f "$rule"; echo 'closed'; exit 0 ;;
  '') ;;
  *) echo 'usage: sudo sh open-for-an-hour.sh [--close]' >&2; exit 2 ;;
esac
who=${SUDO_USER:-}
case "$who" in ''|root|*[!a-z0-9_-]*) echo 'run it with sudo from the account your computer signs in to' >&2; exit 2 ;; esac
until=$(date -u -d "@$(($(date +%s) + 3600))" +%Y%m%d%H%M%SZ)
new=$(mktemp); trap 'rm -f "$new"' EXIT
printf '%s ALL=(root) NOTAFTER=%s NOPASSWD: ALL\n' "$who" "$until" > "$new"
visudo -cqf "$new" || { echo 'sudo here does not take a rule with an end time: nothing was changed' >&2; exit 1; }
install -m 440 "$new" "$rule"
echo "open for $who for one hour; to close it sooner: sudo sh $0 --close"
