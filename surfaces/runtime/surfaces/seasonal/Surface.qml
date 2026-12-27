import QtQuick
import "."
import "../../presenters"
import "../../system"
import "../../system/frame"
// Two lamps with seasonal scenes. Lights and
// TV, and SEARCH where the gateway offers the TV's titles (else RECENTS), in a dark, teal and ice
// blue look.
//
// The room has two lamps (as one, a group), a dimmer for the ceiling (as a level and power, a
// second group), and a TV. Scenes are whole-room: every scene sets the lamps and the ceiling.
// The shell is the shared SurfaceFrame (runtime/system/frame); this file gives the layout's
// presenters, pages and look. The presenters decide what every state means, and a control
// appears only once its binding reports it.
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
    backdrop: Tokens.bg
    background: Qt.resolvedUrl("assets/bg.png")
    surfaceName: roomNames.name
    caps: abilities
    // The TV keyboard (tv-text-v1): the frame places it over the TV page.
    television: tvModel; keyboardSheet: "#0E0F14"
    // SEARCH (tv-titles-v1) comes with the TV's titles, and its Recents tab takes the place of the
    // RECENTS page. A gateway without
    // titles keeps RECENTS as built, with what is on the TV (tv-app-v1); without that, no Recents.
    tvName: roomNames.tv
    tabs: !abilities.tv ? ["lights"]
        : root.titles.present ? ["lights", "tv", "search"]
        : tvModel.appsPresent ? ["lights", "tv", "recents"] : ["lights", "tv"]
    // The link with the time: anything but LIVE is written out.
    badge.tracking: 0.12
    badge.text: root.connection.state !== "live" ? root.connection.label
              : root.clock.valid ? root.clock.time + " " + root.clock.meridiem.toUpperCase() : "TIME NOT SET"
    navTop: Tokens.navTop
    navLine: Tokens.fade(Tokens.text, 0.08)
    navIdleColor: Tokens.fade(Tokens.text, 0.5)
    sheetBackground: Qt.resolvedUrl("assets/bg.png")
    // The scene-save sheet, dark like the room.
    saveCard: "#12141A"; saveEdge: Tokens.fade(Tokens.accent, 0.2); saveYes: Tokens.accent; saveYesText: Tokens.ink
    saveVeil: Qt.rgba(0, 0, 0, 0.55); saveLine: Tokens.fade(Tokens.accent, 0.3)
    idleScreen: Component { IdleScreen { scenes: sceneModel; caps: abilities; clock: root.clock; remote: tvModel } }
    wakeScreen: Component { WakeScreen { clock: root.clock } }

    // Presenter ids must not share a name with the properties they are passed to: inside a
    // Loader's component the object's own, still unset, property would shadow the outer id.
    LightPresenter {
        id: lightModel
        link: root.connection.state
        blocked: lampGroup.busy || ceilingGroup.busy || sceneModel.busy || holidayModel.busy
        expected: roomNames.lights
    }
    GroupPresenter {
        id: lampGroup
        groupId: roomNames.lampGroup
        link: root.connection.state
        blocked: lightModel.busy || ceilingGroup.busy || sceneModel.busy || holidayModel.busy
    }
    GroupPresenter {
        id: ceilingGroup
        groupId: roomNames.ceilingGroup
        link: root.connection.state
        blocked: lightModel.busy || lampGroup.busy || sceneModel.busy || holidayModel.busy
    }
    ScenePresenter {
        id: sceneModel
        link: root.connection.state
        blocked: lightModel.busy || lampGroup.busy || ceilingGroup.busy || holidayModel.busy
        // What each scene sets is the gateway's room scene file. The page has a place for four.
        expected: roomNames.scenes.slice(0, 4)
    }
    // This season's presets. The gateway offers them only in season.
    ScenePresenter {
        id: holidayModel
        link: root.connection.state
        blocked: lightModel.busy || lampGroup.busy || ceilingGroup.busy || sceneModel.busy
        expected: roomNames.seasonal
    }
    // Saving a scene as the room is now, by holding it (scene-save-v1).
    SceneSavePresenter { id: savingModel; link: root.connection.state }
    TvPresenter { id: tvModel; tvId: roomNames.tvId; link: root.connection.state }
    Capabilities { id: abilities; lights: lightModel; group: lampGroup; sceneList: sceneModel; television: tvModel; outside: root.weather }

    // For tests (the frame gives connection, power, wake, cellState, clock and doorbell).
    readonly property alias lamps: lightModel
    readonly property alias lampLevel: lampGroup
    readonly property alias ceiling: ceilingGroup
    readonly property alias scenes: sceneModel
    readonly property alias holiday: holidayModel
    readonly property alias tv: tvModel
    readonly property alias saving: savingModel

    // Page content: 356 wide, from under the top bar to the navigation.
    Item {
        id: content
        x: Tokens.margin; y: 48; width: root.width - 2 * Tokens.margin; height: Tokens.navTop - 48
        LightsPage {
            id: lightsPage
            objectName: "lights-page"
            anchors.fill: parent; visible: root.tab === "lights"
            lights: lightModel; lamps: lampGroup; ceiling: ceilingGroup; scenes: sceneModel; holiday: holidayModel
            caps: abilities; clock: root.clock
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
            objectName: "recents-page"
            anchors.fill: parent; visible: root.tab === "recents"
            active: abilities.tv && tvModel.appsPresent && !root.titles.present
            sourceComponent: RecentsPage { remote: tvModel; clock: root.clock }
        }
        Loader {
            objectName: "search"
            anchors.fill: parent; visible: root.tab === "search"
            active: abilities.tv && root.titles.present
            sourceComponent: TvSearch {
                theme: Tokens; titles: root.titles; keyboard: root.findKeyboard
                tvName: root.tvName; ground: "#0E0F14"
            }
        }
    }

    // The holiday button (Lights page): on the screen's right edge, only while the gateway offers this
    // season's presets. Each tap is the next preset; the tab slides out while you cycle.
    Item {
        id: festive
        objectName: "holiday"
        visible: root.tab === "lights" && holidayModel.present && !lightsPage.toneOpen
        readonly property int count: holidayModel.items.count
        // The preset the room is in (reported), or the one asked for, or -1.
        readonly property int current: {
            for (var i = 0; i < count; ++i) { var st = holidayModel.items.get(i).state; if (st === "pending" || st === "active") return i }
            return -1
        }
        property int lastPicked: -1
        property bool open: false
        readonly property int shown: current >= 0 ? current : lastPicked
        Timer { id: tuck; interval: 4000; onTriggered: festive.open = false }
        function next() {
            if (count === 0) return
            var i = ((shown >= 0 ? shown : -1) + 1) % count
            for (var k = 0; k < count; ++k) {
                var it = holidayModel.items.get((i + k) % count)
                if (it.canPick && holidayModel.pick(it.sceneId)) { lastPicked = (i + k) % count; open = true; tuck.restart(); return }
            }
            open = true; tuck.restart()
        }
        x: root.width - width; y: 48 + 172; height: 52
        width: open ? 168 : 30
        Behavior on width { NumberAnimation { duration: Tokens.motionMs } }
        clip: true
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button
        Accessible.name: (roomNames.tree ? "Holiday lights" : "Season lights") + (shown >= 0 ? ", " + holidayModel.items.get(shown).label : "")
        Keys.onSpacePressed: next()
        Keys.onReturnPressed: next()
        Rectangle {
            width: parent.width + 20; height: parent.height; radius: 26
            color: festive.open ? "#101516" : Tokens.fade(Tokens.text, 0.03)
            border.width: 1; border.color: Tokens.fade(Tokens.text, 0.16)
        }
        Image { visible: roomNames.tree; x: festive.open ? 8 : 6; anchors.verticalCenter: parent.verticalCenter; width: 18; height: 22; source: "assets/tree.png" }
        Rectangle { visible: !roomNames.tree; x: festive.open ? 11 : 9; anchors.verticalCenter: parent.verticalCenter; width: 11; height: 11; rotation: 45; radius: 2; antialiasing: true; color: Tokens.accent2 }
        Mono {
            visible: festive.open && festive.shown >= 0
            x: 34; y: 10; height: 16; size: 10; color: Tokens.text
            text: festive.shown >= 0 ? holidayModel.items.get(festive.shown).label.toUpperCase() : ""
        }
        Row {
            visible: festive.open
            x: 34; y: 32; spacing: 5
            Repeater {
                model: festive.count
                delegate: Rectangle {
                    required property int index
                    width: 12; height: 3; radius: 2
                    color: index === festive.shown ? Tokens.text : Tokens.fade(Tokens.text, 0.25)
                }
            }
        }
        MouseArea { anchors.fill: parent; onClicked: festive.next() }
    }
}
