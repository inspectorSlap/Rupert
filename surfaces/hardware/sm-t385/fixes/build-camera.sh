#!/bin/sh
set -eu
test "$#" -eq 2 || { echo "Usage: $0 SOURCE_ARCHIVE EMPTY_BUILD_DIRECTORY" >&2; exit 2; }
archive=$(realpath "$1")
dest=$2
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
expected=4dc757e8d7538f5d7845f85ba2267943c849f4acec4af049127f2f690b0a97b6c81802277782d548b9143511b4b24732e61bcdd867d0fc10fe7196b8eb999533
printf '%s  %s\n' "$expected" "$archive" | sha512sum -c -
test ! -e "$dest"
mkdir -p "$dest"
tar -xf "$archive" -C "$dest"
cd "$dest/pipewire-1.6.12"
patch -p1 < "$here/preview-sensor-orientation.patch"
meson setup build --prefix=/usr --libdir=lib --auto-features=disabled -Dlibcamera=enabled -Dspa-plugins=enabled '-Dsession-managers=[]'
meson compile -C build -j2 spa-libcamera
strip --strip-unneeded build/spa/plugins/libcamera/libspa-libcamera.so
sha256sum build/spa/plugins/libcamera/libspa-libcamera.so
