import QtQuick
import "."
// The TV as one strip: power, volume and mute, the same keys as the remote, and only those the
// gateway lists. On Home, and on the resting screen while the TV is on, in the
// same place on both.
// A tap on power says TURNING ON / OFF at once, until the TV reports that state, a result shows it
// on, or the presenter's bounded time passes (TvPresenter.powering); the state is the TV
// presenter's, so Home and the remote always say the same. It is a label and holds no
// tap back. A refusal flashes the key. Nothing is repeated.
Rectangle {
    id: card
    property var remote         // TvPresenter
    property int fingers: 0     // keys pressed now (the resting screen stays until it is none)
    width: 360; height: 72
    radius: 20; color: Tokens.surface; border.width: 1; border.color: Tokens.border
    opacity: card.remote.usable ? 1 : 0.6

    readonly property string powering: card.remote.powering

    component Key: Rectangle {
        id: key
        property string send: ""
        property string name: ""
        property bool refused: false
        property int reach: 2            // extra touch area round the drawn key
        signal taken(string key)
        visible: send !== "" && card.remote.offers(send)
        border.width: 1; border.color: Tokens.border
        color: refused ? Tokens.fade(Tokens.amber, 0.18) : area.pressed ? Tokens.fade(Tokens.text, 0.06) : Tokens.surface
        activeFocusOnTab: visible && card.remote.usable
        Accessible.role: Accessible.Button; Accessible.name: name
        function flash() { refused = true; clear.restart() }
        function fire() { var k = send; if (card.remote.press(k)) taken(k); else flash() }
        Keys.onSpacePressed: fire()
        Keys.onReturnPressed: fire()
        Timer { id: clear; interval: Tokens.motionMs; onTriggered: key.refused = false }
        Connections { target: card.remote; function onRejected(name) { if (name === key.send && key.visible) key.flash() } }
        Rectangle {
            visible: key.activeFocus
            anchors.fill: parent; anchors.margins: -3; radius: key.radius + 3
            color: "transparent"; border.width: 2; border.color: Tokens.accent
        }
        MouseArea { id: area; anchors.fill: parent; anchors.margins: -key.reach; enabled: card.remote.usable; onPressedChanged: card.fingers += pressed ? 1 : -1; onClicked: key.fire() }
    }

    Mono {
        objectName: "home-tv-label"
        x: 18; y: 12; height: 16; size: 10
        text: card.powering === "on" ? "TURNING ON" : card.powering === "off" ? "TURNING OFF" : "TV"
        color: card.powering !== "" ? Tokens.accent2 : Tokens.textMuted
    }
    T {
        objectName: "home-tv-word"
        x: 18; y: 30; height: 28; size: 20; wght: 500
        // An unknown TV is never written as off.
        text: card.remote.power === "on" ? "On" : card.remote.power === "off" ? "Off" : "—"
    }
    Key {
        objectName: "home-tv-power"
        x: 110; y: 12; width: 48; height: 48; radius: 24; reach: 0
        name: "TV power" + (card.remote.power === "unknown" ? "" : ", " + card.remote.power)
        send: card.remote.powerKey
        onTaken: (k) => card.remote.powerTapped(k)
        color: refused ? Tokens.fade(Tokens.amber, 0.18) : Tokens.fade(Tokens.red, card.remote.power === "on" ? 0.12 : 0.06)
        border.color: Tokens.fade(Tokens.red, card.remote.power === "unknown" ? 0.18 : 0.35)
        Image { anchors.centerIn: parent; width: 20; height: 20; source: "assets/power.png"; opacity: card.remote.power === "unknown" && !card.remote.unanswered ? 0.5 : 1 }
        // The TV is not answering the gateway: a small amber mark. Every key still goes.
        Rectangle { objectName: "home-tv-unanswered"; visible: card.remote.unanswered === true
                    x: parent.width - 10; y: 0; width: 10; height: 10; radius: 5; color: Tokens.amber }
    }
    Key {
        objectName: "home-tv-volume_down"
        x: 168; y: 14; width: 52; height: 44; radius: 22
        name: "Volume down"; send: "volume_down"
        T { anchors.centerIn: parent; text: "−"; size: 20; wght: 400 }
    }
    Mono { x: 224; y: 14; width: 28; height: 44; horizontalAlignment: Text.AlignHCenter; text: "VOL"; size: 9; color: Tokens.textSubtle }
    Key {
        objectName: "home-tv-volume_up"
        x: 254; y: 14; width: 52; height: 44; radius: 22
        name: "Volume up"; send: "volume_up"
        T { anchors.centerIn: parent; text: "+"; size: 20; wght: 400 }
    }
    Key {
        objectName: "home-tv-mute"
        x: 312; y: 14; width: 36; height: 44; radius: 18; reach: 6
        name: "Mute" + (card.remote.muted === "on" ? ", on" : "")
        send: card.remote.muteKey
        color: refused ? Tokens.fade(Tokens.amber, 0.18) : card.remote.muted === "on" ? Tokens.fade(Tokens.accent, 0.12) : Tokens.surface
        Image { anchors.centerIn: parent; width: 16; height: 16; source: "assets/mute.png" }
    }
}
