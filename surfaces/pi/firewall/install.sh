#!/bin/sh
# Install the Rupert host firewall on the Pi, with a dead-man undo.
#   sudo sh install.sh            load it now with a 3-minute automatic unload, install the files
#   sudo sh install.sh --keep     cancel the automatic unload and enable it at boot
#   sudo sh install.sh --remove   unload, disable and remove it
# Run the plain form, check from a NEW connection that SSH, Home Assistant and the tablets still
# reach the Pi, then run --keep. If you lose access, wait 3 minutes: the rules unload themselves.
set -eu
here=$(cd "$(dirname "$0")" && pwd)
case "${1:-}" in
  --keep)
    systemctl stop rupert-firewall-undo.timer 2>/dev/null || true
    systemctl enable rupert-firewall.service
    systemctl start rupert-firewall.service
    echo "kept: rupert-firewall enabled at boot" ;;
  --remove)
    systemctl disable --now rupert-firewall.service 2>/dev/null || true
    /usr/local/sbin/rupert-firewall unload 2>/dev/null || true
    rm -f /etc/systemd/system/rupert-firewall.service /usr/local/sbin/rupert-firewall
    systemctl daemon-reload
    echo "removed" ;;
  "")
    install -m 755 "$here/rupert-firewall.sh" /usr/local/sbin/rupert-firewall
    install -m 644 "$here/rupert-firewall.service" /etc/systemd/system/rupert-firewall.service
    systemctl daemon-reload
    /usr/local/sbin/rupert-firewall show >/dev/null
    systemd-run --unit=rupert-firewall-undo --on-active=180 /usr/local/sbin/rupert-firewall unload >/dev/null
    /usr/local/sbin/rupert-firewall load
    echo "loaded with a 3-minute automatic unload; check access, then: sudo sh $0 --keep" ;;
  *) echo "usage: install.sh [--keep|--remove]" >&2; exit 2 ;;
esac
