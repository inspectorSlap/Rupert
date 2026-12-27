import QtQuick
import "."
import "../../presenters"
import "../../system"
// One room: its scenes, each of its lights, and its TV's off. A scene held for a second is saved as the room is now
// (scene-save-v1), and the line under the scenes says so, with UNDO.
Item {
    id: page
    property var house
    property string roomId: ""
    property var sheet: null                // the frame's SaveSheet
    property var caps: null                 // for the simulator's fixtures
    readonly property var room: house.rooms.length > 0 ? house.room(roomId) : null
    signal back()
    SceneSavePresenter { id: savingModel; room: page.roomId; link: page.house.link }
    readonly property alias saving: savingModel
    RoomSaveAsk { id: asker; room: page.room; saving: savingModel; sheet: page.sheet }
    SaveFixture { fx: page.caps ? page.caps.fx : null; saving: savingModel; within: strip; shown: page.visible && page.room !== null; ask: asker.ask }
    Head { title: page.room ? page.room.name : ""; word: page.room ? page.room.words : ""; name: "room-back"; onBack: page.back() }
    Scenes { id: strip; x: 20; y: 112; width: 360; room: page.room; saving: savingModel; onHeld: (sceneId, label) => asker.ask(sceneId, label) }
    SaveHint {
        objectName: "hint"
        x: 22; y: 162; width: 356
        theme: Tokens; saving: savingModel; color: Tokens.textMuted; rose: Tokens.rose; amber: Tokens.amber; undoColor: Tokens.accent
    }
    Flickable {
        objectName: "room-lights"
        y: 184; width: 400; height: 372; clip: true; contentHeight: lights.height + 10; boundsBehavior: Flickable.StopAtBounds
        Column {
            id: lights
            x: 20; width: 360; spacing: 10
            Repeater { model: page.room ? page.room.lights : null; LightRow { required property var model; entry: model; room: page.room } }
        }
    }
    Row {
        x: 20; y: 570; spacing: 8
        Key { objectName: "room-off"; width: page.room && page.room.tv !== "" ? 176 : 360; pic: "lamp"; wordSize: 15; enabled: page.room !== null && page.room.canSwitch && page.room.onCount > 0; words: page.room && page.room.onCount === 0 ? "Lights are off" : "Lights off"; onDone: page.room.setRoomPower(false) }
        TvKey { width: 176; height: 52; radius: 26; room: page.room }
    }
}
