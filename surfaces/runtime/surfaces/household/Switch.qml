import QtQuick
import "."
Tap {
    id: sw
    property bool on: false
    property bool waits: false
    width: 64; height: 36; radius: 18
    opacity: enabled || waits ? 1 : 0.5
    Accessible.checkable: true; Accessible.checked: on
    Rectangle { anchors.fill: parent; radius: 18; color: sw.on ? Tokens.accent : Tokens.fade(Tokens.text, 0.16); border.width: sw.waits ? 2 : 0; border.color: Tokens.amber }
    Rectangle { x: sw.on ? 32 : 4; y: 4; width: 28; height: 28; radius: 14; color: sw.on ? Tokens.inkOnAccent : Tokens.light ? "#FFFFFF" : Tokens.text; Behavior on x { NumberAnimation { duration: 120 } } }
}
