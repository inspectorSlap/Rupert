import QtQuick
import "."
import "../../system/frame"
// The wake screen in this pack's look and art: the shared FrameWakeScreen (runtime/system/frame).
FrameWakeScreen {
    theme: Tokens; backgroundColor: Tokens.bg; wordColor: Tokens.textMuted
    arc: Qt.resolvedUrl("assets/wake-arc.png"); glow: Qt.resolvedUrl("assets/wake-glow.png")
}
