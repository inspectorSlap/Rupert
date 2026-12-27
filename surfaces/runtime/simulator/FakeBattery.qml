import QtQuick
// Simulator stand-in for runtime/battery.h. `undefined` percent is a tablet that reports no
// level; `undefined` charging is one whose gauge reports no status or current.
QtObject { property var percent: 82; property var charging: false }
