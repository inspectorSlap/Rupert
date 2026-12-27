pragma Singleton
import QtQuick
import "../../system/frame"
// This layout's own look (also in docs/layouts/tokens.json).
// Logical pixels at 400 x 640. Fonts, fade(), motion, touch sizes and the streaming-app
// catalogue are every pack's (BaseTokens, runtime/system/frame); what is here is the family
// room's own look.
BaseTokens {
    readonly property color bg: "#07070B"
    readonly property color text: "#E8E8EC"
    readonly property color accent: "#4ECDC4"     // teal: the live control, the chosen scene
    readonly property color accent2: "#7EC8E3"    // ice blue: labels over the TV card
    readonly property color ink: "#07070B"        // on teal
    readonly property color rose: "#E0558F"
    readonly property color amber: "#F2C46D"
    readonly property color red: "#E0705A"
    readonly property color textMuted: fade(text, 0.62)
    // The frame's (runtime/system/frame): labels, the mark.
    monoTracking: 0.14
    markRing: fade(accent, 0.30)
    markInk: rose

    readonly property int heroHeight: 158
    readonly property int playButton: 76
    readonly property int sceneTile: 72
    // v2 (2026-12-09)
    readonly property int tileRadius: 20
    readonly property color lampDot: "#FFC98F"
    readonly property color lampBorder: Qt.rgba(1, 0.807, 0.627, 0.38)
    readonly property int navTop: 569
}
