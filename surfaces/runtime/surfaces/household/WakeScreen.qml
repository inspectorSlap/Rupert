import QtQuick
import "."
import "../../system/frame"
// The wake screen in this pack's look: the shared FrameWakeScreen (runtime/system/frame).
FrameWakeScreen {
    theme: Tokens; backgroundColor: Tokens.bg
    arc: Qt.resolvedUrl("assets/wake-arc.png"); glow: Qt.resolvedUrl("assets/wake-glow.png")
}
