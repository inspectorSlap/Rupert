#!/bin/sh
set -eu
trap '/bin/sh /var/tmp/rupert-graphical-benchmark/restore.sh' EXIT
sleep 60
python3 /var/tmp/rupert-graphical-benchmark/measure.py greeter-before > /var/tmp/rupert-graphical-benchmark/before.jsonl
mkdir -p /run/systemd/system/greetd.service.d
cat > /run/systemd/system/greetd.service.d/zz-rupert-benchmark.conf <<'EOF'
[Service]
ExecStart=
ExecStart=greetd -c /var/tmp/rupert-graphical-benchmark/greetd.toml
EOF
systemctl daemon-reload
systemctl show greetd -p ExecStart --value | grep -q /var/tmp/rupert-graphical-benchmark/greetd.toml
systemctl stop greetd
loginctl terminate-user greetd || true
systemctl start greetd
sleep 60
python3 /var/tmp/rupert-graphical-benchmark/measure.py minimal-gtk > /var/tmp/rupert-graphical-benchmark/minimal.jsonl
sleep 5
/bin/sh /var/tmp/rupert-graphical-benchmark/restore.sh
trap - EXIT
sleep 60
python3 /var/tmp/rupert-graphical-benchmark/measure.py greeter-restored > /var/tmp/rupert-graphical-benchmark/after.jsonl
systemctl is-active greetd sshd rupert-usb-network.service
systemctl stop rupert-graphical-rescue-settled.timer
