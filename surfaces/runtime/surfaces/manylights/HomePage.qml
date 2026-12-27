import QtQuick
import "."
import "../../system"
// Home: the date and the clock, and the TV's power, volume and mute, the same keys as the remote;
// under it the scenes, Full on and All off. Placed in screen coordinates.
//
// RupertHome's weather, now and the next three days, is in the space under the clock, only once the
// gateway has sent it. That space was drawn for the shared calendar, which has no source on the
// tablet yet. The Recipes key is beside the clock, once the gateway has the recipes sent to this
// tablet.
Item {
    id: page
    property var clock          // ClockPresenter
    property var caps           // Capabilities
    property var remote         // TvPresenter
    property var room           // RoomLightsPresenter
    property var link           // ConnectionPresenter
    property var weather        // WeatherPresenter
    property var recipes: null  // RecipesPresenter
    signal recipesPicked()
    property var saving: null   // SceneSavePresenter: a hold on a scene saves it (scene-save-v1)
    property var sheet: null    // the frame's SaveSheet
    RoomSaveAsk { id: asker; room: page.room; saving: page.saving; sheet: page.sheet }
    SaveFixture { fx: page.caps.fx; saving: page.saving; within: homeStrip.item; shown: page.visible; ask: asker.ask }

    T {
        objectName: "home-date"
        x: 20; y: 60; height: 18
        text: page.clock.dateLine
        size: 12; wght: 600; tracking: 0.2; color: Tokens.accent2
    }
    T {
        id: time
        objectName: "home-clock"
        x: 18; y: 78; height: 80
        text: page.clock.time; size: 76; wght: 200; tracking: -0.05
    }
    T {
        anchors.left: time.right; anchors.leftMargin: 8; anchors.baseline: time.baseline
        text: page.clock.meridiem; size: 22; wght: 300; color: Tokens.textMuted
    }

    Rectangle {
        objectName: "home-recipes"
        visible: page.recipes !== null && page.recipes.present
        x: 276; y: 100; width: 104; height: 48; radius: 24
        color: recipesTap.pressed ? "#E9EBF0" : Tokens.surface; border.width: 1; border.color: Tokens.border
        Accessible.role: Accessible.Button; Accessible.name: "Recipes"
        T { anchors.centerIn: parent; text: "Recipes"; size: 16; wght: 600 }
        MouseArea { id: recipesTap; anchors.fill: parent; onClicked: page.recipesPicked() }
    }

    // The scenes, Full on and All off, once the gateway has reported the room.
    RoomWords { id: said; room: page.room; link: page.link }
    Loader {
        id: homeStrip
        objectName: "home-scenes"
        active: page.room.present
        x: 20; y: 416; width: 360; height: 130
        sourceComponent: SceneStrip { room: page.room; words: said; heading: true; saving: page.saving; onHeld: (sceneId, label) => asker.ask(sceneId, label) }
    }

    Loader {
        objectName: "home-weather"
        active: page.weather.present
        x: 20; y: 176; width: 360; height: 138
        sourceComponent: WeatherCard { weather: page.weather }
    }

    // The TV: power, volume and mute, only once the gateway reports this room's TV.
    Loader {
        objectName: "home-tv"
        active: page.caps.tv
        x: 20; y: 330; width: 360; height: 72
        sourceComponent: TvStrip { remote: page.remote }
    }
}
