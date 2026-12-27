import QtQuick
// The wake screen, the standard first screen of every surface (docs/layouts/README.md):
// shown from start-up or a wake until the first live data, or until WakePresenter's time limit.
// The Rupert "R" in its circle with a brighter arc travelling round it, WAKING UP and, given a
// clock, the time. In a pack's look (`theme`: its Tokens) with the pack's own art (`arc`,
// `glow` and, if any, `background`; otherwise `backgroundColor`).
// It handles no touches itself; the surface's wake shield (WakeShield.qml) takes them all.
//
// The arc is one small pre-rendered image turned by one animation, which runs only while this
// screen is loaded and so never longer than the presenter's limit. No blur, no shader.
Item {
    id: wake
    property var theme
    property var clock: null          // ClockPresenter; without one, no time is shown
    property url background: ""
    property color backgroundColor: "transparent"
    property url arc
    property url glow
    property color wordColor: theme.fade(theme.text, 0.55)
    readonly property int ring: 72
    Rectangle { anchors.fill: parent; color: wake.backgroundColor; visible: wake.background == "" }
    Image { anchors.fill: parent; source: wake.background; visible: wake.background != "" }
    Item {
        id: centre
        width: wake.ring; height: wake.ring
        anchors.horizontalCenter: parent.horizontalCenter; y: 244
        Image { anchors.centerIn: parent; width: 200; height: 200; source: wake.glow }
        FrameMark { theme: wake.theme; size: wake.ring; glyph: 41; ring: wake.theme.fade(wake.theme.accent, 0.22) }
        Image {
            objectName: "wake-arc"
            anchors.centerIn: parent; width: 80; height: 80; source: wake.arc
            RotationAnimation on rotation { from: 0; to: 360; duration: 1600; loops: Animation.Infinite }
        }
    }
    FrameMono {
        objectName: "wake-word"
        theme: wake.theme
        anchors.horizontalCenter: parent.horizontalCenter; anchors.top: centre.bottom; anchors.topMargin: 26
        height: 16; text: "WAKING UP"; tracking: 0.24; color: wake.wordColor
    }
    FrameText {
        theme: wake.theme
        visible: wake.clock !== null && wake.clock !== undefined && wake.clock.valid
        anchors.horizontalCenter: parent.horizontalCenter; anchors.top: centre.bottom; anchors.topMargin: 56
        height: 48; text: visible ? wake.clock.time : ""; size: 44; wght: 200; tracking: -0.04
        color: wake.theme.fade(wake.theme.text, 0.35)
    }
    Accessible.role: Accessible.Indicator
    Accessible.name: "Rupert is waking up"
}
