#!/bin/sh
# Make one SM-T380 unit's system image from the pristine SM-T385 build output. Local file
# work only; nothing here talks to a tablet.
#
# Run in a privileged alpine:3.23 container (loop mounts) with:
#   /img      work/images (read-only)       the pristine image, hash-checked below
#   /t380     work/t380   (read-write)      DTB in, image and manifest out
#   /private  a private directory           the unit's new login is written here, never printed
#   /key.pub  the SSH public key allowed to log in
#   /fixes    hardware/sm-t380/fixes (read-only)   fixes made live on running units
# Arguments: UNIT (lower-case letters, digits, dashes) and HOSTNAME.
#
# The kernel, modules and every package are the SM-T385 build's, unchanged. What changes:
#   boot partition: the SM-T380 Linux device tree is added and named in extlinux.conf; the
#     top-level copy of the SM-T385 tree is removed so this image cannot start with it.
#   root: /etc/deviceinfo names the SM-T380 tree for any later regeneration of the boot
#     files; host name; the SM-T385 unit's login is replaced by a new random one for this
#     unit; one SSH key is allowed; the same passwordless-sudo rule the first tablet has;
#     services that exist only for the LTE modem are not started.
# Since 2026-12-09 the image also carries what unit A was given after its first start:
#   charge guard: the device tree is the one with the guard's lines and the charger module
#     is the guard (profile sm-t380-rev05-v1); the stock module and the tree without the
#     guard are kept in /var/lib/rupert-charge-guard-t380 for going back.
#   surface: the 15 Qt and idle packages are installed with the image's own apk from
#     hash-checked files; the resolve-only gateway name lookup files are in place; the
#     surface's files are STAGED in /var/lib/rupert-surface-stage, not active. A unit
#     starts with the normal login. Its own gateway credential and its room are given
#     on the unit, then install-unit.sh there switches it to the surface.
#   first start: the root filesystem grows to its partition once, and the loudspeaker is set
#     to its half-volume start level once (the setting file alone is not applied: a unit
#     came up at full volume).
# Since 2026-12-10, every fix in hardware/sm-t380/fixes/fixes.json (changes first made live on
# units A and B); hardware/sm-t380/fixes/test_fixes_in_image.py fails if one is missing here:
#   Wi-Fi power save off (wcn36xx BMPS): the NetworkManager drop-in
#     60-rupert-wifi-powersave.conf.
#   The screen is free when greetd starts: 10-rupert-release-screen.conf.
#
# Your own build (hardware/own-build/make-panel-image.sh runs it this way; UNTESTED on a tablet):
# with a receipt at /own/receipt.txt the base image is the one build.sh made, /own/base.img, for
# either model. Its kernel, trees and packages are then checked against that receipt instead of
# this project's fixed checksums; the guard and the packages are in it already, so neither is
# replaced; the surface stage is /own/stage, the sound files /own/sound and the result goes to
# /own/out. The camera plugin is left out. An SM-T385 keeps its own tree, sound and modem services.
set -eu
unit=${1:?unit}; host=${2:?hostname}
case "$unit" in *[!a-z0-9-]*|'') exit 2 ;; esac
case "$host" in *[!a-z0-9-]*|'') exit 2 ;; esac
BASE=/img/samsung-gta2slte-mbr.img
DTB=/t380/out/msm8917-samsung-gta2swifi.guard-candidate.dtb
PLAIN_DTB=/t380/out/msm8917-samsung-gta2swifi.dtb
GUARD_MOD=/t380/charge-guard/t380-exact.ko.zst
PKGS=/t380/appliance-packages
STAGE=/t380/surface-stage
FIXES=/fixes
SOUND=/t380/sound
OUTDIR=/t380/out
NAME=gta2swifi
OWN=
if [ -f /own/receipt.txt ]; then
  OWN=$(sed -n 's/^model=//p' /own/receipt.txt)
  case "$OWN" in sm-t380) ;; sm-t385) NAME=gta2slte ;; *) echo "the receipt names no model"; exit 1 ;; esac
  BASE=/own/base.img; STAGE=/own/stage; SOUND=/own/sound; OUTDIR=/own/out
fi
receipt() { sed -n "s/^$1=//p" /own/receipt.txt; }
WIFI_PS=/etc/NetworkManager/conf.d/60-rupert-wifi-powersave.conf
SCREEN=/etc/systemd/system/greetd.service.d/10-rupert-release-screen.conf
RELEASE=7.1.3-msm89x7
sha() { sha256sum "$1" | cut -d' ' -f1; }
[ -z "$OWN" ] || RELEASE=$(receipt kernel_release)
OUT=$OUTDIR/samsung-$NAME-$unit.img
MANIFEST=$OUTDIR/samsung-$NAME-$unit.manifest.txt
[ -n "$OWN" ] || apk add -q e2fsprogs util-linux openssl coreutils >/dev/null 2>&1
base_sha=$(sha256sum "$BASE" | cut -d' ' -f1)
if [ -n "$OWN" ]; then
  test "$base_sha" = "$(receipt image_sha256)" || { echo "base image is not the one its receipt names"; exit 1; }
else
test "$base_sha" = aeb95c859d8f5166e451e71470794b868d59422d5733235cab75ae42074fb68d || { echo "base image is not the verified SM-T385 build"; exit 1; }
# Every guard and surface input is one known file, checked before anything is copied.
test "$(sha "$DTB")" = beeea12f036f00b61a24b0d7686fc99aad2552e7e7eb641839f81c0a904a3cf5 || { echo "device tree is not the accepted guard tree"; exit 1; }
test "$(sha "$PLAIN_DTB")" = 19db7fea3cef5951fe403a2ad7229086eef78e109d67a4db0ce9e364b9bfea35 || { echo "tree without the guard is not the one unit A ran"; exit 1; }
test "$(sha "$GUARD_MOD")" = 34e0bf41c128f9a21fd1ee263b7c2afac426f46af1d42700fb6f064b145cbf98 || { echo "guard module is not the accepted one"; exit 1; }
( cd "$PKGS" && sha256sum -c SOURCE-SHA256SUMS >/dev/null ) || { echo "packages do not match their recorded checksums"; exit 1; }
test "$(ls "$PKGS"/*.apk | wc -l)" = 15
fi
( cd "$STAGE" && sha256sum -c SHA256SUMS >/dev/null ) || { echo "surface stage does not match its checksums"; exit 1; }
for f in rupert-surface session.sh unit.py set-unit.sh surface-lib.sh watchdog.py power.py restore-login.sh status.sh greetd.toml startup.json power.json ca.pem rupert-surface-watchdog.service rupert-surface-power.service install-unit.sh accept-unit.sh local-gateway-mdns.sh; do
  test -f "$STAGE/$f" && grep -q " [*]\{0,1\}$f\$" "$STAGE/SHA256SUMS" || { echo "surface stage: $f missing or not covered"; exit 1; }
done
# Since 2026-12-10 install-unit.sh installs a unit manifest (unit.py) and refuses a session.sh
# that does not read it; a stage without both cannot be switched on by tools/ops/provision-t380.
grep -q "^ *if unit=.*/opt/rupert-surface/unit.py session /etc/rupert-surface/unit.json" "$STAGE/session.sh" || { echo "surface stage: session.sh does not read the unit manifest"; exit 1; }
grep -q 'unit.py' "$STAGE/install-unit.sh" || { echo "surface stage: install-unit.sh predates the unit manifest"; exit 1; }
# Since 2026-12-10 the session holds the panel at its pack's orientation at every start (unit C
# started in landscape); a stage whose session.sh does not is refused.
grep -q "^ *'\[output:DSI-1\]' \"rotate = [\$]transform\" 'drm-panel-orientation = false'" "$STAGE/session.sh" || { echo "surface stage: session.sh does not hold the panel's orientation"; exit 1; }
test ! -e "$STAGE/client.json" && test ! -e "$STAGE/words" || { echo "surface stage must not carry a credential or a room"; exit 1; }
test "$(sha "$FIXES/60-rupert-wifi-powersave.conf")" = 3b6b34d9a224fc56cd6613a9f0c0102a9ed5012931689dcca728f358a5006cf1 || { echo "Wi-Fi power-save drop-in is not the reviewed one"; exit 1; }
test "$(sha "$FIXES/10-rupert-release-screen.conf")" = ae82d2b6d000c6fff6121ccedfa549344f66d70acace04c057656dfd81dd90a2 || { echo "release-screen drop-in is not the reviewed one"; exit 1; }
[ -n "$OWN" ] || test -s "$DTB"
test -s /key.pub; test "$(wc -l < /key.pub)" = 1; grep -q '^ssh-ed25519 ' /key.pub
test ! -e "$OUT" || { echo "$OUT exists"; exit 1; }
cp --sparse=always "$BASE" "$OUT"
B_OFF=$((2048*512)); B_SIZE=$((997376*512)); R_OFF=$((999424*512)); R_SIZE=$((5154816*512))
if [ -n "$OWN" ]; then
  # Where the two partitions are, from the image's own partition table (entry N: start, length).
  entry() { od -An -tu4 -j$((446 + 16 * ($1 - 1) + 8)) -N8 "$OUT"; }
  set -- $(entry 1) $(entry 2); test $# = 4 && test "$1" -gt 0 && test "$3" -gt "$1"
  B_OFF=$(($1*512)); B_SIZE=$(($2*512)); R_OFF=$(($3*512)); R_SIZE=$(($4*512))
fi
mkdir -p /mnt/b /mnt/r
mount -o loop,offset=$B_OFF,sizelimit=$B_SIZE "$OUT" /mnt/b
mount -o loop,offset=$R_OFF,sizelimit=$R_SIZE "$OUT" /mnt/r
trap 'umount /mnt/b /mnt/r 2>/dev/null || true' EXIT

# ---- boot partition
test "$(grep -c '^[[:space:]]*fdt ' /mnt/b/extlinux/extlinux.conf)" = 1
if [ -n "$OWN" ]; then
  DTB=/tmp/own.dtb; cp "/mnt/b/dtbs/qcom/msm8917-samsung-$NAME.dtb" "$DTB"
  test "$(sha "$DTB")" = "$(receipt dtb_sha256)" || { echo "device tree is not the one the receipt names"; exit 1; }
  grep -qa "$OWN-rev05-v1" "$DTB" || { echo "device tree has no charging-guard lines"; exit 1; }
fi
if [ "$NAME" = gta2swifi ]; then
grep -q '^[[:space:]]*fdt /msm8917-samsung-gta2slte.dtb$' /mnt/b/extlinux/extlinux.conf
install -m644 "$DTB" /mnt/b/msm8917-samsung-gta2swifi.dtb
install -m644 "$DTB" /mnt/b/dtbs/qcom/msm8917-samsung-gta2swifi.dtb
sed -i 's#^\([[:space:]]*fdt \)/msm8917-samsung-gta2slte.dtb$#\1/msm8917-samsung-gta2swifi.dtb#' /mnt/b/extlinux/extlinux.conf
grep -q '^[[:space:]]*fdt /msm8917-samsung-gta2swifi.dtb$' /mnt/b/extlinux/extlinux.conf
rm /mnt/b/msm8917-samsung-gta2slte.dtb
else
grep -q '^[[:space:]]*fdt /msm8917-samsung-gta2slte.dtb$' /mnt/b/extlinux/extlinux.conf
test "$(sha /mnt/b/msm8917-samsung-gta2slte.dtb)" = "$(sha "$DTB")"
fi

# ---- root
R=/mnt/r
grep -q 'deviceinfo' "$R/usr/share/misc/source_deviceinfo" && grep -q '/etc/deviceinfo' "$R/usr/share/misc/source_deviceinfo" || { echo 'this system does not read /etc/deviceinfo'; exit 1; }
test ! -e "$R/etc/deviceinfo"
[ "$NAME" != gta2swifi ] || printf '%s\n' '# SM-T380 (gta2swifi): the device tree this unit boots. Overrides the SM-T385 package value.' 'deviceinfo_dtb="qcom/msm8917-samsung-gta2swifi"' > "$R/etc/deviceinfo"
old_host=$(cat "$R/etc/hostname"); printf '%s\n' "$host" > "$R/etc/hostname"
[ ! -f "$R/etc/hosts" ] || sed -i "s/\b$old_host\b/$host/g" "$R/etc/hosts"
# A new login for this unit. The password goes to the private directory and is never shown.
umask 077
pw=$(od -An -N8 -tu8 /dev/urandom | tr -dc 0-9 | cut -c1-12); test "${#pw}" = 12
printf '%s\n' "$pw" > "/private/$([ "$OWN" = sm-t385 ] && echo t385 || echo t380)-$unit-login.txt"
hash=$(printf '%s' "$pw" | openssl passwd -6 -stdin); pw=
case "$hash" in '$6$'*) ;; *) exit 1 ;; esac
old_hash=$(awk -F: '$1=="user"{print $2}' "$R/etc/shadow"); test -n "$old_hash"
awk -F: -v OFS=: -v h="$hash" '$1=="user"{$2=h} {print}' "$R/etc/shadow" > "$R/etc/shadow.new"
test "$(wc -l < "$R/etc/shadow.new")" = "$(wc -l < "$R/etc/shadow")"
chmod --reference="$R/etc/shadow" "$R/etc/shadow.new"; chown --reference="$R/etc/shadow" "$R/etc/shadow.new"; mv "$R/etc/shadow.new" "$R/etc/shadow"
test "$(awk -F: '$1=="user"{print $2}' "$R/etc/shadow")" != "$old_hash"
umask 022
install -d -m700 -o 10000 -g 10000 "$R/home/user/.ssh"
install -m600 -o 10000 -g 10000 /key.pub "$R/home/user/.ssh/authorized_keys"
install -d -m755 "$R/etc/sudoers.d"
printf '%s\n' 'user ALL=(ALL:ALL) NOPASSWD: ALL' > "$R/etc/sudoers.d/rupert-deploy"; chmod 440 "$R/etc/sudoers.d/rupert-deploy"
# Services that exist only for the LTE modem and voice calls.
: > /tmp/disabled
if [ "$NAME" = gta2swifi ]; then
find "$R/etc/systemd/system" -type l | while read -r link; do
  case "$(basename "$link")" in
    ModemManager.service|dbus-org.freedesktop.ModemManager1.service|msm-modem-uim-selection.service|msm-modem-wwan-port.service|modem-gnss.service|q6voiced.service|t385-modem-dpm.service|callaudio-dbus.service|t385-callaudiod.service)
      echo "${link#$R/etc/systemd/system/}" >> /tmp/disabled; rm "$link" ;;
  esac
done
rmdir "$R/etc/systemd/system/ModemManager.service.requires" 2>/dev/null || true
# Mask the two that other units pull in by name, so nothing starts them anyway.
for u in ModemManager.service q6voiced.service rmtfs.service t385-modem-dpm.service modem-gnss.service msm-modem-uim-selection.service; do rm -f "$R/etc/systemd/system/$u"; ln -s /dev/null "$R/etc/systemd/system/$u"; done
# Sound for this model: the loudspeaker on its own stream
# through the TFA9890, the one built-in microphone on the third analogue input, and the
# speaker starting at half volume. The base profile must be the unpatched SM-T385 one.
UCM="$R/usr/share/alsa/ucm2/Samsung/gta2slte/HiFi.conf"
if [ -n "$OWN" ]; then
  # The own build's profile has the microphone fix already; this model's is that one, patched.
  test "$(sha "$UCM")" = 7b89ea69d9c64f69a84b439f8044a026c05d7acc61416f95328fe946f4f5b979 || { echo "sound profile in the base image is not the expected one"; exit 1; }
  cp "$UCM" /tmp/HiFi.conf; patch -s /tmp/HiFi.conf < "$SOUND/gta2swifi-sound-profile.patch"
  test "$(sha /tmp/HiFi.conf)" = 7be70d716c4675f58b3849840600d4ad26cefa4bc31e08bfdc37ee01283e9f7f || { echo "SM-T380 sound profile is not the tested one"; exit 1; }
  install -m644 /tmp/HiFi.conf "$UCM"
else
test "$(sha256sum "$UCM" | cut -d' ' -f1)" = a2c840d1b94e85664edf8cbc89ba9c8a13d3bd8dd2018f7b8bf7ae227881d416 || { echo "sound profile in the base image is not the expected one"; exit 1; }
test "$(sha256sum /t380/sound/HiFi.conf.gta2swifi | cut -d' ' -f1)" = 7be70d716c4675f58b3849840600d4ad26cefa4bc31e08bfdc37ee01283e9f7f || { echo "SM-T380 sound profile is not the tested one"; exit 1; }
install -m644 /t380/sound/HiFi.conf.gta2swifi "$UCM"
fi
install -d -m755 "$R/etc/pulse/default.pa.d"
install -m644 $SOUND/90-rupert-speaker-level.pa "$R/etc/pulse/default.pa.d/90-rupert-speaker-level.pa"
# The start level above is read before the sound card exists, on every start, so it is not
# applied. A one-time unit sets it after the speaker appears; the sound service then keeps it.
test "$(sha256sum $SOUND/speaker-level.sh | cut -d' ' -f1)" = 1977b875384b9a3b9ca979347cb9bfd0652f6a53f6e700ac88286c9939027b58 || { echo "speaker level script is not the tested one"; exit 1; }
install -d -m755 "$R/opt/rupert-provision"
install -m755 $SOUND/speaker-level.sh "$R/opt/rupert-provision/speaker-level.sh"
cat > "$R/etc/systemd/system/rupert-speaker-level.service" <<'UNIT'
[Unit]
Description=Set the loudspeaker to its start level (first start only)
After=greetd.service
ConditionPathExists=!/var/lib/rupert-speaker-level.done
[Service]
Type=oneshot
TimeoutStartSec=240
ExecStart=/bin/sh /opt/rupert-provision/speaker-level.sh
[Install]
WantedBy=graphical.target
UNIT
install -d -m755 "$R/etc/systemd/system/graphical.target.wants"
ln -s /etc/systemd/system/rupert-speaker-level.service "$R/etc/systemd/system/graphical.target.wants/rupert-speaker-level.service"
fi
# Camera: the plugin and two settings files the first tablet's camera app uses (same sensors,
# same package versions). A camera test passed on unit A with exactly these.
if [ -z "$OWN" ]; then
test "$(sha256sum /t380/camera/libspa-libcamera.so | cut -d' ' -f1)" = 0bdf3e813c75d8940850d9f0875cba7863d00491f182e6e9467067dbf6d5cc0a || { echo "camera plugin is not the tested one"; exit 1; }
test ! -e "$R/usr/lib/spa-0.2/libcamera"
install -d -m755 "$R/usr/lib/spa-0.2/libcamera" "$R/etc/systemd/user/wireplumber.service.d"
install -m755 /t380/camera/libspa-libcamera.so "$R/usr/lib/spa-0.2/libcamera/libspa-libcamera.so"
install -m644 /t380/camera/80-rupert-camera-preview.conf /t380/camera/81-rupert-camera-orientation.conf "$R/etc/systemd/user/wireplumber.service.d/"
fi
# ---- charge guard
MOD="$R/lib/modules/$RELEASE/kernel/drivers/power/supply/sm5703-charger.ko.zst"
if [ -n "$OWN" ]; then
  # The guard was built with this kernel, so there is no other module to replace or to go back to.
  test "$(sha "$MOD")" = "$(receipt charger_module_sha256)" || { echo "charger module is not the one the receipt names"; exit 1; }
else
test "$(sha "$MOD")" = c371a75cd12db6c99f584399fbb1f737b7dd9f8677765d7eba44e8863a46d11c || { echo "charger module in the base image is not the stock one"; exit 1; }
G="$R/var/lib/rupert-charge-guard-t380"; test ! -e "$G"; install -d -m700 "$G"
cp -p "$MOD" "$G/previous.module"; install -m600 "$PLAIN_DTB" "$G/previous.tree"
cp -p "$MOD" "$MOD.rupert-new"; cat "$GUARD_MOD" > "$MOD.rupert-new"; mv "$MOD.rupert-new" "$MOD"
test "$(sha "$MOD")" = 34e0bf41c128f9a21fd1ee263b7c2afac426f46af1d42700fb6f064b145cbf98
cp "$R/lib/modules/$RELEASE/modules.dep" /tmp/modules.dep.before
chroot "$R" /sbin/depmod -a "$RELEASE"
diff /tmp/modules.dep.before "$R/lib/modules/$RELEASE/modules.dep" > /tmp/modules.dep.diff || true
test "$(wc -l < "$R/lib/modules/$RELEASE/modules.dep")" = "$(wc -l < /tmp/modules.dep.before)"
grep -q 'sm5703-charger.ko.zst:' "$R/lib/modules/$RELEASE/modules.dep"
printf '%s\n' 'Installed by make_unit_image.sh, not by a trial on this unit.' 'previous.module is the stock charger module (c371a75c...), previous.tree the device tree without the guard lines (19db7fea...).' 'Going back: copy previous.module over the charger module, depmod -a, copy previous.tree over both copies of the tree under /boot, restart.' > "$G/from-image"
fi
# ---- surface prerequisites: packages, with the image's own apk
free_kb=$(df -k "$R" | awk 'NR==2{print $4}'); echo "root_free_before_packages_kb=$free_kb" > /tmp/space
install -d -m700 "$R/var/tmp/rupert-apks"; [ -n "$OWN" ] || cp "$PKGS"/*.apk "$R/var/tmp/rupert-apks/"
mount -t proc proc "$R/proc"; mount --bind /dev "$R/dev"
trap 'umount "$R/proc" "$R/dev" 2>/dev/null || true; umount /mnt/b /mnt/r 2>/dev/null || true' EXIT
cp "$R/etc/apk/world" /tmp/world.before
if [ -n "$OWN" ]; then echo 'packages were in the base image' > /tmp/apk.log; else
chroot "$R" /bin/sh -c 'cd /var/tmp/rupert-apks && apk add --no-network --no-cache ./*.apk' > /tmp/apk.log 2>&1 || { tail -20 /tmp/apk.log; exit 1; }
fi
chroot "$R" apk info -e qt6-qtbase qt6-qtbase-wayland qt6-qtdeclarative qt6-qtsvg qt6-qtwayland swayidle wlopm > /tmp/apk.present
test "$(wc -l < /tmp/apk.present)" = 7
chmod 755 "$STAGE/rupert-surface" 2>/dev/null || true
install -m755 "$STAGE/rupert-surface" "$R/var/tmp/rupert-apks/rupert-surface"
chroot "$R" /bin/sh -c 'ldd /var/tmp/rupert-apks/rupert-surface 2>&1 | grep -c "not found" || true' > /tmp/ldd.missing
test "$(cat /tmp/ldd.missing)" = 0 || { echo "the runtime has unresolved libraries in this image"; exit 1; }
umount "$R/proc" "$R/dev"; trap 'umount /mnt/b /mnt/r 2>/dev/null || true' EXIT
rm -r "$R/var/tmp/rupert-apks"
test -x "$R/usr/sbin/swayidle"; test -x "$R/usr/sbin/wlopm"
echo "root_free_after_packages_kb=$(df -k "$R" | awk 'NR==2{print $4}')" >> /tmp/space
# ---- surface prerequisites: resolve-only lookup of the gateway's name. The two files are
# the ones local-gateway-mdns.sh writes for wlan0; the rule text is taken from that script.
install -d -m755 "$R/etc/systemd/resolved.conf.d" "$R/etc/nftables.d" "$R/opt/rupert-provision"
test ! -e "$R/etc/nftables.d/52_rupert_mdns.nft"; test -d "$R/etc/nftables.d" && ls "$R/etc/nftables.d" | grep -q '\.nft$'
printf '[Resolve]\nMulticastDNS=resolve\n' > "$R/etc/systemd/resolved.conf.d/80-rupert-local-gateway.conf"
sed -n '/^cat > "\$rules" <<RULE$/,/^RULE$/p' "$STAGE/local-gateway-mdns.sh" | sed '1d;$d' | sed 's/\$iface/wlan0/g' > "$R/etc/nftables.d/52_rupert_mdns.nft"
test "$(grep -c 'Rupert Wi-Fi mDNS' "$R/etc/nftables.d/52_rupert_mdns.nft")" = 2; ! grep -q '\$' "$R/etc/nftables.d/52_rupert_mdns.nft"
chmod 644 "$R/etc/systemd/resolved.conf.d/80-rupert-local-gateway.conf" "$R/etc/nftables.d/52_rupert_mdns.nft"
install -m755 "$STAGE/local-gateway-mdns.sh" "$R/opt/rupert-provision/local-gateway-mdns.sh"
# ---- fixes first made live on running units (hardware/sm-t380/fixes/fixes.json)
# Wi-Fi power save off (wcn36xx BMPS).
install -d -m755 "$R/etc/NetworkManager/conf.d"
test ! -e "$R$WIFI_PS"
install -m644 -o 0 -g 0 "$FIXES/60-rupert-wifi-powersave.conf" "$R$WIFI_PS"
# The start animation's crash cannot keep the login screen or the panel waiting, docs/qualification/start-screen-race.md.
install -d -m755 "$R/etc/systemd/system/greetd.service.d"
test ! -e "$R$SCREEN"
install -m644 -o 0 -g 0 "$FIXES/10-rupert-release-screen.conf" "$R$SCREEN"
# ---- the surface itself: staged, not active. No credential and no room in the image.
S="$R/var/lib/rupert-surface-stage"; test ! -e "$S"; test ! -e "$R/opt/rupert-surface"; test ! -e "$R/etc/rupert-surface"
install -d -m700 "$S"
for f in $(cut -c67- "$STAGE/SHA256SUMS"); do install -m644 "$STAGE/$f" "$S/$f"; done
install -m644 "$STAGE/SHA256SUMS" "$S/SHA256SUMS"; chmod 755 "$S/rupert-surface" "$S/install-unit.sh" "$S/accept-unit.sh" "$S/set-unit.sh"
( cd "$S" && sha256sum -c SHA256SUMS >/dev/null )
test -f "$R/etc/phrog/greetd-config.toml"; grep -q '^greetd:' "$R/etc/passwd"; test -x "$R/usr/bin/python3"
# ---- first start: grow the root filesystem to its partition, once (done by hand on unit A)
test -x "$R/usr/sbin/resize2fs" || test -x "$R/sbin/resize2fs"
cat > "$R/opt/rupert-provision/grow-root.sh" <<'GROW'
#!/bin/sh
# Grow the root filesystem to the size of its partition, once. Online; ext4.
set -eu
dev=$(awk '$2=="/" && $1 ~ "^/dev/" {d=$1} END{print d}' /proc/mounts)
test -b "$dev"
resize2fs "$dev"
touch /var/lib/rupert-grow-root.done
GROW
chmod 755 "$R/opt/rupert-provision/grow-root.sh"
cat > "$R/etc/systemd/system/rupert-grow-root.service" <<'UNIT'
[Unit]
Description=Grow the root filesystem to its partition (first start only)
After=local-fs.target
ConditionPathExists=!/var/lib/rupert-grow-root.done
[Service]
Type=oneshot
ExecStart=/bin/sh /opt/rupert-provision/grow-root.sh
[Install]
WantedBy=multi-user.target
UNIT
ln -s /etc/systemd/system/rupert-grow-root.service "$R/etc/systemd/system/multi-user.target.wants/rupert-grow-root.service"
test ! -s "$R/etc/machine-id"; test -z "$(ls "$R/etc/ssh" | grep '^ssh_host_' || true)"
sync; umount /mnt/b; umount /mnt/r; trap - EXIT

# ---- check the result read-only and write the manifest
LB=$(losetup -f --show -r -o $B_OFF --sizelimit $B_SIZE "$OUT"); LR=$(losetup -f --show -r -o $R_OFF --sizelimit $R_SIZE "$OUT")
e2fsck -fn "$LB" >/tmp/fsck-b 2>&1 || { tail -3 /tmp/fsck-b; exit 1; }
e2fsck -fn "$LR" >/tmp/fsck-r 2>&1 || { tail -3 /tmp/fsck-r; exit 1; }
mount -o ro "$LB" /mnt/b; mount -o ro "$LR" /mnt/r
{
 [ -z "$OWN" ] || echo "own_build=$OWN"
 echo "unit=$unit"; echo "hostname=$(cat /mnt/r/etc/hostname)"
 echo "base_sha256=$base_sha"
 echo "dtb_sha256=$(sha256sum /mnt/b/msm8917-samsung-$NAME.dtb | cut -d' ' -f1)"
 echo "dtb_in_dtbs_sha256=$(sha256sum /mnt/b/dtbs/qcom/msm8917-samsung-$NAME.dtb | cut -d' ' -f1)"
 echo "fdt_line=$(grep '^[[:space:]]*fdt ' /mnt/b/extlinux/extlinux.conf | tr -d '\t')"
 echo "t385_top_level_dtb_present=$([ -e /mnt/b/msm8917-samsung-gta2slte.dtb ] && echo yes || echo no)"
 echo "kernel_sha256=$(sha256sum /mnt/b/vmlinuz | cut -d' ' -f1)"; echo "initramfs_sha256=$(sha256sum /mnt/b/initramfs | cut -d' ' -f1)"
 echo "etc_deviceinfo=$([ ! -e /mnt/r/etc/deviceinfo ] || grep -v '^#' /mnt/r/etc/deviceinfo)"
 echo "login_replaced=yes"; echo "authorized_keys_lines=$(wc -l < /mnt/r/home/user/.ssh/authorized_keys)"
 echo "authorized_keys_mode=$(stat -c '%a %u:%g' /mnt/r/home/user/.ssh/authorized_keys)"
 echo "sudoers=$(stat -c '%a %u:%g' /mnt/r/etc/sudoers.d/rupert-deploy)"
 echo "ssh_host_keys_in_image=$(ls /mnt/r/etc/ssh | grep -c '^ssh_host_' || true)"
 echo "machine_id=$([ -s /mnt/r/etc/machine-id ] && echo present || echo absent)"
 echo "disabled_units=$(sort /tmp/disabled | tr '\n' ' ')"
 echo "sound_profile_sha256=$(sha256sum /mnt/r/usr/share/alsa/ucm2/Samsung/gta2slte/HiFi.conf | cut -d' ' -f1)"
 [ "$NAME" != gta2swifi ] || echo "speaker_start_level=$(grep -c set-sink-volume /mnt/r/etc/pulse/default.pa.d/90-rupert-speaker-level.pa)"
 [ -n "$OWN" ] || echo "camera_plugin_sha256=$(sha256sum /mnt/r/usr/lib/spa-0.2/libcamera/libspa-libcamera.so | cut -d' ' -f1)"
 [ "$NAME" != gta2swifi ] || echo "masked_units=ModemManager.service q6voiced.service rmtfs.service t385-modem-dpm.service modem-gnss.service msm-modem-uim-selection.service"
 echo "charger_module_sha256=$(sha256sum /mnt/r/lib/modules/$RELEASE/kernel/drivers/power/supply/sm5703-charger.ko.zst | cut -d' ' -f1)"
 # What the module says it is, read by the image's own tool: provision-t380 compares it before anything is erased.
 echo "charger_module_srcversion=$(chroot /mnt/r modinfo -F srcversion /lib/modules/$RELEASE/kernel/drivers/power/supply/sm5703-charger.ko.zst)"
 [ -n "$OWN" ] || {
 echo "stock_module_kept_sha256=$(sha256sum /mnt/r/var/lib/rupert-charge-guard-t380/previous.module | cut -d' ' -f1)"
 echo "tree_without_guard_kept_sha256=$(sha256sum /mnt/r/var/lib/rupert-charge-guard-t380/previous.tree | cut -d' ' -f1)"
 echo "modules_dep_lines_changed=$(grep -c '^[-+<>][^-+]' /tmp/modules.dep.diff || true)"
 }
 echo "modules_dep_sha256=$(sha256sum /mnt/r/lib/modules/$RELEASE/modules.dep | cut -d' ' -f1)"
 echo "packages_installed=$(grep -c 'Installing' /tmp/apk.log)"; echo "apk_last_line=$(tail -1 /tmp/apk.log)"
 echo "apk_triggers=$(grep -c 'Executing' /tmp/apk.log) $(grep 'Executing' /tmp/apk.log | sed 's/Executing //' | tr '\n' ' ')"
 echo "world_lines_before=$(wc -l < /tmp/world.before) world_lines_after=$(wc -l < /mnt/r/etc/apk/world)"
 cat /tmp/space; echo "root_free_final_kb=$(df -k /mnt/r | awk 'NR==2{print $4}')"
 echo "runtime_unresolved_libraries=$(cat /tmp/ldd.missing)"
 echo "mdns_resolved_conf_sha256=$(sha256sum /mnt/r/etc/systemd/resolved.conf.d/80-rupert-local-gateway.conf | cut -d' ' -f1)"
 echo "mdns_nft_sha256=$(sha256sum /mnt/r/etc/nftables.d/52_rupert_mdns.nft | cut -d' ' -f1)"
 echo "wifi_powersave_dropin=$(stat -c '%a %u:%g' /mnt/r$WIFI_PS) sha256=$(sha256sum /mnt/r$WIFI_PS | cut -d' ' -f1)"
 echo "release_screen_dropin=$(stat -c '%a %u:%g' /mnt/r$SCREEN) sha256=$(sha256sum /mnt/r$SCREEN | cut -d' ' -f1)"
 echo "surface_stage_files=$(ls /mnt/r/var/lib/rupert-surface-stage | wc -l)"; echo "surface_stage_sums_sha256=$(sha256sum /mnt/r/var/lib/rupert-surface-stage/SHA256SUMS | cut -d' ' -f1)"
 echo "surface_runtime_sha256=$(sha256sum /mnt/r/var/lib/rupert-surface-stage/rupert-surface | cut -d' ' -f1)"
 echo "surface_active=$([ -e /mnt/r/opt/rupert-surface ] || [ -e /mnt/r/etc/rupert-surface ] || [ -e /mnt/r/etc/systemd/system/greetd.service.d/zz-rupert-surface.conf ] && echo yes || echo no)"
 echo "credential_in_image=$(find /mnt/r/var/lib/rupert-surface-stage /mnt/r/etc -name client.json 2>/dev/null | wc -l)"
 [ "$NAME" != gta2swifi ] || echo "speaker_level_unit=$([ -L /mnt/r/etc/systemd/system/graphical.target.wants/rupert-speaker-level.service ] && echo enabled || echo missing) script_sha256=$(sha256sum /mnt/r/opt/rupert-provision/speaker-level.sh | cut -d' ' -f1)"
 echo "grow_root_unit=$([ -L /mnt/r/etc/systemd/system/multi-user.target.wants/rupert-grow-root.service ] && echo enabled || echo missing)"
} > "$MANIFEST"
umount /mnt/b /mnt/r; losetup -d "$LB" "$LR"
echo "image_bytes=$(stat -c %s "$OUT")" >> "$MANIFEST"
echo "image_sha256=$(sha256sum "$OUT" | cut -d' ' -f1)" >> "$MANIFEST"
cat "$MANIFEST"
