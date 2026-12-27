import QtQuick
import "."
// A main light control on the Lights page: Lamps (both lamps as one) or Ceiling. It draws the
// state a presenter gives it and decides nothing itself. A tap is one command.
Item {
    id: tile
    property string label: ""
    property string state: "offline"   // offline | syncing | unavailable | pending | on | partial | off | unknown
    property string word: "—"
    property string flag: ""
    property bool lit: false           // drawn lit: on, or on was asked for while pending
    property bool canToggle: false
    property bool dimmed: false
    property color dot: Tokens.lampDot // the colour the lights report, or transparent for none
    property string glow: ""           // pre-rendered lit background, from assets/
    signal toggled()

    readonly property bool dead: state === "offline" || state === "syncing" || state === "unavailable" || state === "unknown"
    readonly property bool pending: state === "pending"
    readonly property bool glowing: lit && !dead

    opacity: dimmed ? 0.5 : 1
    Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
    activeFocusOnTab: canToggle
    Accessible.role: Accessible.Button
    Accessible.name: label + ", " + word + (flag !== "" ? ", " + flag : "")
    Keys.onSpacePressed: if (canToggle) toggled()
    Keys.onReturnPressed: if (canToggle) toggled()

    Rectangle {
        anchors.fill: parent; radius: Tokens.tileRadius
        color: tile.pending ? Tokens.fade(Tokens.amber, 0.06) : Tokens.fade(Tokens.text, tile.dead ? 0.02 : 0.03)
        border.width: 1
        border.color: tile.pending ? Tokens.fade(Tokens.amber, 0.45) : Tokens.fade(Tokens.text, tile.dead ? 0.06 : 0.10)
    }
    Image { visible: tile.glowing && tile.glow !== ""; anchors.fill: parent; source: tile.glow !== "" ? "assets/" + tile.glow : "" }
    Rectangle {
        visible: tile.glowing
        anchors.fill: parent; radius: Tokens.tileRadius; color: "transparent"; border.width: 1
        border.color: tile.pending ? Tokens.fade(Tokens.amber, 0.45) : Tokens.lampBorder
    }
    Mono { x: 16; y: 14; height: 14; width: tile.width - 44; fontSizeMode: Text.HorizontalFit; minimumPixelSize: 6; text: tile.label; size: 10; color: Tokens.fade(Tokens.text, 0.62) }
    Rectangle {
        objectName: "dot"
        visible: tile.glowing || tile.pending
        x: tile.width - 16 - 11; y: 15; width: 11; height: 11; radius: 6
        color: tile.pending ? Tokens.amber : tile.dot
    }
    T {
        objectName: "word"
        x: 16; y: tile.height - 64; height: 46
        text: tile.word; size: 44; wght: 200; tracking: -0.04
        color: tile.dead ? Tokens.textMuted : tile.state === "off" ? Tokens.fade(Tokens.text, 0.62) : Tokens.text
        opacity: tile.pending ? 0.55 : 1
    }
    Mono {
        objectName: "flag"
        x: 16; y: tile.height - 18; height: 12; width: tile.width - 32; elide: Text.ElideRight
        text: tile.flag; size: 8; color: tile.dead ? Tokens.textMuted : Tokens.amber
    }
    Rectangle {
        visible: tile.activeFocus
        anchors.fill: parent; anchors.margins: -3; radius: Tokens.tileRadius + 3
        color: "transparent"; border.width: 2; border.color: Tokens.accent
    }
    MouseArea { anchors.fill: parent; enabled: tile.canToggle; onClicked: tile.toggled() }
}
