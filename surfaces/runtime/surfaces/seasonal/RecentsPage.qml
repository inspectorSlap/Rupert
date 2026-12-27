import QtQuick
import "."
// Recents: pins first, then the apps the TV has shown lately, newest first, from
// any remote (tv-app-v1). The TV reports which app is in front, never a title, so a recent is an
// app and when it was last on; a pin is a name the household chose and the app it opens. One tap opens
// the app (one key, once). Press and hold a recent to remove it: the tile asks REMOVE / KEEP.
// Pins are written on the gateway and are not removed here.
Item {
    id: page
    property var remote        // TvPresenter
    property var clock         // ClockPresenter

    // One tile per pin, then per recent app; at most eight in all, two to a row.
    readonly property var tiles: {
        var out = []
        for (var i = 0; i < remote.pins.length && out.length < 8; ++i)
            out.push({ kind: "pin", app: String(remote.pins[i].app), title: String(remote.pins[i].label), at: "" })
        for (var k = 0; k < remote.recent.length && out.length < 8; ++k)
            out.push({ kind: "recent", app: String(remote.recent[k].app), title: Tokens.app(remote.recent[k].app).name, at: String(remote.recent[k].at) })
        return out
    }
    property string asking: ""          // the recent whose tile asks REMOVE / KEEP
    Timer { id: forget; interval: 5000; onTriggered: page.asking = "" }
    onAskingChanged: if (asking !== "") forget.restart(); else forget.stop()
    onVisibleChanged: if (!visible) asking = ""

    // "NOW", "12 MIN AGO", "3 H AGO", "YESTERDAY", "4 DAYS AGO", from the tablet's clock.
    function ago(iso) {
        if (iso === "" || !clock.valid) return ""
        var then = new Date(iso), now = clock.now
        var minutes = Math.floor((now.getTime() - then.getTime()) / 60000)
        if (minutes < 2) return "NOW"
        if (minutes < 60) return minutes + " MIN AGO"
        if (minutes < 24 * 60) return Math.floor(minutes / 60) + " H AGO"
        var days = Math.floor(minutes / (24 * 60))
        return days === 1 ? "YESTERDAY" : days + " DAYS AGO"
    }

    T { y: 16; height: 50; text: "Recents"; size: 38; wght: 200; tracking: -0.03 }

    // Nothing yet: said plainly, once.
    Mono {
        objectName: "recents-empty"
        visible: page.tiles.length === 0
        y: 96; width: page.width; height: 16; text: "APPS YOU WATCH SHOW UP HERE"
    }

    Grid {
        objectName: "recents"
        y: 84; columns: 2; columnSpacing: 12; rowSpacing: 12
        Repeater {
            model: page.tiles
            delegate: Rectangle {
                id: tile
                required property var modelData
                readonly property var look: Tokens.app(modelData.app)
                readonly property bool asking: page.asking === modelData.app && modelData.kind === "recent"
                readonly property bool live: page.remote.front === modelData.app
                objectName: modelData.kind + "-" + modelData.app
                width: (page.width - 12) / 2; height: 96; radius: Tokens.tileRadius
                color: Tokens.fade(Tokens.text, 0.04)
                border.width: 1; border.color: live ? Tokens.fade(Tokens.accent, 0.55) : Tokens.fade(Tokens.text, 0.12)
                opacity: page.remote.usable && page.remote.offers(modelData.app) ? 1 : 0.5
                activeFocusOnTab: true
                Accessible.role: Accessible.Button
                Accessible.name: modelData.title + (modelData.kind === "pin" ? ", pinned, " + look.name : "")
                Keys.onSpacePressed: page.remote.press(modelData.app)
                Keys.onReturnPressed: page.remote.press(modelData.app)
                // The app's mark at the right.
                Rectangle {
                    anchors.right: parent.right; anchors.rightMargin: 12; y: 14; width: 30; height: 30; radius: 9
                    color: tile.look.bg; border.width: 1; border.color: Tokens.fade(Tokens.text, 0.12)
                    T { anchors.centerIn: parent; text: tile.look.mark; size: Math.min(13, tile.look.size); wght: 700; color: tile.look.ink }
                }
                T {
                    x: 14; y: 14; width: parent.width - 60; height: 46
                    text: tile.modelData.title; size: 16; wght: 500; wrapMode: Text.WordWrap; maximumLineCount: 2
                    elide: Text.ElideRight; verticalAlignment: Text.AlignTop
                }
                Mono {
                    x: 14; y: 70; height: 14; size: 9; tracking: 0.12
                    color: tile.live ? Tokens.accent : tile.modelData.kind === "pin" ? Tokens.accent2 : Tokens.textMuted
                    text: tile.live ? "ON NOW" : tile.modelData.kind === "pin" ? "PINNED · " + tile.look.label : page.ago(tile.modelData.at)
                }
                Rectangle {
                    visible: tile.activeFocus
                    anchors.fill: parent; anchors.margins: -3; radius: tile.radius + 3
                    color: "transparent"; border.width: 2; border.color: Tokens.accent
                }
                MouseArea {
                    anchors.fill: parent
                    enabled: !tile.asking
                    pressAndHoldInterval: 600
                    onClicked: page.remote.press(tile.modelData.app)
                    onPressAndHold: if (tile.modelData.kind === "recent") page.asking = tile.modelData.app
                }
                // Press and hold: remove this app from the recents, or keep it.
                Rectangle {
                    objectName: "ask-" + tile.modelData.app
                    visible: tile.asking
                    anchors.fill: parent; radius: tile.radius; color: "#0E1214"
                    Row {
                        anchors.centerIn: parent; spacing: 10
                        Rectangle {
                            objectName: "remove-" + tile.modelData.app
                            width: 70; height: 44; radius: 14; color: Tokens.fade(Tokens.red, 0.85)
                            Mono { anchors.centerIn: parent; text: "REMOVE"; size: 10; color: Tokens.text }
                            MouseArea { anchors.fill: parent; onClicked: { page.remote.removeRecent(tile.modelData.app); page.asking = "" } }
                        }
                        Rectangle {
                            objectName: "keep-" + tile.modelData.app
                            width: 62; height: 44; radius: 14; color: "transparent"
                            border.width: 1; border.color: Tokens.fade(Tokens.text, 0.3)
                            Mono { anchors.centerIn: parent; text: "KEEP"; size: 10; color: Tokens.text }
                            MouseArea { anchors.fill: parent; onClicked: page.asking = "" }
                        }
                    }
                }
            }
        }
    }
}
