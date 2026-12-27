import QtQuick
import "."
// One light in the stack of sliders: its name, a slim track with a warm fill and a knob at its level, the level or
// OFF, and a colour dot where the light has colours. A tap on the name switches it; a finger on the track sets the
// level, sent once when it lifts (a tap there sets it at that point), never a stream. A light Home Assistant does not
// report (switched off at the wall) says OFFLINE in amber over a dashed track and takes nothing. A light with modes
// shows its mode after its name; the tag, or a press and hold on the name, opens the mode choice. What happened to
// its last request (SENDING, NOT SENT, NOT CONFIRMED) or ADJUSTED stands in for its number in amber.
//
// 32 px a row, so nine lights in four areas fit without scrolling; the drawn track is 6 px
// with an 18 px knob, the touch area the whole row.
Item {
    id: row
    property var entry          // RoomLightsPresenter.lights row
    property var room           // RoomLightsPresenter
    property color toneColor: "transparent"
    signal modeAsked()
    signal toneAsked()
    objectName: "row-" + entry.lightId
    width: 360; height: 32

    readonly property string state: entry.state
    readonly property bool known: state === "on" || state === "off" || state === "pending"
    readonly property bool offline: state === "unavailable"
    property bool dragging: false
    property int held: 1
    readonly property int fillLevel: dragging ? held : entry.lit && entry.shown > 0 ? entry.shown : 0
    readonly property string flagText: dragging ? "" : entry.flag !== "" ? entry.flag : entry.adjusted && known ? "ADJUSTED" : ""
    function levelAt(x) { return Math.max(1, Math.min(100, Math.round((x - track.x) / track.width * 100))) }

    opacity: entry.dimmed && !dragging ? 0.5 : offline ? 0.55 : known ? 1 : 0.6
    Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
    activeFocusOnTab: entry.canSet
    Accessible.role: Accessible.Slider
    Accessible.name: entry.label + ", " + (offline ? "offline" : entry.word === "—" ? "not known" : entry.word === "OFF" ? "off" : entry.word === "ON" ? "on" : entry.word + " percent")
                     + (entry.mode !== "" ? ", " + entry.mode : "") + (row.flagText !== "" ? ", " + row.flagText.toLowerCase() : "")
    Keys.onSpacePressed: room.toggle(entry.lightId)
    Keys.onReturnPressed: room.toggle(entry.lightId)
    Keys.onLeftPressed: if (entry.canSet && entry.shown > 1) room.setLevel(entry.lightId, Math.max(1, entry.shown - 10))
    Keys.onRightPressed: if (entry.canSet) room.setLevel(entry.lightId, Math.min(100, Math.max(0, entry.shown) + 10))

    T {
        id: name
        objectName: "row-name"
        x: 0; width: row.entry.hasModes ? Math.min(implicitWidth, 60) : 92; height: row.height; fontSizeMode: Text.HorizontalFit; minimumPixelSize: 8
        text: row.entry.label; size: 15; wght: 450
        color: row.entry.lit && !row.offline ? Tokens.text : Tokens.textSubtle
    }
    // The fixture's mode, as Home Assistant tracks it; the tag opens the mode choice.
    Item {
        id: modeTag
        objectName: "mode-tag"
        visible: row.entry.hasModes
        x: name.x + name.width + 4; width: visible ? 92 - x : 0; height: row.height
        readonly property bool sending: row.entry.pendingKind === "mode" || row.entry.pendingKind === "mode_is"
        Rectangle {
            anchors.verticalCenter: parent.verticalCenter; height: 14; radius: 4
            width: Math.min(parent.width, tagText.implicitWidth + 8)
            color: modeTag.sending ? Tokens.fade(Tokens.amber, 0.12) : Tokens.fade(Tokens.text, 0.06)
            Mono {
                id: tagText
                objectName: "mode-tag-text"
                anchors.centerIn: parent; height: 14; size: 7; tracking: 0.1
                color: modeTag.sending ? Tokens.amber : Tokens.textMuted
                text: modeTag.sending ? row.entry.pendingValue.toUpperCase() : row.entry.mode !== "" ? row.entry.mode.toUpperCase() : "MODE ?"
            }
        }
        MouseArea { anchors.fill: parent; enabled: row.entry.canCorrect; onClicked: row.modeAsked() }
    }

    // The track: from after the name to before the number (and the colour dot).
    Item {
        id: track
        objectName: "row-track"
        x: 96; width: value.x - 14 - x; height: row.height
        // Offline: a dashed track and nothing on it.
        Row {
            visible: row.offline
            anchors.verticalCenter: parent.verticalCenter; spacing: 4
            Repeater { model: Math.max(0, Math.floor(track.width / 10)); delegate: Rectangle { width: 6; height: 6; radius: 1; color: Tokens.border } }
        }
        Rectangle {
            visible: !row.offline
            anchors.verticalCenter: parent.verticalCenter; width: parent.width; height: 6; radius: 3; color: Tokens.border
        }
        Rectangle {
            objectName: "row-fill"
            visible: !row.offline && row.fillLevel > 0
            anchors.verticalCenter: parent.verticalCenter; height: 6; radius: 3
            width: Math.round(parent.width * row.fillLevel / 100)
            gradient: Gradient {
                orientation: Gradient.Horizontal
                GradientStop { position: 0; color: Tokens.knobFrom }
                GradientStop { position: 1; color: Tokens.knobTo }
            }
        }
        Rectangle {
            objectName: "row-knob"
            visible: !row.offline && row.known
            readonly property real at: parent.width * row.fillLevel / 100
            x: Math.max(-4, at - 9); anchors.verticalCenter: parent.verticalCenter
            width: 18; height: 18; radius: 9; color: Tokens.surface
            border.width: 1; border.color: row.dragging ? Tokens.textSubtle : row.state === "pending" ? Tokens.amber : Tokens.borderStrong
        }
    }
    // The level, OFF, OFFLINE, or what happened to the last request, at the right.
    Mono {
        id: value
        objectName: "row-value"
        anchors.right: dot.visible ? dot.left : parent.right; anchors.rightMargin: dot.visible ? 8 : 0
        width: Math.max(34, implicitWidth); height: row.height; horizontalAlignment: Text.AlignRight
        size: row.offline || row.flagText !== "" ? 8.5 : 12; tracking: row.offline || row.flagText !== "" ? 0.1 : 0
        text: row.dragging ? String(row.held) : row.offline ? "OFFLINE" : row.flagText !== "" ? row.flagText : row.entry.word
        color: row.offline || row.flagText !== "" || row.state === "pending" ? Tokens.amber : row.dragging || row.entry.lit ? Tokens.text : Tokens.textSubtle
    }
    // Kept for what reads the flag on its own (tests, the screen reader): the same words as the value shows.
    Mono { id: flag; objectName: "row-flag"; visible: false; text: row.flagText }
    // The lamp's colour: filled with what it reports, an empty ring when it reports none.
    Item {
        id: dot
        objectName: "tone-dot"
        visible: row.entry.hasTones
        anchors.right: parent.right; width: 14; height: row.height
        Rectangle {
            anchors.centerIn: parent; width: 14; height: 14; radius: 7
            color: row.entry.tone !== "" ? row.toneColor : "transparent"
            border.width: 1; border.color: row.entry.pendingKind === "tone" ? Tokens.amber : Tokens.borderStrong
        }
        // The touch area is a key's, over the gaps around the dot.
        MouseArea { x: -12; y: -8; width: 38; height: 48; enabled: row.known; onClicked: row.toneAsked() }
    }
    Rectangle {
        visible: row.activeFocus
        x: -6; width: parent.width + 12; height: parent.height; radius: 10
        color: "transparent"; border.width: 2; border.color: Tokens.accent
    }

    // The name: a tap switches the light; a press and hold opens a light's mode choice.
    MouseArea {
        objectName: "row-name-area"
        z: -1
        x: 0; width: 92; height: row.height
        enabled: row.entry.canSet || row.entry.canCorrect
        pressAndHoldInterval: 600
        property bool held: false
        onPressed: held = false
        onPressAndHold: if (row.entry.hasModes) { held = true; row.modeAsked() }
        onClicked: if (!held) row.room.toggle(row.entry.lightId)
    }
    // The track: a finger sets the level, sent once when it lifts.
    MouseArea {
        id: area
        objectName: "row-area"
        z: -1
        x: track.x - 8; width: value.x - x; height: row.height
        enabled: row.entry.canSet
        property real startX: 0
        onPressed: (mouse) => { startX = mouse.x; row.dragging = false }
        onPositionChanged: (mouse) => {
            if (!row.dragging && Math.abs(mouse.x - startX) > 8) { row.dragging = true; preventStealing = true }
            if (row.dragging) row.held = row.levelAt(mouse.x + area.x)
        }
        onReleased: (mouse) => {
            preventStealing = false
            var v = row.levelAt(mouse.x + area.x)
            var was = row.dragging
            row.dragging = false
            if (!was && !containsMouse) return
            // Sent once, now. Nothing is sent while the finger moves.
            if (!(row.state === "on" && v === row.entry.shown)) row.room.setLevel(row.entry.lightId, v)
        }
        onCanceled: { row.dragging = false; preventStealing = false }
    }
}
