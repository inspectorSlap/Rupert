import QtQuick
import QtQml
// Every room of the house, from the `house` capability (protocol/house-v1.md; runtime/household.h): each room is a
// HouseRoom. Nothing is drawn until the gateway has told of the house in this run; after that the rooms stay in place,
// shown as not known while the link is down. One request at a time for the whole house, and none is sent twice.
QtObject {
    id: house
    property string link: "offline"     // ConnectionPresenter.state
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("house") : null
    readonly property var told: link === "live" && source && source.rooms !== undefined && source.rooms !== null ? source.rooms : null
    readonly property var request: source && source.request ? source.request : null
    readonly property bool usable: told !== null && source.enabled === true
    property var ids: []                // the rooms, in the gateway's order
    readonly property bool present: ids.length > 0
    property var names: ({})
    onToldChanged: take()
    Component.onCompleted: take()
    function take() {
        if (told === null) return
        var next = [], words = {}
        for (var i = 0; i < told.length; ++i) { next.push(String(told[i].id)); words[told[i].id] = String(told[i].label) }
        if (JSON.stringify(words) !== JSON.stringify(names)) names = words
        if (next.join() !== ids.join()) ids = next
    }
    property Instantiator made: Instantiator {
        model: house.ids
        delegate: HouseRoom { required property string modelData; home: house; roomId: modelData; name: house.names[modelData] || modelData }
        onObjectAdded: house.gather()
        onObjectRemoved: house.gather()
    }
    property var rooms: []              // HouseRoom, in order
    function gather() {
        var out = []
        for (var i = 0; i < made.count; ++i) if (made.objectAt(i)) out.push(made.objectAt(i))
        rooms = out
    }
    function room(id) { for (var i = 0; i < rooms.length; ++i) if (rooms[i].roomId === id) return rooms[i]; return null }

    readonly property bool asking: request !== null && (request.result === "sending" || request.result === "received")
    function rowOf(id) { if (told !== null) for (var i = 0; i < told.length; ++i) if (told[i].id === id) return told[i]; return null }
    function reportOf(id) {
        var r = rowOf(id)
        if (r === null) return null
        var lights = request !== null && request.target !== "tv"
        return { lights: r.lights, scenes: r.scenes, room: r.room, enabled: source.enabled === true,
                 pending: asking && lights && (request.room === id || request.room === "house") ? { target: request.target, kind: request.kind, value: request.value } : null,
                 outcome: !asking && lights && request.room === id ? { target: request.target, kind: request.kind, value: request.value, result: request.result } : null }
    }
    function flagOf(id, target) {
        if (request === null || asking || request.room !== id || request.target !== target) return ""
        return request.result === "unknown" ? "Not confirmed" : request.result === "not-sent" ? "Not sent" : ""
    }
    function send(id, target, kind, value) { return usable && source.set(id, target, kind, value) === true }

    // The house as one: only off.
    readonly property int lightsOn: { var n = 0; for (var i = 0; i < rooms.length; ++i) n += rooms[i].onCount; return n }
    readonly property int tvsOn: { var n = 0; for (var i = 0; i < rooms.length; ++i) if (rooms[i].tv === "on" || rooms[i].tv === "pending") n += 1; return n }
    readonly property bool hasTvs: { for (var i = 0; i < rooms.length; ++i) if (rooms[i].tv !== "") return true; return false }
    function lightsOff() { return lightsOn > 0 && send("house", "room", "power", false) }
    function tvsOff() { return tvsOn > 0 && send("house", "tv", "power", false) }
    readonly property bool turningLightsOff: asking && request.room === "house" && request.target === "room"
    readonly property bool turningTvsOff: asking && request.room === "house" && request.target === "tv"
    readonly property string lightsFlag: flagOf("house", "room")
    readonly property string tvsFlag: flagOf("house", "tv")
    readonly property string words: {
        if (told === null) return link === "offline" ? "Not connected to home" : "Connecting"
        var on = lightsOn === 0 ? "Lights off" : lightsOn === 1 ? "1 light on" : lightsOn + " lights on"
        return on + (tvsOn === 0 ? "" : tvsOn === 1 ? " · 1 TV on" : " · " + tvsOn + " TVs on")
    }
}
