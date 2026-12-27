#!/bin/sh
# rupert-provision: sample-install
# --sample, run as root. Standard input is base64 of a gzip tar of the sample house (tools/tryout/sample.py,
# the gateway's own files, the invented house) with its SHA256SUMS. It goes to /opt/rupert-sample and runs
# as rupert-sample.service, on this tablet's loopback only. Then the overlay for surface-stage.sh, in
# /var/lib/rupert-provision/bundle-sample: the sample's own public certificate, in place of a Pi's.
# Argument: DEVICE_ID. Undo: sample-remove.sh.
set -eu
device=${1:?device id}
case "$device" in *[!a-z0-9_-]*) echo "sample=bad-device"; exit 2 ;; esac
dir=/opt/rupert-sample; state=/var/lib/rupert-sample; overlay=/var/lib/rupert-provision/bundle-sample
umask 077
install -d -m 700 /var/lib/rupert-provision "$state"
tmp=$(mktemp -d /var/lib/rupert-provision/.sample.XXXXXX); trap 'rm -rf "$tmp"' EXIT
base64 -d | tar -xzf - -C "$tmp" --no-same-owner
(cd "$tmp" && sha256sum -c SHA256SUMS >/dev/null 2>&1) || { echo "sample=does-not-verify"; exit 1; }
systemctl stop rupert-sample.service 2>/dev/null || true
rm -rf "$dir"; mv "$tmp" "$dir"; trap - EXIT; chmod -R go-w "$dir"
[ -e "$state/devices.json" ] || printf '{}\n' > "$state/devices.json"
cat > /etc/systemd/system/rupert-sample.service <<UNIT
[Unit]
Description=The sample house: a pretend house for this tablet's panel, until there is a Pi
Before=greetd.service
[Service]
ExecStart=/usr/bin/python3 -B $dir/tools/tryout/sample.py $device
StateDirectory=rupert-sample rupert-gateway-kitchen-cache
StateDirectoryMode=0700
RuntimeDirectory=rupert-sample
RuntimeDirectoryMode=0700
UMask=0077
NoNewPrivileges=yes
CapabilityBoundingSet=
ProtectSystem=strict
ProtectHome=yes
PrivateTmp=yes
Restart=always
RestartSec=5
# Started again now and then, so that its certificate is renewed.
RuntimeMaxSec=7d
[Install]
WantedBy=multi-user.target
UNIT
systemctl daemon-reload; systemctl enable --now rupert-sample.service >/dev/null 2>&1
i=0; while [ ! -s "$state/pki/ca.pem" ] || [ ! -e "$state/pki/current" ]; do
  i=$((i+1)); [ $i -lt 30 ] || { echo "sample=did-not-start"; journalctl -u rupert-sample -n 5 --no-pager -o cat; exit 1; }; sleep 1
done
rm -rf "$overlay"; install -d -m 700 "$overlay"
install -m 600 "$state/pki/ca.pem" "$overlay/ca.pem"; (cd "$overlay" && sha256sum ca.pem > SHA256SUMS)
echo "sample=installed"
