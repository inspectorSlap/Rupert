#!/bin/sh
# Read-only: which SM-T385 fixes are present on a tablet (microphone profile, camera plugin and
# settings, USB networking before login, mDNS gateway fix, charge guard and profile, charger
# driver, sound devices, idle tools, runtime files). Reads files, lists devices and prints short
# hashes; changes nothing. Run as root through tablet-ssh:
#   tools/ops/tablet-ssh t385 < tools/ops/probes/t385-fixes-present.sh
# Moved from the scratchpad fixes_present.sh. SM-T380 units are checked by
# tools/ops/provision-t380 phase 4 against hardware/sm-t380/fixes/fixes.json instead.
tr -d '\000' </proc/device-tree/model; echo
u=/usr/share/alsa/ucm2/Samsung/gta2slte/HiFi.conf; [ -f $u ] && echo "mic profile: $(sha256sum $u | cut -c1-8) (patched=7b89ea69, unpatched=a2c840d1)" || echo "mic profile: absent"
ls /usr/share/alsa/ucm2/Samsung/ 2>/dev/null | tr '\n' ' '; echo "<- sound profiles"
p=/usr/lib/spa-0.2/libcamera/libspa-libcamera.so; [ -f $p ] && echo "camera plugin: $(sha256sum $p | cut -c1-8) (original=8edc1870)" || echo "camera plugin: absent"
ls /etc/systemd/user/wireplumber.service.d/ 2>/dev/null | tr '\n' ' '; echo "<- camera settings"
echo "video devices: $(ls /dev/video* 2>/dev/null | wc -l)  media devices: $(ls /dev/media* 2>/dev/null | wc -l)"
dmesg | grep -i -E 'camss|s5k|sr[0-9]{3}|imx[0-9]|ov[0-9]{4}' | grep -i -E 'fail|error|probe|bound|detect' | cut -c16-130 | head -6
echo "usb-before-login unit: $(systemctl is-enabled rupert-usb-network.service 2>&1)"
echo "mdns fix: $([ -f /etc/systemd/resolved.conf.d/80-rupert-local-gateway.conf ] && echo present || echo absent)"
echo "charge guard: $(ls /sys/bus/i2c/devices/7-0049/protection 2>/dev/null || echo absent)  profile: $(tr -d '\000' </proc/device-tree/i2c-12/sm5703mfd@49/rupert,charge-profile 2>/dev/null || echo none)"
echo "charger driver: $(basename $(readlink /sys/class/power_supply/sm5703-charger/device/driver 2>/dev/null) 2>/dev/null)  module: $(modinfo -F filename sm5703_charger 2>/dev/null | sed 's#.*/##')"
echo "battery temp source: $(cat /sys/class/power_supply/sm5703-battery/temp)  pmic: $(cat /sys/class/thermal/thermal_zone*/type | grep -c .) zones"
echo "sound: $(aplay -l 2>/dev/null | grep -c '^card') playback, $(arecord -l 2>/dev/null | grep -c '^card') capture devices"
echo "swayidle: $(command -v swayidle || echo absent)  wlopm: $(command -v wlopm || echo absent)  phrog cfg: $([ -f /etc/phrog/greetd-config.toml ] && echo present || echo absent)"
echo "rupert runtime: $(ls /opt/rupert-surface 2>/dev/null | wc -l) files"
