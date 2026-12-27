import QtQuick
// DM Sans text in a pack's look (`theme`: its Tokens). `wght` and `tracking` (in em) mirror the
// prototypes' CSS; optical size follows the pixel size, as a browser does for this font.
// A pack's T.qml is this with its Tokens: `FrameText { theme: Tokens }`.
Text {
    property var theme
    property int wght: 500
    property real size: 16
    property real tracking: 0
    textFormat: Text.PlainText
    renderType: theme.renderType
    color: theme.text
    verticalAlignment: Text.AlignVCenter
    font.family: theme.display
    font.weight: wght
    font.pixelSize: size
    font.variableAxes: ({ "wght": wght, "opsz": Math.max(9, Math.min(40, size)) })
    font.letterSpacing: tracking * size
}
