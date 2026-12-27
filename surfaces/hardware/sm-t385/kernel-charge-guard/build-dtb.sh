#!/bin/sh
set -eu
[ "$#" = 2 ] || { echo 'usage: build-dtb.sh original.dtb output.dtb' >&2; exit 2; }
here=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
[ "$(sha256sum "$1" | cut -d ' ' -f1)" = 0ca53d106f4fd54468fa6ce0e8fa448852b51dc771537624a008db932d7f95ba ]
[ "$(fdtget -t x "$1" /soc/pinctrl@1000000 phandle)" = 36 ]
[ "$(fdtget -t x "$1" /soc/spmi@200f000/pmic@0/adc@3100 phandle)" = 5c ]
[ "$(fdtget -t x "$1" /i2c-8/muic@25 phandle)" = 8a ]
[ "$(fdtget -t x "$1" / qcom,board-id)" = '8 5' ]
[ ! -e "$2" ]
tmp=$(mktemp)
trap 'rm -f "$tmp"' EXIT
dtc -@ -I dts -O dtb -o "$tmp" "$here/profile-overlay.dts"
fdtoverlay -i "$1" -o "$2" "$tmp"
