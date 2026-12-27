import QtQuick
import "."
import "../../presenters"
import "../../system"
import "../../system/frame"
// Two lamps, a ceiling where there is one, scenes and a TV. The shell (top bar, navigation, Display sheet, idle, wake and doorbell layers,
// the wake shield and their presenters) is the shared SurfaceFrame (runtime/system/frame); this
// file gives the layout: its presenters, its pages and its look. The presenters decide what
// every state means. A control appears only once its binding reports it available.
//
// The room's name, lights, scenes and TV come from its settings on the gateway (RoomNames.qml). A pack that is one
// room gives its own as `preset`.
SurfaceFrame {
    id: root
    property var preset: ({})
    RoomNames { id: roomNames; fixed: root.preset }
    readonly property alias names: roomNames
    theme: Tokens
    assets: Qt.resolvedUrl("assets/")
    backdrop: Tokens.bgBottom
    background: Qt.resolvedUrl("assets/bg.png")
    surfaceName: roomNames.name
    caps: abilities
    // The TV keyboard (tv-text-v1): the frame places it over the TV page.
    television: tvModel; keyboardSheet: "#140A0F"
    // SEARCH (tv-titles-v1) comes with the TV's titles: without that capability, or from a
    // gateway whose room has none, it is LIGHTS and TV as before.
    tvName: roomNames.tv
    tabs: abilities.tv ? (root.titles.present ? ["lights", "tv", "search"] : ["lights", "tv"]) : ["lights"]
    // The bedroom's dot keeps its own live and offline colours (teal and coral, from before the
    // pack had a red).
    badge.liveColor: "#4ECDC4"; badge.offlineColor: "#E0705A"; badge.tracking: 0.12
    navLine: Tokens.fade(Tokens.accent, 0.10)
    sheetBackground: Qt.resolvedUrl("assets/bg.png")
    // The scene-save sheet in this layout's colours.
    saveCard: "#1B0E14"; saveEdge: Tokens.fade(Tokens.accent, 0.2); saveYes: Tokens.accent; saveYesText: "#1B0E14"
    saveVeil: Qt.rgba(0, 0, 0, 0.55); saveLine: Tokens.fade(Tokens.accent, 0.3); saveEyebrow: Tokens.accent
    idleScreen: Component { IdleScreen { lights: lightModel; ceilingLight: roomNames.ceiling; caps: abilities; clock: root.clock } }
    wakeScreen: Component { WakeScreen {} }

    // Presenter ids must not share a name with the properties they are passed to: inside a
    // Loader's component the object's own, still unset, property would shadow the outer id.
    LightPresenter {
        id: lightModel
        link: root.connection.state
        blocked: lampLevel.busy || ceilingGroup.busy || sceneModel.busy
        // The ceiling is not expected: it is shown once the gateway reports it, so a room without one never shows a
        // ceiling that is not there.
        expected: roomNames.lights
    }
    GroupPresenter {
        id: lampLevel
        groupId: roomNames.lampGroup
        link: root.connection.state
        blocked: lightModel.busy || ceilingGroup.busy || sceneModel.busy
    }
    GroupPresenter {
        id: ceilingGroup
        groupId: roomNames.ceilingGroup
        link: root.connection.state
        blocked: lightModel.busy || lampLevel.busy || sceneModel.busy
    }
    ScenePresenter {
        id: sceneModel
        link: root.connection.state
        blocked: lightModel.busy || lampLevel.busy || ceilingGroup.busy
        // What each scene sets is the gateway's room scene file. The page has a place for four.
        expected: roomNames.scenes.slice(0, 4)
    }
    // Saving a scene as the room is now, by holding it (scene-save-v1).
    SceneSavePresenter { id: savingModel; link: root.connection.state }
    TvPresenter { id: tvModel; tvId: roomNames.tvId; link: root.connection.state }
    Capabilities { id: abilities; lights: lightModel; group: lampLevel; sceneList: sceneModel; television: tvModel; outside: root.weather }

    // For tests (the frame gives connection, power, wake, cellState, clock and doorbell).
    readonly property alias lamps: lightModel
    readonly property alias level: lampLevel
    readonly property alias ceiling: ceilingGroup
    readonly property alias saving: savingModel
    readonly property alias scenes: sceneModel
    readonly property alias tv: tvModel

    // Tab content: 356 wide, from under the top bar to the navigation.
    Item {
        id: content
        x: Tokens.margin; y: 48; width: root.width - 2 * Tokens.margin; height: 521
        LightsTab {
            objectName: "lights-tab"
            anchors.fill: parent; visible: root.tab === "lights"
            lights: lightModel; caps: abilities; clock: root.clock; level: lampLevel; ceiling: ceilingGroup; scenes: sceneModel
            saving: savingModel; sheet: root.saveSheet; names: roomNames
        }
        Loader {
            objectName: "tv"
            anchors.fill: parent; visible: root.tab === "tv"
            active: abilities.tv
            sourceComponent: TvRemote {
                theme: Tokens; assets: Qt.resolvedUrl("assets/"); remote: tvModel; caps: abilities
                typing: root.typing; onKeyboardRequested: root.raiseKeyboard()
                titles: root.titles.present ? root.titles : null
            }
        }
        Loader {
            objectName: "search"
            anchors.fill: parent; visible: root.tab === "search"
            active: abilities.tv && root.titles.present
            sourceComponent: TvSearch {
                theme: Tokens; titles: root.titles; keyboard: root.findKeyboard
                tvName: root.tvName; ground: "#140A0F"
            }
        }
    }
}
