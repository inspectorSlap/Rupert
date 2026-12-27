import QtQuick
import "../TvApps.js" as TvApps
// What every pack's Tokens share: the bundled fonts, how text is rasterised, fade(),
// motion and touch sizes, and the streaming-app catalogue. A pack's Tokens.qml is a singleton
// `BaseTokens { ... }` holding only its own look: colours, sizes, and the few values the
// shared frame reads from it (the theme contract, docs/layouts/README.md).
//
// Values a pack may set differently are plain properties, set (never redeclared) in the pack's
// Tokens: margin, monoTracking, markRing, markInk, markFill.
QtObject {
    // Fonts are bundled; see runtime/fonts/PROVENANCE.md.
    readonly property FontLoader dmSans: FontLoader { source: "../../fonts/dm-sans/DMSans-Variable.ttf" }
    readonly property FontLoader spaceMono: FontLoader { source: "../../fonts/space-mono/SpaceMono-Regular.ttf" }
    readonly property FontLoader josefinSlab: FontLoader { source: "../../fonts/josefin-slab/JosefinSlab-Variable.ttf" }
    readonly property string display: dmSans.name
    readonly property string mono: spaceMono.name
    readonly property string mark: josefinSlab.name
    // Sizes never animate or scale, so glyphs are rasterised at their exact size.
    readonly property int renderType: Text.NativeRendering
    function fade(c, a) { return Qt.rgba(c.r, c.g, c.b, a) }

    readonly property int motionMs: 180
    readonly property int minTouch: 48
    property int margin: 22
    // Space Mono labels: the letter spacing (in em) a pack's labels default to.
    property real monoTracking: 0.16
    // The small Rupert "R" in its circle (FrameMark): ring, letter and fill.
    property color markRing: "transparent"
    property color markInk: "transparent"
    property color markFill: "transparent"

    // The streaming apps, in rail order: the shared catalogue (runtime/system/TvApps.js).
    readonly property var appOrder: TvApps.order
    function app(key) { return TvApps.app(key) }
}
