#!/bin/sh
# Collect the Home Assistant long-lived tokens for the gateways, one silent prompt each, into
# owner-only files under artifacts/private/home-assistant-tokens/ (git-ignored). Nothing is echoed,
# logged or sent anywhere; a later deploy step pipes each file to the Pi.
#
#   sh tools/deploy/collect-ha-tokens.sh            all four
#   sh tools/deploy/collect-ha-tokens.sh kitchen    just one again, or a new room's (its room word)
set -eu
repo=$(cd "$(dirname "$0")/../.." && pwd)
main=$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir 2>/dev/null | sed 's#/.git$##')
if [ -n "$main" ]; then main=$main/$(git -C "$repo" rev-parse --show-prefix); else main=$repo; fi
dir="$main/artifacts/private/home-assistant-tokens"
umask 077
mkdir -p "$dir"
chmod 700 "$dir"

names=${*:-bedroom familyroom kitchen doorbell}
for name in $names; do
  case "$name" in
    bedroom|familyroom|kitchen) who='Rupert gateways (not admin)';;
    doorbell) who='Rupert doorbell (admin)';;
    *[!a-z]*|'') echo "a token's name is a room word (lower-case letters): $name"; exit 2;;
    *) who='Rupert gateways (not admin)';;      # another room's own token
  esac
  while :; do
    printf 'Paste the "%s" token from %s, then press Return (nothing will show): ' "$name" "$who"
    stty -echo 2>/dev/null || true
    IFS= read -r token || token=
    stty echo 2>/dev/null || true
    echo
    token=$(printf '%s' "$token" | tr -d '[:space:]')
    if printf '%s' "$token" | grep -Eq '^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$' && [ ${#token} -ge 100 ]; then
      printf '%s\n' "$token" > "$dir/$name.token"
      chmod 600 "$dir/$name.token"
      echo "  saved $name (${#token} characters)"
      break
    fi
    echo "  that doesn't look like a Home Assistant token; copy it again and paste it here"
  done
done
echo "Done. The tokens are in."
