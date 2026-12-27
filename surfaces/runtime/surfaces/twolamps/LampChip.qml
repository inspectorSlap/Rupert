import QtQuick
import "."
// One lamp under the Lamps tile (Lights v4): LEFT or RIGHT, a dot when it is on, an amber outline while its request is
// out or when its last tap was not confirmed. A tap is one command for that lamp.
Rectangle {
    id: chip
    property string label: ""
    property string state: "offline"
    property string word: "—"
    property string flag: ""
    property string outcome: "idle"
    property bool lit: false
    property bool unconfirmed: false
    property bool canToggle: false
    property bool dimmed: false
    signal toggled()
    readonly property bool pending: state === "pending"
    readonly property bool on: lit && (state === "on" || pending)
    radius: height / 2
    opacity: dimmed ? 0.5 : 1
    Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
    color: pending ? Tokens.fade(Tokens.amber, 0.06) : "transparent"
    border.width: 1
    border.color: pending || unconfirmed ? Tokens.fade(Tokens.amber, 0.5) : on ? Tokens.lampBorder : Tokens.fade(Tokens.accent, 0.16)
    activeFocusOnTab: canToggle
    Accessible.role: Accessible.Button
    Accessible.name: label + ", " + word + (flag !== "" ? ", " + flag.replace("\n", " ") : "")
    Keys.onSpacePressed: if (canToggle) toggled()
    Keys.onReturnPressed: if (canToggle) toggled()
    Mono { x: 16; height: parent.height; width: parent.width - 42; fontSizeMode: Text.Fit; minimumPixelSize: 6; wrapMode: Text.WordWrap; text: chip.label; size: 10; color: chip.on ? Tokens.text : Tokens.fade(Tokens.text, 0.62) }
    Rectangle {
        anchors.right: parent.right; anchors.rightMargin: 16; anchors.verticalCenter: parent.verticalCenter
        width: 7; height: 7; radius: 3.5
        color: chip.pending ? Tokens.amber : chip.on ? Tokens.lampDot : "transparent"
        border.width: chip.on || chip.pending ? 0 : 1; border.color: Tokens.fade(Tokens.text, 0.4)
        // Unknown is never drawn as off: no dot at all.
        visible: chip.state === "on" || chip.state === "off" || chip.pending
    }
    Rectangle {
        visible: chip.activeFocus
        anchors.fill: parent; anchors.margins: -3; radius: chip.radius + 3
        color: "transparent"; border.width: 2; border.color: Tokens.accent
    }
    MouseArea { anchors.fill: parent; enabled: chip.canToggle; onClicked: chip.toggled() }
}
