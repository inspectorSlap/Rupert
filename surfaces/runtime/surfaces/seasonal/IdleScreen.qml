import QtQuick
import "."
// Shown while the panel is dimmed or off: a low-light clock, the scene the lamps are in and,
// where the TV says what it is showing, that. It handles no touches itself; the surface's
// wake shield sits above it and takes them all.
Item {
    id: idle
    property var scenes      // ScenePresenter
    property var caps        // Capabilities
    property var clock       // ClockPresenter
    property var remote      // TvPresenter

    // The scene the gateway reports the lamps in, or "" when it reports none.
    readonly property string sceneName: {
        for (var i = 0; i < scenes.items.count; ++i)
            if (scenes.items.get(i).state === "active") return scenes.items.get(i).label.toUpperCase()
        return ""
    }
    readonly property bool playingKnown: caps.nowPlaying

    Image { anchors.fill: parent; source: "assets/bg-idle.png" }
    Mark {
        x: 24; y: 22; size: 26; glyph: 15
        ring: Tokens.fade(Tokens.accent, 0.22); ink: Tokens.fade(Tokens.rose, 0.75)
    }
    Mono {
        objectName: "idle-scene"
        visible: idle.sceneName !== ""
        anchors.right: parent.right; anchors.rightMargin: 24; y: 22; height: 26
        text: "SCENE · " + idle.sceneName; color: Tokens.fade(Tokens.text, 0.55)
    }

    T {
        x: 24; y: idle.playingKnown ? 342 : 470; height: 16
        text: {
            var parts = []
            if (idle.clock.dateLine !== "") parts.push(idle.clock.dateLine)
            if (idle.caps.weather) parts.push(idle.caps.temperature)
            return parts.join(" · ")
        }
        size: 12; wght: 600; tracking: 0.24; color: Tokens.accent2
    }
    T {
        x: 24; y: idle.playingKnown ? 368 : 496; height: 110
        text: idle.clock.time; size: 120; wght: 200; tracking: -0.055
        color: Tokens.fade(Tokens.text, 0.88)
    }

    // What is on the TV. Only where something reports it; this TV's own state is on the
    // main screen.
    Loader {
        objectName: "idle-tv"
        active: idle.playingKnown
        x: 24; y: 522; width: parent.width - 48; height: 94
        sourceComponent: Rectangle {
            radius: 18; color: Tokens.fade(Tokens.text, 0.03)
            border.width: 1; border.color: Tokens.fade(Tokens.accent2, 0.14)
            Image { x: 15; y: 15; width: 64; height: 64; source: "assets/tv-art-idle.png" }
            Mono { x: 93; y: 19; height: 14; size: 10; tracking: 0.16; color: Tokens.accent
                   text: idle.caps.fx.playing ? "ON TV" : "PAUSED" }
            T { x: 93; y: 35; height: 26; width: parent.width - 108; elide: Text.ElideRight
                text: idle.caps.fx.title; size: 20; wght: 300; tracking: -0.01 }
            Rectangle {
                x: 93; y: 69; width: parent.width - 108; height: 2; radius: 1; color: Tokens.fade(Tokens.text, 0.14)
                Rectangle { width: parent.width * idle.caps.fx.progress; height: 2; radius: 1; color: Tokens.fade(Tokens.text, 0.8) }
            }
        }
    }
}
