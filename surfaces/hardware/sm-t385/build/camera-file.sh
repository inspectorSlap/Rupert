#!/bin/sh
# Fetch the one file this recipe needs and this repository doesn't carry: the settings that give the tablet's two cameras a
# small, fast picture. README.md beside this file says what it is, where it comes from and why it isn't here.
#
#   sh hardware/sm-t385/build/camera-file.sh
#
# hardware/own-build/build.sh runs it. It downloads once, and keeps only the exact file the tablets were built with.
set -eu
name=0015-s5k4h5-preview-mode.patch
from=https://raw.githubusercontent.com/akprof2000/samsung-t385-postmarketos/e6bca89d3f8fc306895c60b213bae740df2a4bb4/kernel/$name
sum=3c405f100499e62fd7eb5521856b94e2b26c241e52fa8a8b8d60759478c917ad
to=$(CDPATH='' cd -- "$(dirname -- "$0")" && pwd)/overlay/kernel/$name
right() { [ -f "$1" ] && [ "$(python3 -c 'import hashlib,sys; print(hashlib.sha256(open(sys.argv[1],"rb").read()).hexdigest())' "$1")" = "$sum" ]; }
if right "$to"; then exit 0; fi
[ ! -e "$to" ] || { echo "$to isn't the file this recipe was tested with. Move it away and run this again" >&2; exit 1; }
part=$to.part
trap 'rm -f "$part"' EXIT
curl -fsSL --max-time 60 -o "$part" "$from" || { echo "Could not download $from
README.md beside this script says what the file is, and how to put it there yourself" >&2; exit 1; }
right "$part" || { echo "What $from gave isn't the file this recipe was tested with, so it wasn't kept" >&2; exit 1; }
mv "$part" "$to"
echo "Fetched $name, the cameras' small-picture settings"
