#!/bin/sh
# rupert-provision: sample-remove
# Run as root. Takes the sample house and its panel off, so that the tablet is as it was before --sample:
# the normal login screen, and room for a real room (phase 7). Touches nothing if the panel belongs to another gateway.
set -eu
if [ -e /etc/rupert-surface/client.json ]; then
  python3 -c 'import json,sys; sys.exit(json.load(open("/etc/rupert-surface/client.json"))["host"] != "127.0.0.1")' \
    || { echo "sample=another-gateways-panel"; exit 1; }
  /opt/rupert-surface/restore-login.sh >/dev/null 2>&1 || true
fi
systemctl disable --now rupert-sample.service rupert-surface-install-rescue.timer >/dev/null 2>&1 || true
rm -rf /opt/rupert-surface /etc/rupert-surface /var/lib/rupert-surface /opt/rupert-sample /var/lib/rupert-sample /var/lib/rupert-gateway-kitchen-cache \
  /var/lib/rupert-provision/bundle-sample /var/lib/rupert-provision/stage-sample
rm -f /etc/systemd/system/rupert-sample.service /etc/systemd/system/rupert-surface-watchdog.service /etc/systemd/system/rupert-surface-power.service \
  /etc/systemd/system/rupert-surface-install-rescue.service /etc/systemd/system/rupert-surface-install-rescue.timer /etc/tmpfiles.d/rupert-surface.conf
systemctl daemon-reload
echo "sample=removed"
