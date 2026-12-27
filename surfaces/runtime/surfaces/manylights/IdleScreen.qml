import QtQuick
import "."
// Shown while the panel is dimmed or off: a large clock and the date in the kitchen's light look,
// with RupertHome's weather (home-data-v1): now and the next three days. Without weather it is
// drawn as it was before there was any. The design's household items have no source on the tablet
// yet and are not drawn.
//
// Under them Home's own strips, in Home's places: the scenes with Full on and All off, always, and
// the TV's power, volume and mute while the TV is on: one tap is enough. A tap on one does what it
// does on Home; the frame lets only those two areas through the wake shield, and only while the
// panel is dimmed (Surface.qml, `idleControls`). Every other touch only wakes the tablet.
Item {
    id: idle
    property var room          // RoomLightsPresenter
    property var clock         // ClockPresenter
    property var remote        // TvPresenter
    property var link          // ConnectionPresenter
    property var weather       // WeatherPresenter
    property bool tvShown: false
    // A finger is on one of the strips: the frame keeps this screen until it is lifted.
    readonly property bool held: (scenes.item !== null && scenes.item.fingers > 0) || (tv.item !== null && tv.item.fingers > 0)

    readonly property var days: ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    readonly property var months: ["January", "February", "March", "April", "May", "June", "July",
                                   "August", "September", "October", "November", "December"]
    readonly property string dateWords: clock.valid ? days[clock.now.getDay()] + ", " + months[clock.now.getMonth()] + " " + clock.now.getDate() : ""
    // The scene the gateway reports the room in, or "".
    readonly property string sceneName: {
        for (var i = 0; i < room.scenes.count; ++i)
            if (room.scenes.get(i).sceneId === room.activeScene && room.activeScene !== "") return room.scenes.get(i).label.toUpperCase()
        return ""
    }

    Rectangle { anchors.fill: parent; color: Tokens.bg }
    Mark { x: 20; y: 20 }
    Mono {
        objectName: "idle-scene"
        visible: idle.sceneName !== ""
        anchors.right: parent.right; anchors.rightMargin: 20; y: 20; height: 30
        text: "SCENE · " + idle.sceneName; size: 12; tracking: 0.1
    }
    T {
        objectName: "idle-clock"
        x: 16; y: idle.weather.present ? 58 : 82; height: 128
        text: idle.clock.time; size: 128; wght: 200; tracking: -0.06
    }
    T {
        objectName: "idle-date"
        x: 20; y: idle.weather.present ? 184 : 214; height: 30
        text: idle.dateWords; size: 22; wght: 300; color: Tokens.textMuted
    }

    // With the weather the clock and the date move up for it, and it is taller while the TV's strip
    // is not there.
    Loader {
        objectName: "idle-weather"
        active: idle.weather.present
        x: 20; y: 224; width: 360; height: idle.tvShown ? 98 : 138
        sourceComponent: WeatherCard { weather: idle.weather }
    }

    Loader {
        id: tv
        objectName: "idle-tv"
        active: idle.tvShown
        x: 20; y: 330; width: 360; height: 72
        sourceComponent: TvStrip { remote: idle.remote }
    }
    RoomWords { id: said; room: idle.room; link: idle.link }
    Loader {
        id: scenes
        objectName: "idle-scenes"
        active: idle.room.present
        x: 20; y: 416; width: 360; height: 130
        sourceComponent: SceneStrip { room: idle.room; words: said; heading: true }
    }
}
