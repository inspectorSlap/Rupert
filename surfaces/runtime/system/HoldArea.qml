import QtQuick
// A key that is tapped or held (Lights v4, 2026-12-20: "when a user presses and holds on a scene, it sets whatever the
// current lighting status is to that scene"). A tap, let go within `tapMs`, is the key's own action, as before. Held
// for `holdMs` while `holdable`, `progress` fills from 0 to 1 (the pack draws its ring or outline from it) and `held`
// fires once, while the finger is still down; letting go after a tap and before that does nothing. A key that is not
// holdable (Full on, All off, or saving not offered) is tapped however long it is pressed.
//
// The fill is a bounded indicator while something is in progress (build kit §2, Motion): it runs only under a finger.
MouseArea {
    id: area
    property bool holdable: false
    property int holdMs: 1000
    property int tapMs: 500
    property real progress: 0
    property bool fired: false
    property real since: 0
    signal tapped()
    signal held()
    function finish() { fill.stop(); progress = 0 }
    onPressed: {
        fired = false; since = Date.now()
        if (holdable) fill.restart()
    }
    onReleased: {
        var early = Date.now() - since < tapMs
        var was = fired
        finish()
        if (!was && containsMouse && (early || !holdable)) tapped()
    }
    onCanceled: finish()
    onHoldableChanged: if (!holdable) finish()
    property NumberAnimation fill: NumberAnimation {
        target: area; property: "progress"; from: 0; to: 1; duration: area.holdMs
        onFinished: if (area.pressed && area.holdable && area.progress >= 1) { area.fired = true; area.progress = 0; area.held() }
    }
}
