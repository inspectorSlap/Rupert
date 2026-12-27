import QtQuick
import "frame"
// The line under a room's scenes (Lights v4): HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE, KEEP HOLDING TO SAVE
// DINNER while a key is held, then DINNER SAVED · UNDO for ten seconds, UNDO tappable. Its words come from the
// SceneSavePresenter; nothing floats over the rows.
Item {
    id: hint
    property var theme                      // the pack's Tokens
    property var saving                     // SceneSavePresenter
    property real size: 8.5
    property color color: theme.textMuted
    property color rose: theme.accent
    property color amber: theme.amber
    property color undoColor: theme.accent
    height: 16
    implicitWidth: words.implicitWidth + (undo.visible ? undo.implicitWidth : 0)
    visible: saving !== null && saving !== undefined && saving.hint !== ""
    FrameMono {
        id: words
        objectName: "save-hint"
        theme: hint.theme; height: hint.height; size: hint.size; tracking: 0.14
        text: hint.saving ? hint.saving.hint : ""
        color: hint.saving && hint.saving.rose ? hint.rose : hint.saving && hint.saving.warns ? hint.amber : hint.color
    }
    FrameMono {
        id: undo
        objectName: "save-undo"
        visible: hint.saving !== null && hint.saving !== undefined && hint.saving.undoOffered && hint.saving.holding === ""
        x: words.x + words.implicitWidth; height: hint.height; size: hint.size; tracking: 0.14
        theme: hint.theme; text: "UNDO"; color: hint.undoColor; font.bold: true
        Accessible.role: Accessible.Button; Accessible.name: "Undo"
        // The touch area is a key's, over the gaps around the word.
        MouseArea { objectName: "save-undo-area"; x: -16; y: -16; width: parent.implicitWidth + 32; height: 48; onClicked: hint.saving.undo() }
    }
}
