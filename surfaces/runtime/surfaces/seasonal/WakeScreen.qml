import QtQuick
import "."
import "../../system/frame"
// The wake screen in this pack's look and art: the shared FrameWakeScreen (runtime/system/frame).
FrameWakeScreen {
    theme: Tokens; background: Qt.resolvedUrl("assets/bg.png")
    arc: Qt.resolvedUrl("assets/wake-arc.png"); glow: Qt.resolvedUrl("assets/wake-glow.png")
}
