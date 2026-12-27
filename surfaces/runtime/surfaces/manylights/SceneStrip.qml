import QtQuick
import "."
import "../../system"
// The scenes as one strip of round keys, in the look of Home's TV card: six keys fit across (four
// scenes, Full on and All off). Home has it under the TV, with a heading; Lights has it slimmer, so
// more lights fit under it.
//
// The keys are the gateway's scenes in its order, then All off. Full on is a scene of the
// gateway's room file (`full_on`, every light at 100): the room's own "on" only brings each light
// back as it was. All off is the room's switch, not a scene. A tap anywhere in a key's column
// asks once. The scene the room is in is the dark key; one changed since has an amber dot.
//
// A scene held for a second (a ring fills round its disc) asks to be saved as the room is now;
// `held` says which, and the page asks with the sheet. Full on and All off do not react to a hold. On Lights the strip
// is slimmer (`slim`); on Home its heading's line says what the hold is doing (SceneSavePresenter).
Rectangle {
    id: strip
    property var room           // RoomLightsPresenter
    property var words          // RoomWords, for the heading's line
    property bool heading: false
    property int fingers: 0     // keys pressed now (the resting screen stays until it is none)
    property var saving: null   // SceneSavePresenter, where a hold saves; null on the resting screen
    property bool slim: false
    signal held(string sceneId, string label)
    readonly property int keys: room.scenes.count + 1
    readonly property real pitch: (width - 16) / keys
    readonly property real disc: slim ? 44 : 52
    readonly property real discTop: heading ? 40 : slim ? 6 : 9
    readonly property bool talking: heading && saving !== null && (saving.holding !== "" || saving.shown !== "")
    // The scenes this pack has drawn an icon for; another one shows its first letter.
    readonly property var icons: ["morning", "cooking", "dinner", "evening", "full_on", "all_off"]

    width: 360; height: heading ? 130 : slim ? 74 : 92
    radius: 20; color: Tokens.surface; border.width: 1; border.color: Tokens.border

    component Key: Item {
        id: key
        property string sceneId: ""
        property string label: ""
        property bool chosen: false
        property bool adjusted: false
        property bool sending: false
        property bool flagged: false
        property bool can: false
        property bool known: true
        property bool holdable: false
        signal picked()
        signal held()
        width: strip.pitch; height: strip.height
        // Waiting while another request is out, dimmed; the one being sent stays as it is.
        opacity: !known ? 0.4 : can || sending ? 1 : 0.5
        Behavior on opacity { NumberAnimation { duration: Tokens.motionMs } }
        activeFocusOnTab: can
        Accessible.role: Accessible.Button
        Accessible.name: label + (sending ? ", sending" : flagged ? ", not done" : adjusted ? ", adjusted" : chosen ? ", on" : "")
        Keys.onSpacePressed: if (can) picked()
        Keys.onReturnPressed: if (can) picked()
        readonly property bool drawn: strip.icons.indexOf(sceneId) >= 0
        Rectangle {
            id: disc
            objectName: "scene-disc"
            anchors.horizontalCenter: parent.horizontalCenter; y: strip.discTop; width: strip.disc; height: strip.disc; radius: strip.disc / 2
            scale: area.progress > 0 ? 1.06 : 1
            color: key.chosen ? Tokens.dark : area.pressed ? Tokens.fade(Tokens.text, 0.06) : Tokens.surface
            border.width: key.sending || key.flagged ? 2 : 1
            border.color: area.progress > 0 ? "transparent" : key.sending || key.flagged ? Tokens.amber : key.chosen ? Tokens.dark : Tokens.border
            Image {
                visible: key.drawn
                anchors.centerIn: parent; width: strip.slim ? 22 : 24; height: width
                source: key.drawn ? "assets/scene-" + key.sceneId + (key.chosen ? "-on.png" : ".png") : ""
                opacity: key.sending ? 0.6 : 1
            }
            T {
                visible: !key.drawn
                anchors.centerIn: parent; text: key.label.charAt(0).toUpperCase(); size: 20; wght: 500
                color: key.chosen ? Tokens.warm : Tokens.text
            }
            // Changed since it was applied: the rows on Lights say which.
            Rectangle { objectName: "scene-adjusted"; visible: key.adjusted; x: parent.width - 12; y: 1; width: 11; height: 11; radius: 5.5; color: Tokens.amber; border.width: 2; border.color: Tokens.surface }
            Rectangle {
                visible: key.activeFocus
                anchors.fill: parent; anchors.margins: -3; radius: width / 2
                color: "transparent"; border.width: 2; border.color: Tokens.accent
            }
            // Held: the ring fills in a second.
            HoldRing {
                objectName: "scene-hold"
                anchors.fill: parent; anchors.margins: -4
                progress: area.progress; color: Tokens.accent; track: Tokens.border
            }
        }
        T {
            objectName: "scene-label"
            y: strip.discTop + strip.disc + 4; height: 16; width: parent.width; horizontalAlignment: Text.AlignHCenter; fontSizeMode: Text.HorizontalFit; minimumPixelSize: 7
            text: key.label; size: strip.slim ? 11 : 12; wght: key.chosen || area.progress > 0 ? 600 : 500
            color: area.progress > 0 ? Tokens.accent : key.sending || key.flagged ? Tokens.amber : key.chosen ? Tokens.text : Tokens.textMuted
        }
        HoldArea {
            id: area
            objectName: "scene-area"
            anchors.fill: parent; enabled: key.can
            holdable: key.holdable
            onPressedChanged: strip.fingers += pressed ? 1 : -1
            onProgressChanged: if (strip.saving !== null) strip.saving.holding = progress > 0 ? key.label : (strip.saving.holding === key.label ? "" : strip.saving.holding)
            onTapped: key.picked()
            onHeld: key.held()
        }
    }

    Mono { visible: strip.heading; x: 18; y: 12; height: 16; size: 10; text: "LIGHTS" }
    Mono {
        objectName: "strip-line"
        visible: strip.heading && !strip.talking
        anchors.right: parent.right; anchors.rightMargin: 18; y: 12; height: 16; size: 10
        text: strip.words ? strip.words.line.toUpperCase() : ""
        color: strip.words && strip.words.warns ? Tokens.amber : Tokens.textMuted
    }
    // While a scene is held, saved or put back: the hint in the heading's place, UNDO tappable (never over the rows).
    SaveHint {
        objectName: "strip-hint"
        visible: strip.talking
        anchors.right: parent.right; anchors.rightMargin: 18; y: 12
        width: implicitWidth; height: 16; size: 9
        theme: Tokens; saving: strip.saving; color: Tokens.textMuted; amber: Tokens.amber; rose: Tokens.accent; undoColor: Tokens.accent2
    }
    Repeater {
        model: strip.room.scenes
        delegate: Key {
            required property var model
            required property int index
            readonly property string state: model.state
            objectName: "scene-" + model.sceneId
            x: 8 + index * strip.pitch
            sceneId: model.sceneId; label: model.label
            chosen: model.state === "active" || model.state === "adjusted"
            adjusted: model.state === "adjusted"; sending: model.state === "pending"
            flagged: model.flag !== ""; known: model.state !== "unavailable"; can: model.canPick
            holdable: strip.saving !== null && strip.saving.usable && strip.saving.holdable(model.sceneId)
            onPicked: strip.room.pick(model.sceneId)
            onHeld: strip.held(model.sceneId, model.label)
        }
    }
    Key {
        objectName: "scene-all_off"
        x: 8 + strip.room.scenes.count * strip.pitch
        sceneId: "all_off"; label: "All off"
        chosen: strip.room.roomState === "off"
        sending: strip.room.roomState === "pending" && !strip.room.switchOn
        flagged: strip.room.roomResult !== "" && strip.room.outcome.value === false
        known: strip.room.roomState !== "offline" && strip.room.roomState !== "syncing" && strip.room.roomState !== "unavailable"
        can: strip.room.canSwitch
        onPicked: strip.room.setRoomPower(false)
    }
}
