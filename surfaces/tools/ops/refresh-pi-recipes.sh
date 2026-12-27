#!/bin/sh
# Put the recipe service of one committed revision on the Pi, from the Mac (recipes/pi/install.sh):
#
#     sh tools/ops/refresh-pi-recipes.sh REV
#     sh tools/ops/refresh-pi-recipes.sh --check     # what differs from HEAD; changes nothing
#
# tools/ops/update-all.py runs both with the rest of the house. Nothing is taken from the working
# tree. The recipes themselves are never read or touched.
set -eu
check=no; [ "${1:-}" = --check ] && { check=yes; set -- HEAD; }
[ $# = 1 ] || { sed -n 2,10p "$0" | sed 's/^# \{0,1\}//'; exit 2; }
# This folder, whether it is a repository or a folder of one.
cd "$(dirname "$0")/../.."
. tools/ops/the-pi.sh
L=$(git rev-parse --short "$1")
S=$(mktemp -d); trap 'rm -rf "$S"' EXIT
mkdir "$S/stage"
git archive "$L" recipes | tar -C "$S/stage" -xf -
mv "$S/stage/recipes/pi/rupert-recipes.service" "$S/stage/recipes/pi/rupert-recipes.tmpfiles" "$S/stage/"; mv "$S/stage/recipes/pi/install.sh" "$S/"
rm -rf "$S/stage/recipes/pi" "$S/stage/recipes/README.md" "$S"/stage/recipes/test_*.py
(cd "$S/stage" && find . -type f | sed 's|^\./||' | LC_ALL=C sort | xargs shasum -a 256 > "$S/sums")
ssh -o BatchMode=yes "$P" 'cd /opt/rupert-recipes 2>/dev/null || exit 0; find recipes -type f ! -name "*.pyc" | xargs sha256sum; sha256sum < /etc/systemd/system/rupert-recipes.service | sed "s|-$|rupert-recipes.service|"; sed "s/^\(d .* rupert-recipes \)[a-z0-9_-]* -\$/\1raspberrypi -/" /etc/tmpfiles.d/rupert-recipes.conf | sha256sum | sed "s|-$|rupert-recipes.tmpfiles|"' | LC_ALL=C sort > "$S/pi"
if LC_ALL=C sort "$S/sums" | cmp -s - "$S/pi"; then echo "the Pi runs the recipe service of $L"; exit 0; fi
[ -s "$S/pi" ] || echo 'the recipe service is not on the Pi yet'
echo "different from $L: the recipe service"
[ $check = no ] || exit 1
mv "$S/sums" "$S/stage/SHA256SUMS"
COPYFILE_DISABLE=1 tar -C "$S" -cf - stage install.sh | ssh -o BatchMode=yes "$P" "d=\$(mktemp -d) && chmod 755 \$d && tar -C \$d -xf - && { sudo -n sh \$d/install.sh \$d/stage $L; r=\$?; rm -rf \$d; exit \$r; }"
