import QtQuick
import "."
import "../../system"
// A room's scenes, as a strip that is flicked when they do not fit. A scene held for a second (its outline fills) asks
// to be saved as the room is now (scene-save-v1, Lights v4); Full on and All off do not react to a hold.
ListView {
    id: scenes
    property var room                       // HouseRoom
    property var saving: null               // SceneSavePresenter for this room
    signal held(string sceneId, string label)
    height: 44; orientation: ListView.Horizontal; spacing: 8; clip: true; boundsBehavior: Flickable.StopAtBounds
    interactive: contentWidth > width
    model: room ? room.scenes : null
    delegate: Tap {
        id: scene
        required property var model
        readonly property bool on: model.state === "active" || model.state === "pending"
        objectName: "scene-" + model.sceneId
        width: word.implicitWidth + 28; height: 44; radius: 22
        enabled: model.canPick; opacity: enabled || model.state === "pending" ? 1 : 0.5
        says: model.label + (model.state === "active" ? ", on" : ""); onTapped: scenes.room.pick(model.sceneId)
        Rectangle { anchors.fill: parent; radius: 22; color: scene.on ? Tokens.fade(Tokens.accent, 0.2) : Tokens.fade(Tokens.text, scene.pressed ? 0.14 : 0.06); border.width: 1; border.color: scene.model.state === "pending" ? Tokens.amber : scene.on ? Tokens.accent : "transparent" }
        T { id: word; anchors.centerIn: parent; text: scene.model.label; size: 15; wght: 500; color: hold.progress > 0 ? Tokens.rose : Tokens.text }
        HoldOutline { objectName: "scene-hold"; anchors.fill: parent; anchors.margins: -1; radius: 23; progress: hold.progress; color: Tokens.rose }
        HoldArea {
            id: hold
            objectName: "scene-area"
            z: 3; anchors.fill: parent; enabled: scene.enabled
            holdable: scenes.saving !== null && scenes.saving.usable && scenes.saving.holdable(scene.model.sceneId)
            onProgressChanged: if (scenes.saving !== null) scenes.saving.holding = progress > 0 ? scene.model.label : (scenes.saving.holding === scene.model.label ? "" : scenes.saving.holding)
            onTapped: scenes.room.pick(scene.model.sceneId)
            onHeld: scenes.held(scene.model.sceneId, scene.model.label)
        }
    }
}
