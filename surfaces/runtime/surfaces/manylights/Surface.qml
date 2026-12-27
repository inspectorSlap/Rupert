import QtQuick
import "."
import "../../presenters"
import "../../system"
import "../../system/frame"
// Many lights: one tablet for an open space
// of several independent lights, in Rupert's light look. Three pages: Home (clock, date, the TV's power, volume and mute), Lights (scenes first,
// the all-lights switch, every light as one fine-tune row) and TV (the shared remote, in white);
// SEARCH, the shared page, where the gateway offers the TV's titles (tv-titles-v1); and the recipes
// sent to this tablet, from a key on Home (recipes-v1).
//
// The lights, their labels and the scenes come from the gateway's room-lights binding
// (protocol/room-lights-v1.md). The shell, the doorbell's pill, card and call included, is the
// shared SurfaceFrame (runtime/system/frame); this file gives the layout's presenters, pages and
// look. The presenters decide what every state means, and a control appears only once its
// binding reports it. A pack that is one room gives its own name, TV and first lights as `preset`
// (RoomNames.qml).
SurfaceFrame {
    id: root
    property var preset: ({})
    RoomNames { id: roomNames; fixed: root.preset }
    readonly property alias names: roomNames
    theme: Tokens
    assets: Qt.resolvedUrl("assets/")
    backdrop: Tokens.bg
    surfaceName: roomNames.name
    caps: abilities
    // The TV keyboard (tv-text-v1): the frame places it over the TV page.
    television: tvModel; keyboardSheet: Tokens.surface
    // TV only once the gateway reports this room's TV.
    // SEARCH (its Recents tab first) comes with the TV's titles.
    tvName: roomNames.tv
    tabs: !abilities.tv ? ["home", "lights"] : root.titles.present ? ["home", "lights", "tv", "search"] : ["home", "lights", "tv"]
    // Lights is where the kitchen is used most (scenes first), so the tablet opens there.
    defaultTab: "lights"
    badge.liveColor: Tokens.green
    navTop: Tokens.navTop
    navLine: Tokens.border
    navInset: 0; navItemHeight: 60; navTracking: 0.14; navIdleColor: Tokens.textSubtle
    sheetMargin: Tokens.margin
    saveEyebrow: Tokens.accent2
    idleScreen: Component { IdleScreen { room: roomModel; clock: root.clock; remote: tvModel; link: root.connection; weather: root.weather; tvShown: root.idleTv } }
    // The resting screen's strips take a tap while the panel is dimmed, and the tablet then wakes
    // on Home, where the same strips are in the same places.
    readonly property bool idleTv: abilities.tv && (tvModel.power === "on" || tvModel.powering === "off")
    idleTab: "home"
    idleControls: (x, y) => x >= 20 && x < 380 && (y >= 416 && y < 546 ? roomModel.present : y >= 330 && y < 402 && root.idleTv)
    wakeScreen: Component { WakeScreen { clock: root.clock } }

    // Presenter ids must not share a name with the properties they are passed to: inside a
    // Loader's component the object's own, still unset, property would shadow the outer id.
    RoomLightsPresenter {
        id: roomModel
        link: root.connection.state
        // For the time before the first report, where a pack gives them. Once the gateway reports the room, its own
        // labels and order are shown.
        expectedLights: root.preset.roomLights || []
        expectedScenes: root.preset.roomScenes || []
    }
    // Saving a scene as the room is now, by holding it (scene-save-v1).
    SceneSavePresenter { id: savingModel; link: root.connection.state }
    TvPresenter { id: tvModel; tvId: roomNames.tvId; link: root.connection.state }
    Capabilities { id: abilities; television: tvModel; outside: root.weather }

    // The recipes sent to the kitchen (recipes-v1). One that is sent now takes the screen at once, from any page and from
    // the resting screen; only the doorbell stays above it. The page has no name in the navigation: Home's key opens it,
    // and any page name leaves it.
    RecipesPresenter {
        id: recipesModel
        clock: root.clock
        watched: root.tab === "recipes" && openId !== "" && !root.settingsOpen
        onArrived: { root.saveSheet.cancel(); root.settingsOpen = false; root.tab = "recipes" }
    }

    // For tests (the frame gives connection, power, wake, cellState, clock and doorbell).
    readonly property alias room: roomModel
    readonly property alias tv: tvModel
    readonly property alias saving: savingModel
    readonly property alias recipes: recipesModel

    // Pages fill the screen down to the navigation and place themselves in screen coordinates.
    HomePage {
        objectName: "home-page"
        width: root.width; height: Tokens.navTop; visible: root.tab === "home"
        clock: root.clock; caps: abilities; remote: tvModel; room: roomModel; link: root.connection; weather: root.weather
        saving: savingModel; sheet: root.saveSheet
        recipes: recipesModel; onRecipesPicked: root.tab = "recipes"
    }
    RecipesPage {
        objectName: "recipes-page"
        width: root.width; height: Tokens.navTop; visible: root.tab === "recipes"
        recipes: recipesModel; link: root.connection
    }
    LightsPage {
        id: lightsPage
        objectName: "lights-page"
        width: root.width; height: Tokens.navTop; visible: root.tab === "lights"
        room: roomModel; caps: abilities; link: root.connection
        saving: savingModel; sheet: root.saveSheet
    }
    Loader {
        objectName: "tv"
        x: Tokens.margin; y: 48; width: root.width - 2 * Tokens.margin; height: Tokens.navTop - 48
        visible: root.tab === "tv"
        active: abilities.tv
        sourceComponent: TvRemote {
            theme: Tokens; assets: Qt.resolvedUrl("assets/"); remote: tvModel; caps: abilities
            typing: root.typing; onKeyboardRequested: root.raiseKeyboard()
            titles: root.titles.present ? root.titles : null
        }
    }
    Loader {
        objectName: "search"
        x: Tokens.margin; y: 48; width: root.width - 2 * Tokens.margin; height: Tokens.navTop - 48
        visible: root.tab === "search"
        active: abilities.tv && root.titles.present
        sourceComponent: TvSearch {
            theme: Tokens; titles: root.titles; keyboard: root.findKeyboard
            tvName: root.tvName; ground: Tokens.bg
        }
    }
}
