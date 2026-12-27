import QtQuick
import "."
import "../../system"
// Lights: the all-lights switch at the top right (off is not a scene), the scenes as one slim strip (SceneStrip.qml),
// the hint line (hold a scene to save the room as it is; then SAVED · UNDO), and under them every light as one slider
// row, under small headings of its area in the gateway's order (tap the name: on or off; slide along it: brightness,
// sent once on release). Nine lights in four areas fit; more than fit scroll. A fixture with modes shows the mode it
// is in; its tag opens a small choice to set the mode or to say what the fixture shows. A colour lamp's dot opens its
// colours.
//
// Placed in screen coordinates (the page starts at the top of the screen). Nothing but the
// title exists until the gateway has reported the room.
Item {
    id: page
    property var room          // RoomLightsPresenter
    property var caps          // Capabilities
    property var link          // ConnectionPresenter
    property var saving: null  // SceneSavePresenter
    property var sheet: null   // the frame's SaveSheet

    readonly property var swatches: [
        { name: "candle", label: "Candle", color: "#FFB46B" }, { name: "warm", label: "Warm", color: "#FFD3A6" },
        { name: "neutral", label: "Neutral", color: "#FFF1DC" }, { name: "daylight", label: "Daylight", color: "#DCE9FF" },
        { name: "red", label: "Red", color: "#FF5A5A" }, { name: "green", label: "Green", color: "#4FCB7C" },
        { name: "blue", label: "Blue", color: "#5A82FF" }, { name: "purple", label: "Purple", color: "#B15AFF" }]
    function swatchColor(name) { for (var i = 0; i < swatches.length; ++i) if (swatches[i].name === name) return swatches[i].color; return Tokens.warm }
    function swatchLabel(name) { for (var i = 0; i < swatches.length; ++i) if (swatches[i].name === name) return swatches[i].label; return name }
    function title(word) { return word === "" ? "" : word.charAt(0).toUpperCase() + word.slice(1) }
    // The line next to the title: how many lights are on, or what is happening to the room.
    RoomWords { id: words; room: page.room; link: page.link }

    // The two small choices, one at a time: a light's mode and a light's colour.
    property string modeFor: ""
    property string toneFor: ""
    readonly property var modeLight: { room.refreshCount; return modeFor !== "" ? find(modeFor) : null }
    readonly property var toneLight: { room.refreshCount; return toneFor !== "" ? find(toneFor) : null }
    function find(id) { for (var i = 0; i < room.lights.count; ++i) if (room.lights.get(i).lightId === id) return room.lights.get(i); return null }
    function close() { modeFor = ""; toneFor = "" }
    // Where a choice's card goes: under its light's row, or above it where there is no room below,
    // so the light stays in view wherever it is in the list.
    function beside(id, tall) {
        var top = rows.y
        for (var i = 0; i < stack.count; ++i) {
            var it = stack.itemAt(i)
            if (it && it.lightId === id) top = rows.y + it.y + it.height - 32 - rows.contentY
        }
        return top + 34 + tall <= Tokens.navTop - 4 ? top + 34 : Math.max(52, top - 4 - tall)
    }
    Timer { id: putAway; interval: 8000; onTriggered: page.close() }
    onModeForChanged: if (modeFor !== "") { toneFor = ""; putAway.restart() }
    onToneForChanged: if (toneFor !== "") { modeFor = ""; putAway.restart() }
    onVisibleChanged: if (!visible) close()
    // Saving a scene (scene-save-v1): the sheet lists every light at the level it will be saved at.
    RoomSaveAsk { id: asker; room: page.room; saving: page.saving; sheet: page.sheet }
    function ask(sceneId, label) { asker.ask(sceneId, label) }
    // Simulator only: open with a choice showing, for a render. Device builds have no fixtures.
    function openFromFixtures() {
        if (caps.fx === null || !room.present) return
        for (var i = 0; i < room.lights.count; ++i) {
            var l = room.lights.get(i)
            if (caps.fx.modeOpen === true && l.hasModes && modeFor === "") modeFor = l.lightId
            if (caps.fx.toneOpen === true && l.hasTones && toneFor === "") toneFor = l.lightId
        }
    }
    SaveFixture { fx: page.caps.fx; saving: page.saving; within: scenesLoader.item; shown: page.visible; ask: page.ask }
    Component.onCompleted: openFromFixtures()
    Connections { target: page.room; function onPresentChanged() { page.openFromFixtures() } }

    T { x: 20; y: 58; height: 36; text: "Lights"; size: 28; wght: 300; tracking: -0.02 }
    Mono {
        objectName: "lights-line"
        anchors.right: parent.right; anchors.rightMargin: 96; y: 67; height: 22
        text: words.line.toUpperCase(); size: 10
        color: words.warns ? Tokens.amber : Tokens.textMuted
    }

    // All lights on or off: room power, one request. On while any light is on.
    Loader {
        objectName: "room-switch"
        active: page.room.present
        x: parent.width - 20 - 64; y: 56; width: 64; height: 48
        sourceComponent: RoomSwitch { room: page.room }
    }

    // Scenes: Home's strip, slimmer. Whole-room: each sets every light of the space. A hold saves one.
    Loader {
        id: scenesLoader
        objectName: "scenes"
        active: page.room.present
        x: 20; y: 108; width: 360; height: 74
        sourceComponent: SceneStrip { room: page.room; slim: true; saving: page.saving; onHeld: (sceneId, label) => page.ask(sceneId, label) }
    }
    // HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE; KEEP HOLDING TO SAVE DINNER; DINNER SAVED · UNDO.
    SaveHint {
        objectName: "hint"
        x: 22; y: 186; width: 356
        theme: Tokens; saving: page.saving; color: Tokens.textSubtle; rose: Tokens.accent; amber: Tokens.amber; undoColor: Tokens.accent2
    }

    // Every light, one slider each, under its area's heading, in the gateway's order.
    Flickable {
        id: rows
        objectName: "rows"
        visible: page.room.present
        x: 20; y: 206; width: 360; height: Tokens.navTop - 206
        contentHeight: column.height
        // Nine lights in four areas fit; more than fit scroll.
        interactive: contentHeight > height
        clip: interactive
        flickableDirection: Flickable.VerticalFlick
        boundsBehavior: Flickable.StopAtBounds
        Column {
            id: column
            width: 360
            Repeater {
                id: stack
                // No row until the gateway has reported the room.
                model: page.room.present ? page.room.lights : null
                delegate: Item {
                    id: slot
                    required property var model
                    required property int index
                    readonly property string lightId: model.lightId
                    // A heading where the area changes from the light above.
                    // While the gateway's list is being replaced, the row above can be gone for a moment: no heading then.
                    readonly property var above: index > 0 ? (page.room.refreshCount, page.room.lights.get(index - 1)) : null
                    readonly property bool heads: index === 0 || (above !== undefined && above !== null && above.area !== model.area)
                    width: 360; height: (heads ? 18 : 0) + 32
                    Rectangle { visible: slot.heads && slot.index > 0; width: 360; height: 1; color: Tokens.border }
                    Mono {
                        objectName: "area-" + slot.model.lightId
                        visible: slot.heads; y: 4; height: 14; size: 8.5; tracking: 0.16
                        text: slot.model.area.toUpperCase(); color: Tokens.textSubtle
                    }
                    LightRow {
                        y: slot.heads ? 18 : 0
                        entry: slot.model; room: page.room
                        toneColor: slot.model.tone !== "" ? page.swatchColor(slot.model.tone) : "transparent"
                        onModeAsked: page.modeFor = slot.model.lightId
                        onToneAsked: page.toneFor = slot.model.lightId
                    }
                }
            }
        }
    }

    // ---- the small choices --------------------------------------------------------------------
    // Over the page; a tap anywhere outside the card puts it away. Each choice sends one
    // request and closes.
    component Choice: Rectangle {
        id: choice
        property string word: ""
        property bool chosen: false
        property bool sending: false
        property bool can: true
        signal picked()
        height: 48; radius: 24
        color: chosen ? Tokens.dark : Tokens.surface
        border.width: 1; border.color: sending ? Tokens.amber : chosen ? Tokens.dark : Tokens.border
        opacity: can || chosen || sending ? 1 : 0.5
        activeFocusOnTab: can
        Accessible.role: Accessible.Button; Accessible.name: word + (chosen ? ", now" : sending ? ", sending" : "")
        Keys.onSpacePressed: if (can) picked()
        Keys.onReturnPressed: if (can) picked()
        T { anchors.centerIn: parent; text: choice.word; size: 16; wght: 500; color: choice.chosen ? "#FFFFFF" : Tokens.text }
        Rectangle {
            visible: choice.activeFocus
            anchors.fill: parent; anchors.margins: -3; radius: 27
            color: "transparent"; border.width: 2; border.color: Tokens.accent
        }
        MouseArea { anchors.fill: parent; enabled: choice.can; onClicked: choice.picked() }
    }

    Item {
        id: modeSheet
        objectName: "mode-sheet"
        anchors.fill: parent; z: 20
        visible: page.modeLight !== null
        readonly property var l: page.modeLight
        readonly property var modes: l !== null && l.modes !== "" ? l.modes.split(",") : []
        readonly property bool sending: l !== null && (l.pendingKind === "mode" || l.pendingKind === "mode_is")
        MouseArea { anchors.fill: parent; onClicked: page.close() }
        Rectangle {
            x: 20; y: page.beside(page.modeFor, height); width: 360
            height: 116 + 48 * modeSheet.modes.filter(function(m) { return modeSheet.l === null || m !== modeSheet.l.mode }).length + 8
            radius: 22; color: Tokens.surface; border.width: 1; border.color: Tokens.borderStrong
            MouseArea { anchors.fill: parent; onClicked: putAway.restart() }      // the card itself takes taps
            Mono {
                x: 18; y: 14; height: 20; size: 10
                text: modeSheet.l !== null ? modeSheet.l.label.toUpperCase() + " · MODE" : ""
            }
            Mono {
                objectName: "mode-now"
                anchors.right: parent.right; anchors.rightMargin: 18; y: 14; height: 20; size: 10
                color: modeSheet.sending ? Tokens.amber : modeSheet.l !== null && modeSheet.l.outcomeKind.indexOf("mode") === 0 && modeSheet.l.flag !== "" ? Tokens.amber : Tokens.textMuted
                text: modeSheet.l === null ? "" : modeSheet.sending ? "SENDING"
                    : modeSheet.l.outcomeKind.indexOf("mode") === 0 && modeSheet.l.flag !== "" ? modeSheet.l.flag
                    : modeSheet.l.mode !== "" ? "NOW " + modeSheet.l.mode.toUpperCase() : "NOT KNOWN"
            }
            // Set the mode: the fixture's script switches it if it is not in that mode already.
            Row {
                x: 18; y: 44; spacing: 8
                Repeater {
                    model: modeSheet.modes
                    delegate: Choice {
                        required property string modelData
                        objectName: "mode-set-" + modelData
                        width: (324 - 8 * (modeSheet.modes.length - 1)) / modeSheet.modes.length
                        word: page.title(modelData)
                        chosen: modeSheet.l !== null && modeSheet.l.mode === modelData && !modeSheet.sending
                        sending: modeSheet.l !== null && modeSheet.l.pendingKind === "mode" && modeSheet.l.pendingValue === modelData
                        can: modeSheet.l !== null && modeSheet.l.canSet && !chosen
                        onPicked: if (page.room.setMode(modeSheet.l.lightId, modelData)) page.close()
                    }
                }
            }
            Rectangle { x: 18; y: 106; width: 324; height: 1; color: Tokens.border }
            // Say what the fixture shows: nothing is sent to the light, the tracked mode is put right.
            Column {
                x: 18; y: 116; spacing: 0
                Repeater {
                    model: modeSheet.modes.filter(function(m) { return modeSheet.l === null || m !== modeSheet.l.mode })
                    delegate: Item {
                        id: fix
                        required property string modelData
                        objectName: "mode-is-" + modelData
                        readonly property bool can: modeSheet.l !== null && modeSheet.l.canCorrect
                        width: 324; height: 48
                        opacity: can ? 1 : 0.5
                        activeFocusOnTab: can
                        Accessible.role: Accessible.Button; Accessible.name: "It's showing " + modelData
                        function pick() { if (page.room.correctMode(modeSheet.l.lightId, modelData)) page.close() }
                        Keys.onSpacePressed: if (can) pick()
                        Keys.onReturnPressed: if (can) pick()
                        T { height: 48; text: "It's showing " + fix.modelData; size: 16; wght: 400 }
                        Mono { anchors.right: parent.right; height: 48; text: "CORRECT"; size: 9; color: Tokens.accent2 }
                        Rectangle {
                            visible: fix.activeFocus
                            anchors.fill: parent; anchors.margins: -2; radius: 12
                            color: "transparent"; border.width: 2; border.color: Tokens.accent
                        }
                        MouseArea { anchors.fill: parent; enabled: fix.can; onClicked: fix.pick() }
                    }
                }
            }
        }
    }

    Item {
        id: toneSheet
        objectName: "tone-sheet"
        anchors.fill: parent; z: 20
        visible: page.toneLight !== null
        readonly property var l: page.toneLight
        readonly property var tones: l !== null && l.tones !== "" ? l.tones.split(",") : []
        MouseArea { anchors.fill: parent; onClicked: page.close() }
        Rectangle {
            x: 20; y: page.beside(page.toneFor, height); width: 360; height: 52 + 60 * Math.ceil(toneSheet.tones.length / 4) + 8
            radius: 22; color: Tokens.surface; border.width: 1; border.color: Tokens.borderStrong
            MouseArea { anchors.fill: parent; onClicked: putAway.restart() }
            Mono {
                x: 18; y: 14; height: 20; size: 10
                text: toneSheet.l !== null ? toneSheet.l.label.toUpperCase() + " · COLOUR" : ""
            }
            Mono {
                objectName: "tone-now"
                anchors.right: parent.right; anchors.rightMargin: 18; y: 14; height: 20; size: 10
                readonly property bool failed: toneSheet.l !== null && toneSheet.l.outcomeKind === "tone" && toneSheet.l.flag !== "" && toneSheet.l.pendingKind === ""
                color: toneSheet.l !== null && (toneSheet.l.pendingKind === "tone" || failed) ? Tokens.amber : Tokens.textMuted
                text: toneSheet.l === null ? "" : toneSheet.l.pendingKind === "tone" ? "SENDING" : failed ? toneSheet.l.flag
                    : toneSheet.l.state === "off" ? "LAMP OFF" : ""
            }
            Grid {
                x: 18; y: 48; columns: 4; columnSpacing: 0; rowSpacing: 0
                Repeater {
                    model: toneSheet.tones
                    delegate: Item {
                        id: swatch
                        required property string modelData
                        objectName: "tone-" + modelData
                        readonly property bool chosen: toneSheet.l !== null && toneSheet.l.tone === modelData
                        readonly property bool sending: toneSheet.l !== null && toneSheet.l.pendingKind === "tone" && toneSheet.l.pendingValue === modelData
                        readonly property bool can: toneSheet.l !== null && toneSheet.l.canSet && toneSheet.l.state === "on"
                        width: 81; height: 60
                        opacity: can || chosen || sending ? 1 : 0.5
                        activeFocusOnTab: can
                        Accessible.role: Accessible.Button
                        Accessible.name: page.swatchLabel(modelData) + " colour" + (sending ? ", sending" : chosen ? ", on" : "")
                        function pick() { if (page.room.setTone(toneSheet.l.lightId, modelData)) page.close() }
                        Keys.onSpacePressed: if (can) pick()
                        Keys.onReturnPressed: if (can) pick()
                        Rectangle {
                            anchors.horizontalCenter: parent.horizontalCenter; y: 2; width: 42; height: 42; radius: 21
                            color: "transparent"; border.width: 2
                            visible: swatch.chosen || swatch.sending || swatch.activeFocus
                            border.color: swatch.sending ? Tokens.amber : swatch.activeFocus ? Tokens.accent : Tokens.text
                        }
                        Rectangle {
                            anchors.horizontalCenter: parent.horizontalCenter; y: 8; width: 30; height: 30; radius: 15
                            color: page.swatchColor(swatch.modelData); border.width: 1; border.color: Tokens.fade(Tokens.text, 0.10)
                        }
                        Mono {
                            anchors.horizontalCenter: parent.horizontalCenter; y: 48; height: 12; size: 8
                            text: page.swatchLabel(swatch.modelData).toUpperCase()
                        }
                        MouseArea { anchors.fill: parent; enabled: swatch.can; onClicked: swatch.pick() }
                    }
                }
            }
        }
    }
}
