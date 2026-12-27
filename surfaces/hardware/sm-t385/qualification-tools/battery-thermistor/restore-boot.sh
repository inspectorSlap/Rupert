#!/bin/sh
set -eu
root=/var/lib/rupert-thermistor-trial
file=/boot/msm8917-samsung-gta2slte.dtb
old=0ca53d106f4fd54468fa6ce0e8fa448852b51dc771537624a008db932d7f95ba
new=6d739667b5334977dcb38efe256d52ee768aa093f661dafffcb1557646183a53
actual=$(sha256sum "$file" | cut -d ' ' -f1)
if [ "$actual" = "$new" ]; then
 test "$(sha256sum "$root/original.dtb" | cut -d ' ' -f1)" = "$old"
 cp -p "$root/original.dtb" "$file.restore"
 mv "$file.restore" "$file"
 sync
elif [ "$actual" != "$old" ]; then
 echo 'Unexpected DTB change; refusing overwrite' >&2
 exit 1
fi
rm -f "$root/armed"
date -u +%FT%TZ > "$root/boot-restored-at"
