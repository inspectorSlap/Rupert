#!/bin/sh
# Run in a dedicated privileged Linux container/VM, never on the tablet.
set -eu
ROOT=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUILD_ROOT=${BUILD_ROOT:-/build}
mkdir -p "$BUILD_ROOT"
sh "$ROOT/camera-file.sh"
if [ ! -d "$BUILD_ROOT/pmaports/.git" ]; then
  git clone https://gitlab.nura.eco/nura/pmaports.git "$BUILD_ROOT/pmaports"
fi
git -C "$BUILD_ROOT/pmaports" checkout --detach d333f0a2587a858c712aee5b7cba8d00dfe2afe8
mkdir -p "$BUILD_ROOT/pmaports/device/testing/device-samsung-gta2slte"
cp -R "$ROOT/overlay/device/." "$BUILD_ROOT/pmaports/device/testing/device-samsung-gta2slte/"
cp -R "$ROOT/overlay/kernel/." "$BUILD_ROOT/pmaports/device/testing/linux-postmarketos-qcom-msm89x7/"
cp -R "$ROOT/overlay/libcamera/." "$BUILD_ROOT/pmaports/temp/libcamera/"
# No donor calibration may survive from an earlier workspace.
rm -f "$BUILD_ROOT/pmaports/device/testing/device-samsung-gta2slte/"WCNSS*
cp "$ROOT/pmbootstrap.cfg" "$BUILD_ROOT/pmbootstrap.cfg"
# Config is deliberately rooted at /build; use that location for this recipe.
[ "$BUILD_ROOT" = /build ] || { echo "This configuration requires BUILD_ROOT=/build" >&2; exit 1; }
mkdir -p /build/pmbootstrap/cache_git
if [ ! -e /build/pmbootstrap/version ]; then echo 9 > /build/pmbootstrap/version; fi
pmb() { pmbootstrap --as-root -c /build/pmbootstrap.cfg -j 3 -y "$@"; }
pmb build linux-postmarketos-qcom-msm89x7
pmb --no-cross build libcamera --force
pmb build device-samsung-gta2slte
# Rootfs assembly is a separate step, with a private development credential.
# This script deliberately has no flasher, disk-write or unlock operation.
