pragma Singleton
import QtQuick
import "../../system/frame"
// This layout's own look, a light one (also in docs/layouts/tokens.json). Logical pixels at 400 x 640. Fonts, fade(),
// motion, touch sizes and the streaming-app catalogue are every pack's (BaseTokens,
// runtime/system/frame): DM Sans, Space Mono, Josefin Slab for the mark. What is here is the
// kitchen's own look.
BaseTokens {
    // The shared system icons (runtime/system) are drawn in ink on this light pack.
    readonly property string icons: "dark"

    readonly property color bg: "#F4F5F7"
    readonly property color surface: "#FFFFFF"
    readonly property color surfaceSunk: "#F8F9FB"
    readonly property color border: "#E3E5EB"
    readonly property color borderStrong: "#CBD0D8"
    readonly property color text: "#111217"
    readonly property color textMuted: "#5A6270"
    readonly property color textSubtle: "#8B919D"
    readonly property color accent: "#D4377A"     // rose: the mark, the current tab, the play key
    readonly property color accent2: "#BB2E6B"    // ink rose: the date, labels over the TV card
    readonly property color green: "#16A34A"      // LIVE
    readonly property color red: "#DC2626"        // power
    readonly property color amber: "#B45309"      // sending, not confirmed, adjusted: amber that reads on white
    readonly property color warm: "#FFD3A6"       // a lit light: the switch knob, bars on a dark tile
    readonly property color fillFrom: "#FFF1DE"   // a light row's level fill, left to right
    readonly property color fillTo: "#FFE0BA"
    readonly property color knobFrom: "#FFE0BA"   // a light's level on the slider stack (Lights v4), left to right
    readonly property color knobTo: "#F6B26B"
    readonly property color dark: "#111217"       // the chosen scene, the switch when on
    // The frame's (runtime/system/frame): margins, labels, the mark in a white circle.
    margin: 20
    monoTracking: 0.14
    markRing: border
    markInk: accent
    markFill: surface

    readonly property int navTop: 569
}
