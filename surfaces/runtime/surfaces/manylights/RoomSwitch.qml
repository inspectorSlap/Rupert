import QtQuick
import "."
// The all-lights switch (the dark toggle by the title). On while any light
// is on; a tap asks for every light off, or every light on when none is. Off is not a scene.
// While the room's state is not known the knob sits in the middle: unknown is never off.
Item {
    id: sw
    property var room          // RoomLightsPresenter
    readonly property string state: room.roomState
    readonly property bool known: state === "on" || state === "partial" || state === "off" || state === "pending"
    readonly property bool on: known && room.switchOn
    readonly property bool warn: state === "pending" || room.roomResult !== ""
    width: 64; height: 48
    activeFocusOnTab: room.canSwitch
    Accessible.role: Accessible.CheckBox
    Accessible.checkable: true
    Accessible.checked: on
    Accessible.name: "All lights" + (!known ? ", not known" : on ? ", on" : ", off")
                     + (state === "pending" ? ", sending" : room.roomResult === "unknown" ? ", not confirmed" : room.roomResult === "not-sent" ? ", not sent" : "")
    Keys.onSpacePressed: room.toggleRoom()
    Keys.onReturnPressed: room.toggleRoom()
    opacity: room.canSwitch || state === "pending" ? 1 : 0.5
    Rectangle {
        id: track
        objectName: "room-switch-track"
        x: 6; y: 8; width: 58; height: 32; radius: 16
        color: !sw.known ? Tokens.surface : sw.on ? Tokens.dark : Tokens.borderStrong
        border.width: sw.warn || !sw.known ? 1.5 : 0
        border.color: sw.warn ? Tokens.amber : Tokens.borderStrong
        Behavior on color { ColorAnimation { duration: Tokens.motionMs } }
        Rectangle {
            objectName: "room-switch-knob"
            y: 3; width: 26; height: 26; radius: 13
            x: !sw.known ? 16 : sw.on ? 29 : 3
            Behavior on x { NumberAnimation { duration: Tokens.motionMs } }
            color: sw.on ? Tokens.warm : Tokens.surface
            border.width: sw.known && sw.on ? 0 : 1; border.color: Tokens.borderStrong
            opacity: sw.state === "pending" ? 0.6 : 1
        }
    }
    Rectangle {
        visible: sw.activeFocus
        x: 3; y: 5; width: 64; height: 38; radius: 19
        color: "transparent"; border.width: 2; border.color: Tokens.accent
    }
    MouseArea { anchors.fill: parent; enabled: sw.room.canSwitch; onClicked: sw.room.toggleRoom() }
}
