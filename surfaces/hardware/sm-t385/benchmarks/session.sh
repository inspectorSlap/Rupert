#!/bin/sh
exec > /var/tmp/rupert-graphical-benchmark/session.log 2>&1
export GSK_RENDERER=gl
exec dbus-run-session -- phoc --no-xwayland -C /usr/share/phosh/phoc.ini -E 'python3 /var/tmp/rupert-graphical-benchmark/scene.py'
