import QtQuick
import QtTest
// The general layouts, each with a room of the invented house (gateway/examples): every name on the screen is the
// room's own, told by its gateway (protocol/room-names-v1.md), and none is in the pack.
TestCase {
    id: test
    name: "Layouts"
    width: 400; height: 640
    visible: true
    when: windowShown

    Loader { id: host; anchors.fill: parent }

    readonly property var all: ["level", "scenes", "tv", "room", "roomlights", "names"]
    readonly property var rooms: ({ twolamps: "den", seasonal: "studio", manylights: "greatroom" })

    function open(layout, features, scenario) {
        host.source = ""
        transportModel.resultMs = 30
        transportModel.room = rooms[layout]
        transportModel.startLamps = "both"
        transportModel.season = true
        transportModel.features = features || all
        transportModel.reset(scenario || "normal")
        surface.title = transportModel.names ? transportModel.made.title : "Home"
        sceneSave.reset()
        screenBrightness.phase = "awake"; screenBrightness.available = true
        panelWindow.exposed = true
        fixtures.capabilities = []; fixtures.tab = ""; fixtures.toneOpen = false; fixtures.modeOpen = false
        fixtures.nowIso = "2026-12-09T19:30:00"
        fixtures.wakeCover = false
        host.source = "qrc:/surfaces/" + layout + "/Surface.qml"
        compare(host.status, Loader.Ready)
        waitForRendering(host.item)
    }
    function cleanup() { host.source = ""; surface.title = "Rupert Surface simulator"; transportModel.room = "bedroom"; transportModel.season = true }
    function part(name) { var p = findChild(host.item, name); verify(p !== null, name); return p }
    function words(item, out) {
        if (!item.visible) return out
        if (item.text !== undefined && String(item.text) !== "") out.push(String(item.text))
        for (var i = 0; i < item.children.length; ++i) words(item.children[i], out)
        return out
    }
    function shown() { return words(host.item, []).join("\n") }
    function has(word) { var s = shown(); verify(s.indexOf(word) >= 0, word + " in\n" + s) }
    // No layout says a name of its own.
    function onlyItsOwn() {
        var s = shown().toUpperCase(), others = ["BEDROOM", "FAMILY", "KITCHEN", "CHILL", "XMAS"]
        for (var i = 0; i < others.length; ++i) verify(s.indexOf(others[i]) < 0, others[i] + " in\n" + s)
    }

    function test_two_lamps() {
        open("twolamps")
        var n = host.item.names
        compare(n.name, "DEN"); compare(n.tv, "PROJECTOR"); compare(n.tvId, "den_tv")
        compare(n.lamps, [{ id: "den_window", label: "WINDOW" }, { id: "den_reading", label: "READING" }])
        compare(n.ceiling, "den_overhead"); compare(n.lampGroup, "den"); compare(n.ceilingGroup, "den_ceiling")
        compare(n.scenes.map(function(s) { return s.label }), ["Read", "Unwind", "Film night", "All off"])
        compare(n.bars("unwind"), [45, 20])
        has("WINDOW"); has("READING"); has("OVERHEAD"); has("Film night"); onlyItsOwn()
        var sent = transportModel.sent
        mouseClick(findChild(part("scene-film"), "scene-area"))
        compare(transportModel.sent, sent + 1); compare(transportModel.activeId, "film")
        compare(host.item.tvName, "PROJECTOR")
        host.item.tab = "tv"; waitForRendering(host.item); onlyItsOwn()
    }
    function test_a_dropped_link_renames_nothing() {
        open("twolamps")
        transportModel.connected = false
        compare(host.item.names.lamps[0].label, "WINDOW"); compare(host.item.names.scenes.length, 4)
        transportModel.connected = true
    }
    function test_seasonal_scenes() {
        open("seasonal")
        var n = host.item.names
        compare(n.name, "STUDIO"); compare(n.tv, "STUDIO TV")
        compare(n.scenes.map(function(s) { return s.id }), ["sketch", "gallery", "wind_down", "all_off"])
        compare(n.seasonal.map(function(s) { return s.label }), ["First snow", "Lanterns"])
        has("DESK"); has("SHELF"); has("Wind down"); has("TRACK LIGHTS"); onlyItsOwn()
        part("holiday").next(); compare(transportModel.activeId, "first_snow"); has("FIRST SNOW")
        compare(n.tree, false)
        transportModel.season = false
        compare(n.seasonal.length, 0); compare(n.scenes.length, 4)
    }
    function test_many_lights() {
        open("manylights")
        compare(host.item.names.name, "GREAT ROOM")
        part("row-counter"); part("row-corner_lamp"); part("scene-supper")
        has("Window seat"); has("Supper"); onlyItsOwn()
        host.item.tab = "home"; waitForRendering(host.item); onlyItsOwn(); compare(host.item.tvName, "GREAT ROOM TV")
    }
    // A gateway that tells no names, or a tablet that does not ask: a usable room, and still nobody else's names.
    function test_without_the_names_data() {
        return [{ tag: "twolamps", layout: "twolamps", scene: "Film" }, { tag: "seasonal", layout: "seasonal", scene: "Wind down" }]
    }
    function test_without_the_names(data) {
        open(data.layout, ["level", "scenes", "tv", "room"])
        has(data.scene); onlyItsOwn()
        compare(host.item.names.lamps.length, 2)
        // The third light is above, not on top of the first lamp.
        verify(host.item.names.ceiling !== "" && host.item.names.lampAt(host.item.names.ceiling) < 0)
        verify(host.item.names.tvId !== "")
        var sent = transportModel.sent
        mouseClick(findChild(part("scene-all_off"), "scene-area"))
        compare(transportModel.sent, sent + 1)
    }
    function test_before_the_room_is_reported_data() { return [{ tag: "twolamps" }, { tag: "seasonal" }, { tag: "manylights" }] }
    function test_before_the_room_is_reported(data) { open(data.tag, all, "offline"); onlyItsOwn() }
}
