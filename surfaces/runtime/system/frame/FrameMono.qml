import QtQuick
// Space Mono label in a pack's look (`theme`: its Tokens): flags, eyebrow labels, readouts,
// navigation. The letter spacing defaults to the pack's `monoTracking`.
// A pack's Mono.qml is this with its Tokens: `FrameMono { theme: Tokens }`.
Text {
    property var theme
    property real size: 11
    property real tracking: theme.monoTracking
    textFormat: Text.PlainText
    renderType: theme.renderType
    color: theme.textMuted
    verticalAlignment: Text.AlignVCenter
    font.family: theme.mono
    font.pixelSize: size
    font.letterSpacing: tracking * size
}
