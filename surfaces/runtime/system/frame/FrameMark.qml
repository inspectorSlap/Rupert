import QtQuick
// The small Rupert "R" in a circle, in a pack's look (`theme`: its Tokens give markRing,
// markInk and markFill). A pack's Mark.qml is this with its Tokens: `FrameMark { theme: Tokens }`.
Rectangle {
    id: mark
    property var theme
    property real size: 30
    property real glyph: 17
    property color ring: theme.markRing
    property color ink: theme.markInk
    width: size; height: size; radius: size / 2
    color: theme.markFill; border.width: 1; border.color: ring
    Accessible.role: Accessible.Graphic
    Accessible.name: "Rupert"
    Text {
        anchors.centerIn: parent; anchors.verticalCenterOffset: 1.5
        text: "R"; textFormat: Text.PlainText; renderType: mark.theme.renderType; color: mark.ink
        font.family: mark.theme.mark; font.pixelSize: mark.glyph; font.weight: 600
        font.variableAxes: ({ "wght": 600 })
    }
}
