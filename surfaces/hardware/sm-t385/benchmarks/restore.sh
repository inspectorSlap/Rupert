#!/bin/sh
set -eu
rm -f /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf
systemctl daemon-reload
systemctl stop greetd
loginctl terminate-user greetd || true
systemctl start greetd
