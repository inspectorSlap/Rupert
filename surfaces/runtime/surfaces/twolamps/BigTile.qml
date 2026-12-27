import QtQuick
import "."
// A main light control on the Lights tab (Lights v4, 2026-12-20: the family room layout in the bedroom's colours):
// Lamps (both lamps as one), Ceiling, or one lamp where the gateway cannot switch the room. It draws the state a
// presenter gives it and decides nothing itself. A tap is one command.
Item {
    id: tile
    property string label: ""
    property string state: "offline"   // offline | syncing | unavailable | pending | on | partial | off | unknown
    property string word: "—"
    property string flag: ""
    property string outcome: "idle"    // a lamp's last request, from LightPresenter (tests read it)
    property bool lit: false           // drawn lit: on, or on was asked for while pending
    property bool canToggle: false
    property bool dimmed: false
    property color dot: Tokens.lampDot // the colour the lamps report, or transparent for none
    property string glow: "lamp-on-room.png"   // the lit fill, from assets/ (stretched to the tile)
    signal toggled()

    readonly property bool dead: state === "offline" || state === "syncing" || state === "unavailable" || state === "unknown"
    readonly property bool pending: state === "pending"
    readonly property bool glowing: lit && !dead
    readonly property color ink: dead ? Tokens.textMuted : glowing ? Tokens.lampInk : Tokens.text
    // A narrow tile (a lamp beside the ceiling) takes the flag on two lines, as the presenter words it; a wide one on
    // one. The word moves up to make room.
    readonly property var flagLines: flag === "" ? [] : width < 160 ? flag.split("\n") : [flag.replace("\n", " ")]

    opacity: dimmed ? 0.5 : 1
    Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
    activeFocusOnTab: canToggle
    Accessible.role: Accessible.Button
    Accessible.name: label + ", " + word + (flag !== "" ? ", " + flag.replace("\n", " ") : "")
    Keys.onSpacePressed: if (canToggle) toggled()
    Keys.onReturnPressed: if (canToggle) toggled()

    Rectangle {
        anchors.fill: parent; radius: Tokens.tileRadius
        color: tile.pending ? Tokens.fade(Tokens.amber, 0.06) : tile.glowing ? Tokens.fade(Tokens.accent, 0.05) : Tokens.fade(Tokens.text, tile.dead ? 0.02 : 0.03)
        border.width: 1
        border.color: tile.pending ? Tokens.fade(Tokens.amber, 0.45) : tile.glowing ? Tokens.lampBorder : Tokens.fade(Tokens.accent, tile.dead ? 0.08 : 0.16)
    }
    Image { visible: tile.glowing; anchors.fill: parent; anchors.margins: 1; source: "assets/" + tile.glow }
    Mono { x: 16; y: 14; height: 14; width: tile.width - 44; fontSizeMode: Text.HorizontalFit; minimumPixelSize: 6; text: tile.label; size: 10; color: tile.ink; opacity: 0.75 }
    Image {
        visible: tile.glowing && !tile.pending && tile.dot.a > 0
        x: dot.x + dot.width / 2 - 24; y: dot.y + dot.height / 2 - 24; width: 48; height: 48
        source: "assets/glow-lamp.png"
    }
    Rectangle {
        id: dot
        objectName: "dot"
        visible: tile.glowing || tile.pending
        x: tile.width - 16 - 9; y: 17; width: 9; height: 9; radius: 4.5
        color: tile.pending ? Tokens.amber : tile.dot
    }
    T {
        objectName: "word"
        x: 16; y: tile.height - 62 - (tile.flagLines.length > 1 ? 10 : 0); height: 44
        text: tile.word; size: 42; wght: 200; tracking: -0.04
        color: tile.dead ? Tokens.textMuted : tile.state === "off" ? Tokens.fade(Tokens.text, 0.6) : tile.ink
        opacity: tile.pending ? 0.55 : 1
    }
    Repeater {
        model: tile.flagLines
        delegate: Mono {
            required property string modelData
            required property int index
            objectName: index === tile.flagLines.length - 1 ? "flag" : "flag-" + index
            x: 16; y: tile.height - 18 - 12 * (tile.flagLines.length - 1 - index); height: 12; width: tile.width - 24; elide: Text.ElideRight
            text: modelData; size: 8; color: tile.dead ? Tokens.textMuted : Tokens.amber
        }
    }
    Rectangle {
        visible: tile.activeFocus
        anchors.fill: parent; anchors.margins: -3; radius: Tokens.tileRadius + 3
        color: "transparent"; border.width: 2; border.color: Tokens.accent
    }
    MouseArea { anchors.fill: parent; enabled: tile.canToggle; onClicked: tile.toggled() }
}
