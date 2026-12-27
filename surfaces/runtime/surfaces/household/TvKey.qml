import QtQuick
import "."
// A room's TV: off, when it is on. There is no on and no remote here.
Tap {
    id: key
    property var room
    objectName: "tv-" + (room ? room.roomId : "")
    visible: room !== null && room !== undefined && room.tv !== ""
    readonly property bool on: room ? room.tv === "on" : false
    height: 44; radius: 22
    enabled: on && room.home.usable
    says: room ? room.name + " TV, " + word.text : ""; onTapped: room.tvOff()
    Rectangle { anchors.fill: parent; radius: 22; visible: key.on || (key.room && key.room.tv === "pending"); color: Tokens.fade(Tokens.text, key.pressed ? 0.16 : 0.06); border.width: 1; border.color: key.room && key.room.tv === "pending" ? Tokens.amber : Tokens.fade(Tokens.text, 0.28) }
    Row {
        anchors.centerIn: parent; spacing: 6; opacity: key.on || (key.room && key.room.tv === "pending") ? 1 : 0.6
        Pic { name: "tv"; tone: key.on ? "accent" : "text"; size: 20; anchors.verticalCenter: parent.verticalCenter }
        T {
            id: word
            objectName: "tv-words"
            anchors.verticalCenter: parent.verticalCenter; size: 14; wght: key.on ? 500 : 400
            color: key.room && key.room.tvFlag !== "" ? Tokens.amber : Tokens.text
            text: !key.room ? "" : key.room.tv === "pending" ? "Turning off" : key.on ? (key.room.tvFlag !== "" ? "Still on" : "TV off") : key.room.tv === "off" ? "Off" : "—"
        }
    }
}
