import QtQuick
import "."
// One light: a tap switches it, a finger along it sets the brightness, sent once when the finger lifts. Its colours
// and its fixture's modes show under it, only where it has them.
Item {
    id: row
    property var entry                      // RoomLightsPresenter.lights row
    property var room                       // HouseRoom
    objectName: "light-" + entry.lightId
    readonly property bool known: entry.state === "on" || entry.state === "off" || entry.state === "pending"
    readonly property bool colours: entry.hasTones && entry.lit
    property bool dragging: false
    property int held: 1
    readonly property int level: dragging ? held : entry.lit ? (entry.shown > 0 ? entry.shown : 100) : 0
    readonly property var paint: ({ candle: "#FFB46B", warm: "#FFD3A6", neutral: "#FFF1DC", daylight: "#DCE9FF", red: "#FF5A5A", green: "#4FCB7C", blue: "#5A82FF", purple: "#B15AFF" })
    function at(x) { return Math.max(1, Math.min(100, Math.round(x / width * 100))) }
    width: 360; height: 64 + (colours || entry.hasModes ? 54 : 0)
    opacity: entry.dimmed && !dragging ? 0.55 : known ? 1 : 0.6
    Accessible.role: Accessible.Button
    Accessible.name: entry.label + ", " + value.text
    activeFocusOnTab: entry.canSet
    Keys.onSpacePressed: room.toggle(entry.lightId)
    Keys.onReturnPressed: room.toggle(entry.lightId)
    Keys.onLeftPressed: if (entry.canSet && entry.shown > 1) room.setLevel(entry.lightId, Math.max(1, entry.shown - 10))
    Keys.onRightPressed: if (entry.canSet) room.setLevel(entry.lightId, Math.min(100, Math.max(0, entry.shown) + 10))
    Item {
        width: 360; height: 64; clip: true
        Rectangle { anchors.fill: parent; radius: 18; color: Tokens.light ? "#FFFFFF" : Tokens.well }
        Item {
            objectName: "light-fill"
            width: Math.round(360 * row.level / 100); height: 64; clip: true; visible: row.level > 0
            Rectangle { width: 360; height: 64; radius: 18; color: row.entry.tone !== "" && row.paint[row.entry.tone] ? Tokens.fade(Qt.color(row.paint[row.entry.tone]), Tokens.light ? 0.55 : 0.34) : Tokens.fade(Tokens.lamp, Tokens.light ? 0.75 : 0.30) }
        }
        Rectangle { visible: row.level > 2 && row.level < 98; x: Math.round(360 * row.level / 100) - 2; y: 18; width: 4; height: 28; radius: 2; color: Tokens.fade(Tokens.text, 0.5) }
        Rectangle { anchors.fill: parent; radius: 18; color: "transparent"; border.width: row.activeFocus ? 2 : 1; border.color: row.entry.state === "pending" ? Tokens.amber : row.activeFocus ? Tokens.accent : Tokens.line }
        T { x: 18; y: row.entry.area !== row.entry.label && row.entry.area !== "" ? 9 : 0; width: 230; height: y > 0 ? 26 : 64; elide: Text.ElideRight; text: row.entry.label; size: 17; wght: 500 }
        T { x: 18; y: 34; height: 20; visible: row.entry.area !== row.entry.label && row.entry.area !== ""; text: row.entry.area; size: 13; color: Tokens.textMuted }
        T {
            id: value
            objectName: "light-value"
            anchors.right: parent.right; anchors.rightMargin: 18; height: 64; size: 17; wght: 500
            color: row.entry.flag !== "" && row.entry.flag !== "SENDING" ? Tokens.amber : Tokens.text
            text: row.dragging ? row.held + "%" : row.entry.flag === "NOT CONFIRMED" ? "Not confirmed" : row.entry.flag === "NOT SENT" ? "Not sent"
                : !row.known ? "—" : !row.entry.lit ? "Off" : row.entry.shown > 0 ? row.entry.shown + "%" : "On"
        }
        MouseArea {
            objectName: "light-area"
            anchors.fill: parent; enabled: row.entry.canSet
            property real from: 0
            onPressed: (m) => { from = m.x; row.dragging = false }
            onPositionChanged: (m) => { if (!row.dragging && Math.abs(m.x - from) > 12) { row.dragging = true; preventStealing = true } if (row.dragging) row.held = row.at(m.x) }
            onReleased: (m) => {
                preventStealing = false
                if (!row.dragging) { if (containsMouse) row.room.toggle(row.entry.lightId); return }
                row.dragging = false
                var v = row.at(m.x)
                if (!(row.entry.state === "on" && v === row.entry.shown)) row.room.setLevel(row.entry.lightId, v)
            }
            onCanceled: { row.dragging = false; preventStealing = false }
        }
    }
    Row {
        visible: row.colours; x: 4; y: 70; spacing: (352 - 36 * count) / Math.max(1, count - 1)
        readonly property int count: row.entry.hasTones ? row.entry.tones.split(",").length : 1
        Repeater {
            model: row.entry.hasTones ? row.entry.tones.split(",") : []
            Tap {
                id: tone
                required property string modelData
                objectName: "tone-" + row.entry.lightId + "-" + modelData
                reaches: false
                width: 36; height: 44; radius: 18; enabled: row.entry.canSet && row.entry.state === "on"; says: modelData; onTapped: row.room.setTone(row.entry.lightId, modelData)
                Rectangle { anchors.centerIn: parent; width: 36; height: 36; radius: 18; color: "transparent"; border.width: 2; border.color: row.entry.pendingKind === "tone" && row.entry.pendingValue === tone.modelData ? Tokens.amber : row.entry.tone === tone.modelData ? Tokens.text : "transparent" }
                Rectangle { anchors.centerIn: parent; width: 28; height: 28; radius: 14; color: row.paint[tone.modelData] || Tokens.lamp; border.width: Tokens.light ? 1 : 0; border.color: Tokens.line }
            }
        }
    }
    Row {
        visible: row.entry.hasModes; y: 70; spacing: 8
        Repeater {
            model: row.entry.hasModes ? row.entry.modes.split(",") : []
            Tap {
                id: mode
                required property string modelData
                readonly property bool on: row.entry.mode === modelData
                objectName: "mode-" + row.entry.lightId + "-" + modelData
                width: modeWord.implicitWidth + 32; height: 44; radius: 22; enabled: row.entry.canSet; says: modelData; onTapped: row.room.setMode(row.entry.lightId, modelData)
                Rectangle { anchors.fill: parent; radius: 22; color: mode.on ? Tokens.fade(Tokens.accent, 0.2) : Tokens.fade(Tokens.text, 0.06); border.width: 1; border.color: row.entry.pendingKind === "mode" && row.entry.pendingValue === mode.modelData ? Tokens.amber : mode.on ? Tokens.accent : "transparent" }
                T { id: modeWord; anchors.centerIn: parent; text: mode.modelData.charAt(0).toUpperCase() + mode.modelData.slice(1); size: 14; wght: 500 }
            }
        }
    }
}
