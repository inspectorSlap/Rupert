import QtQuick
// Simulator stand-in for SceneSaveCapability (runtime/household.h), with the same names: { saves, request, enabled,
// save(room, scene, kind) }. Its scenes are the simulated home's (FakeTransport for a room's own tablet, FakeHouse for
// the household's); a request is answered `answerMs` later as `outcome` says (saved, refused, failed, or never), and a
// saved scene then takes the levels the room shows. Off (`on` false) is a gateway that keeps no saved scenes.
QtObject {
    id: fake
    property var transport: null            // FakeTransport
    property var house: null                // FakeHouse
    property string room: transport ? transport.room : ""   // the simulated room; "household" for the household's tablet
    property bool on: true
    property var request: null
    property int answerMs: 400
    property string outcome: "saved"
    property var asked: []                  // "room scene kind", in order
    property var kept: ({})                 // "room/scene" -> { undo, lights } as saved here
    readonly property bool online: transport !== null && transport.ready === true
    readonly property bool busy: request !== null && (request.result === "sending" || request.result === "received")
    readonly property bool enabled: online && saves !== undefined && !busy
        && (room === "household" ? house !== null && house.enabled === true : transport.kind === "" && transport.kPending === null)
    readonly property var fixed: ["full_on", "all_off"]

    function light(id, level, tone) { return { id: id, level: level, tone: level > 0 && tone ? tone : null } }
    function own() {
        var t = transport, out = {}
        if (transport.many && room !== "household") {
            for (var i = 0; i < t.kitchenScenes.length; ++i) {
                var s = t.kitchenScenes[i], lights = []
                for (var id in s.lights) lights.push(light(id, s.lights[id].level, s.lights[id].tone))
                out[s.id] = { fixed: fixed.indexOf(s.id) >= 0, undo: false, lights: lights }
            }
        } else if (t.has("scenes") && t.hasCeiling) {
            for (var j = 0; j < t.sceneIds.length; ++j) {
                var n = t.sceneIds[j]
                out[n] = { fixed: fixed.indexOf(n) >= 0, undo: false, lights: [light("lamps", t.presets[n], "warm"), light("ceiling", t.ceilingPresets[n], null)] }
            }
        }
        return out
    }
    function houses() {
        var out = {}
        if (!house || !house.truth) return out
        house.truth.forEach(function(r) {
            if (r.scenes.length === 0) return
            var rows = {}
            r.scenes.forEach(function(s) { rows[s.id] = { fixed: fixed.indexOf(s.id) >= 0, undo: false, lights: r.lights.map(function(l) { return light(l.id, l.level === null ? 0 : l.level, l.tone) }) } })
            out[r.id] = rows
        })
        return out
    }
    // What the gateway would send, from the simulated home as it is now.
    readonly property var saves: {
        if (!on || !online) return undefined
        var t = transport, r = room, k = kept
        var touch = [t.kitchenScenes, t.sceneIds, t.presets, t.ceilingPresets, house ? house.truth : null]
        var all = r === "household" ? houses() : { room: own() }
        for (var key in k) {
            var at = key.split("/")
            if (all[at[0]] && all[at[0]][at[1]]) { all[at[0]][at[1]].undo = k[key].undo; if (k[key].lights) all[at[0]][at[1]].lights = k[key].lights }
        }
        var any = false
        for (var x in all) if (Object.keys(all[x]).length > 0) any = true
        return any ? all : undefined
    }
    function refresh() {}
    // As the gateway at the moment of saving: each light as the room reports it; one it cannot read keeps its level.
    function current(was) {
        if (!transport.many || room === "household") return was
        var out = []
        for (var i = 0; i < was.length; ++i) {
            var w = was[i], l = null
            for (var j = 0; j < transport.kLights.length; ++j) if (transport.kLights[j].id === w.id) l = transport.kLights[j]
            out.push(l === null || !l.available ? w : light(w.id, l.on === true ? (l.level === null ? 100 : l.level) : 0, l.tone))
        }
        return out
    }
    function reset() { answer.stop(); kept = ({}); request = null; asked = []; outcome = "saved"; on = true; refresh() }
    function save(r, scene, kind) {
        if (!enabled || (kind !== "save" && kind !== "undo") || !saves[r] || !saves[r][scene]) return false
        if (kind === "save" && saves[r][scene].fixed) return false
        asked = asked.concat([[r, scene, kind].join(" ")])
        request = { room: r, scene: scene, kind: kind, result: "sending" }
        if (outcome !== "never") answer.restart()
        return true
    }
    property Timer answer: Timer {
        interval: fake.answerMs
        onTriggered: {
            var r = fake.request, key = r.room + "/" + r.scene, k = {}
            for (var x in fake.kept) k[x] = fake.kept[x]
            var result = fake.outcome
            if (result === "saved" && r.kind === "undo") result = k[key] && k[key].undo ? "undone" : "refused"
            if (result === "saved") k[key] = { undo: true, lights: fake.current(fake.saves[r.room][r.scene].lights) }
            if (result === "undone") k[key] = { undo: false, lights: null }
            fake.kept = k
            fake.request = { room: r.room, scene: r.scene, kind: r.kind, result: result }
        }
    }
}
