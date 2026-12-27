import QtQuick
// What a room calls things, and which light goes where: the room's name, its two lamps in order, the ceiling's light,
// the scenes with their words and levels, and the TV.
//
// They come from the room's settings on its gateway (protocol/room-names-v1.md): the room's name is the title of the
// interface the gateway sends, a light's label is in its own row, and the rest is beside the group, scene and TV rows
// for a tablet that asks for it (feature `room-names`). `fixed` is for a pack that is one particular room and holds
// some of these itself: what it gives is used, and only what it leaves out comes from the gateway.
//
// What was told stays for the session, so a dropped link renames nothing. A gateway that tells no names still gives a
// usable room: the first two lights are the lamps, the next is the one above if there is a second group, and a scene
// is named by its id.
QtObject {
    id: names
    // { name, lights, lamps: [{ id, label }], ceiling, lampGroup, ceilingGroup,
    //   scenes: [{ id, label, bars }], seasonal: [the same], tvId, tv }, every one optional.
    property var fixed: ({})
    readonly property bool registry: typeof capabilities !== "undefined" && !!capabilities
    readonly property var host: typeof transport !== "undefined" ? transport : null
    property var lightSource: registry ? capabilities.capability("lights") : host
    property var groupSource: registry ? capabilities.capability("light-groups") : host
    property var tvSource: registry ? capabilities.capability("tv") : host
    readonly property var lightRows: lightSource && lightSource.lights ? lightSource.lights : []
    readonly property var groupRows: groupSource && groupSource.lightGroups ? groupSource.lightGroups : []
    readonly property var sceneRows: groupSource && groupSource.scenes ? groupSource.scenes : []
    readonly property var tvRows: tvSource && tvSource.tvs ? tvSource.tvs : []
    readonly property string title: typeof surface !== "undefined" && surface && surface.title ? String(surface.title) : ""

    // The room's name in capitals, "" until it is known.
    readonly property string name: fixed.name !== undefined ? fixed.name : title.toUpperCase()
    // The two lamps, left then right. Before the first report they are there without a state.
    readonly property var lamps: fixed.lamps || (told.lamps.length > 0 ? told.lamps : [{ id: "left", label: "LEFT" }, { id: "right", label: "RIGHT" }])
    // The lights the page has a place for before they are reported.
    readonly property var lights: fixed.lights || lamps
    readonly property string ceiling: fixed.ceiling !== undefined ? fixed.ceiling : told.ceiling
    // What the light above is called. It is the ceiling where a pack or nobody says.
    readonly property string ceilingLabel: fixed.ceiling !== undefined || told.ceilingLabel === "" ? "CEILING" : told.ceilingLabel
    readonly property string lampGroup: fixed.lampGroup !== undefined ? fixed.lampGroup : told.lampGroup
    readonly property string ceilingGroup: fixed.ceilingGroup !== undefined ? fixed.ceilingGroup : told.ceilingGroup
    // The room's own scenes, and the ones it has only for a season.
    readonly property var scenes: fixed.scenes || told.scenes
    readonly property var seasonal: fixed.seasonal || told.seasonal
    // The season's button is drawn with a tree for Christmas and plainly for any other.
    readonly property bool tree: fixed.seasonal !== undefined || (seasonal.length > 0 && seasonal[0].season === "christmas")
    readonly property string tvId: fixed.tvId !== undefined ? fixed.tvId : told.tvId
    readonly property string tv: fixed.tv !== undefined ? fixed.tv : told.tv !== "" ? told.tv.toUpperCase() : (name + " TV").trim()

    function lampAt(id) { for (var i = 0; i < lamps.length; ++i) if (lamps[i].id === id) return i; return -1 }
    // The levels a scene leaves the lamps and the ceiling at, for its drawing.
    function bars(id) {
        var all = scenes.concat(seasonal)
        for (var i = 0; i < all.length; ++i) if (all[i].id === id) return all[i].bars || []
        return []
    }
    // "all_off" is "All off".
    function worded(id) { var s = String(id).replace(/[_-]+/g, " ").trim(); return s.charAt(0).toUpperCase() + s.slice(1) }

    property var told: ({ lamps: [], ceiling: "", ceilingLabel: "", lampGroup: "", ceilingGroup: "", scenes: [], seasonal: [], tvId: "", tv: "" })
    onLightRowsChanged: take()
    onGroupRowsChanged: take()
    onSceneRowsChanged: take()
    onTvRowsChanged: take()
    Component.onCompleted: take()
    function take() {
        var next = {}, i
        for (var k in told) next[k] = told[k]
        var labels = {}, every = []
        for (i = 0; i < lightRows.length; ++i) { labels[lightRows[i].id] = String(lightRows[i].label).toUpperCase(); every.push(String(lightRows[i].id)) }
        if (groupRows.length > 0) {
            next.lampGroup = String(groupRows[0].id)
            next.ceilingGroup = groupRows.length > 1 ? String(groupRows[1].id) : ""
            var above = groupRows.length < 2 ? [] : groupRows[1].lights ? groupRows[1].lights : every.slice(2, 3)
            next.ceiling = above.length > 0 ? String(above[0]) : ""
            next.ceilingLabel = labels[next.ceiling] !== undefined ? labels[next.ceiling] : ""
            if (groupRows[0].lights) every = groupRows[0].lights
        }
        if (every.length > 0) {
            var placed = []
            for (i = 0; i < every.length && i < 2; ++i)
                placed.push({ id: String(every[i]), label: labels[every[i]] !== undefined ? labels[every[i]] : i === 0 ? "LEFT" : "RIGHT" })
            next.lamps = placed
        }
        if (sceneRows.length > 0) {
            var own = [], season = []
            for (i = 0; i < sceneRows.length; ++i) {
                var row = sceneRows[i]
                var scene = { id: String(row.id), label: row.label ? String(row.label) : worded(row.id), bars: row.levels ? row.levels.slice(0) : [] }
                if (row.season) { scene.season = String(row.season); season.push(scene) } else own.push(scene)
            }
            next.scenes = own; next.seasonal = season
        }
        if (tvRows.length > 0) { next.tvId = String(tvRows[0].id); next.tv = tvRows[0].name ? String(tvRows[0].name) : "" }
        // The rows change with every tap; the names only when the room does.
        if (JSON.stringify(next) !== JSON.stringify(told)) told = next
    }
}
