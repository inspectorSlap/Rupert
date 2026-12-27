import QtQuick
// Simulator stand-in for SurfaceModel's QML-facing shape.
QtObject {
    property string title: "Rupert Surface simulator"
    property var controls: [{ id: "note", type: "text", label: "Simulator fixture", value: null }]
    property string feedback: ""
    property string delivery: ""
    function interact(id, value) {}
}
