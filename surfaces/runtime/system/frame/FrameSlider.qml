import QtQuick
// Slider in a pack's look (`theme`: its Tokens): 3px track, 24px thumb with a soft ring, 44px
// touch height. The value is reported while dragging (`moved`) and once on release
// (`committed`), so a caller can choose to act only on release.
// A pack's Track.qml is this with its Tokens: `FrameSlider { theme: Tokens }`.
Item {
    id: track
    property var theme
    property real from: 1
    property real to: 100
    property real value: 1
    property string name: ""
    readonly property bool dragging: area.pressed
    signal moved(real value)
    signal committed(real value)

    height: 44
    opacity: enabled ? 1 : 0.4
    activeFocusOnTab: enabled
    Accessible.role: Accessible.Slider
    Accessible.name: name
    Keys.onLeftPressed: step(-1)
    Keys.onRightPressed: step(1)
    function step(d) { var v = Math.max(from, Math.min(to, Math.round(value) + d)); moved(v); committed(v) }

    readonly property real travel: width - thumb.width
    readonly property real position: to > from ? (Math.max(from, Math.min(to, value)) - from) / (to - from) : 0
    function valueAt(x) { return Math.round(from + Math.max(0, Math.min(1, (x - thumb.width / 2) / travel)) * (to - from)) }

    Rectangle { anchors.verticalCenter: parent.verticalCenter; width: parent.width; height: 3; radius: 2; color: track.theme.fade(track.theme.text, 0.14) }
    Rectangle { anchors.verticalCenter: parent.verticalCenter; width: thumb.x + thumb.width / 2; height: 3; radius: 2; color: track.theme.accent }
    Rectangle {
        x: thumb.x - 6; anchors.verticalCenter: parent.verticalCenter
        width: 36; height: 36; radius: 18; color: track.theme.fade(track.theme.accent, 0.16)
    }
    Rectangle {
        id: thumb
        x: track.position * track.travel; anchors.verticalCenter: parent.verticalCenter
        width: 24; height: 24; radius: 12; color: track.theme.text
    }
    Rectangle {
        visible: track.activeFocus
        anchors.fill: parent; anchors.margins: -3; radius: 8
        color: "transparent"; border.width: 2; border.color: track.theme.accent
    }
    MouseArea {
        id: area
        anchors.fill: parent
        preventStealing: true
        onPressed: (mouse) => track.moved(track.valueAt(mouse.x))
        onPositionChanged: (mouse) => { if (pressed) track.moved(track.valueAt(mouse.x)) }
        onReleased: (mouse) => track.committed(track.valueAt(mouse.x))
    }
}
