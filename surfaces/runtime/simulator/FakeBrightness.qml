import QtQuick
// Simulator stand-in for ScreenBrightness, with the same properties as runtime/brightness.h:
// percent, available, message, phase, the configured durations, writeState and writeReason.
QtObject {
    property int percent: 62
    property bool available: true
    property string message: ""
    property string phase: "awake"        // awake | dim | off | unknown
    property var dimSeconds: 120          // whole seconds, 0 = switched off, undefined = not published
    property var offSeconds: 300
    property var batterySleepSeconds: 600
    property string writeState: "idle"    // idle | pending | applied | failed | unavailable
    property string writeReason: ""
    signal changed()
    function setPercent(value) {
        if (!available || value < 1 || value > 100) return
        percent = value; writeState = "applied"; changed()
    }
}
