import QtQuick
import "frame"
// Settings, one file for every surface: screen brightness, the tablet's own volume, the power
// daemon's configured timings (read-only, a row for each one it reports) and the locked surface
// assignment. It opens from the settings gear in the top bar. A pack passes its tokens as `theme`
// and its page background; it never re-implements these controls.
//
// It covers the whole screen under the pack's top bar (the pack keeps the top bar above it),
// takes every touch that lands on it, and closes from its own close mark, from the gear, and
// whenever the panel dims or goes off, so a wake always shows the room.
Item {
    id: sheet
    property var theme             // the pack's Tokens
    property var caps              // Capabilities (caps.brightness)
    property var panelState        // PowerPresenter
    property string surfaceName: ""
    property color backdrop: "black"
    property url background: ""
    property int margin: 22
    property int barBottom: 48     // where the pack's top bar ends
    signal closeRequested()

    readonly property color hairline: theme.fade(theme.accent, 0.12)
    // White icons, or ink ones for a light pack (its Tokens say icons: "dark").
    readonly property string ink: theme && theme.icons === "dark" ? "-dark" : ""

    Connections {
        target: sheet.panelState
        function onIdleChanged() { if (sheet.panelState.idle) sheet.closeRequested() }
    }

    // Swallow every touch: nothing under the sheet is reachable while it is up.
    MouseArea { anchors.fill: parent; preventStealing: true }
    Rectangle { anchors.fill: parent; color: sheet.backdrop }
    Image { anchors.fill: parent; source: sheet.background; visible: sheet.background != "" }

    component Label: FrameMono { theme: sheet.theme; tracking: 0.16 }
    component Words: FrameText { theme: sheet.theme }
    // One level: its caption, its number and the shared slider (FrameSlider). The number follows
    // the finger; the level is written once, on release. Unavailable says so and takes no touch,
    // and a change that was not applied says that; neither guesses why.
    component Setting: Item {
        id: setting
        property string caption: ""
        property string name: ""
        property string part: ""          // objectName prefix
        property bool available: false
        property bool failed: false
        property int least: 0
        property int value: 0
        property int held: least
        readonly property int shown: level.dragging ? held : value
        signal committed(int value)
        width: body.width; height: 96
        Label { id: caption; height: 52; verticalAlignment: Text.AlignBottom; bottomPadding: 9; text: setting.caption }
        Words {
            id: unit
            visible: setting.available
            anchors.right: parent.right; anchors.baseline: caption.baseline
            verticalAlignment: Text.AlignTop
            text: "%"; size: 18; wght: 200; color: sheet.theme.fade(sheet.theme.text, 0.60)
        }
        Words {
            objectName: setting.part + "-value"
            visible: setting.available
            anchors.right: unit.left; anchors.baseline: caption.baseline
            verticalAlignment: Text.AlignTop
            text: setting.shown; size: 40; wght: 200; tracking: -0.03
        }
        Label {
            visible: !setting.available
            anchors.right: parent.right; anchors.baseline: caption.baseline
            verticalAlignment: Text.AlignTop
            text: "UNAVAILABLE"; color: sheet.theme.amber
        }
        Label {
            visible: setting.available && setting.failed
            objectName: setting.part + "-failed"
            x: caption.width + 12; anchors.baseline: caption.baseline
            verticalAlignment: Text.AlignTop
            text: "NOT APPLIED"; color: sheet.theme.amber
        }
        FrameSlider {
            id: level
            objectName: setting.part + "-slider"
            theme: sheet.theme
            y: 52; width: parent.width
            from: setting.least; to: 100; value: setting.shown
            name: setting.name
            enabled: setting.available
            onMoved: (v) => setting.held = v
            onCommitted: (v) => { setting.held = v; setting.committed(v) }
        }
    }

    Item {
        id: body
        objectName: "display-sheet-body"
        x: sheet.margin; y: sheet.barBottom; width: sheet.width - 2 * sheet.margin; height: sheet.height - sheet.barBottom

        readonly property bool brightness: sheet.caps.brightness === true
        readonly property var sound: (typeof speaker !== "undefined") ? speaker : null

        Words { y: 20; height: 57; text: "Settings"; size: 44; wght: 200; tracking: -0.03 }
        Item {
            objectName: "settings-close"
            anchors.right: parent.right; anchors.rightMargin: -10; y: 26; width: 44; height: 44
            activeFocusOnTab: true
            Accessible.role: Accessible.Button; Accessible.name: "Close settings"
            Keys.onSpacePressed: sheet.closeRequested()
            Keys.onReturnPressed: sheet.closeRequested()
            Image { anchors.centerIn: parent; width: 18; height: 18; source: "assets/close" + sheet.ink + ".png"; opacity: 0.6 }
            Rectangle {
                visible: parent.activeFocus
                anchors.fill: parent; anchors.margins: 2; radius: 20
                color: "transparent"; border.width: 2; border.color: sheet.theme.accent
            }
            MouseArea { anchors.fill: parent; onClicked: sheet.closeRequested() }
        }

        Setting {
            y: 86; caption: "SCREEN BRIGHTNESS"; name: "Screen brightness"; part: "brightness"
            available: body.brightness; least: 1
            value: body.brightness ? screenBrightness.percent : 1
            failed: sheet.panelState.writeState === "failed"
            onCommitted: (v) => screenBrightness.setPercent(v)
        }
        // How loud the tablet itself is: the chime, a call, a message. Not the TV. A soft tone
        // answers each change, so the level is heard and not guessed (runtime/speaker.h).
        Setting {
            visible: body.sound !== null
            y: 182; caption: "TABLET VOLUME"; name: "Tablet volume"; part: "volume"
            available: body.sound !== null && body.sound.available === true
            value: available ? body.sound.percent : 0
            failed: body.sound !== null && body.sound.writeState === "failed"
            onCommitted: (v) => body.sound.setPercent(v)
            Component.onCompleted: if (body.sound !== null) body.sound.refresh()
        }

        Column {
            y: body.sound !== null ? 292 : 196; width: parent.width
            Rectangle { width: parent.width; height: 1; color: sheet.hairline }
            // Light or dark, for a pack that draws both (`twoLooks`): the person's choice, kept over a restart
            // (runtime/appearance.h).
            Item {
                id: looks
                objectName: "look-row"
                readonly property var choice: typeof appearance !== "undefined" ? appearance : null
                property bool failed: false
                visible: sheet.theme.twoLooks === true && choice !== null
                width: body.width; height: 59
                Words { height: 58; text: "Look"; size: 17; wght: 500 }
                Label { visible: looks.failed; x: 60; height: 58; text: "NOT KEPT"; color: sheet.theme.amber }
                Row {
                    anchors.right: parent.right; y: 5
                    Repeater {
                        model: [["light", "Light"], ["dark", "Dark"]]
                        Item {
                            id: look
                            required property var modelData
                            readonly property bool on: looks.choice !== null && looks.choice.mode === modelData[0]
                            objectName: "look-" + modelData[0]
                            width: 84; height: 48
                            activeFocusOnTab: true
                            Accessible.role: Accessible.RadioButton; Accessible.name: modelData[1]; Accessible.checked: on
                            function pick() { looks.failed = looks.choice.setMode(modelData[0]) !== true }
                            Keys.onSpacePressed: pick()
                            Keys.onReturnPressed: pick()
                            Rectangle {
                                y: 4; width: 80; height: 40; radius: 20
                                color: look.on ? sheet.theme.fade(sheet.theme.accent, 0.18) : "transparent"
                                border.width: look.activeFocus ? 2 : 1; border.color: look.on || look.activeFocus ? sheet.theme.accent : sheet.theme.fade(sheet.theme.text, 0.2)
                            }
                            Words { y: 4; width: 80; height: 40; horizontalAlignment: Text.AlignHCenter; text: look.modelData[1]; size: 15; wght: 500 }
                            MouseArea { anchors.fill: parent; onClicked: look.pick() }
                        }
                    }
                }
                Rectangle { y: 58; width: parent.width; height: 1; color: sheet.hairline }
            }
            Repeater {
                model: sheet.panelState.timings
                delegate: Item {
                    required property var modelData
                    objectName: "timing"
                    width: body.width; height: 55
                    Words { height: 54; text: parent.modelData.name; size: 17; wght: 500 }
                    Label { anchors.right: parent.right; height: 54; text: parent.modelData.value; size: 13; tracking: 0 }
                    Rectangle { y: 54; width: parent.width; height: 1; color: sheet.hairline }
                }
            }
            // Which surface this tablet shows. A readout: changing it is an admin approval
            // flow that has no backend yet, so the row does nothing when touched.
            Item {
                objectName: "surface-row"
                width: body.width; height: 55
                Accessible.role: Accessible.StaticText
                Accessible.name: "Surface, " + sheet.surfaceName + ", locked"
                Words { height: 54; text: "Surface"; size: 17; wght: 500 }
                Image { id: lock; anchors.right: parent.right; y: 20; width: 14; height: 14; source: "assets/lock" + sheet.ink + ".png"; opacity: 0.6 }
                Label {
                    anchors.right: lock.left; anchors.rightMargin: 8; height: 54
                    text: sheet.surfaceName; size: 13; tracking: 0; color: sheet.theme.accent
                }
                Rectangle { y: 54; width: parent.width; height: 1; color: sheet.hairline }
            }
        }
    }
}
