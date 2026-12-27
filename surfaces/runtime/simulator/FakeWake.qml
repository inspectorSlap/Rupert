import QtQuick
// Simulator stand-in for ScreenWake (runtime/screen_wake.h): counts instead of waking.
QtObject {
    property int woken: 0
    function wake() { woken += 1; return true }
}
