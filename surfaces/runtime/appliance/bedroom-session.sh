#!/bin/sh
set -eu
umask 077
export QT_QPA_PLATFORM=wayland QT_QUICK_CONTROLS_STYLE=Basic QSG_RHI_BACKEND=opengl QSG_INFO=1
exec systemd-cat -t rupert-surface-session dbus-run-session -- phoc --no-xwayland -C /usr/share/phosh/phoc.ini -E '/opt/rupert-surface/rupert-surface --surface bedroom --interface /etc/rupert-surface/startup.json --prefer-cache --cache /var/lib/rupert-surface/interface.json --transport-config /etc/rupert-surface/client.json --heartbeat /run/rupert-surface/heartbeat.json'
