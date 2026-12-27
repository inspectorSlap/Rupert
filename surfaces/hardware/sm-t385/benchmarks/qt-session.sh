#!/bin/sh
exec > /var/tmp/rupert-qt-check/session.log 2>&1
export QT_QPA_PLATFORM=wayland QT_QUICK_CONTROLS_STYLE=Basic QSG_RHI_BACKEND=opengl QSG_INFO=1
exec dbus-run-session -- phoc --no-xwayland -C /usr/share/phosh/phoc.ini -E '/usr/lib/qt6/bin/qmlscene /var/tmp/rupert-qt-check/touch-scene.qml'
