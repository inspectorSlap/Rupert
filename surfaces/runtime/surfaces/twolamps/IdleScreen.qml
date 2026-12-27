import QtQuick
import "."
// Shown while the panel is dimmed or off: a low-light clock and what the lamps are doing (the two lamps; the ceiling
// is on the Lights tab).
// It handles no touches itself; the surface's wake shield sits above it and takes them all.
Item {
    id: idle
    property var lights      // LightPresenter
    property string ceilingLight: ""   // the ceiling's light id, "" for none
    property var caps        // Capabilities
    property var clock       // ClockPresenter

    Image { anchors.fill: parent; source: "assets/bg-idle.png" }
    Mark {
        x: 26; y: 22; size: 26; glyph: 15
        ring: Tokens.fade(Tokens.accent, 0.20); ink: Tokens.fade(Tokens.rose, 0.70)
    }

    T {
        x: 26; y: 410; height: 16
        text: {
            var parts = []
            if (idle.clock.dateLine !== "") parts.push(idle.clock.dateLine)
            if (idle.caps.weather) parts.push(idle.caps.temperature)
            return parts.join(" · ")
        }
        size: 12; wght: 600; tracking: 0.24; color: Tokens.fade(Tokens.accent, 0.60)
    }
    T {
        x: 26; y: 436; height: 114
        text: idle.clock.time; size: 124; wght: 200; tracking: -0.055
        color: Tokens.fade(Tokens.text, 0.78)
    }

    Row {
        x: 26; y: 594; height: 16; spacing: 22
        Repeater {
            model: idle.lights.tiles
            delegate: Row {
                required property var model
                readonly property bool known: model.state === "on" || model.state === "off"
                // The lamps, as before the ceiling came (2026-12-20): the ceiling is on the Lights tab.
                visible: model.lightId !== idle.ceilingLight
                width: visible ? implicitWidth : 0
                height: 16; spacing: 8
                Item {
                    width: 7; height: 16
                    Image {
                        visible: model.state === "on"
                        x: -16.5; y: -12; width: 40; height: 40; source: "assets/glow-idle.png"
                    }
                    Rectangle {
                        y: 4.5; width: 7; height: 7; radius: 3.5
                        color: model.state === "on" ? Tokens.lampDot : "transparent"
                        border.width: model.state === "on" ? 0 : 1; border.color: Tokens.fade(Tokens.text, 0.35)
                    }
                }
                Mono {
                    height: 16; color: Tokens.fade(Tokens.text, 0.55)
                    // A light whose state is not known is never written as off.
                    text: model.label + " " + (parent.known ? model.word.toUpperCase() : "—")
                }
            }
        }
    }
    Mono {
        visible: idle.caps.alarm
        anchors.right: parent.right; anchors.rightMargin: 26; y: 594; height: 16
        text: idle.caps.fx ? "ALARM " + idle.caps.fx.alarm : ""; color: Tokens.fade(Tokens.text, 0.55)
    }

}
