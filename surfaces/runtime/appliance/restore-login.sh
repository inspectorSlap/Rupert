#!/bin/sh
set -eu
systemctl disable --now rupert-surface-watchdog.service
systemctl disable --now rupert-surface-power.service || true
rm -f /etc/systemd/system/greetd.service.d/zz-rupert-surface.conf
systemctl daemon-reload
pkill -CONT -u greetd || true
systemctl stop greetd
loginctl terminate-user greetd || true
systemctl start greetd
