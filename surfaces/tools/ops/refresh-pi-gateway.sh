#!/bin/sh
# Put the gateway code of one committed revision on the Pi, from the Mac:
#
#     sh tools/ops/refresh-pi-gateway.sh REV [FILE...]
#
# FILE is a path under gateway/ (protocol_validators.py is the generated one). With none, every
# file the Pi has under /opt/rupert-gateway that this repository also has is compared and only the
# ones that differ are sent, with those this revision installs and the Pi does not have yet. Nothing is taken from the working tree. refresh_gateway.sh does the
# rest on the Pi: a backup, all room gateways watched for 30 seconds, and a rollback unless every
# one stays up. Undo later: sudo sh /opt/rupert-gateway/before-refresh-gw-REV/restore.sh
# With --check instead of REV: say what differs from HEAD and change nothing.
set -eu
check=no; [ "${1:-}" = --check ] && { check=yes; shift; set -- HEAD "$@"; }
[ $# -ge 1 ] || { sed -n 2,13p "$0" | sed 's/^# \{0,1\}//'; exit 2; }
# This folder, whether it is a repository or a folder of one.
cd "$(dirname "$0")/../.."
. tools/ops/the-pi.sh
L=$(git rev-parse --short "$1"); shift
source_of() { case $1 in protocol_validators.py) echo protocol/schemas/generated/protocol_validators.py ;; home_data_topics.py) echo protocol/home-data/validate.py ;; groceries_house.py) echo protocol/groceries/validate.py ;; *) echo "gateway/$1" ;; esac; }
S=$(mktemp -d); trap 'rm -rf "$S"' EXIT
if [ $# = 0 ]; then
  ssh -o BatchMode=yes "$P" 'cd /opt/rupert-gateway && sudo -n find . -path "./before-*" -prune -o -type f \( -name "*.py" -o -name launch-table.json \) -print | sed "s|^\./||" | xargs sudo -n sha256sum' > "$S/pi"
  while read -r sum f; do
    src=$(source_of "$f")
    git cat-file -e "$L:./$src" 2>/dev/null || { echo "only on the Pi: $f"; continue; }
    [ "$(git show "$L:./$src" | shasum -a 256 | cut -d' ' -f1)" = "$sum" ] || set -- "$@" "$f"
  done < "$S/pi"
  # A file this revision installs that the Pi does not have yet (refresh_gateway.sh knows them all).
  git show "$L:./gateway/home-assistant/refresh_gateway.sh" > "$S/refresh_gateway.sh"
  for f in $(sed -n 's/^known="\(.*\)"$/\1/p' "$S/refresh_gateway.sh") $(git ls-tree --name-only "$L" gateway/ | sed -n 's|^gateway/\(catalogue_[a-z0-9_]*\.py\)$|\1|p'); do
    grep -q "  $f\$" "$S/pi" || set -- "$@" "$f"
  done
fi
[ $# -gt 0 ] || { echo "the Pi runs the gateway code of $L"; exit 0; }
echo "different from $L: $*"
[ $check = no ] || exit 1
# The Pi tries the staged code before it replaces anything, and a staged capabilities/ is then the
# whole package: so all of it goes when any of it does. What is the same there is left as it is.
case " $*" in *" capabilities/"*)
  for f in $(git ls-tree --name-only "$L" gateway/capabilities/ | sed -n 's|^gateway/\(capabilities/.*\.py\)$|\1|p'); do
    case " $* " in *" $f "*) ;; *) set -- "$@" "$f" ;; esac
  done ;;
esac
for f in "$@"; do mkdir -p "$S/stage/$(dirname "$f")"; git show "$L:./$(source_of "$f")" > "$S/stage/$f"; done
(cd "$S/stage" && shasum -a 256 "$@" > SHA256SUMS)
git show "$L:./gateway/home-assistant/refresh_gateway.sh" > "$S/refresh_gateway.sh"
COPYFILE_DISABLE=1 tar -C "$S" -cf - stage refresh_gateway.sh | ssh -o BatchMode=yes "$P" "d=\$(mktemp -d) && tar -C \$d -xf - && { sudo -n sh \$d/refresh_gateway.sh \$d/stage gw-$L; r=\$?; rm -rf \$d; exit \$r; }"
