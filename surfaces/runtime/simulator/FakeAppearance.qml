import QtQuick
// Simulator stand-in for Appearance (runtime/appearance.h), with the same names.
QtObject {
    property string mode: "dark"
    property int kept: 0
    function setMode(word) { if (word !== "light" && word !== "dark") return false; mode = word; kept += 1; return true }
}
