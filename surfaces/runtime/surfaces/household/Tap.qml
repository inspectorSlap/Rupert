import QtQuick
import "."
// A place to touch: at least 48 px each way, however small what is drawn, with its ring for a keyboard.
Item {
    id: tap
    property string says: ""
    property real radius: 12
    property alias pressed: area.pressed
    property bool reaches: true
    signal tapped()
    signal heldDown()
    Accessible.role: Accessible.Button; Accessible.name: says
    activeFocusOnTab: enabled && visible
    Keys.onSpacePressed: tapped()
    Keys.onReturnPressed: tapped()
    Rectangle { visible: tap.activeFocus; anchors.fill: parent; anchors.margins: -2; radius: tap.radius + 2; color: "transparent"; border.width: 2; border.color: Tokens.accent; z: 2 }
    MouseArea {
        id: area
        anchors.fill: parent
        anchors.leftMargin: tap.reaches ? Math.min(0, (tap.width - 48) / 2) : 0; anchors.rightMargin: anchors.leftMargin
        anchors.topMargin: tap.reaches ? Math.min(0, (tap.height - 48) / 2) : 0; anchors.bottomMargin: anchors.topMargin
        onClicked: tap.tapped()
        onPressAndHold: tap.heldDown()
    }
}
