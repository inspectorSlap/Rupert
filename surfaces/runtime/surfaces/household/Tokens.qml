pragma Singleton
import QtQuick
import "../../system/frame"
// Rupert.Home, the household's tablet, in two looks: dark and light. Which one is the person's choice in settings, kept
// by the runtime (runtime/appearance.h). Logical pixels at 400 x 640.
BaseTokens {
    // Settings offers the choice only to a pack that says it has both.
    readonly property bool twoLooks: true
    readonly property bool light: typeof appearance !== "undefined" && appearance !== null && appearance.mode === "light"
    readonly property string icons: light ? "dark" : "light"
    readonly property color bg: light ? "#F4F5F7" : "#07070B"
    readonly property color surface: light ? "#FFFFFF" : "#0F1016"
    readonly property color text: light ? "#16181D" : "#E8E8EC"
    readonly property color accent: light ? "#1B7593" : "#7EC8E3"
    readonly property color accent2: accent
    readonly property color inkOnAccent: light ? "#FFFFFF" : "#07070B"
    readonly property color rose: light ? "#C23A74" : "#E0558F"
    readonly property color teal: light ? "#0F756D" : "#4ECDC4"
    readonly property color amber: light ? "#8A5A00" : "#F2C46D"
    readonly property color red: light ? "#B8422C" : "#E0705A"
    readonly property color lamp: light ? "#FFD9A0" : "#FFD3A6"      // a light that is on
    readonly property color lampInk: "#2A1C08"
    readonly property color textMuted: fade(text, light ? 0.66 : 0.64)
    readonly property color line: fade(text, 0.14)
    readonly property color hair: light ? fade(text, 0.09) : fade(accent, 0.13)
    readonly property color card: light ? "#FFFFFF" : fade(text, 0.035)
    readonly property color well: fade(text, light ? 0.055 : 0.07)
    margin: 20
    monoTracking: 0.08
    markRing: line
    markInk: rose
    markFill: surface
}
