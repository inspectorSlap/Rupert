import QtQuick
import "."
import "../../system"
// Lights. Lamps (both lamps as one) and Ceiling on top, Left / Right under the
// lamps to switch one by itself, a level for the lamps and one for the ceiling, the lamps'
// colour behind one small dot (bedroom style), whole-room scenes, and in season a holiday
// button on the right edge.
//
// Lights v4 (2026-12-20): a scene held for a second (its outline fills) asks to be saved as the room is now, with the
// hint line above the scenes; after Yes it reads CHILL SAVED · UNDO for ten seconds.
//
// Every control exists only once its binding reports it: without a lamp group there is no
// Lamps tile, no level and no colour; without the ceiling group there is no ceiling level.
Item {
    id: page
    property var lights        // LightPresenter: the two lamps, and the ceiling's light
    property var lamps         // GroupPresenter: the lamps
    property var ceiling       // GroupPresenter: the ceiling
    property var scenes        // ScenePresenter: the room's scenes
    property var holiday       // ScenePresenter: this season's presets
    property var caps          // Capabilities
    property var clock         // ClockPresenter
    property var saving: null  // SceneSavePresenter
    property var sheet: null   // the frame's SaveSheet
    property var names         // RoomNames: which light is which
    GroupSaveAsk { id: asker; lamps: page.lamps; ceiling: page.ceiling; saving: page.saving; sheet: page.sheet }
    function ask(sceneId, label) { asker.ask(sceneId, label) }
    SaveFixture { fx: page.caps.fx; saving: page.saving; within: scenesLoader.item; shown: page.visible; ask: page.ask }

    readonly property bool lampsRoom: lamps.switchPresent === true
    readonly property bool lampsLevel: lamps.present === true
    readonly property bool ceilingLevel: ceiling.present === true

    // Colour: one dot after the lamps' level; tapping it swaps the scenes for the swatches.
    // They put themselves away again. (A colour wheel is step three; it needs a binding that
    // does not exist yet, so on a device it is absent.)
    readonly property bool tonesOffered: lampsLevel && lamps.tones.length > 0
    property bool toneOpen: false
    onTonesOfferedChanged: if (!tonesOffered) toneOpen = false
    readonly property var swatches: [
        { name: "candle", label: "Candle", color: "#FFB46B" }, { name: "warm", label: "Warm", color: "#FFD6A5" },
        { name: "neutral", label: "Neutral", color: "#FFF1DC" }, { name: "daylight", label: "Daylight", color: "#DCE9FF" },
        { name: "red", label: "Red", color: "#FF5A5A" }, { name: "green", label: "Green", color: "#5AE08A" },
        { name: "blue", label: "Blue", color: "#5A82FF" }, { name: "purple", label: "Purple", color: "#B15AFF" }]
    function swatchColor(name) { for (var i = 0; i < swatches.length; ++i) if (swatches[i].name === name) return swatches[i].color; return Tokens.lampDot }
    Timer { id: toneClose; interval: 6000; onTriggered: page.toneOpen = false }
    onToneOpenChanged: if (toneOpen) toneClose.restart(); else toneClose.stop()
    onVisibleChanged: if (!visible) toneOpen = false
    // Simulator only: open with the swatches showing, for a render. Device builds have no fixtures.
    Component.onCompleted: if (caps.fx !== null && caps.fx.toneOpen === true) toneOpen = true

    // What the Lamps tile says, from the lamp group. One lamp on is named.
    readonly property string lampsWord: {
        var s = lamps.roomState
        if (s === "offline" || s === "syncing" || s === "unavailable") return "—"
        if (s === "pending") return lamps.requestedPower ? "On" : "Off"
        if (s === "on") return "On"
        if (s === "off") return "Off"
        var lit = []
        for (var i = 0; i < lights.tiles.count; ++i) {
            var t = lights.tiles.get(i)
            if (names.lampAt(t.lightId) >= 0 && t.state === "on") lit.push(t.label)
        }
        return lit.length === 1 ? lit[0].charAt(0) + lit[0].slice(1).toLowerCase() + " on" : "Some on"
    }
    readonly property string lampsFlag: {
        var s = lamps.roomState
        return s === "offline" ? "OFFLINE" : s === "syncing" ? "SYNCING" : s === "unavailable" ? "UNAVAILABLE"
             : s === "pending" ? "SENDING" : lamps.powerUnconfirmed ? "NOT CONFIRMED" : ""
    }

    Mono {
        y: 12; height: 16; size: 11; tracking: 0.2; color: Tokens.accent2
        text: page.clock.dateLine !== "" ? page.clock.dateLine.toUpperCase() + (page.caps.weather ? " · " + page.caps.temperature : "") : ""
    }

    // Lamps: both lamps as one command.
    Loader {
        objectName: "lamps"
        active: page.lampsRoom
        y: 44; width: 218; height: 120
        sourceComponent: BigTile {
            objectName: "lamps-tile"
            label: "LAMPS"; state: page.lamps.roomState; word: page.lampsWord; flag: page.lampsFlag
            lit: page.lamps.lit; glow: "lit-lamps.png"
            dot: page.lamps.tone !== "" ? page.swatchColor(page.lamps.tone) : Tokens.lampDot
            canToggle: page.lamps.canSwitch
            dimmed: !page.lamps.canSwitch && (page.lamps.roomState === "on" || page.lamps.roomState === "off" || page.lamps.roomState === "partial")
            onToggled: page.lamps.toggle()
        }
    }

    // Ceiling, and Left / Right: one tile each, from the lights the gateway reports.
    Repeater {
        model: page.lights.tiles
        delegate: Item {
            id: cell
            required property var model
            required property string lightId
            readonly property bool isCeiling: lightId === page.names.ceiling
            readonly property bool isLamp: page.names.lampAt(lightId) >= 0
            visible: isCeiling || isLamp
            // Without a lamp group there is no Lamps tile, and the ceiling takes its place.
            x: isCeiling ? (page.lampsRoom ? 230 : 0) : page.names.lampAt(lightId) === 1 ? 114 : 0
            y: isCeiling ? 44 : 176
            width: isCeiling ? 126 : 104; height: isCeiling ? 120 : 44
            Loader {
                anchors.fill: parent
                active: cell.isCeiling
                sourceComponent: BigTile {
                    objectName: "light-" + cell.lightId
                    label: page.names.ceilingLabel; state: cell.model.state
                    word: cell.model.state === "pending" ? (cell.model.lit ? "On" : "Off") : cell.model.word
                    flag: cell.model.state === "on" || cell.model.state === "off" ? (cell.model.unconfirmed ? "NOT CONFIRMED" : "") : cell.model.flag
                    lit: cell.model.lit; glow: "lit-ceiling.png"; dot: "transparent"
                    canToggle: cell.model.canToggle; dimmed: cell.model.dimmed
                    onToggled: page.lights.toggle(cell.lightId)
                }
            }
            Loader {
                anchors.fill: parent
                active: cell.isLamp
                sourceComponent: Rectangle {
                    id: pill
                    objectName: "light-" + cell.lightId
                    readonly property string state: cell.model.state
                    readonly property bool pending: state === "pending"
                    readonly property bool on: cell.model.lit && (state === "on" || pending)
                    readonly property string value: cell.model.word
                    radius: 22
                    opacity: cell.model.dimmed ? 0.5 : 1
                    color: pending ? Tokens.fade(Tokens.amber, 0.06) : "transparent"
                    border.width: 1
                    border.color: pending || cell.model.unconfirmed ? Tokens.fade(Tokens.amber, 0.5)
                                : on ? Tokens.lampBorder : Tokens.fade(Tokens.text, 0.10)
                    activeFocusOnTab: cell.model.canToggle
                    Accessible.role: Accessible.Button
                    Accessible.name: cell.model.label + ", " + cell.model.word + (cell.model.flag !== "" ? ", " + cell.model.flag : "")
                    Keys.onSpacePressed: if (cell.model.canToggle) page.lights.toggle(cell.lightId)
                    Keys.onReturnPressed: if (cell.model.canToggle) page.lights.toggle(cell.lightId)
                    Mono { x: 16; height: parent.height; width: parent.width - 42; fontSizeMode: Text.Fit; minimumPixelSize: 6; wrapMode: Text.WordWrap; text: cell.model.label; size: 10
                           color: pill.on ? Tokens.text : Tokens.fade(Tokens.text, 0.62) }
                    Rectangle {
                        anchors.right: parent.right; anchors.rightMargin: 16; anchors.verticalCenter: parent.verticalCenter
                        width: 8; height: 8; radius: 4
                        color: pill.pending ? Tokens.amber : pill.on ? Tokens.lampDot : "transparent"
                        border.width: pill.on || pill.pending ? 0 : 1; border.color: Tokens.fade(Tokens.text, 0.4)
                        // Unknown is never drawn as off: no dot at all.
                        visible: pill.state === "on" || pill.state === "off" || pill.pending
                    }
                    Rectangle {
                        visible: pill.activeFocus
                        anchors.fill: parent; anchors.margins: -3; radius: 25
                        color: "transparent"; border.width: 2; border.color: Tokens.accent
                    }
                    MouseArea { anchors.fill: parent; enabled: cell.model.canToggle; onClicked: page.lights.toggle(cell.lightId) }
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
        height: 44; width: page.width
        opacity: group.usable || group.pending ? 1 : 0.5
        Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
        Mono { width: 72; height: parent.height; fontSizeMode: Text.Fit; minimumPixelSize: 6; wrapMode: Text.WordWrap; text: row.label; size: 10; color: row.group.unconfirmed ? Tokens.amber : Tokens.textMuted }
        Track {
            id: slider
            objectName: row.objectPrefix + "-track"
            x: 78; width: 200
            name: row.label + " level" + (row.group.unconfirmed ? ", not confirmed" : row.group.pending ? ", sending" : "")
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

    LevelRow {
        objectName: "lamps-level"
        visible: page.lampsLevel
        y: 232; group: page.lamps; label: "LAMPS"; objectPrefix: "lamps-level"
    }
    // The lamps' colour: filled with what they report, an empty ring when they report none.
    Item {
        id: toneToggle
        objectName: "tone-toggle"
        visible: page.tonesOffered
        x: 326; y: 232; width: 44; height: 44
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button
        Accessible.name: "Lamp colour" + (page.lamps.shownTone !== "" ? ", " + page.lamps.shownTone : "")
                     + (page.lamps.tonePending ? ", sending" : page.lamps.toneUnconfirmed ? ", not confirmed" : "")
        Keys.onSpacePressed: page.toneOpen = !page.toneOpen
        Keys.onReturnPressed: page.toneOpen = !page.toneOpen
        Rectangle {
            anchors.centerIn: parent; width: 28; height: 28; radius: 14; color: "transparent"; border.width: 1
            visible: page.toneOpen || toneToggle.activeFocus || page.lamps.tonePending || page.lamps.toneUnconfirmed
            border.color: page.lamps.tonePending || page.lamps.toneUnconfirmed ? Tokens.fade(Tokens.amber, 0.7) : Tokens.fade(Tokens.text, 0.7)
        }
        Rectangle {
            objectName: "tone-dot"
            anchors.centerIn: parent; width: 20; height: 20; radius: 10
            color: page.lamps.tone !== "" ? page.swatchColor(page.lamps.tone) : "transparent"
            border.width: page.lamps.tone !== "" ? 0 : 1; border.color: Tokens.fade(Tokens.text, 0.4)
        }
        MouseArea { anchors.fill: parent; onClicked: page.toneOpen = !page.toneOpen }
    }
    LevelRow {
        objectName: "ceiling-level"
        visible: page.ceilingLevel
        y: 288; group: page.ceiling; label: page.names.ceilingLabel; objectPrefix: "ceiling-level"
    }

    // HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE; KEEP HOLDING TO SAVE CHILL; CHILL SAVED · UNDO.
    SaveHint {
        objectName: "hint"
        visible: !page.toneOpen && page.saving !== null && page.saving.hint !== ""
        x: 2; y: 360; width: page.width
        theme: Tokens; saving: page.saving; size: 8.5; color: Tokens.fade(Tokens.text, 0.45); rose: Tokens.rose; amber: Tokens.amber; undoColor: Tokens.accent
    }
    // Scenes: whole-room. One tap is one scene; the gateway sets every light of the room. A hold saves one.
    Loader {
        id: scenesLoader
        objectName: "scenes"
        visible: !page.toneOpen
        active: page.caps.scenes
        y: 388; width: page.width; height: 128
        sourceComponent: Item {
            Repeater {
                model: page.scenes.items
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
                    readonly property var bars: page.names.bars(sceneId)
                    x: (index % 2) * (width + 10); y: Math.floor(index / 2) * 68
                    width: (page.width - 10) / 2; height: 60; radius: 18
                    opacity: model.canPick || chosen || sending ? 1 : 0.5
                    Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
                    color: sending ? Tokens.fade(Tokens.amber, 0.06) : chosen ? Tokens.fade(Tokens.accent, 0.12) : Tokens.fade(Tokens.text, 0.03)
                    border.width: 1
                    border.color: sending || flagged ? Tokens.fade(Tokens.amber, 0.45)
                                : chosen ? Tokens.fade(Tokens.accent, 0.55) : Tokens.fade(Tokens.text, 0.10)
                    activeFocusOnTab: model.canPick
                    Accessible.role: Accessible.Button
                    Accessible.name: model.label + (sending ? ", sending" : flagged ? ", not confirmed" : chosen ? ", on" : "")
                    Keys.onSpacePressed: page.scenes.pick(sceneId)
                    Keys.onReturnPressed: page.scenes.pick(sceneId)
                    readonly property bool noted: sending || flagged
                    T { x: 16; y: tile.noted ? 11 : 18; height: 24; text: tile.model.label; size: 17; wght: 500
                        opacity: tile.sending ? 0.55 : 1 }
                    Mono {
                        objectName: "scene-flag"
                        visible: tile.noted
                        x: 16; y: 36; height: 14; size: 9; tracking: 0.12; color: Tokens.amber
                        text: tile.sending ? "SENDING" : "NOT CONFIRMED"
                    }
                    Row {
                        anchors.right: parent.right; anchors.rightMargin: 16; y: 21; height: 18; spacing: 4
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
                        anchors.fill: parent; anchors.margins: -3; radius: 21
                        color: "transparent"; border.width: 2; border.color: Tokens.accent
                    }
                    // Held: the outline fills in a second.
                    HoldOutline {
                        objectName: "scene-hold"
                        anchors.fill: parent; anchors.margins: -2; radius: 20
                        progress: held.progress; color: Tokens.rose
                    }
                    HoldArea {
                        id: held
                        objectName: "scene-area"
                        anchors.fill: parent; enabled: tile.model.canPick
                        holdable: page.saving !== null && page.saving.usable && page.saving.holdable(tile.sceneId)
                        onProgressChanged: if (page.saving !== null) page.saving.holding = progress > 0 ? tile.model.label : (page.saving.holding === tile.model.label ? "" : page.saving.holding)
                        onTapped: page.scenes.pick(tile.sceneId)
                        onHeld: page.ask(tile.sceneId, tile.model.label)
                    }
                }
            }
        }
    }

    // The swatches, in the scenes' place, only while open. A swatch exists only for a name
    // the gateway lists, and the ring marks only what the lamps report.
    Loader {
        objectName: "lamp-tones"
        active: page.tonesOffered && page.toneOpen
        x: 0; y: 372; width: page.width; height: 52
        sourceComponent: Item {
            id: tones
            opacity: page.lamps.usable || page.lamps.tonePending ? 1 : 0.5
            Repeater {
                model: page.swatches
                delegate: Item {
                    id: swatch
                    required property var modelData
                    required property int index
                    objectName: "tone-" + modelData.name
                    readonly property bool listed: page.lamps.tones.indexOf(modelData.name) >= 0
                    readonly property bool chosen: page.lamps.tone === modelData.name
                    readonly property bool sending: page.lamps.tonePending && page.lamps.requestedTone === modelData.name
                    function pick() { toneClose.restart(); page.lamps.setTone(modelData.name) }
                    x: index * (tones.width - 44) / 7; y: 4; width: 44; height: 44
                    visible: listed
                    activeFocusOnTab: listed && page.lamps.usable
                    Accessible.role: Accessible.Button
                    Accessible.name: modelData.label + " colour" + (sending ? ", sending" : chosen ? ", on" : "")
                    Keys.onSpacePressed: pick()
                    Keys.onReturnPressed: pick()
                    Rectangle {
                        anchors.centerIn: parent; width: 40; height: 40; radius: 20
                        color: "transparent"; border.width: 2
                        visible: swatch.chosen || swatch.sending || swatch.activeFocus
                        border.color: swatch.sending ? Tokens.fade(Tokens.amber, 0.7) : Tokens.text
                    }
                    Rectangle { anchors.centerIn: parent; width: 30; height: 30; radius: 15; color: swatch.modelData.color; opacity: swatch.sending ? 0.55 : 1 }
                    MouseArea { anchors.fill: parent; enabled: page.lamps.usable; onClicked: swatch.pick() }
                }
            }
        }
    }
}
