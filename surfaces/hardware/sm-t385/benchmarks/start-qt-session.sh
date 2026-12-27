#!/bin/sh
set -eu
mkdir -p /run/systemd/system/greetd.service.d
cat > /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf <<'EOF'
[Service]
ExecStart=
ExecStart=greetd -c /var/tmp/rupert-qt-check/greetd.toml
EOF
systemctl daemon-reload
systemctl show greetd -p ExecStart --value | grep -q /var/tmp/rupert-qt-check/greetd.toml
systemctl stop greetd
loginctl terminate-user greetd || true
systemctl start greetd
