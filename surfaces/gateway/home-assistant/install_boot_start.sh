#!/bin/sh
# Install a boot-only start task. No container recreation, current restart or policy change.
set -eu
[ "$(id -u)" = 0 ] || { echo 'Run with sudo on the gateway Pi.' >&2; exit 1; }
case "$(tr -d '\000' </proc/device-tree/model)" in 'Raspberry Pi 3 Model B Rev 1.2'|'Raspberry Pi 5 Model B Rev 1.'[0-9]) ;; *) echo 'Unexpected host model.' >&2; exit 1 ;; esac
staging=${1:?staging directory required}
mode=${2:-install-only}
case "$mode" in install-only|--reboot-test) ;; *) echo 'Use install-only or --reboot-test.' >&2; exit 1;; esac
test -f "$staging/start_on_boot.py"
test -f "$staging/rupert-home-assistant-boot.service"
test ! -e /etc/systemd/system/rupert-home-assistant-boot.service
# Read-only validation before installing anything. Do not restart the working container.
python3 "$staging/start_on_boot.py" --check-running
install -d -m755 /opt/rupert-home-assistant
install -m644 "$staging/start_on_boot.py" /opt/rupert-home-assistant/start_on_boot.py
install -m644 "$staging/rupert-home-assistant-boot.service" /etc/systemd/system/rupert-home-assistant-boot.service
systemctl daemon-reload
systemctl enable rupert-home-assistant-boot.service
printf 'Boot-only task enabled. Existing running container and retry policy are unchanged.\n'
printf 'Rollback: sudo systemctl disable rupert-home-assistant-boot.service\n'
if [ "$mode" = --reboot-test ]; then
 sync
 systemd-run --unit=rupert-ha-boot-reboot --on-active=10s /usr/bin/systemctl reboot
 printf 'Pi reboot scheduled in ten seconds for the authorized boot-recovery test.\n'
fi
