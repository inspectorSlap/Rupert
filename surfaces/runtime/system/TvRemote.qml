import QtQuick
import "frame"
import "TvApps.js" as TvApps
// The TV remote, one file for every surface: what is on, transport, power, the d-pad, volume and
// back / home / mute, and the streaming apps along the bottom. A pack passes its tokens as `theme`
// and its assets folder (tv-art-slim, dpad, chevrons, back, forward, play, pause, play-pause,
// power); it never keeps its own remote. A control is created only for a key the gateway lists for
// this TV, so an unsupported button is absent, not dead. Positions do not move when a key is
// missing.
Item {
    id: page
    property var theme         // the pack's Tokens: colours, fonts, fade(), motionMs, renderType
    property string assets     // the pack's assets folder, with a trailing slash: its TV art, d-pad and icons
    property var remote        // TvPresenter
    property var caps          // Capabilities
    property var typing: null  // TvTextPresenter (tv-text-v1), or null: no KEYBOARD key
    property var titles: null  // TvTitlesPresenter (tv-titles-v1), or null: the card never shows a title
    // KEYBOARD was tapped: the frame raises the keyboard slider.
    signal keyboardRequested()

    component Label: FrameMono { theme: page.theme; tracking: 0.14 }
    component Words: FrameText { theme: page.theme }

    // Which app is in front comes from the TV (tv-app-v1): the app, never a title. A title
    // shows only where the simulator's fixtures say, for the design renders.
    readonly property bool told: caps.nowPlaying && remote.front === ""
    readonly property bool onApp: remote.front !== ""
    readonly property string playState: told ? (caps.fx.playing ? "on" : "off") : "unknown"
    readonly property string playKey: remote.choose(playState, "play", "pause", "play_pause")

    // An app takes seconds to open, so a tap on it is answered at once: LOADING with the app's
    // mark, then ON TV, so the person knows the tap was heard. It is the tap that is shown; nothing
    // is read from the TV. A refusal ends it at once.
    // On a TV that is off the gateway turns it on first and then sends the app: that
    // takes ten to thirty seconds and says so, TURNING THE TV ON, until the TV is on.
    property string launching: ""
    property bool waking: false
    property int loadingMs: 8000
    property int wakingMs: 75000            // as long as the tablet waits for the app key's result
    Timer { id: loading; interval: page.waking ? page.wakingMs : page.loadingMs; onTriggered: page.launching = "" }
    onLaunchingChanged: if (launching === "") waking = false
    function launch(key) { waking = remote.power === "off"; launching = key; loading.restart() }
    Connections {
        target: page.remote
        function onRejected(name) {
            if (name === page.launching) { loading.stop(); page.launching = "" }
        }
        function onAccepted(name) { if (name === page.launching && page.waking) { page.waking = false; loading.restart() } }
        // A TV turned off is never shown loading an app.
        function onPowerChanged() {
            if (page.remote.power === "off") { loading.stop(); page.launching = "" }
        }
    }
    readonly property string shownApp: launching !== "" ? launching : remote.front

    // The same for power: TURNING ON (or OFF) at once after a tap. The state is the TV's
    // presenter's (TvPresenter.powering), so every view of this TV says the same.
    // It is a label: no key looks at it, so every tap made while it shows is sent. The hero
    // shows the newest tap, so an app tapped while the TV comes on says LOADING like any other
    // (the gateway may hold it a few seconds until the TV answers); if that app is turned down
    // while the TV is still coming on, TURNING ON is what shows again.
    readonly property string powering: launching !== "" ? "" : remote.powering

    // A title this room opened (tv-titles-v1): OPENING, then OPENED FROM HERE with the service
    // and the time, or an amber word for ten seconds when it did not go. A past fact, never a
    // playback state; the presenter says when it is shown and the gateway clears it. Power
    // changing and an app that was just tapped come first.
    readonly property string titleKind: titles !== null && powering === "" ? titles.heroKind : ""
    readonly property bool titleLabelOn: titleKind === "opening" || titleKind === "notice" || (titleKind === "opened" && launching === "")
    readonly property bool titleBodyOn: titleLabelOn && titles.heroTitle !== ""

    // One key. `send` is the gateway key name; an empty name means there is nothing to send.
    component Key: Rectangle {
        id: key
        property string name: ""
        property string send: ""
        property bool refused: false
        visible: send !== "" && page.remote.offers(send)
        opacity: page.remote.usable ? 1 : 0.5
        color: refused ? page.theme.fade(page.theme.amber, 0.18) : "transparent"
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button; Accessible.name: name
        function flash() { refused = true; clear.restart() }
        // The key that was tapped, captured before sending: the reply can change `send` (power).
        signal taken(string key)
        function fire() { var k = send; if (page.remote.press(k)) taken(k); else flash() }
        // The gateway can also turn a key down after taking it. Same mark, on the same key.
        Connections { target: page.remote; function onRejected(name) { if (name === key.send && key.visible) key.flash() } }
        Keys.onSpacePressed: fire()
        Keys.onReturnPressed: fire()
        // A refusal is shown briefly. The key is not sent again.
        Timer { id: clear; interval: page.theme.motionMs; onTriggered: key.refused = false }
        // True while a finger is on the key, drawn by the layer below, so a key that sets its
        // own colour (power, play, the apps) still shows the press.
        readonly property bool down: area.pressed
        Rectangle {
            objectName: "key-pressed"
            visible: key.down
            anchors.fill: parent; radius: key.radius; color: page.theme.fade(page.theme.text, 0.10)
        }
        Rectangle {
            visible: key.activeFocus
            anchors.fill: parent; anchors.margins: -3; radius: key.radius + 3
            color: "transparent"; border.width: 2; border.color: page.theme.accent
        }
        MouseArea { id: area; anchors.fill: parent; enabled: page.remote.usable; onClicked: key.fire() }
    }
    component Round: Key {
        width: 52; height: 52; radius: 26
        border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14)
    }

    // What is on.
    Item {
        objectName: "hero"
        y: 16; width: page.width; height: 84
        opacity: page.remote.usable ? 1 : 0.6
        Accessible.role: Accessible.StaticText
        Accessible.name: page.powering !== "" ? "TV, " + heroWord.text : page.launching !== "" ? (page.waking ? "Turning the TV on for " : "Loading ") + heroWord.text : page.onApp ? "On TV, " + heroWord.text : page.told ? "On TV, " + page.caps.fx.title : "TV, " + heroWord.text
        Image { anchors.fill: parent; source: page.assets + "tv-art-slim.png" }
        Rectangle { anchors.fill: parent; radius: 20; color: "transparent"; border.width: 1; border.color: page.theme.fade(page.theme.accent2, 0.18) }
        Label { x: 18; y: 12; height: 14; size: 9; color: page.theme.accent2
               visible: !page.titleLabelOn
               objectName: "hero-label"
               text: page.powering !== "" ? "TV" : page.launching !== "" ? (page.waking ? "TURNING THE TV ON" : "LOADING") : page.onApp ? "ON TV" : page.told ? "ON TV" + (page.caps.fx.episode !== "" ? " · " + page.caps.fx.episode : "") : "TV" }
        Words {
            id: heroWord
            objectName: "hero-title"
            visible: !page.titleBodyOn
            x: 18; y: 32; width: parent.width - 36 - (heroMark.visible ? heroMark.width + 12 : 0); height: 32; elide: Text.ElideRight
            size: 24; wght: 200; tracking: -0.02
            // An unknown TV is never written as off.
            text: page.powering !== "" ? (page.powering === "on" ? "Turning on" : "Turning off")
                : page.shownApp !== "" ? TvApps.app(page.shownApp).name : page.told ? page.caps.fx.title
                : page.remote.power === "on" ? "On" : page.remote.power === "off" ? "Off" : "—"
        }
        // The app's mark, while it loads and once it is on.
        Rectangle {
            id: heroMark
            objectName: "hero-mark"
            readonly property var look: TvApps.app(page.shownApp)
            visible: !page.titleBodyOn && (page.shownApp !== "" || page.powering !== "")
            x: parent.width - 18 - width; y: (parent.height - height) / 2; width: 48; height: 48; radius: 13
            color: page.powering !== "" ? page.theme.fade(page.theme.red, 0.18) : look.bg
            border.width: 1; border.color: page.theme.fade(page.powering !== "" ? page.theme.red : page.theme.text, page.powering !== "" ? 0.40 : 0.14)
            Words { visible: page.powering === ""; anchors.centerIn: parent; text: heroMark.look.mark; size: Math.min(20, heroMark.look.size + 2); wght: 700; color: heroMark.look.ink }
            Image { visible: page.powering !== ""; anchors.centerIn: parent; width: 22; height: 22; source: page.assets + "power.png" }
            // Breathes while loading or turning on / off, steady once there.
            SequentialAnimation on opacity {
                running: page.launching !== "" || page.powering !== ""; loops: Animation.Infinite
                alwaysRunToEnd: true
                NumberAnimation { to: 0.45; duration: 600; easing.type: Easing.InOutQuad }
                NumberAnimation { to: 1.0; duration: 600; easing.type: Easing.InOutQuad }
            }
        }
    }

    // The same card with a title this room opened (tv-titles-v1): the label, the title, and its
    // thumbnail (or the service's mark) where the app's mark sits, the mark on its corner.
    Item {
        objectName: "hero-titled"
        visible: page.titleLabelOn
        y: 16; width: page.width; height: 84
        opacity: page.remote.usable ? 1 : 0.6
        Accessible.role: Accessible.StaticText
        Accessible.name: page.titles !== null ? page.titles.heroLabel + (page.titleBodyOn ? ", " + page.titles.heroTitle : "") : ""
        Label {
            objectName: "hero-titled-label"
            x: 18; y: 12; height: 14; width: parent.width - 36 - (heroArt.visible ? heroArt.width + 12 : 0); size: 9; elide: Text.ElideRight
            color: page.titles !== null && page.titles.heroAmber ? page.theme.amber : page.theme.accent2
            text: page.titles !== null ? page.titles.heroLabel : ""
        }
        Words {
            objectName: "hero-titled-title"
            visible: page.titleBodyOn
            x: 18; y: 32; width: parent.width - 36 - heroArt.width - 12; height: 32; elide: Text.ElideRight
            size: 24; wght: 200; tracking: -0.02
            text: page.titles !== null ? page.titles.heroTitle : ""
        }
        TvTitleArt {
            id: heroArt
            objectName: "hero-art"
            visible: page.titleBodyOn
            x: parent.width - 18 - width; y: 9; width: 44; height: 66
            theme: page.theme; titles: page.titles
            thumb: page.titles !== null ? page.titles.heroThumb : null
            service: page.titles !== null ? page.titles.heroService : ""
            markSize: 40; badge: true; badgeSize: 20
            // Breathes while the open is out (40 s at most), steady once answered.
            SequentialAnimation on opacity {
                running: page.titleKind === "opening"; loops: Animation.Infinite
                alwaysRunToEnd: true
                NumberAnimation { to: 0.45; duration: 600; easing.type: Easing.InOutQuad }
                NumberAnimation { to: 1.0; duration: 600; easing.type: Easing.InOutQuad }
            }
        }
    }

    // Transport, settings and power. 26 px or more between rows.
    Item {
        objectName: "transport"
        y: 122; width: page.width; height: 68
        Round {
            objectName: "tv-rewind"; name: "Rewind"; send: "rewind"; y: 8
            Image { anchors.centerIn: parent; width: 22; height: 22; source: page.assets + "back.png" }
        }
        Rectangle {
            visible: play.visible
            x: 60; y: -6; width: 80; height: 80; radius: 40; color: page.theme.fade(page.theme.accent, 0.12)
            opacity: play.opacity
        }
        Key {
            id: play
            objectName: "tv-play"
            name: page.playState === "on" ? "Pause" : page.playState === "off" ? "Play" : "Play or pause"
            send: page.playKey
            x: 66; width: 68; height: 68; radius: 34
            color: refused ? page.theme.amber : page.theme.accent
            Image {
                anchors.centerIn: parent; width: 26; height: 26
                source: page.assets + (page.playState === "on" ? "pause" : page.playState === "off" ? "play" : "play-pause") + ".png"
            }
        }
        Round {
            objectName: "tv-fast_forward"; name: "Fast forward"; send: "fast_forward"; x: 148; y: 8
            Image { anchors.centerIn: parent; width: 22; height: 22; source: page.assets + "forward.png" }
        }
        // KEYBOARD (tv-text-v1): raises the shared keyboard slider (TvKeyboard.qml, placed by the
        // frame). Created only where the tv-text capability is advertised and the TV is reported;
        // a small accent dot while this tablet holds the keyboard connection open.
        Rectangle {
            id: keyboardKey
            objectName: "tv-keyboard"
            visible: page.typing !== null && page.typing.present
            x: (148 + 52 + page.width - 52) / 2 - 26; y: 8; width: 52; height: 52; radius: 26
            color: "transparent"
            border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14)
            opacity: page.remote.usable ? 1 : 0.5
            activeFocusOnTab: visible
            Accessible.role: Accessible.Button; Accessible.name: "Keyboard"
            Keys.onSpacePressed: page.keyboardRequested()
            Keys.onReturnPressed: page.keyboardRequested()
            Rectangle {
                visible: keyboardArea.pressed
                anchors.fill: parent; radius: parent.radius; color: page.theme.fade(page.theme.text, 0.10)
            }
            Rectangle {
                visible: keyboardKey.activeFocus
                anchors.fill: parent; anchors.margins: -3; radius: keyboardKey.radius + 3
                color: "transparent"; border.width: 2; border.color: page.theme.accent
            }
            Image {
                anchors.centerIn: parent; width: 22; height: 22
                source: "assets/keyboard" + (page.theme.icons === "dark" ? "-dark" : "") + ".png"
                opacity: page.theme.icons === "dark" ? 0.85 : 0.9
            }
            Rectangle {
                objectName: "tv-keyboard-held"
                visible: page.typing !== null && page.typing.holding
                x: 38; y: 6; width: 8; height: 8; radius: 4; color: page.theme.accent
            }
            MouseArea { id: keyboardArea; anchors.fill: parent; enabled: page.remote.usable; onClicked: page.keyboardRequested() }
        }
        Round {
            objectName: "tv-power"
            name: "TV power" + (page.remote.power === "unknown" ? "" : ", " + page.remote.power)
            send: page.remote.powerKey
            onTaken: (k) => page.remote.powerTapped(k)
            x: page.width - 52; y: 8
            color: refused ? page.theme.fade(page.theme.amber, 0.18) : page.theme.fade(page.theme.red, page.remote.power === "on" ? 0.18 : 0.08)
            border.color: page.theme.fade(page.theme.red, page.remote.power === "unknown" ? 0.18 : 0.40)
            Image { anchors.centerIn: parent; width: 22; height: 22; source: page.assets + "power.png"; opacity: page.remote.power === "unknown" && !page.remote.unanswered ? 0.5 : 1 }
            // The TV is not answering the gateway: a small amber mark. Every key still goes.
            Rectangle {
                objectName: "tv-unanswered"
                visible: page.remote.unanswered
                x: parent.width - 10; y: 0; width: 10; height: 10; radius: 5; color: page.theme.amber
            }
        }
    }

    // D-pad, volume, and back / home / mute.
    Item {
        y: 216; width: 184; height: 184
        Image { anchors.fill: parent; source: page.assets + "dpad.png" }
        Rectangle { anchors.fill: parent; radius: 92; color: "transparent"; border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14) }
        Key { name: "Up"; send: "up"; x: 64; y: 2; width: 56; height: 56; radius: 28
              Image { anchors.centerIn: parent; width: 20; height: 20; source: page.assets + "chevron-up.png" } }
        Key { name: "Down"; send: "down"; x: 64; y: 126; width: 56; height: 56; radius: 28
              Image { anchors.centerIn: parent; width: 20; height: 20; source: page.assets + "chevron-down.png" } }
        Key { name: "Left"; send: "left"; x: 2; y: 64; width: 56; height: 56; radius: 28
              Image { anchors.centerIn: parent; width: 20; height: 20; source: page.assets + "chevron-left.png" } }
        Key { name: "Right"; send: "right"; x: 126; y: 64; width: 56; height: 56; radius: 28
              Image { anchors.centerIn: parent; width: 20; height: 20; source: page.assets + "chevron-right.png" } }
        Key {
            objectName: "tv-ok"
            name: "OK"; send: "ok"
            x: 57; y: 57; width: 70; height: 70; radius: 35
            color: refused ? page.theme.fade(page.theme.amber, 0.18) : page.theme.fade(page.theme.accent, 0.12)
            border.width: 1; border.color: page.theme.fade(page.theme.accent, 0.35)
            Label { anchors.centerIn: parent; text: "OK"; size: 12; color: page.theme.text }
        }
    }
    Rectangle {
        x: 204; y: 216; width: 56; height: 184; radius: 28
        color: "transparent"; border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14)
        Key { objectName: "tv-volume-up"; name: "Volume up"; send: "volume_up"; x: 2; y: 2; width: 52; height: 60; radius: 26
              Words { anchors.centerIn: parent; text: "+"; size: 24; wght: 200 } }
        Label { anchors.centerIn: parent; text: "VOL"; size: 9; tracking: 0.18 }
        Key { objectName: "tv-volume-down"; name: "Volume down"; send: "volume_down"; x: 2; y: 122; width: 52; height: 60; radius: 26
              Words { anchors.centerIn: parent; text: "−"; size: 24; wght: 200 } }
    }
    Column {
        x: 280; y: 216; spacing: 17
        Repeater {
            model: [{ label: "BACK", key: "back" }, { label: "HOME", key: "home" }, { label: "MUTE", key: "" }]
            delegate: Key {
                required property var modelData
                objectName: "tv-" + modelData.label.toLowerCase()
                width: 76; height: 50; radius: 16
                name: modelData.label + (modelData.key === "" && page.remote.muted === "on" ? ", on" : "")
                send: modelData.key !== "" ? modelData.key : page.remote.muteKey
                color: refused ? page.theme.fade(page.theme.amber, 0.18)
                     : modelData.key === "" && page.remote.muted === "on" ? page.theme.fade(page.theme.accent, 0.16) : "transparent"
                border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14)
                Label { anchors.centerIn: parent; text: parent.modelData.label; size: 10; color: page.theme.text }
            }
        }
    }

    // Streaming apps. Each exists only once the gateway lists its key for this TV. The one the
    // TV shows now has a ring. The marks are drawn placeholders until bundled icons replace them.
    Row {
        objectName: "apps"
        y: 430; spacing: (page.width - 7 * 44) / 6
        Repeater {
            model: TvApps.order.map(function(k) { var a = TvApps.app(k); return { key: k, label: a.label, mark: a.mark, bg: a.bg, ink: a.ink, size: a.size } })
            delegate: Item {
                id: app
                required property var modelData
                width: 44; height: 62
                Key {
                    objectName: "tv-" + app.modelData.key
                    width: 44; height: 44; radius: 12
                    name: app.modelData.label.charAt(0) + app.modelData.label.slice(1).toLowerCase()
                    send: app.modelData.key
                    onTaken: (k) => page.launch(k)
                    color: refused ? page.theme.amber : app.modelData.bg
                    border.width: 1; border.color: page.theme.fade(page.theme.text, 0.12)
                    Words { anchors.centerIn: parent; text: app.modelData.mark; size: app.modelData.size; wght: 700; color: app.modelData.ink }
                }
                // The app the TV shows now.
                Rectangle {
                    objectName: "front-" + app.modelData.key
                    visible: page.remote.front === app.modelData.key && page.remote.offers(app.modelData.key)
                    x: -3; y: -3; width: 50; height: 50; radius: 14
                    color: "transparent"; border.width: 2; border.color: page.theme.accent
                }
                Label {
                    visible: page.remote.offers(app.modelData.key)
                    y: 50; width: 44; height: 12; horizontalAlignment: Text.AlignHCenter
                    text: app.modelData.label; size: 7; tracking: 0.06
                }
            }
        }
    }
}
