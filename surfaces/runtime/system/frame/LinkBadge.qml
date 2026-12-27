import QtQuick
// The connection badge at the right of every surface's top bar: a glow (the pack's art,
// `assets` + "glow-<state>.png"), a dot and a word. The state is ConnectionPresenter's
// (`link`) and nothing else; anything but LIVE is written out. A pack may put its own words in
// `text` (the family room shows the time while live) and gives its dot colours.
Item {
    id: badge
    objectName: "link-badge"
    property var theme
    property var link                       // ConnectionPresenter
    property url assets                     // the pack's assets/ directory
    property color liveColor: theme.accent
    property color syncingColor: theme.amber
    property color offlineColor: theme.red
    property string text: link.label
    property real tracking: theme.monoTracking
    height: 30
    width: word.width + 14
    Accessible.role: Accessible.StaticText; Accessible.name: "Connection " + link.label
    Image { x: -13; y: -1; width: 32; height: 32; source: badge.assets + "glow-" + badge.link.state + ".png" }
    Rectangle {
        y: 12; width: 6; height: 6; radius: 3
        color: badge.link.state === "live" ? badge.liveColor : badge.link.state === "syncing" ? badge.syncingColor : badge.offlineColor
    }
    FrameMono { id: word; objectName: "status-text"; theme: badge.theme; x: 14; height: 30; tracking: badge.tracking; text: badge.text }
}
