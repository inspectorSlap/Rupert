import QtQuick
import "."
import "../../presenters"
import "../../system"
// Every room: its lights as one switch, its scenes, and its TV's off. A room's name opens its own lights. A scene held
// for a second is saved as the room is now (scene-save-v1); the room's line under its name then says so, with UNDO.
Item {
    id: page
    property var house
    property var link
    property var sheet: null                // the frame's SaveSheet
    signal back()
    signal opened(string room)
    Head { title: "Lights and TVs"; word: page.house.words; onBack: page.back() }
    Flickable {
        objectName: "house-list"
        x: 0; y: 108; width: 400; height: 444; clip: true; contentHeight: cards.height + 12; boundsBehavior: Flickable.StopAtBounds
        Column {
            id: cards
            x: 20; width: 360; spacing: 10
            Repeater {
                model: page.house.rooms
                Rectangle {
                    id: card
                    required property var modelData
                    objectName: "house-room-" + modelData.roomId
                    width: 360; height: 130; radius: 20; color: Tokens.card; border.width: 1; border.color: Tokens.line
                    Tap {
                        objectName: "open-" + card.modelData.roomId
                        width: 270; height: 68; radius: 20; says: card.modelData.name + ", " + card.modelData.words; onTapped: page.opened(card.modelData.roomId)
                        T { id: name; x: 18; y: 11; height: 26; text: card.modelData.name; size: 19; wght: 500 }
                        Pic { x: name.x + name.width + 6; y: 16; name: "next"; size: 16; opacity: 0.5 }
                        T { objectName: "room-words"; visible: !card.talking; x: 18; y: 38; height: 20; size: 14; text: card.modelData.roomResult === "unknown" ? "Not confirmed" : card.modelData.roomResult === "not-sent" ? "Not sent" : card.modelData.words; color: card.modelData.roomResult !== "" ? Tokens.amber : Tokens.textMuted }
                    }
                    Switch { objectName: "switch-" + card.modelData.roomId; x: 278; y: 17; on: card.modelData.lit; waits: card.modelData.roomState === "pending"; enabled: card.modelData.reachable; says: card.modelData.name + " lights"; onTapped: card.modelData.toggleRoom() }
                    // Saving this room's scenes: the hint takes the line under the name while a scene is held or saved.
                    SceneSavePresenter { id: cardSaving; room: card.modelData.roomId; link: page.house.link }
                    RoomSaveAsk { id: cardAsk; room: card.modelData; saving: cardSaving; sheet: page.sheet }
                    readonly property bool talking: cardSaving.holding !== "" || cardSaving.shown !== ""
                    SaveHint {
                        objectName: "hint"
                        visible: card.talking
                        x: 18; y: 40; width: 250
                        theme: Tokens; saving: cardSaving; size: 9; color: Tokens.textMuted; rose: Tokens.rose; amber: Tokens.amber; undoColor: Tokens.accent
                    }
                    Scenes { x: 14; y: 74; width: card.modelData.tv === "" ? 332 : 218; room: card.modelData; saving: cardSaving; onHeld: (sceneId, label) => cardAsk.ask(sceneId, label) }
                    TvKey { x: 240; y: 74; width: 106; room: card.modelData }
                }
            }
        }
    }
    T { visible: !page.house.present; x: 40; y: 250; width: 320; height: 60; horizontalAlignment: Text.AlignHCenter; wrapMode: Text.Wrap; text: page.link.state === "live" ? "No rooms here yet." : page.house.words; color: Tokens.textMuted }
    HouseKeys { x: 20; y: 570; width: 360; house: page.house; visible: page.house.present }
}
