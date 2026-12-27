#!/bin/sh
# Read-only: the camera stack on a tablet (libcamera and PipeWire package versions, the libcamera
# SPA plugin and its hash, WirePlumber settings, camera apps). Reads only; changes nothing. As root:
#   tools/ops/tablet-ssh UNIT < tools/ops/probes/camera-state.sh
# Moved from the scratchpad camstate.sh.
tr -d '\000' </proc/device-tree/model; echo
apk info -v 2>/dev/null | grep -E '^(libcamera|pipewire|wireplumber|megapixels|snapshot|gnome-snapshot|libcamera-ipa|pipewire-libcamera|pipewire-spa)[a-z0-9-]*-[0-9]' | sort | tr '\n' ' '; echo
p=/usr/lib/spa-0.2/libcamera/libspa-libcamera.so; [ -f $p ] && echo "plugin: $(sha256sum $p | cut -c1-16) $(stat -c %s $p) bytes" || echo "plugin: absent"
ls /usr/lib/spa-0.2/ 2>/dev/null | tr '\n' ' '; echo
ls /etc/systemd/user/wireplumber.service.d/ 2>/dev/null | tr '\n' ' '; echo "<- settings"
ls /usr/lib/libcamera*.so* 2>/dev/null | sed 's#.*/##' | tr '\n' ' '; echo
ls /usr/share/applications 2>/dev/null | grep -i -E 'camera|snapshot|megapixels' | tr '\n' ' '; echo "<- camera apps"
