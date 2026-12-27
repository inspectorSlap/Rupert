import QtQuick
// Simulator stand-in for SpeakerVolume, with the same properties as runtime/speaker.h.
QtObject {
    property int percent: 71
    property bool available: true
    property string writeState: "idle"    // idle | pending | applied | failed
    property int reads: 0                 // tests: how often the sheet asked
    signal changed()
    function refresh() { ++reads }
    function setPercent(value) {
        if (!available || value < 0 || value > 100) return
        percent = value; writeState = "applied"; changed()
    }
}
