#!/bin/sh
# Build the runtime against Alpine edge's Qt 6.12.1, swap the bundle's tablet binary in,
# replace Qt with the exact 6.12.0 packages unit B carries, and run the runtime tests again.
# Builds use 6.12.1 (Alpine dropped 6.12.0); a tablet binary goes to a unit
# only after this passes. PACKAGES defaults to the main checkout's work/t380/appliance-packages
# (the qt6-*.apk files a unit carries; not in Git). RUPERT_BUILD_IMAGE names another Alpine, such as
# alpine:3.25, once edge's Qt has moved past the bundle's.
#
#   tools/ops/qt-cross-check.sh REVISION BUNDLE_DIR
set -eu
[ $# -eq 2 ] || { echo "usage: $0 REVISION BUNDLE_DIR" >&2; exit 2; }
rev=$1; bundle=$(cd "$2" && pwd)
repo=$(cd "$(dirname "$0")/../.." && pwd)
main=$(dirname "$(git -C "$repo" rev-parse --path-format=absolute --git-common-dir)")/$(git -C "$repo" rev-parse --show-prefix)
pk=${PACKAGES:-$main/work/t380/appliance-packages}
[ -f "$bundle/tablet/rupert-surface" ] || { echo "no tablet/rupert-surface in $bundle" >&2; exit 2; }
git -C "$repo" archive "$rev" runtime protocol/schemas/generated | docker run -i --rm --platform linux/arm64 \
  -v "$pk":/pk:ro -v "$bundle/tablet":/bundle:ro "${RUPERT_BUILD_IMAGE:-alpine:edge}" sh -euc '
apk add --no-cache -q build-base cmake samurai qt6-qtbase-dev qt6-qtdeclarative-dev python3 openssl font-dejavu
echo "build Qt: $(/usr/lib/qt6/bin/qmake -query QT_VERSION)"
mkdir /src && tar -x -C /src
cmake -S /src/runtime -B /b -G Ninja -DCMAKE_BUILD_TYPE=Release >/dev/null
cmake --build /b >/dev/null
cp /bundle/rupert-surface /b/rupert-surface
sha256sum /b/rupert-surface | cut -c1-16
apk del -q qt6-qtbase-dev qt6-qtdeclarative-dev
apk add --no-cache -q $(ls /pk/qt6-*.apk) 2>&1 | tail -3
apk info -v 2>/dev/null | grep -E "^qt6-" | sort
export QT_QPA_PLATFORM=offscreen
ctest --test-dir /b --output-on-failure
'
