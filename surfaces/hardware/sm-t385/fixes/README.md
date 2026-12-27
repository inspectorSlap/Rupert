# Validated SM-T385 development fixes

These are narrowly scoped changes to the qualified Phosh/systemd image. They do not constitute a fleet-ready OS image. Apply only to the development SM-T385 with the pinned dependencies below; preserve radio/calibration partitions. Upstream contributions remain deferred until end-to-end platform success.

## Microphone

`microphone-capture-rate.patch` adds CaptureRate48000 to Mic1 in the existing UCM profile. Input profile SHA256: a2c840d1b94e85664edf8cbc89ba9c8a13d3bd8dd2018f7b8bf7ae227881d416. Output:7b89ea69d9c64f69a84b439f8044a026c05d7acc61416f95328fe946f4f5b979. The installed path is /usr/share/alsa/ucm2/Samsung/gta2slte/HiFi.conf. Verify the input hash, copy the file into a staging directory as ucm-HiFi.conf, apply `patch -p1 < microphone-capture-rate.patch`, verify the output hash, then install mode0644. A normal reboot reloads the profile. Rollback uses the reverse patch and must restore the original hash. Speaker remains at44.1kHz; no gain/compression adjustment is included. Speech works but playback is still quiet.

## USB before login

Install rupert-usb-network.service into /etc/systemd/system, run `systemctl daemon-reload`, then `systemctl enable --now rupert-usb-network.service`. The existing image deliberately leaves usb0 unmanaged by NetworkManager. This unit configures the interface when it appears and requests the existing unudhcpd@usb0 service. It requires systemd, /sbin/ip and that packaged DHCP unit; retain the existing developer-mode USB default. It does not modify screen-lock policy. USB SSH was verified before login on three boots. Menu-driven mode changes and hotplug endurance are not yet qualified. Rollback: disable the unit, remove its installed file, and daemon-reload; reboot to remove its runtime effects.

## Camera plugin

The camera manifest pins PipeWire1.6.12 source SHA512, patched libcamera99990.7.2-r8 ABI0.7, build flags and the tested artifact SHA256. Build prerequisites in a native aarch64 Linux environment: build-base, meson, pkgconf, linux-headers, dbus-dev, glib-dev and the exact retained matching libcamera development/IPA packages. Those custom packages are not included here: this is a reproducible patch/build recipe against retained inputs, not a clean-room dependency rebuild.

Run `build-camera.sh ARCHIVE EMPTY_BUILD_DIRECTORY` in that environment. It verifies the source archive and applies the combined preview/orientation patch to the pristine source. Do not apply the superseded preview-limit patch as well. Build output may vary with toolchain; compare against the manifest before installing a tested artifact at /usr/lib/spa-0.2/libcamera/libspa-libcamera.so.

Install the two supplied .conf files in /etc/systemd/user/wireplumber.service.d/. Close the camera application before restarting the user's WirePlumber service or reboot. They limit front preview/photos to480x320 and rear to640x360 and opt into rear180-degree metadata correction. Front is usable; rear remains blurry and VFE overflow warnings remain. No camera or microphone is activated by these configuration files.

Rollback: remove those two drop-ins and restart WirePlumber after closing the camera application. This disables the patch flags. The original compatible plugin hash is8edc1870c14253425630c68bb30c0805dcaae2322e0c9055f2c756acba958be3; keep that artifact locally for binary rollback. It is not committed.

## Provenance and validation

PipeWire source retains its MIT licensing; the patch touches its libcamera SPA source. The UCM input comes from the device overlay of akprof2000/samsung-t385-postmarketos at e6bca89d3f8fc306895c60b213bae740df2a4bb4. No upstream ownership of those sources is claimed. Only patch/configuration sources and reviewed reports are committed. Real-device evidence and limitations are in docs/qualification. The local source validation checks patch application and expected microphone hashes; it does not claim a fresh camera binary rebuild.

## Local gateway name resolution

`local-gateway-mdns.sh [WIFI_INTERFACE]` enables resolve-only mDNS for the selected NetworkManager Wi-Fi profile and systemd-resolved. It adds only Wi-Fi multicast DNS **responses** to the existing nftables input chain: destination 224.0.0.251 or ff02::fb, TTL/hop limit 255, UDP port 5353 in both directions, DNS response bit set. Both address families are needed for dual-stack hostname lookup. It does not disable DNSSEC or TLS certificate verification, change the router, or open arbitrary incoming ports. Explicit operator authorization is required for this persistent discovery change; it was provided for the development tablet.

Rollback: restore the Wi-Fi profile's prior `connection.mdns` value, remove `/etc/systemd/resolved.conf.d/80-rupert-local-gateway.conf` and `/etc/nftables.d/52_rupert_mdns.nft`, reload the existing nftables service, and restart systemd-resolved. Keep management access available and verify SSH and resolver health afterward. Removing discovery requires changing the tablet gateway host back to a reachable address; TLS server-name verification must remain enabled.

## Charging investigation reader

`charging-status-readonly.py` checks the exact development model and current driver binding, then reads selected non-latching charger status/configuration registers. It does not write configuration or read interrupt latches. Requires root and the existing I2C device interface. It reports configured limits/protection flags, not delivered USB power.
