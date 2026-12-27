import QtQuick
// What this device can really do, so a pack can hide every control that has no backend.
//
// A capability is true when its live binding reports it available. The one that still has no
// binding (alarm) is mock: true only when the simulator's `fixtures` object
// advertises them, and device builds contain no fixtures. Availability here is presentation only. It
// grants nothing; the gateway decides what a device may do.
QtObject {
    id: root
    // Set by the pack: its LightPresenter.
    property var lights: null
    readonly property var fx: (typeof fixtures !== "undefined") ? fixtures : null
    function mock(name) { return fx !== null && fx.capabilities.indexOf(name) >= 0 }

    // Real today
    readonly property bool lightsOnOff: lights !== null && lights.tiles.count > 0
    readonly property bool brightness: (typeof screenBrightness !== "undefined") && screenBrightness.available === true

    // Real once the gateway reports them available. Set by the pack: the presenters.
    property var group: null
    property var sceneList: null
    property var television: null
    readonly property bool lightsLevel: group !== null && group.present
    readonly property bool lightsRoom: group !== null && group.switchPresent === true
    readonly property bool scenes: sceneList !== null && sceneList.present
    readonly property bool tv: television !== null && television.present

    // The weather from RupertHome, set by the pack: the frame's WeatherPresenter.
    property var outside: null
    readonly property bool weather: outside !== null && outside.present
    readonly property string temperature: weather ? outside.temperature : ""

    // Mock until it has a binding
    readonly property bool alarm: mock("alarm")
    // What is playing on the TV, whether it is playing, and its volume as a number.
    readonly property bool nowPlaying: mock("nowplaying")
}
