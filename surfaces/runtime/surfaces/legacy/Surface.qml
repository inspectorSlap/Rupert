import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
// The interface that shipped before surface packs. Moved here unchanged from Main.qml so the
// default device behaviour stays what was qualified.
Item {
    readonly property color backdrop: "#14232d"
    ColumnLayout {
        anchors.fill: parent; anchors.margins: 18; spacing: 12
        Label { text: surface.title; textFormat: Text.PlainText; color: "#ffffff"; font.pixelSize: 27; font.bold: true; wrapMode: Text.Wrap; Layout.fillWidth: true }
        Label { text: transport.status; textFormat: Text.PlainText; color: "#f3ce78"; wrapMode: Text.Wrap; Layout.fillWidth: true }
        Label { visible: networkMode && restoredCache && !transport.synchronized; text: "Saved display · waiting for gateway"; textFormat: Text.PlainText; color: "#f3ce78"; wrapMode: Text.Wrap; Layout.fillWidth: true }
        Label { visible: surface.feedback.length > 0; text: surface.feedback; textFormat: Text.PlainText; color: "#a1e8c7"; wrapMode: Text.Wrap; Layout.fillWidth: true }
        Label { visible: !networkMode; text: surface.delivery; textFormat: Text.PlainText; color: "#f3ce78"; wrapMode: Text.Wrap; Layout.fillWidth: true }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: 0
            Label { text: "Screen brightness · " + Math.round(screenLevel.value) + "%"; color: "white" }
            Slider {
                id: screenLevel
                Layout.fillWidth: true; Layout.preferredHeight: 48
                from: 1; to: 100; stepSize: 1
                enabled: screenBrightness.available
                value: screenBrightness.percent
                Accessible.name: "Screen brightness"
                onPressedChanged: if (!pressed) screenBrightness.setPercent(Math.round(value))
                onMoved: if (!pressed) screenBrightness.setPercent(Math.round(value))
                Connections {
                    target: screenBrightness
                    function onChanged() { if (!screenLevel.pressed) screenLevel.value = screenBrightness.percent }
                }
            }
            Label {
                visible: !screenBrightness.available || screenBrightness.message.length > 0
                text: screenBrightness.available ? screenBrightness.message : "Screen controls unavailable"
                color: "#f3ce78"; wrapMode: Text.Wrap; Layout.fillWidth: true
            }
        }
        ColumnLayout {
            visible: transport.lights.length > 0
            Layout.fillWidth: true; spacing: 2
            Label { text: "Bedroom lights"; color: "white"; font.bold: true }
            Repeater {
                model: transport.lights
                delegate: Switch {
                    required property var modelData
                    Layout.fillWidth: true; Layout.preferredHeight: 48
                    text: modelData.label + (modelData.pending ? " · pending" : modelData.available ? "" : " · unavailable")
                    palette.windowText: "white"
                    enabled: modelData.enabled
                    checked: modelData.on === true
                    onClicked: transport.setLight(modelData.id,checked)
                }
            }
            Label { text: transport.lightStatus; textFormat: Text.PlainText; color: "#f3ce78"; wrapMode: Text.Wrap; Layout.fillWidth: true; visible: text.length>0 }
        }
        ScrollView {
            Layout.fillWidth: true; Layout.fillHeight: true
            contentWidth: availableWidth
            clip: true
            ColumnLayout {
                width: parent.width; spacing: 12
                Repeater {
                    model: surface.controls
                    delegate: ColumnLayout {
                        id: control
                        required property var modelData
                        Layout.fillWidth: true
                        Label { visible: control.modelData.type === "text" || control.modelData.type === "slider"; text: control.modelData.label; textFormat: Text.PlainText; color: "white"; wrapMode: Text.Wrap; Layout.fillWidth: true }
                        Button {
                            visible: control.modelData.type === "button"
                            Layout.fillWidth: true; Layout.preferredHeight: 60
                            contentItem: Text { text: control.modelData.label; textFormat: Text.PlainText; wrapMode: Text.Wrap; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
                            onClicked: surface.interact(control.modelData.id, true)
                        }
                        Switch {
                            visible: control.modelData.type === "toggle"
                            Layout.fillWidth: true; Layout.preferredHeight: 60
                            contentItem: Text {
                                text: control.modelData.label; textFormat: Text.PlainText
                                color: "white"; wrapMode: Text.Wrap
                                leftPadding: 64; verticalAlignment: Text.AlignVCenter
                            }
                            checked: control.modelData.type === "toggle" ? control.modelData.value : false
                            palette.windowText: "white"
                            onClicked: surface.interact(control.modelData.id, checked)
                        }
                        Slider {
                            id: level
                            visible: control.modelData.type === "slider"
                            Layout.fillWidth: true; Layout.preferredHeight: 54
                            from: 0; to: 100; stepSize: 1
                            value: control.modelData.type === "slider" ? control.modelData.value : 0
                            onPressedChanged: if (!pressed) surface.interact(control.modelData.id, value)
                            onMoved: if (!pressed) surface.interact(control.modelData.id, value)
                        }
                        Label { visible: control.modelData.type === "slider"; text: Math.round(level.value) + "%"; color: "#a1e8c7" }
                    }
                }
            }
        }
        Label { text: transport.lights.length > 0 ? "Bedroom controls · state reported by Home Assistant" : "Rupert Surface · home display"; color: "#b6c7d1"; wrapMode: Text.Wrap; Layout.fillWidth: true }
    }
}
