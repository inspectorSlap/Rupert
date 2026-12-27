pragma Singleton
import QtQuick
import "../../system/frame"
// This layout's own look (also in docs/layouts/tokens.json).
// Logical pixels at 400 x 640. Fonts, fade(), motion and touch sizes are every pack's
// (BaseTokens, runtime/system/frame); what is here is the bedroom's own look.
BaseTokens {
    readonly property color bgBottom: "#0B0508"
    readonly property color text: "#F2E9EC"
    readonly property color accent: "#E8A0BF"
    readonly property color rose: "#E0558F"
    readonly property color amber: "#F2C46D"
    // For the shared TV remote (2026-12-09): labels over the TV card, and the power key.
    readonly property color accent2: "#F3C1D6"
    readonly property color red: "#E0558F"
    readonly property color lampInk: "#FFF4EA"
    readonly property color lampDot: "#FFD3A6"
    readonly property color lampBorder: Qt.rgba(255 / 255, 206 / 255, 160 / 255, 0.42)
    readonly property color textMuted: fade(text, 0.62)
    readonly property color hairline: fade(accent, 0.12)
    // The frame's (runtime/system/frame): labels, the mark.
    monoTracking: 0.16
    markRing: fade(accent, 0.28)
    markInk: rose

    readonly property int tileWidth: 172
    readonly property int tileGap: 12
    readonly property int tileHeight: 188
    // Used when level and scenes are hidden: the tiles take the space down to the navigation.
    readonly property int tileHeightTall: 356
    readonly property int tileRadius: 22
    // With room power the same 188 is one wide tile for both lamps over a short tile each.
    readonly property int roomTileHeight: 112
    readonly property int tileHeightShort: 66
}
