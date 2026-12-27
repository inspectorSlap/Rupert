// Fixed benchmark scene, not a loader for remote QML payloads.
import QtQuick
import QtQuick.Window
import QtQuick.Controls
import QtQuick.Layouts

ApplicationWindow {
    id: window
    width: 400
    height: 640
    visible: true
    visibility: Window.FullScreen
    title: "Rupert Qt touch check"
    property int taps: 0
    property real progress: 0
    NumberAnimation on progress { from: 0; to: 1; duration: 4000; loops: Animation.Infinite }
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 16
        spacing: 16
        Label { text: "Touch check · Qt"; Layout.fillWidth: true; horizontalAlignment: Text.AlignHCenter }
        Label { text: "Taps: " + window.taps; font.pixelSize: 32; font.bold: true; Layout.fillWidth: true; horizontalAlignment: Text.AlignHCenter }
        Label { text: "Tap each button once. The counter should reach 3."; wrapMode: Text.WordWrap; Layout.fillWidth: true }
        ProgressBar { value: window.progress; Layout.fillWidth: true }
        Repeater {
            model: ["Button A", "Button B", "Button C"]
            Button {
                required property string modelData
                text: modelData
                Layout.fillWidth: true
                Layout.preferredHeight: 64
                onClicked: {
                    window.taps += 1
                    text = "Tapped"
                    console.log(JSON.stringify({event: "tap", count: window.taps}))
                }
            }
        }
        Item { Layout.fillHeight: true }
        Label { text: "Login screen returns automatically."; wrapMode: Text.WordWrap; Layout.fillWidth: true }
    }
    Component.onCompleted: console.log(JSON.stringify({event: "scene_loaded", width: width, height: height}))
}
