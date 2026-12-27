import QtQuick
import "."
import "../../system"
// Lights: the layout of
// runtime/surfaces/seasonal/LightsPage.qml in this pack's colours. The date, Lamps (both lamps as one) and Ceiling on top, LEFT / RIGHT under the lamps to switch one by
// itself, a level for the lamps and one for the ceiling, the lamps' colour behind one small dot, the whole-room scenes,
// and the hint line above them. A scene held for a second (its outline fills)
// asks to be saved as the room is now; after Yes the hint reads EVENING SAVED · UNDO for ten seconds.
//
// Every control exists only once its binding reports it: without a lamp group that can switch the room there is no
// Lamps tile and each lamp is a tile of its own; without the ceiling there is no Ceiling tile and no ceiling level.
Item {
    id: tab
    property var lights      // LightPresenter: the two lamps, and the ceiling's light
    property var caps        // Capabilities
    property var clock       // ClockPresenter
    property var level       // GroupPresenter: the lamps
    property var ceiling     // GroupPresenter: the ceiling
    property var scenes      // ScenePresenter
    property var saving: null  // SceneSavePresenter
    property var sheet: null   // the frame's SaveSheet
    property var names       // RoomNames: which light is which

    readonly property bool lampsRoom: level.switchPresent === true
    // The ceiling's level only with its light: a gateway without the ceiling reports neither.
    readonly property bool ceilingShown: { for (var i = 0; i < lights.tiles.count; ++i) if (lights.tiles.get(i).lightId === names.ceiling) return true; return false }
    readonly property bool ceilingLevel: ceiling.present === true && ceilingShown

    GroupSaveAsk { id: asker; lamps: tab.level; ceiling: tab.ceilingLevel ? tab.ceiling : null; saving: tab.saving; sheet: tab.sheet }
    function ask(sceneId, label) { asker.ask(sceneId, label) }
    SaveFixture { fx: tab.caps.fx; saving: tab.saving; within: scenesLoader.item; shown: tab.visible; ask: tab.ask }

    // Tone is kept off the main screen: one small dot at the end of the lamps' level shows the tone the lamps report,
    // and the swatches take the scenes' place only after it is tapped. They put themselves away again.
    readonly property bool tonesOffered: caps.lightsLevel && level.tones.length > 0
    property bool toneOpen: false
    onTonesOfferedChanged: if (!tonesOffered) toneOpen = false
    readonly property var swatches: [
        { name: "candle", label: "Candle", color: "#FFB46B" }, { name: "warm", label: "Warm", color: "#FFD6A5" },
        { name: "neutral", label: "Neutral", color: "#FFF1DC" }, { name: "daylight", label: "Daylight", color: "#DCE9FF" },
        { name: "red", label: "Red", color: "#FF5A5A" }, { name: "green", label: "Green", color: "#5AE08A" },
        { name: "blue", label: "Blue", color: "#5A82FF" }, { name: "purple", label: "Purple", color: "#B15AFF" }]
    function swatchColor(name) { for (var i = 0; i < swatches.length; ++i) if (swatches[i].name === name) return swatches[i].color; return Tokens.lampDot }
    Timer { id: toneClose; interval: 6000; onTriggered: tab.toneOpen = false }
    onToneOpenChanged: if (toneOpen) toneClose.restart(); else toneClose.stop()
    onVisibleChanged: if (!visible) toneOpen = false
    // Simulator only: open with the swatches showing, for a render. Device builds have no fixtures.
    Component.onCompleted: if (caps.fx !== null && caps.fx.toneOpen === true) toneOpen = true

    // What the Lamps tile says, from the lamp group. One lamp on is named.
    readonly property string roomWord: {
        var s = level.roomState
        if (s === "offline" || s === "syncing" || s === "unavailable") return "—"
        if (s === "pending") return level.requestedPower ? "On" : "Off"
        if (s === "on") return "On"
        if (s === "off") return "Off"
        var lit = []
        for (var i = 0; i < lights.tiles.count; ++i) {
            var t = lights.tiles.get(i)
            if (names.lampAt(t.lightId) >= 0 && t.state === "on") lit.push(t.label)
        }
        return lit.length === 1 ? lit[0].charAt(0) + lit[0].slice(1).toLowerCase() + " on" : "Some on"
    }
    readonly property string roomFlag: {
        var s = level.roomState
        return s === "offline" ? "OFFLINE" : s === "syncing" ? "SYNCING" : s === "unavailable" ? "UNAVAILABLE"
             : s === "pending" ? "SENDING" : level.powerUnconfirmed ? "LAST TAP NOT CONFIRMED" : ""
    }
    readonly property string eyebrow: {
        var parts = []
        if (clock.dateLine !== "") parts.push(clock.dateLine.toUpperCase())
        if (caps.weather) parts.push(caps.temperature)
        return parts.join(" · ")
    }

    Mono {
        objectName: "date"
        x: 2; y: 12; height: 16; size: 11; tracking: 0.16; color: Tokens.accent
        text: tab.eyebrow
    }

    // Lamps: both lamps as one command. Created only once the gateway reports it can switch the room.
    Loader {
        objectName: "room"
        active: tab.lampsRoom
        y: 44; width: 218; height: 118
        sourceComponent: BigTile {
            objectName: "room-tile"
            label: "LAMPS"; state: tab.level.roomState; word: tab.roomWord; flag: tab.roomFlag
            lit: tab.level.lit; glow: "lamp-on-room.png"
            dot: tab.level.tone !== "" ? tab.swatchColor(tab.level.tone) : Tokens.lampDot
            canToggle: tab.level.canSwitch
            // Settled but held back by another command, like a lamp.
            dimmed: !tab.level.canSwitch && (tab.level.roomState === "on" || tab.level.roomState === "off" || tab.level.roomState === "partial")
            onToggled: tab.level.toggle()
        }
    }

    // Ceiling, and LEFT / RIGHT: from the lights the gateway reports. Under the Lamps tile each lamp is a small chip;
    // without it each lamp is a tile across the top.
    Repeater {
        model: tab.lights.tiles
        delegate: Item {
            id: cell
            required property var model
            required property string lightId
            readonly property bool isCeiling: lightId === tab.names.ceiling
            readonly property bool isRight: tab.names.lampAt(lightId) === 1
            visible: isCeiling || tab.names.lampAt(lightId) >= 0
            readonly property bool chip: !isCeiling && tab.lampsRoom
            // Without the Lamps tile: two lamp tiles, or three narrower tiles with the ceiling.
            readonly property real narrow: tab.ceilingShown ? 108 : 172
            x: isCeiling ? (tab.lampsRoom ? 230 : 232) : chip ? (isRight ? 116 : 0) : (isRight ? narrow + (tab.ceilingShown ? 8 : 12) : 0)
            y: chip ? 176 : 44
            width: isCeiling ? (tab.lampsRoom ? 126 : 124) : chip ? 104 : narrow
            height: chip ? 42 : 118
            Loader {
                anchors.fill: parent
                active: !cell.chip
                sourceComponent: BigTile {
                    objectName: "light-" + cell.lightId
                    label: cell.isCeiling ? tab.names.ceilingLabel : cell.model.label; state: cell.model.state
                    word: cell.model.state === "pending" ? (cell.model.lit ? "On" : "Off") : cell.model.word
                    flag: cell.model.flag; outcome: cell.model.outcome
                    lit: cell.model.lit; glow: cell.isCeiling || cell.width < 150 ? "lamp-on-188.png" : "lamp-on-room.png"
                    dot: cell.isCeiling ? "transparent" : Tokens.lampDot
                    canToggle: cell.model.canToggle; dimmed: cell.model.dimmed
                    onToggled: tab.lights.toggle(cell.lightId)
                }
            }
            Loader {
                anchors.fill: parent
                active: cell.chip
                sourceComponent: LampChip {
                    objectName: "light-" + cell.lightId
                    label: cell.model.label; state: cell.model.state; word: cell.model.word
                    flag: cell.model.flag; outcome: cell.model.outcome; lit: cell.model.lit; unconfirmed: cell.model.unconfirmed
                    canToggle: cell.model.canToggle; dimmed: cell.model.dimmed
                    onToggled: tab.lights.toggle(cell.lightId)
                }
            }
        }
    }

    // One level row. The value column is the same for every row.
    component LevelRow: Item {
        id: row
        property var group
        property string label: ""
        property string objectPrefix: ""
        property int held: 1
        readonly property int value: slider.dragging ? held : group.shown
        height: 44; width: tab.width
        opacity: group.usable || group.pending ? 1 : 0.5
        Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
        Mono { width: 72; height: parent.height; fontSizeMode: Text.Fit; minimumPixelSize: 6; wrapMode: Text.WordWrap; text: row.label; size: 10; color: row.group.unconfirmed ? Tokens.amber : Tokens.textMuted }
        Track {
            id: slider
            objectName: row.objectPrefix + "-track"
            x: 78; width: 200
            name: row.label.charAt(0) + row.label.slice(1).toLowerCase() + " level" + (row.group.unconfirmed ? ", not confirmed" : row.group.pending ? ", sending" : "")
            enabled: row.group.usable
            opacity: 1
            value: row.value > 0 ? row.value : 1
            onMoved: (v) => row.held = v
            // Sent once, on release. Never while dragging.
            onCommitted: (v) => { row.held = v; row.group.setLevel(v) }
        }
        T {
            objectName: row.objectPrefix + "-value"
            x: 286; width: 36; height: parent.height; horizontalAlignment: Text.AlignRight
            text: row.value > 0 ? row.value : row.group.lit === false && row.group.switchPresent ? "Off" : "—"
            size: 20; wght: 300
            color: row.group.unconfirmed ? Tokens.amber : row.value > 0 ? Tokens.text : Tokens.textMuted
            opacity: row.group.pending ? 0.55 : 1
        }
    }

    // The lamps' level. Created only once the gateway reports a dimmable group.
    Loader {
        objectName: "lamp-level"
        active: tab.caps.lightsLevel
        y: 232; width: tab.width; height: 44
        sourceComponent: LevelRow { group: tab.level; label: "LAMPS"; objectPrefix: "lamp-level" }
    }
    // The lamps' colour: filled with what they report, an empty ring when they report none.
    Item {
        id: toneToggle
        objectName: "tone-toggle"
        visible: tab.tonesOffered
        x: 326; y: 232; width: 44; height: 44
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button
        Accessible.name: "Lamp tone" + (tab.level.shownTone !== "" ? ", " + tab.level.shownTone : "")
                     + (tab.level.tonePending ? ", sending" : tab.level.toneUnconfirmed ? ", not confirmed" : "")
        Keys.onSpacePressed: tab.toneOpen = !tab.toneOpen
        Keys.onReturnPressed: tab.toneOpen = !tab.toneOpen
        Rectangle {
            anchors.centerIn: parent; width: 28; height: 28; radius: 14; color: "transparent"; border.width: 1
            visible: tab.toneOpen || toneToggle.activeFocus || tab.level.tonePending || tab.level.toneUnconfirmed
            border.color: tab.level.tonePending || tab.level.toneUnconfirmed ? Tokens.fade(Tokens.amber, 0.7) : Tokens.fade(Tokens.text, 0.6)
        }
        Rectangle {
            objectName: "tone-dot"
            anchors.centerIn: parent; width: 20; height: 20; radius: 10
            color: tab.level.tone !== "" ? tab.swatchColor(tab.level.tone) : "transparent"
            border.width: tab.level.tone !== "" ? 0 : 1; border.color: Tokens.fade(Tokens.text, 0.4)
        }
        MouseArea { anchors.fill: parent; onClicked: tab.toneOpen = !tab.toneOpen }
    }
    // The ceiling's level, only where the room has its ceiling.
    Loader {
        objectName: "ceiling-level"
        active: tab.ceilingLevel
        y: 288; width: tab.width; height: 44
        sourceComponent: LevelRow { group: tab.ceiling; label: tab.names.ceilingLabel; objectPrefix: "ceiling-level" }
    }

    // HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE; KEEP HOLDING TO SAVE EVENING; EVENING SAVED · UNDO.
    SaveHint {
        objectName: "hint"
        visible: !tab.toneOpen && tab.saving !== null && tab.saving.hint !== ""
        x: 2; y: 350; width: tab.width
        theme: Tokens; saving: tab.saving; size: 8.5; color: Tokens.fade(Tokens.text, 0.45); rose: Tokens.rose; amber: Tokens.amber; undoColor: Tokens.accent
    }

    // Scenes: whole-room. One tap is one scene; the gateway sets every light of the room. A hold saves one.
    Loader {
        id: scenesLoader
        objectName: "scenes"
        visible: !tab.toneOpen
        active: tab.caps.scenes
        y: 370; width: tab.width; height: 126
        sourceComponent: Item {
            Repeater {
                model: tab.scenes.items
                delegate: Rectangle {
                    id: tile
                    required property var model
                    required property string sceneId
                    required property int index
                    objectName: "scene-" + sceneId
                    readonly property string state: model.state
                    readonly property bool chosen: model.state === "active"
                    readonly property bool sending: model.state === "pending"
                    readonly property bool flagged: model.unconfirmed
                    readonly property var bars: tab.names.bars(sceneId)
                    x: (index % 2) * (width + 10); y: Math.floor(index / 2) * 68
                    width: (tab.width - 10) / 2; height: 58; radius: 16
                    opacity: model.canPick || chosen || sending ? 1 : 0.5
                    Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
                    color: sending ? Tokens.fade(Tokens.amber, 0.06) : chosen ? Tokens.fade(Tokens.accent, 0.12) : Tokens.fade(Tokens.text, 0.04)
                    border.width: 1
                    border.color: sending || flagged ? Tokens.fade(Tokens.amber, 0.45)
                                : chosen ? Tokens.fade(Tokens.accent, 0.6) : Tokens.fade(Tokens.accent, 0.12)
                    activeFocusOnTab: model.canPick
                    Accessible.role: Accessible.Button
                    Accessible.name: model.label + (sending ? ", sending" : flagged ? ", not confirmed" : chosen ? ", on" : "")
                    Keys.onSpacePressed: tab.scenes.pick(sceneId)
                    Keys.onReturnPressed: tab.scenes.pick(sceneId)
                    readonly property bool noted: sending || flagged
                    T { x: 16; y: tile.noted ? 10 : 17; height: 24; text: tile.model.label; size: 17; wght: 500
                        color: tile.flagged ? Tokens.amber : Tokens.text; opacity: tile.sending ? 0.55 : 1 }
                    Mono {
                        objectName: "scene-flag"
                        visible: tile.noted
                        x: 16; y: 35; height: 14; size: 9; tracking: 0.12; color: Tokens.amber
                        text: tile.sending ? "SENDING" : "NOT CONFIRMED"
                    }
                    Row {
                        anchors.right: parent.right; anchors.rightMargin: 16; y: 20; height: 18; spacing: 4
                        Repeater {
                            model: tile.bars
                            delegate: Item {
                                required property var modelData
                                width: 4; height: 18
                                Rectangle {
                                    anchors.bottom: parent.bottom; width: 4; radius: 2
                                    height: Math.max(3, Math.round(parent.modelData * 0.18))
                                    color: tile.chosen ? Tokens.accent : Tokens.fade(Tokens.text, 0.35)
                                }
                            }
                        }
                    }
                    Rectangle {
                        visible: tile.activeFocus
                        anchors.fill: parent; anchors.margins: -3; radius: 19
                        color: "transparent"; border.width: 2; border.color: Tokens.accent
                    }
                    // Held: the outline fills in a second.
                    HoldOutline {
                        objectName: "scene-hold"
                        anchors.fill: parent; anchors.margins: -1; radius: 17
                        progress: held.progress; color: Tokens.rose
                    }
                    HoldArea {
                        id: held
                        objectName: "scene-area"
                        anchors.fill: parent; enabled: tile.model.canPick
                        holdable: tab.saving !== null && tab.saving.usable && tab.saving.holdable(tile.sceneId)
                        onProgressChanged: if (tab.saving !== null) tab.saving.holding = progress > 0 ? tile.model.label : (tab.saving.holding === tile.model.label ? "" : tab.saving.holding)
                        onTapped: tab.scenes.pick(tile.sceneId)
                        onHeld: tab.ask(tile.sceneId, tile.model.label)
                    }
                }
            }
        }
    }

    // The swatches, in the scenes' place, only while open. A swatch exists only for a name the gateway lists, and the
    // ring marks only what the lamps report.
    Loader {
        objectName: "lamp-tones"
        active: tab.tonesOffered && tab.toneOpen
        x: 0; y: 372; width: tab.width; height: 52
        sourceComponent: Item {
            id: tones
            opacity: tab.level.usable || tab.level.tonePending ? 1 : 0.5
            Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
            Repeater {
                model: tab.swatches
                delegate: Item {
                    id: swatch
                    required property var modelData
                    required property int index
                    objectName: "tone-" + modelData.name
                    readonly property bool listed: tab.level.tones.indexOf(modelData.name) >= 0
                    readonly property bool chosen: tab.level.tone === modelData.name
                    readonly property bool sending: tab.level.tonePending && tab.level.requestedTone === modelData.name
                    function pick() { toneClose.restart(); tab.level.setTone(modelData.name) }
                    // Positions are fixed: a name the gateway does not list leaves a gap.
                    x: index * (tones.width - 44) / 7; y: 4; width: 44; height: 44
                    visible: listed
                    activeFocusOnTab: listed && tab.level.usable
                    Accessible.role: Accessible.Button
                    Accessible.name: modelData.label + " tone" + (sending ? ", sending" : chosen ? ", on" : "")
                    Keys.onSpacePressed: pick()
                    Keys.onReturnPressed: pick()
                    Rectangle {
                        anchors.centerIn: parent; width: 40; height: 40; radius: 20
                        color: "transparent"; border.width: 2
                        visible: swatch.chosen || swatch.sending || swatch.activeFocus
                        border.color: swatch.sending ? Tokens.fade(Tokens.amber, 0.7) : Tokens.text
                    }
                    Rectangle { anchors.centerIn: parent; width: 30; height: 30; radius: 15; color: swatch.modelData.color; opacity: swatch.sending ? 0.55 : 1 }
                    MouseArea { anchors.fill: parent; enabled: tab.level.usable; onClicked: swatch.pick() }
                }
            }
        }
    }
}
