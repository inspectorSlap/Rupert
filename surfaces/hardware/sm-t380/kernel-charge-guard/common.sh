# Shared values for the SM-T380 charge guard scripts. Sourced, never run.
# Every hash is a gate for one known file, not a placeholder.
root=/var/lib/rupert-charge-guard-t380
stage=/var/tmp/rupert-charge-guard-t380
release=7.1.3-msm89x7
module=/lib/modules/$release/kernel/drivers/power/supply/sm5703-charger.ko.zst
dtb=/boot/msm8917-samsung-gta2swifi.dtb
dtb_copy=/boot/dtbs/qcom/msm8917-samsung-gta2swifi.dtb
config_sha=1e1f1625b8df78267ba5e02d9cc4c186c5dc5ef7183f18efbe0fc665ffd569d7
stock_dtb_sha=19db7fea3cef5951fe403a2ad7229086eef78e109d67a4db0ce9e364b9bfea35
guard_dtb_sha=beeea12f036f00b61a24b0d7686fc99aad2552e7e7eb641839f81c0a904a3cf5
stock_module_sha=c371a75cd12db6c99f584399fbb1f737b7dd9f8677765d7eba44e8863a46d11c
guard_module_sha=34e0bf41c128f9a21fd1ee263b7c2afac426f46af1d42700fb6f064b145cbf98
guard_ko_sha=54d260da8a4aeeaf38cc5285ebccf1925f1f086a24ebe8a361dbb2e062146a4a
stock_srcversion=BF6D19A6500733CB8A75791
guard_srcversion=6B59155AA98848556D9C8A4
profile=sm-t380-rev05-v1
protection=/sys/bus/i2c/devices/7-0049/protection
sha() { sha256sum "$1" | cut -d ' ' -f1; }
identity() {
 [ "$(id -u)" = 0 ]
 [ "$(uname -r)" = "$release" ]
 [ "$(zcat /proc/config.gz | sha256sum | cut -d ' ' -f1)" = "$config_sha" ]
 [ "$(tr -d '\000' </proc/device-tree/model)" = 'Samsung Galaxy Tab A 8.0 (2017) Wi-Fi (SM-T380)' ]
 [ "$(tr '\000' ' ' </proc/device-tree/compatible)" = 'samsung,gta2swifi qcom,msm8917 ' ]
 [ "$(od -An -tx1 /proc/device-tree/qcom,board-id | tr -d ' \n')" = 0000000800000005 ]
}
# target path and the two hashes for one kind of file
kind_values() {
 case "$1" in
 tree) target=$dtb; old_sha=$stock_dtb_sha; new_sha=$guard_dtb_sha;;
 module) target=$module; old_sha=$stock_module_sha; new_sha=$guard_module_sha;;
 *) echo 'kind must be tree or module' >&2; exit 2;;
 esac
}
replace_file() { # source target: same mode and owner, atomic within the directory
 cp -p "$2" "$2.rupert-new"; cat "$1" > "$2.rupert-new"; mv "$2.rupert-new" "$2"
}
