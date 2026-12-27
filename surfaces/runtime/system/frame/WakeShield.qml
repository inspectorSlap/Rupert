import QtQuick
// The wake shield, one for every surface (the touch-safety rule in
// runtime/surfaces/README.md). A pack places it over everything (z above its idle, wake and
// doorbell screens) and binds `hidden`: the panel dimmed or off, the window not shown, or the
// wake screen up. While hidden, every touch lands here and nowhere else.
// When the panel is showing again the shield stays up until BOTH a short settle time has passed
// AND no touch is held, so a touch that began before the wake, or arrives just after it, is
// released on the shield and can never reach a control. A new touch after that is an ordinary
// touch. Whether this covers the physical wake gesture on the tablet is a device test; the
// simulator proves only this logic.
//
// `shielded` is raised when the panel goes idle, not when it wakes, so the shield is never
// disabled for an instant at the wake and a held touch keeps its grab. The wake screen is
// covered the same way: nothing touched while it is up reaches a control, then or later, and
// when it gives way the shield stays for the same settle.
//
// `lets(x, y)` is the one way past it: a touch it answers true for is not taken, goes to whatever
// is under the shield, and is told of in `passed`. SurfaceFrame gives it, for a pack whose
// resting screen has controls of its own (`idleControls`); without it nothing passes.
MouseArea {
    id: shield
    objectName: "shield"
    property bool hidden: false
    property bool shielded: false
    property var lets: null
    signal passed()
    readonly property bool waking: shielded && !hidden
    function settleIfDone() { if (!hidden && !settle.running && !pressed) shielded = false }
    onHiddenChanged: {
        if (hidden) { shielded = true; settle.stop() }
        else settle.restart()
    }
    Component.onCompleted: if (hidden) shielded = true
    Timer { id: settle; interval: 400; onTriggered: shield.settleIfDone() }
    enabled: hidden || shielded
    preventStealing: true
    onPressed: (mouse) => { if (lets !== null && lets(mouse.x, mouse.y)) { mouse.accepted = false; passed() } }
    onReleased: settleIfDone()
    onCanceled: settleIfDone()
}
