import QtQuick
// A room of several independent lights and its scenes, from the `transport.roomLights`
// binding (protocol/room-lights-v1.md):
//   { lights: [{ id, label, area, available, on, level, tone, tones, mode, modes, enabled, pending }],
//     scenes: [{ id, label, available, active, adjusted, enabled, pending }],
//     room: { available, any_on, all_on }, enabled,
//     pending: { target, kind, value } or null, outcome: { target, kind, value, result } or null }
// and `transport.roomLightSet(target, kind, value)`, which sends one request or returns false.
//
// The pack draws these models and never reads the binding. Nothing exists until the gateway
// has reported the room while connected (`present`); after that the rows stay in place for the
// session, disabled and shown as unknown, when the link drops. Unknown is never drawn as off,
// a scene is active only when the gateway says so, and nothing here resends anything.
//
// Light states: offline | syncing | unavailable | pending | on | off.
// Scene states: unavailable | idle | pending | active | adjusted.
// Room states:  offline | syncing | unavailable | pending | on | partial | off.
QtObject {
    id: root
    // "live" | "syncing" | "offline", from ConnectionPresenter.
    property string link: "offline"
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("room-lights") : transport
    // What this surface expects, in display order, for the time before the first report:
    // [{ id, label, area }] and [{ id, label }]. Once reported, the gateway's ids, labels and
    // order are used and these are not.
    property var expectedLights: []
    property var expectedScenes: []
    property var report: source && source.roomLights !== undefined && source.roomLights !== null ? source.roomLights : null

    readonly property ListModel lights: ListModel {}
    readonly property ListModel scenes: ListModel {}

    property bool present: false       // latched once the room is reported while live
    property bool busy: false          // a request is outstanding, for any light, scene or the room
    property bool usable: false        // a request may be made right now
    property string pendingTarget: ""  // a light id or "room", while busy
    property string pendingKind: ""
    property var pendingValue: null
    // The last request's result, { target, kind, value, result }, or null. It stays until the
    // next request. A session that ends with a request outstanding leaves its result unknown.
    property var outcome: null

    // The room switch: every light on or off with one request.
    property string roomState: "offline"
    property bool switchOn: false      // any light on, or what was asked while that is pending
    property bool canSwitch: false
    property string roomResult: ""     // "" | "unknown" | "not-sent": the last room power request
    property int onCount: 0            // lights reported on
    property int total: 0
    property string activeScene: ""    // the scene every light reports, or ""
    property string adjustedScene: ""  // the scene last applied, now changed, or ""
    property string adjustedText: ""   // its changed lights' labels, joined

    // The lights and scenes as last reported, so a dropped link keeps its layout.
    property var knownLights: []
    property var knownScenes: []
    property var lastPending: null
    // Counts refreshes, for a pack binding that reads one row by id.
    property int refreshCount: 0

    onReportChanged: refresh()
    onLinkChanged: refresh()
    onExpectedLightsChanged: refresh()
    onExpectedScenesChanged: refresh()
    Component.onCompleted: refresh()

    function copy(o) { var c = {}; for (var k in o) c[k] = o[k]; return c }
    function names(list) { var out = []; if (list) for (var i = 0; i < list.length; ++i) out.push(String(list[i])); return out }
    function failure(result) { return result === "unknown" ? "NOT CONFIRMED" : result === "not-sent" ? "NOT SENT" : "" }

    function refresh() {
        var r = report, i, j
        var live = link === "live"
        if (r !== null) {
            var ls = [], ss = []
            for (i = 0; i < r.lights.length; ++i) {
                var l = r.lights[i]
                ls.push({ id: String(l.id), label: String(l.label), area: String(l.area), tones: names(l.tones), modes: names(l.modes) })
            }
            for (i = 0; i < r.scenes.length; ++i) ss.push({ id: String(r.scenes[i].id), label: String(r.scenes[i].label) })
            knownLights = ls; knownScenes = ss
            if (live) present = true
            lastPending = r.pending ? copy(r.pending) : null
            if (r.outcome) outcome = copy(r.outcome)
        } else if (lastPending !== null) {
            // The session ended with a request outstanding. The transport forgets it; it may or
            // may not have been carried out, and it is not sent again.
            var lost = copy(lastPending); lost.result = "unknown"
            outcome = lost; lastPending = null
        }
        var d = live ? r : null          // rows from an earlier session are not live truth
        busy = d !== null && d.pending !== null && d.pending !== undefined
        pendingTarget = busy ? String(d.pending.target) : ""
        pendingKind = busy ? String(d.pending.kind) : ""
        pendingValue = busy ? d.pending.value : null
        usable = d !== null && d.enabled === true && !busy

        var lightIds = knownLights.length > 0 ? knownLights : expectedLights
        var sceneIds = knownScenes.length > 0 ? knownScenes : expectedScenes
        var rowById = {}, sceneById = {}
        if (d !== null) {
            for (i = 0; i < d.lights.length; ++i) rowById[d.lights[i].id] = d.lights[i]
            for (i = 0; i < d.scenes.length; ++i) sceneById[d.scenes[i].id] = d.scenes[i]
        }

        // Scenes first: which one is active, and which lights the adjusted one no longer matches.
        var labelOf = {}
        for (i = 0; i < lightIds.length; ++i) labelOf[lightIds[i].id] = lightIds[i].label
        var nextScenes = [], active = "", adjusted = "", adjustedIds = []
        for (i = 0; i < sceneIds.length; ++i) {
            var s = sceneById[sceneIds[i].id]
            var ok = d !== null && s !== undefined && s.available === true
            var sending = ok && s.pending === true
            var changed = ok && s.adjusted ? names(s.adjusted) : []
            var st = !ok ? "unavailable" : sending ? "pending" : s.active === true ? "active" : changed.length > 0 ? "adjusted" : "idle"
            if (st === "active") active = sceneIds[i].id
            if (st === "adjusted") { adjusted = sceneIds[i].id; adjustedIds = changed }
            var said = []
            for (j = 0; j < changed.length; ++j) said.push(labelOf[changed[j]] !== undefined ? labelOf[changed[j]] : changed[j])
            var mine = outcome !== null && outcome.target === "room" && outcome.kind === "scene" && outcome.value === sceneIds[i].id
            nextScenes.push({ sceneId: sceneIds[i].id, label: s !== undefined ? String(s.label) : sceneIds[i].label, state: st,
                              adjustedText: said.join(", "),
                              flag: ok && !sending && mine ? failure(outcome.result) : "",
                              canPick: usable && ok && s.enabled === true })
        }
        activeScene = active; adjustedScene = adjusted
        var adjustedNames = []
        for (j = 0; j < adjustedIds.length; ++j) adjustedNames.push(labelOf[adjustedIds[j]] !== undefined ? labelOf[adjustedIds[j]] : adjustedIds[j])
        adjustedText = adjustedNames.join(", ")

        var nextLights = [], lit = 0
        for (i = 0; i < lightIds.length; ++i) {
            var id = lightIds[i].id, row = rowById[id]
            var state = link === "offline" ? "offline" : !live ? "syncing" : d === null ? "syncing"
                      : row === undefined || row.available !== true ? "unavailable"
                      : row.pending === true ? "pending" : row.on === true ? "on" : row.on === false ? "off" : "unavailable"
            var reported = (state === "on" || state === "pending") && row.on === true && typeof row.level === "number" ? Math.round(row.level) : -1
            var kind = state === "pending" ? pendingKind : ""
            // While pending, what was asked for is shown, never as done.
            var on = state === "on" || (state === "pending" && row.on === true)
            var shown = reported
            if (kind === "level") { on = true; shown = Math.round(Number(pendingValue)) }
            else if (kind === "power") { on = pendingValue === true; shown = on ? reported : -1 }
            if (row !== undefined && live && row.available === true && row.on === true) lit += 1
            var tones = row !== undefined ? names(row.tones) : lightIds[i].tones || []
            var modes = row !== undefined ? names(row.modes) : lightIds[i].modes || []
            var known = d !== null && row !== undefined
            var mineLight = outcome !== null && outcome.target === id
            nextLights.push({
                lightId: id, label: row !== undefined ? String(row.label) : lightIds[i].label,
                area: row !== undefined ? String(row.area) : (lightIds[i].area || ""),
                state: state, lit: on, level: reported, shown: shown,
                word: state === "offline" || state === "syncing" || state === "unavailable" ? "—"
                    : on ? (shown > 0 ? String(shown) : "ON") : "OFF",
                tone: known && row.available === true && typeof row.tone === "string" ? row.tone : "",
                tones: tones.join(","), hasTones: tones.length > 0,
                mode: known && typeof row.mode === "string" ? row.mode : "",
                modes: modes.join(","), hasModes: modes.length > 1,
                pendingKind: kind, pendingValue: kind !== "" ? String(pendingValue) : "",
                adjusted: adjustedIds.indexOf(id) >= 0,
                flag: state === "pending" ? "SENDING" : mineLight ? failure(outcome.result) : "",
                outcomeKind: mineLight ? String(outcome.kind) : "",
                canSet: usable && known && row.enabled === true,
                // Saying what the fixture shows sends nothing to the light, so it needs no answer from it.
                canCorrect: usable && known && modes.length > 1,
                // The others wait, dimmed; the light being asked stays as it is.
                dimmed: state !== "pending" && (busy || (d !== null && !usable))
            })
        }
        onCount = lit; total = lightIds.length

        var roomPending = busy && pendingTarget === "room" && pendingKind === "power"
        var room = d !== null && d.room ? d.room : null
        roomState = link === "offline" ? "offline" : !live || d === null ? "syncing" : room === null ? "unavailable"
                  : roomPending ? "pending" : room.all_on === true ? "on" : room.any_on === true ? "partial"
                  : room.available === true ? "off" : "unavailable"
        switchOn = roomPending ? pendingValue === true : room !== null && room.any_on === true
        canSwitch = usable
        roomResult = outcome !== null && outcome.target === "room" && outcome.kind === "power"
                   && (outcome.result === "unknown" || outcome.result === "not-sent") && !roomPending ? String(outcome.result) : ""

        fill(lights, nextLights, "lightId")
        fill(scenes, nextScenes, "sceneId")
        refreshCount += 1
    }

    // Update in place while the ids are the same, so a row being dragged is never recreated.
    function fill(model, next, key) {
        var same = model.count === next.length
        for (var i = 0; same && i < next.length; ++i) same = model.get(i)[key] === next[i][key]
        if (!same) { model.clear(); for (i = 0; i < next.length; ++i) model.append(next[i]) }
        else for (i = 0; i < next.length; ++i) model.set(i, next[i])
    }

    function find(id) {
        for (var i = 0; i < lights.count; ++i) if (lights.get(i).lightId === id) return lights.get(i)
        return null
    }
    function listed(csv, name) { return csv !== "" && csv.split(",").indexOf(name) >= 0 }

    // One request. False, and nothing sent, unless it can be made right now.
    function send(target, kind, value) {
        if (!usable || link !== "live" || typeof source.roomLightSet !== "function") return false
        return source.roomLightSet(target, kind, value) === true
    }

    // A light: on or off, a level (which turns it on), a tone (only while on), a mode, or what
    // mode the fixture is showing now (nothing is sent to the light for that).
    function setPower(id, on) { var l = find(id); return l !== null && l.canSet && send(id, "power", on === true) }
    function toggle(id) { var l = find(id); return l !== null && l.canSet && (l.state === "on" || l.state === "off") && send(id, "power", l.state !== "on") }
    function setLevel(id, percent) {
        var l = find(id)
        if (l === null || !l.canSet) return false
        return send(id, "level", Math.max(1, Math.min(100, Math.round(percent))))
    }
    function setTone(id, name) { var l = find(id); return l !== null && l.canSet && l.state === "on" && listed(l.tones, name) && send(id, "tone", String(name)) }
    function setMode(id, mode) { var l = find(id); return l !== null && l.canSet && listed(l.modes, mode) && send(id, "mode", String(mode)) }
    function correctMode(id, mode) { var l = find(id); return l !== null && l.canCorrect && listed(l.modes, mode) && send(id, "mode_is", String(mode)) }

    // The room: every light on or off. The switch asks for off when any light is on.
    function setRoomPower(on) { return canSwitch && send("room", "power", on === true) }
    function toggleRoom() { return setRoomPower(!switchOn) }

    // A scene. Picking the active or adjusted one again applies it again.
    function pick(id) {
        for (var i = 0; i < scenes.count; ++i) {
            var s = scenes.get(i)
            if (s.sceneId === id) return s.canPick && send("room", "scene", String(id))
        }
        return false
    }
}
