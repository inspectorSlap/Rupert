import QtQuick
// Simulator stand-in for the camera: a still picture in place of the view.
QtObject {
    id: fake
    property bool available: true
    property string state: "off"            // off | starting | live | taking | taken | failed
    property string frame: "qrc:/simulator/title-art/lanternfish.jpg"
    property string taken: state === "taken" ? frame : ""
    property string side: "front"
    property var comms: null
    function start() { state = "live"; return true }
    function flip() { side = side === "front" ? "back" : "front" }
    function take() { if (state === "live") state = "taken" }
    function cancel() { state = "off" }
    function send(thread) { if (state !== "taken") return ""; var id = comms.send("photo", "", 0); if (id !== "") state = "off"; return id }
}
