import QtQuick
import "frame"
// "Save as the new Dinner?". Over the whole screen, the top bar and the navigation
// included, under the idle and wake screens. The eyebrow is the scene's name, the body exactly "Do you want to save
// this as the new setting?", then every light and the level it will be saved at, a note naming any light that is
// offline (it keeps the level it had in the scene), and Cancel / Yes, save. A tap outside, Cancel or the panel dimming
// changes nothing. Placed once by SurfaceFrame (`saveSheet`); a pack calls ask().
Item {
    id: sheet
    property var theme
    property color card: theme.surface !== undefined ? theme.surface : "#FFFFFF"
    property color list: theme.fade(theme.text, 0.035)
    property color line: theme.fade(theme.text, 0.18)
    property color yes: theme.text
    property color yesText: theme.surface !== undefined ? theme.surface : "#FFFFFF"
    property color veil: Qt.rgba(0.07, 0.07, 0.09, 0.38)
    property color eyebrow: theme.accent
    property color note: theme.amber
    property color edge: Qt.darker(card, 1.06)
    property bool open: false
    property string label: ""               // the scene's name, as on its key
    property var rows: []                   // [{ label, value }] in the room's order; value "50*" for an offline light
    property string remark: ""              // the offline note, or ""
    property var yesAction: null
    signal answered(bool yes)
    anchors.fill: parent
    visible: open
    function ask(label, rows, remark, action) {
        sheet.label = String(label); sheet.rows = rows; sheet.remark = remark || ""; sheet.yesAction = action; sheet.open = true
    }
    function cancel() { if (!open) return; open = false; yesAction = null; answered(false) }
    function confirm() {
        if (!open) return
        var action = yesAction
        open = false; yesAction = null
        if (typeof action === "function") action()
        answered(true)
    }
    Rectangle { anchors.fill: parent; color: sheet.veil }
    MouseArea { objectName: "save-outside"; anchors.fill: parent; onClicked: sheet.cancel() }
    Rectangle {
        id: box
        objectName: "save-sheet"
        x: 16; width: parent.width - 32; y: parent.height - 16 - height
        height: content.height + 38
        radius: 22; color: sheet.card; border.width: 1; border.color: sheet.edge
        MouseArea { anchors.fill: parent }             // the card itself takes taps
        Column {
            id: content
            x: 20; y: 20; width: parent.width - 40; spacing: 0
            FrameMono { theme: sheet.theme; height: 14; size: 10; tracking: 0.16; color: sheet.eyebrow; text: sheet.label.toUpperCase() }
            Item { width: 1; height: 6 }
            FrameText { objectName: "save-title"; theme: sheet.theme; size: 24; wght: 400; tracking: -0.01; height: 30; text: "Save as the new " + sheet.label + "?" }
            Item { width: 1; height: 4 }
            FrameText { objectName: "save-body"; theme: sheet.theme; size: 14; wght: 400; height: 20; color: sheet.theme.textMuted; text: "Do you want to save this as the new setting?" }
            Item { width: 1; height: 14 }
            Rectangle {
                width: parent.width; height: levels.height + 24; radius: 14; color: sheet.list
                Grid {
                    id: levels
                    objectName: "save-levels"
                    x: 14; y: 12; columns: sheet.rows.length > 2 ? 2 : sheet.rows.length; columnSpacing: 18; rowSpacing: 4
                    readonly property real cell: (parent.width - 28 - (columns - 1) * 18) / Math.max(1, columns)
                    Repeater {
                        model: sheet.rows
                        delegate: Item {
                            required property var modelData
                            width: levels.cell; height: 17
                            FrameText { theme: sheet.theme; height: 17; size: 13; wght: 400; text: modelData.label; width: parent.width - value.implicitWidth - 8; elide: Text.ElideRight }
                            FrameMono { id: value; theme: sheet.theme; anchors.right: parent.right; height: 17; size: 11; tracking: 0; text: modelData.value }
                        }
                    }
                }
            }
            Item { width: 1; height: sheet.remark !== "" ? 8 : 14 }
            FrameText {
                objectName: "save-remark"
                visible: sheet.remark !== ""; width: parent.width; height: visible ? contentHeight + 10 : 0; wrapMode: Text.WordWrap
                theme: sheet.theme; size: 11.5; wght: 400; color: sheet.note; text: sheet.remark
                verticalAlignment: Text.AlignTop
            }
            Row {
                spacing: 10
                Rectangle {
                    objectName: "save-cancel"
                    width: (content.width - 10) / 2; height: 48; radius: 24; color: "transparent"; border.width: 1; border.color: sheet.line
                    Accessible.role: Accessible.Button; Accessible.name: "Cancel"
                    FrameText { anchors.centerIn: parent; theme: sheet.theme; size: 15; wght: 400; text: "Cancel" }
                    MouseArea { anchors.fill: parent; onClicked: sheet.cancel() }
                }
                Rectangle {
                    objectName: "save-yes"
                    width: (content.width - 10) / 2; height: 48; radius: 24; color: sheet.yes
                    Accessible.role: Accessible.Button; Accessible.name: "Yes, save"
                    FrameText { anchors.centerIn: parent; theme: sheet.theme; size: 15; wght: 600; color: sheet.yesText; text: "Yes, save" }
                    MouseArea { anchors.fill: parent; onClicked: sheet.confirm() }
                }
            }
        }
    }
}
