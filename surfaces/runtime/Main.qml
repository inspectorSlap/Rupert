import QtQuick
import QtQuick.Window
import QtQuick.Controls
import "surfaces/packs.js" as Packs
// Shell. It owns the window and loads one bundled surface pack into it; it holds no interface
// of its own. The root stays an ApplicationWindow (a QQuickWindow) because the heartbeat and
// redraw supervision in main.cpp attach to it.
ApplicationWindow {
    id: shell
    width: 400; height: 640; visible: true
    visibility: windowed ? Window.Windowed : Window.FullScreen
    title: surface.title
    color: pack.item && pack.item.backdrop !== undefined ? pack.item.backdrop : "#14232d"

    // Only packs compiled into this binary can be shown: each registers through its bundled
    // manifest.json (surfaces/packs.js is generated from them by CMakeLists.txt). A missing or
    // unknown assignment falls back to the interface that shipped before packs existed, so a
    // device that is not told otherwise behaves exactly as it did.
    readonly property var bundled: Packs.bundled
    readonly property string requested: typeof surfaceAssignment === "string" ? surfaceAssignment : ""
    readonly property string assigned: bundled.indexOf(requested) >= 0 ? requested : "legacy"

    Loader {
        id: pack
        anchors.fill: parent
        source: "surfaces/" + shell.assigned + "/Surface.qml"
        onStatusChanged: if (status === Loader.Error && shell.assigned !== "legacy") source = "surfaces/legacy/Surface.qml"
    }
}
