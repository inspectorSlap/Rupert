import QtQuick
// Room data and shared names, generated from protocol/schemas and gateway/examples
// (tools/codegen/generate.py): the fake keeps no copy of its own.
import "fake_responses.js" as Fake
// The simulator's own invented titles and stand-in pictures (tv-titles-v1).
import "TitleFixtures.js" as Titles
// Simulator model of SurfaceTransport. "synchronized" is a reserved word in QML, so this object
// calls it `ready` and simulator/bridge.h exposes the real names.
//
// It mimics the behaviour that matters to a pack: one command at a time across lights, level
// and scenes; the requested value shown while pending; a per-control outcome that polling does
// not clear; an unknown result leaving the reported state unchanged; stale rows kept
// (disabled) while disconnected; and a TV lane that is separate from the light commands.
//
// `features` chooses which bindings exist. A missing feature is `undefined`, exactly as on a
// runtime that does not have that binding.
QtObject {
    id: t
    // normal | pending | unconfirmed | connecting | offline | unavailable, and for the kitchen
    // also notsent (every room-lights request ends not-sent)
    property string scenario: "normal"
    property int resultMs: 1800
    // Any of: "level", "scenes", "tv", "room", "apps", "roomlights", "doorbell". "level" brings tone with it, as on the
    // gateway. "apps" (with "tv") is a gateway that reports what is on the TV (tv-app-v1).
    // "room" is a gateway that can switch the room as one: it adds room power to the group row.
    // "roomlights" is the kitchen's gateway: several independent lights and their scenes
    // (room-lights-v1). Only the kitchen has it, and a kitchen gateway sends no lamps or groups.
    // "doorbell" is a gateway that reports the front door (doorbell-v1); see doorbellRing().
    // "doorbellcall" (with "doorbell") is one that also takes calls (doorbell-call-v1); see callLive().
    // "tvtext" (with "tv") is a tablet that advertises typing into the TV, to a gateway with the
    // keyboard path (tv-text-v1); see tvKeyboard().
    // "tvtitles" (with "tv") is a tablet that advertises the TV's titles, to a gateway whose room
    // has them (tv-titles-v1); see tvTitleSearch().
    // "weather" is a gateway with RupertHome's weather (home-data-v1); see weatherMade().
    property var features: []
    // Simulator only: the room whose names the home reports. Lamps are <room>_left and
    // <room>_right, the group is <room>, the TV is <room>_tv. The family room also has its
    // main lights (familyroom_main, a wall dimmer): a light of its own, never in the group.
    // No default: the simulator's --surface (or --room) or the test chooses it; with none the
    // home reports no lamps and no group.
    property string room: ""
    // Simulator only: a room of the invented house (gateway/examples/den, studio and greatroom), which has its own names
    // for everything; undefined for the rooms above. With "names" the gateway also tells them (room-names-v1).
    readonly property var made: Fake.house[room]
    // A room of many separate lights (room-lights-v1) rather than two lamps and a ceiling.
    readonly property bool many: room === "kitchen" || (made !== undefined && made.lights !== undefined)
    readonly property var lampPair: made && made.lamps ? made.lamps : [{ id: room + "_left", label: "Left lamp" }, { id: room + "_right", label: "Right lamp" }]
    readonly property var mainLight: made && made.main ? made.main : { id: room + "_main", label: "Main lights" }
    readonly property string tvName: made ? made.tvName : ""
    readonly property bool names: made !== undefined && has("names")
    function has(name) { return features.indexOf(name) >= 0 }

    property bool connected: true
    property bool ready: connected && scenario !== "connecting" && scenario !== "offline"
    property string status: ready ? "Simulator · synchronized" : "Simulator · not connected"
    property string lightStatus: ""
    readonly property string connectionPhase: ready ? "synchronized" : scenario === "offline" ? "offline" : "connecting"

    // ---- what the home reports --------------------------------------------------------------
    // Simulator only: which lamps start on. "left" (the default), "both" or "none".
    property string startLamps: "left"
    function initial() {
        if (many || room === "") return []
        var left = lampPair[0], right = lampPair[1]
        var rows = scenario === "unavailable"
            ? [{ id: left.id, label: left.label, available: false, on: null },
               { id: right.id, label: right.label, available: false, on: null }]
            : [{ id: left.id, label: left.label, available: true, on: startLamps !== "none" },
               { id: right.id, label: right.label, available: true, on: startLamps === "both" }]
        if (hasCeiling)
            rows.push(scenario === "unavailable" ? { id: ceilingLight, label: mainLight.label, available: false, on: null }
                                                 : { id: ceilingLight, label: mainLight.label, available: true, on: startLamps === "both" })
        return rows
    }
    // The lamps the group is: a room light of its own is not one of them.
    function member(r) { return r.id === lampPair[0].id || r.id === lampPair[1].id }
    property var reported: initial()
    property int reportedLevel: 70
    property var reportedTone: "warm"     // null: the lamps report no tone
    property var toneNames: Fake.names.tones.slice()
    // Scene ids in order, and the level each leaves the lamps at. Each room has its own set.
    // The family room's scenes are whole-room: each also sets the ceiling (its wall dimmer),
    // and in season the gateway adds its holiday presets.
    property bool season: true
    // The family room's from its gateway example file; every other room has the default scenes.
    readonly property var holidayIds: made ? made.seasonSceneIds || [] : Fake.rooms.familyroom.seasonSceneIds
    // The bedroom has whole-room scenes with its ceiling (gateway/examples/bedroom-scenes.json).
    readonly property var sceneIds: made ? (made.sceneIds || []).concat(season ? holidayIds : [])
                                  : room === "familyroom" ? Fake.rooms.familyroom.sceneIds.concat(season ? holidayIds : [])
                                  : room === "bedroom" && hasCeiling ? Fake.rooms.bedroom.sceneIds : Object.keys(Fake.names.defaultScenes)
    readonly property var presets: made ? made.presets || ({}) : room === "familyroom" ? Fake.rooms.familyroom.presets : room === "bedroom" && hasCeiling ? Fake.rooms.bedroom.presets : Fake.names.defaultScenes
    readonly property var ceilingPresets: made ? made.ceilingPresets || ({}) : room === "bedroom" ? Fake.rooms.bedroom.ceilingPresets : Fake.rooms.familyroom.ceilingPresets
    // The ceiling: the family room's third light, as a group of its own with level and power.
    readonly property string ceilingId: room + "_ceiling"
    // Simulator only: false for a bedroom before its ceiling was set up.
    property bool ceiling: true
    readonly property bool hasCeiling: ceiling && (room === "familyroom" || room === "bedroom" || (made !== undefined && made.main !== undefined))
    readonly property string ceilingLight: mainLight.id
    property int ceilingLevel: 50
    property string lastHoliday: ""
    readonly property bool ceilingOn: { for (var i = 0; i < reported.length; ++i) if (reported[i].id === ceilingLight) return reported[i].on === true; return false }
    function setCeiling(on) {
        var next = []
        for (var i = 0; i < reported.length; ++i) { var r = reported[i]; next.push({ id: r.id, label: r.label, available: r.available, on: r.id === ceilingLight ? on : r.on }) }
        reported = next
    }
    readonly property bool anyOn: { for (var i = 0; i < reported.length; ++i) if (member(reported[i]) && reported[i].on === true) return true; return false }
    readonly property bool allOn: { for (var i = 0; i < reported.length; ++i) if (member(reported[i]) && reported[i].on !== true) return false; return true }
    readonly property bool usableLights: scenario !== "unavailable"

    // ---- the one outstanding command --------------------------------------------------------
    // kind: "" | "light" | "level" | "tone" | "scene" | "power"
    // Simulator only: which command the pending and not-confirmed scenarios open with.
    property string openWith: "light"
    property string kind: ""
    property string activeId: ""
    property var requested: null
    // Per-control feedback for its last command, as the real transport keeps it.
    property var outcomes: ({})
    function mark(id, value) { var o = {}; for (var k in outcomes) o[k] = outcomes[k]; o[id] = value; outcomes = o }
    function outcome(id) { return outcomes[id] !== undefined ? outcomes[id] : "idle" }
    // Requests accepted, and every call made, accepted or not. Tests use these to prove
    // nothing is sent twice and that a pack does not even ask when it should not.
    property int sent: 0
    property int attempts: 0

    readonly property var lights: {
        var out = []
        for (var i = 0; i < reported.length; ++i) {
            var r = reported[i], waiting = kind === "light" && activeId === r.id
            out.push({ id: r.id, label: r.label, available: r.available, on: waiting ? requested : r.on,
                       pending: waiting, enabled: ready && kind === "" && r.available, outcome: outcome(r.id) })
        }
        return out
    }
    readonly property var lightGroups: {
        if (!has("level") || many || room === "") return undefined
        var row = {
            id: room, available: usableLights, dimmable: true, mixed: false, any_on: usableLights && anyOn,
            // No lamp on: there is no level to report and nothing to set. The slider never turns a lamp on.
            level: !anyOn ? null : kind === "level" ? requested : reportedLevel,
            enabled: ready && kind === "" && usableLights && anyOn,
            pending: kind === "level", outcome: outcome("group:" + room),
            tone: anyOn ? reportedTone : null, tones: toneNames,
            tonePending: kind === "tone", toneOutcome: outcome("tone:" + room) }
        if (has("room")) {
            row.switchable = usableLights; row.all_on = usableLights && allOn
            row.switchEnabled = ready && kind === "" && usableLights
            row.powerPending = kind === "power"; row.powerRequested = kind === "power" && requested === true
            row.powerOutcome = outcome("power:" + room)
        }
        if (names) row.lights = [lampPair[0].id, lampPair[1].id]
        if (!hasCeiling) return [row]
        var ceiling = {
            id: ceilingId, available: usableLights, dimmable: true, mixed: false, any_on: usableLights && ceilingOn,
            level: !ceilingOn ? null : kind === "level" && activeId === ceilingId ? requested : ceilingLevel,
            enabled: ready && kind === "" && usableLights && ceilingOn,
            pending: kind === "level" && activeId === ceilingId, outcome: outcome("group:" + ceilingId),
            tone: null, tones: [], tonePending: false, toneOutcome: "idle" }
        if (has("room")) {
            ceiling.switchable = usableLights; ceiling.all_on = usableLights && ceilingOn
            ceiling.switchEnabled = ready && kind === "" && usableLights
            ceiling.powerPending = kind === "power" && activeId === ceilingId
            ceiling.powerRequested = ceiling.powerPending && requested === true
            ceiling.powerOutcome = outcome("power:" + ceilingId)
        }
        if (names) ceiling.lights = [ceilingLight]
        // A group's own fields are only its own while it is the one asked.
        if (activeId === ceilingId) { row.pending = false; row.powerPending = false; row.powerRequested = false }
        return [row, ceiling]
    }
    readonly property var scenes: {
        if (!has("scenes") || many || room === "") return undefined
        var ids = sceneIds, out = []
        for (var i = 0; i < ids.length; ++i) {
            var id = ids[i], waiting = kind === "scene" && activeId === id
            var matches = id === "all_off" ? !anyOn : (allOn && reportedLevel === presets[id])
            if (hasCeiling) {
                var c = ceilingPresets[id]
                matches = matches && (c === 0 ? !ceilingOn : ceilingOn && ceilingLevel === c)
                if (holidayIds.indexOf(id) >= 0 || holidayIds.indexOf(lastHoliday) >= 0) matches = matches && lastHoliday === id
            }
            var scene = { id: id, available: usableLights, enabled: ready && kind === "" && usableLights,
                          pending: waiting, active: usableLights && !waiting && matches, outcome: outcome("scene:" + id) }
            if (names && made) {
                scene.levels = hasCeiling ? [presets[id], ceilingPresets[id]] : [presets[id]]
                if (made.sceneLabels[id]) scene.label = made.sceneLabels[id]
                if (holidayIds.indexOf(id) >= 0) scene.season = "winter"
            }
            out.push(scene)
        }
        return out
    }

    function begin(newKind, id, value) {
        sent += 1; kind = newKind; activeId = id; requested = value
        mark(key(), "sending")
        if (scenario !== "pending") { receipt.restart(); result.restart() }
    }
    function key() { return kind === "light" ? activeId : kind === "level" ? "group:" + activeId : kind === "tone" ? "tone:" + activeId : kind === "power" ? "power:" + activeId : "scene:" + activeId }

    function setLight(id, value) {
        attempts += 1
        if (!ready || kind !== "") return
        var ok = false
        for (var i = 0; i < reported.length; ++i) if (reported[i].id === id && reported[i].available) ok = true
        if (ok) begin("light", id, value)
    }
    function setGroupLevel(id, percent) {
        attempts += 1
        if (hasCeiling && id === ceilingId) {
            if (!ready || kind !== "" || !has("level") || !usableLights || !ceilingOn || percent < 1 || percent > 100) return
            begin("level", id, percent); return
        }
        if (!ready || kind !== "" || !has("level") || id !== room || !usableLights || !anyOn) return
        if (percent < 1 || percent > 100) return
        begin("level", id, percent)
    }
    function setGroupTone(id, name) {
        attempts += 1
        if (!ready || kind !== "" || !has("level") || id !== room || !usableLights || !anyOn) return
        if (toneNames.indexOf(name) < 0) return
        begin("tone", id, name)
    }
    function setGroupPower(id, on) {
        attempts += 1
        if (!ready || kind !== "" || !has("room") || (id !== room && !(hasCeiling && id === ceilingId)) || !usableLights) return
        begin("power", id, on === true)
    }
    function setScene(id) {
        attempts += 1
        if (!ready || kind !== "" || !has("scenes") || presets[id] === undefined || !usableLights) return
        begin("scene", id, presets[id])
    }

    function finish() {
        var good = scenario !== "unconfirmed"
        if (good) {
            var next = [], i, r
            if (kind === "light") {
                for (i = 0; i < reported.length; ++i) { r = reported[i]; next.push({ id: r.id, label: r.label, available: r.available, on: r.id === activeId ? requested : r.on }) }
                reported = next
            } else if (kind === "tone") {
                reportedTone = requested
            } else if (kind === "level" && hasCeiling && activeId === ceilingId) {
                ceilingLevel = requested
            } else if (kind === "level") {
                reportedLevel = requested
            } else if (kind === "power" && hasCeiling && activeId === ceilingId) {
                setCeiling(requested)
            } else if (kind === "power") {
                for (i = 0; i < reported.length; ++i) { r = reported[i]; next.push({ id: r.id, label: r.label, available: r.available, on: member(r) ? requested : r.on }) }
                reported = next
            } else if (kind === "scene") {
                for (i = 0; i < reported.length; ++i) { r = reported[i]; next.push({ id: r.id, label: r.label, available: r.available, on: member(r) ? requested > 0 : r.on }) }
                reported = next
                if (requested > 0) reportedLevel = requested
                if (hasCeiling) {
                    var c = ceilingPresets[activeId]
                    setCeiling(c > 0); if (c > 0) ceilingLevel = c
                    lastHoliday = holidayIds.indexOf(activeId) >= 0 ? activeId : ""
                    if (made) reportedTone = made.sceneTones[activeId] === "white" ? "daylight" : made.sceneTones[activeId]
                    else reportedTone = activeId === "xmas_white" ? "daylight" : holidayIds.indexOf(activeId) >= 0 ? null : "warm"
                }
            }
        }
        mark(key(), good ? "confirmed" : "unknown")
        kind = ""; activeId = ""
    }

    // Like the real transport on a lost connection: the outstanding request is forgotten,
    // its outcome is unknown, nothing is replayed, and the last reported rows are kept.
    function drop() {
        receipt.stop(); result.stop(); kReceipt.stop(); kResult.stop()
        if (kind !== "") mark(key(), "unknown")
        kind = ""; activeId = ""; tvQueue = 0; connected = false
        // The keyboard connection ends with the session; a text request out is unknown.
        tvTextAnswer.stop(); tvText = undefined
        if (tvTextWaiting !== "") { var a = tvTextWaiting; tvTextWaiting = ""; tvTextResult(a, "unknown") }
        // A search out could not be made, an open out is unknown; pictures held are kept.
        titlesLost()
        // As the real transport: with the session, the room-lights request and its outcome are forgotten.
        kPending = null; kOutcome = null
        // And a call in progress ends with it.
        callEnd("stream")
    }
    function restore() { connected = true }
    function reset(name) {
        receipt.stop(); result.stop(); kind = ""; activeId = ""; outcomes = ({}); sent = 0; attempts = 0
        tvKeys = defaultTvKeys(); tvSent = []; tvQueue = 0; tvPower = true; tvMuted = false; tvKnown = true; tvOutcome = "sent"
        tvFront = "app_netflix"; tvRecent = t.sampleRecent(); tvPins = t.samplePins(); tvRemoved = []
        reportedTone = "warm"; toneNames = Fake.names.tones.slice()
        connected = true; scenario = name; reported = initial(); reportedLevel = 70; ceilingLevel = 50; lastHoliday = ""
        kReceipt.stop(); kResult.stop(); kPending = null; kOutcome = null; kitchenStart()
        doorbellLatest = null; doorbellRecent = []; doorbellAvailable = true; doorbellAgoMs = 0
        callAnswerable = true; callState = "idle"; callReason = ""; callId = ""; callSent = []; doorbellCallFrame = ""; doorbellCallLevel = 0
        tvTextAnswer.stop(); tvText = undefined; tvTextLink = "open"; tvTextField = null; tvTextOutcome = "sent"
        tvTextSent = []; tvKeyboardSent = []; tvTextWaiting = ""
        titlesReset()
    }
    // A poll that reports a new state for one light. It does not touch any outcome.
    function poll(id, on) {
        var next = []
        for (var i = 0; i < reported.length; ++i) {
            var r = reported[i]
            next.push({ id: r.id, label: r.label, available: r.available, on: r.id === id ? on : r.on })
        }
        reported = next
    }

    property Timer receipt: Timer { interval: t.resultMs / 3; onTriggered: if (t.kind !== "") t.mark(t.key(), "received") }
    property Timer result: Timer { interval: t.resultMs; onTriggered: t.finish() }

    // ---- the kitchen: several independent lights and their scenes (room-lights-v1) ----------
    // Simulator only. Lights in the order of the gateway's room file. A light with modes flips
    // to its next mode on every power-on, as the kitchen ceiling fixture does; Home Assistant
    // tracks the mode, and a mode request runs the fixture's script (at most one off-on).
    // Lights and scenes as in the gateway's example file (gateway/examples/kitchen-room-lights.json),
    // through the generated data. Read only: the library is shared.
    // Simulator only: the example kitchen with nine lights (`nine`), or the five of the first
    // example; and one light switched off at the wall (`offlineLight`).
    property bool nine: false
    property string offlineLight: ""
    readonly property var kitchenScenes: made ? made.scenes || [] : nine ? Fake.rooms.kitchenNine.scenes : Fake.rooms.kitchen.scenes
    property var kLights: []
    property var kMemory: ({})            // id -> { level, tone } from before it went off
    property string kLastScene: ""        // the scene this gateway last applied
    property var kPending: null           // { target, kind, value }
    property var kOutcome: null           // { target, kind, value, result }
    readonly property bool kitchenReported: many && has("roomlights")
    readonly property bool kAnyOn: { for (var i = 0; i < kLights.length; ++i) if (kLights[i].on === true) return true; return false }

    function kCopy(o) { var c = {}; for (var k in o) c[k] = o[k]; return c }
    function kitchenStart() {
        if (!many) { kLights = []; return }
        var up = scenario !== "unavailable"
        var base = made ? made.lights : nine ? Fake.rooms.kitchenNine.lights : Fake.rooms.kitchen.lights
        var rows = []
        for (var i = 0; i < base.length; ++i) {
            var b = base[i]
            var r = { id: b.id, label: b.label, area: b.area, tones: b.tones ? toneNames.slice() : [], modes: b.modes ? b.modes.slice() : [] }
            r.available = up && b.id !== offlineLight; r.on = r.available ? false : null; r.level = null; r.tone = null
            r.mode = up && r.modes.length > 0 ? "evening" : null
            rows.push(r)
        }
        kMemory = ({}); kLastScene = ""
        kLights = rows
        if (!up) return
        // Simulator only: "none" starts with every light off; "adjusted" with Dinner applied and
        // the Counter raised at its wall switch since; anything else with Cooking applied (the third and second scenes,
        // and the second light, of a room of the invented house).
        if (startLamps === "none") return
        kApplyScene(kitchenScenes[startLamps === "adjusted" || startLamps === "dinner" ? 2 : 1].id)
        if (startLamps === "adjusted") kitchenReport(rows[1].id, true, 55)
    }
    function kScene(id) { for (var i = 0; i < kitchenScenes.length; ++i) if (kitchenScenes[i].id === id) return kitchenScenes[i]; return null }
    function kFlip(r) { var i = r.modes.indexOf(r.mode); r.mode = r.modes[(i + 1) % r.modes.length] }
    function kUp(r, level) {
        var was = r.on === true
        var m = kMemory[r.id]
        r.on = true; r.level = level
        if (r.tones.length > 0 && r.tone === null) r.tone = m && m.tone ? m.tone : "warm"
        if (!was && r.modes.length > 1) kFlip(r)     // the fixture changes mode on each power-on
    }
    function kDown(r) {
        if (r.on === true) { var m = kCopy(kMemory); m[r.id] = { level: r.level, tone: r.tone }; kMemory = m }
        r.on = false; r.level = null; r.tone = null
    }
    function kApplyScene(id) {
        var s = kScene(id), next = []
        for (var i = 0; i < kLights.length; ++i) {
            var r = kCopy(kLights[i]), want = s.lights[r.id]
            if (r.available) {
                if (want.level === 0) kDown(r)
                else { kUp(r, want.level); if (want.tone && r.tones.length > 0) r.tone = want.tone; if (want.mode) r.mode = want.mode }
            }
            next.push(r)
        }
        kLights = next; kLastScene = id
    }
    function kMatches(s, r) {
        var want = s.lights[r.id]
        if (!r.available) return false
        if (want.level === 0) return r.on === false
        return r.on === true && Math.abs(r.level - want.level) <= 3 && (!want.tone || r.tone === want.tone) && (!want.mode || r.mode === want.mode)
    }
    // Simulator only: a change made at a wall switch or another app, reported by Home Assistant.
    function kitchenReport(id, on, level) {
        var next = []
        for (var i = 0; i < kLights.length; ++i) {
            var r = kCopy(kLights[i])
            if (r.id === id) { if (on) kUp(r, level || (r.level || 100)); else kDown(r) }
            next.push(r)
        }
        kLights = next
    }
    readonly property var roomLights: {
        if (!kitchenReported || !ready) return undefined
        var busy = kPending !== null, lights = [], scenes = [], i, all = true, any = false, every = false
        for (i = 0; i < kLights.length; ++i) {
            var r = kLights[i]
            lights.push({ id: r.id, label: r.label, area: r.area, available: r.available, on: r.on, level: r.level,
                          tone: r.tone, tones: r.tones, mode: r.mode, modes: r.modes,
                          enabled: !busy && r.available, pending: busy && kPending.target === r.id })
            // As the gateway: a light switched off at the wall is skipped, never the room's failure.
            if (r.available) every = true
            if (r.on === true) any = true; else if (r.available) all = false
        }
        for (i = 0; i < kitchenScenes.length; ++i) {
            var s = kitchenScenes[i], adjusted = [], matches = true
            for (var j = 0; j < kLights.length; ++j) if (kLights[j].available && !kMatches(s, kLights[j])) { matches = false; adjusted.push(kLights[j].id) }
            scenes.push({ id: s.id, label: s.label, available: every, active: every && matches,
                          adjusted: kLastScene === s.id && every && !matches ? adjusted : [],
                          enabled: !busy && every, pending: busy && kPending.target === "room" && kPending.kind === "scene" && kPending.value === s.id })
        }
        return { lights: lights, scenes: scenes, room: { available: every, any_on: any, all_on: any && all },
                 enabled: !busy, pending: busy ? kCopy(kPending) : null, outcome: kOutcome !== null ? kCopy(kOutcome) : null }
    }
    // As SurfaceTransport::roomLightSet: one request at a time, checked against what the room
    // offers now. False: nothing was sent.
    function roomLightSet(target, kind, value) {
        attempts += 1
        if (!kitchenReported || !ready || kPending !== null) return false
        var ok = false
        if (target === "room") {
            if (kind === "power") ok = typeof value === "boolean"
            else if (kind === "scene") { var s = kScene(value); ok = s !== null && roomLights.scenes[kitchenScenes.indexOf(s)].available }
        } else {
            for (var i = 0; i < kLights.length; ++i) {
                var r = kLights[i]
                if (r.id !== target) continue
                if (kind === "power") ok = r.available && typeof value === "boolean"
                else if (kind === "level") ok = r.available && typeof value === "number" && Math.round(value) === value && value >= 1 && value <= 100
                else if (kind === "tone") ok = r.available && r.on === true && r.tones.indexOf(value) >= 0
                else if (kind === "mode") ok = r.available && r.modes.indexOf(value) >= 0
                else if (kind === "mode_is") ok = r.modes.indexOf(value) >= 0
            }
        }
        if (!ok) return false
        sent += 1
        kPending = { target: target, kind: kind, value: value }
        kOutcome = { target: target, kind: kind, value: value, result: "sending" }
        if (scenario !== "pending") { kReceipt.restart(); kResult.restart() }
        return true
    }
    function kFinish() {
        if (kPending === null) return
        var p = kPending
        var result = scenario === "unconfirmed" ? "unknown" : scenario === "notsent" ? "not-sent" : "confirmed"
        if (result === "confirmed") {
            if (p.target === "room" && p.kind === "scene") kApplyScene(p.value)
            else {
                var next = []
                for (var i = 0; i < kLights.length; ++i) {
                    var r = kCopy(kLights[i])
                    if (p.target === "room" && r.available) {
                        if (p.value) kUp(r, r.on ? r.level : (kMemory[r.id] ? kMemory[r.id].level : 100)); else kDown(r)
                    } else if (r.id === p.target) {
                        if (p.kind === "power") { if (p.value) { if (!r.on) kUp(r, kMemory[r.id] ? kMemory[r.id].level : 100) } else kDown(r) }
                        else if (p.kind === "level") { if (r.on) r.level = p.value; else kUp(r, p.value) }
                        else if (p.kind === "tone") r.tone = p.value
                        else if (p.kind === "mode") { if (!r.on) kUp(r, 100); r.mode = p.value }
                        else if (p.kind === "mode_is") r.mode = p.value
                    }
                    next.push(r)
                }
                kLights = next
                if (p.target === "room" && p.value === false) kLastScene = ""
            }
        }
        kOutcome = { target: p.target, kind: p.kind, value: p.value, result: result }
        kPending = null
    }
    property Timer kReceipt: Timer { interval: t.resultMs / 3; onTriggered: if (t.kPending !== null) { var o = t.kCopy(t.kOutcome); o.result = "received"; t.kOutcome = o } }
    property Timer kResult: Timer { interval: t.resultMs; onTriggered: t.kFinish() }

    // ---- TV: its own lane, not part of the one-command rule ---------------------------------
    property bool tvPower: true
    property bool tvMuted: false
    property bool tvKnown: true          // false: the TV does not report power or mute
    // Reset with every scenario: a test that lists extra keys does not leak them into the next.
    property var tvKeys: defaultTvKeys()
    function defaultTvKeys() {
        return ["power_on", "power_off", "mute_on", "mute_off", "up", "down", "left", "right", "ok",
                   "back", "home", "volume_up", "volume_down"].concat(
                       room === "familyroom" || has("apps") ? ["play", "pause", "play_pause", "rewind", "fast_forward"].concat(Fake.names.tvAppKeys) : [])
    }
    property var tvSent: []
    property int tvQueue: 0              // keys waiting; the lane holds at most four
    // What the gateway reports for the next accepted key: sent, or a later refusal. "held": it
    // takes the key and does not answer yet (a power key awaiting Home Assistant, an app held
    // while the TV comes on); the test then sends each result itself with
    // transportModel.tvResult(action, key, outcome).
    property string tvOutcome: "sent"
    property int tvActions: 0
    signal tvResult(string action, string key, string outcome)
    readonly property var tvs: !has("tv") ? undefined : [{
        id: room + "_tv", available: true, enabled: ready,
        power: tvKnown ? tvPower : null, muted: tvKnown ? tvMuted : null, keys: tvKeys,
        name: names && tvName !== "" ? tvName : undefined }]
    function tvKey(id, name) {
        attempts += 1
        if (!ready || !has("tv") || id !== room + "_tv" || tvKeys.indexOf(name) < 0) return false
        if (tvQueue >= 4) return false   // overflow is refused, visibly, and never queued
        tvActions += 1
        if (tvOutcome === "held") { var taken = tvSent.slice(); taken.push(name); tvSent = taken; return true }
        if (tvOutcome === "sent" || tvOutcome === "unknown") { var list = tvSent.slice(); list.push(name); tvSent = list }
        if (tvOutcome === "sent") {
            if (name.indexOf("app_") === 0 && tvPower) {
                tvFront = name
                var r = [{ app: name, at: "2026-12-09T20:00:00Z" }]
                for (var i = 0; i < tvRecent.length && r.length < 8; ++i) if (tvRecent[i].app !== name) r.push(tvRecent[i])
                tvRecent = r
            }
            if (name === "power_on") tvPower = true
            else if (name === "power_off") tvPower = false
            else if (name === "mute_on") tvMuted = true
            else if (name === "mute_off") tvMuted = false
            titleKeyPressed(name)
        }
        tvResult("action-" + tvActions, name, tvOutcome)
        return true
    }

    // ---- typing into the TV (tv-text-v1) ------------------------------------------------------
    // Like the real binding: advertised only with the TV; tvText is undefined until the keyboard
    // is opened (the gateway then says its link), one text request at a time, one result each.
    readonly property bool tvTextAdvertised: has("tv") && has("tvtext")
    property string tvTextLink: "open"        // what the gateway reports when the keyboard opens
    property var tvTextField: null            // and what the TV says of its own keyboard
    property string tvTextOutcome: "sent"     // every request's answer; "" never answers
    property int tvTextMs: 250
    property var tvText: undefined
    property var tvTextSent: []               // [{ action, text }] in order
    property var tvKeyboardSent: []           // [true | false] in order
    property string tvTextWaiting: ""
    property int tvTextActions: 0
    signal tvTextResult(string action, string outcome)
    function tvKeyboard(id, open) {
        if (!ready || !tvTextAdvertised || id !== room + "_tv") return false
        var k = tvKeyboardSent.slice(); k.push(open); tvKeyboardSent = k
        tvText = { tv: id, link: open ? tvTextLink : "closed", field: open && tvTextLink === "open" ? tvTextField : null }
        return true
    }
    function tvTextRequest(id, action, text) {
        if (!ready || !tvTextAdvertised || id !== room + "_tv" || tvTextWaiting !== "") return false
        tvTextActions += 1
        tvTextWaiting = "text-" + tvTextActions
        var l = tvTextSent.slice(); l.push(action === "send" ? { action: action, text: text } : { action: action }); tvTextSent = l
        if (tvTextOutcome !== "") tvTextAnswer.restart()
        return true
    }
    function tvTextSend(id, text) { return typeof text === "string" && text.length >= 1 && text.length <= 200 && tvTextRequest(id, "send", text) }
    function tvTextEnd(id) { return tvTextRequest(id, "end", "") }
    property Timer tvTextAnswer: Timer {
        interval: t.tvTextMs
        onTriggered: { var a = t.tvTextWaiting; t.tvTextWaiting = ""; if (a !== "") t.tvTextResult(a, t.tvTextOutcome) }
    }

    // ---- the TV's titles (tv-titles-v1) ----------------------------------------------------------
    // Like the real binding: advertised only with the TV; tvTitles is undefined without the
    // feature, from a gateway whose room has none (titleReported false) and while not connected;
    // one search and one open at a time, each with exactly one answer; a picture is asked for by
    // its handle and arrives later, or never. The titles are the simulator's own invented ones
    // (TitleFixtures.js). Tests read what was sent from titleSearches, titleOpens, titleRemoved,
    // titleResumes and titleThumbAsks. As the gateway: an open that ends unknown holds every
    // later open (`held` in the state, each open refused / held) until tv_title_resume; pictures
    // are answered one at a time, in order; more outstanding than the contract allows ends the
    // session.
    readonly property bool tvTitlesAdvertised: has("tv") && has("tvtitles")
    property bool titleReported: true
    // The fixed clock the recents' times are counted back from ("" is now).
    property string titleNow: ""
    function titleClock() { return titleNow !== "" ? new Date(titleNow) : new Date() }
    property var titleRecent: Titles.recent(titleClock())
    property var titleOpened: null
    onTitleNowChanged: titleRecent = Titles.recent(titleClock())
    // The hold: present in the state only as true. `titleFrames` counts the states sent again
    // unchanged (the gateway broadcasts after a resume whether or not anything differs).
    property bool titleHeld: false
    property int titleFrames: 0
    property var titleResumes: []             // the TV of each tv_title_resume sent
    property bool titleResumeAnswers: true    // false: the gateway has not answered the resume yet
    readonly property var tvTitles: {
        var again = titleFrames
        if (!tvTitlesAdvertised || !titleReported || !ready) return undefined
        var state = { tv: room + "_tv", services: Fake.names.tvAppKeys, opened: tvPower ? titleOpened : null, recent: titleRecent }
        if (titleHeld) state.held = true
        return state
    }
    function tvTitleResume(id) {
        attempts += 1
        if (!titlesOffered(id)) return false
        var r = titleResumes.slice(); r.push(id); titleResumes = r
        if (!titleResumeAnswers) return true
        // The hold is lifted, opens are taken again, and the state is sent without `held`.
        if (titleOpenOutcome === "refused" && titleOpenReason === "held") { titleOpenOutcome = "opened"; titleOpenReason = "" }
        titleHeld = false; titleFrames += 1
        return true
    }
    // What the catalogue answers (found | none | unavailable | refused; "" never answers) and
    // what becomes of an open (opened | opened-app-only | refused | not-sent | unknown; "" never
    // answers), with its reason.
    property string titleSearchAnswer: "found"
    property string titleOpenOutcome: "opened"
    property string titleOpenReason: ""
    property int titleMs: 250
    // Pictures: every one (all), none of them ever (never), or the gateway has none (none).
    property string titleArt: "all"
    property var tvTitleThumbs: ({})
    property var titleSearches: []            // the words of each search sent, in order
    property var titleOpens: []               // the ref of each open sent
    property var titleRemoved: []
    property var titleKept: []
    property var titleThumbAsks: []
    property int titleThumbCalls: 0           // every request, a repeat of a handle included
    // Pictures asked for and not yet answered, now and the most there ever were at once.
    property int titleThumbsOut: 0
    property int titleThumbsOutMost: 0
    property int titleThumbMs: 25
    // constants.json tv_title_thumbs_outstanding_most. The generated fake_responses.js carries no
    // limits, so the number is written here and test_title_fixtures.py holds it to the contract.
    readonly property int titleThumbsOutstandingMost: 40
    property string titleSearchWords: ""
    property string titleSearchWaiting: ""
    property string titleOpenWaiting: ""
    property string titleOpenRef: ""
    property int titleActions: 0
    signal tvTitleResults(string search, string state, var titles)
    signal tvTitleResult(string action, string outcome, string reason)
    function titlesOffered(id) { return ready && tvTitlesAdvertised && titleReported && id === room + "_tv" }
    function titleListed(ref) { for (var i = 0; i < titleRecent.length; ++i) if (titleRecent[i].ref === ref) return true; return false }
    function tvTitleSearch(id, text) {
        attempts += 1
        if (!titlesOffered(id) || titleSearchWaiting !== "" || typeof text !== "string" || text.length < 2 || text.length > 80) return false
        titleActions += 1
        titleSearchWaiting = "search-" + titleActions; titleSearchWords = text
        var l = titleSearches.slice(); l.push(text); titleSearches = l
        if (titleSearchAnswer !== "") titleSearchTimer.restart()
        return true
    }
    property Timer titleSearchTimer: Timer {
        interval: t.titleMs
        onTriggered: {
            var a = t.titleSearchWaiting; t.titleSearchWaiting = ""
            if (a !== "") t.tvTitleResults(a, t.titleSearchAnswer, t.titleSearchAnswer === "found" ? Titles.answer(t.titleSearchWords) : [])
        }
    }
    function tvTitleOpen(id, ref) {
        attempts += 1
        if (!titlesOffered(id) || titleOpenWaiting !== "" || Titles.byRef(ref) === null) return false
        titleActions += 1
        titleOpenWaiting = "open-" + titleActions; titleOpenRef = ref
        var l = titleOpens.slice(); l.push(ref); titleOpens = l
        if (titleOpenOutcome !== "") titleOpenTimer.restart()
        return true
    }
    property Timer titleOpenTimer: Timer {
        interval: t.titleMs
        onTriggered: {
            var a = t.titleOpenWaiting, ref = t.titleOpenRef
            t.titleOpenWaiting = ""
            if (a === "") return
            // As the gateway: a title joins the recents and becomes "opened" on `opened` only;
            // opened-app-only puts the app in front, as its key does.
            var w = Titles.byRef(ref)
            // Held: every open is refused, whatever it would have been.
            if (t.titleHeld) { t.tvTitleResult(a, "refused", "held"); return }
            if (t.titleOpenOutcome === "opened") t.titleLand(ref)
            if ((t.titleOpenOutcome === "opened" || t.titleOpenOutcome === "opened-app-only") && w !== null && t.tvPower) t.tvFront = w.service
            // An open that ends unknown leaves the TV held.
            if (t.titleOpenOutcome === "unknown") t.titleHeld = true
            t.tvTitleResult(a, t.titleOpenOutcome, t.titleOpenReason)
        }
    }
    function titleLand(ref) {
        var was = Titles.byRef(ref), at = Titles.utc(titleClock(), 0)
        if (was === null) return
        var row = { ref: ref, title: was.title, year: was.year, kind: was.kind, service: was.service, at: at, keep: false, thumb: was.thumb }
        if (was.label !== undefined) row.label = was.label
        var next = [row]
        for (var i = 0; i < titleRecent.length && next.length < 8; ++i) {
            if (titleRecent[i].ref === ref) { row.keep = titleRecent[i].keep; continue }
            next.push(titleRecent[i])
        }
        titleRecent = next
        var o = { ref: ref, title: was.title, service: was.service, at: at, by: "here" }
        if (was.label !== undefined) o.label = was.label
        titleOpened = o
    }
    // Simulator only: the gateway already reports the newest recent as opened from this room.
    function titleAlready() {
        if (titleRecent.length === 0) return
        var r = titleRecent[0]
        titleOpened = { ref: r.ref, title: r.title, service: r.service, at: r.at, by: "here" }
    }
    function tvTitleRemove(id, ref) {
        attempts += 1
        if (!titlesOffered(id) || !titleListed(ref)) return false
        var kept = []
        for (var i = 0; i < titleRecent.length; ++i) if (titleRecent[i].ref !== ref) kept.push(titleRecent[i])
        titleRecent = kept; var r = titleRemoved.slice(); r.push(ref); titleRemoved = r
        return true
    }
    function tvTitleKeep(id, ref, keep) {
        attempts += 1
        if (!titlesOffered(id) || !titleListed(ref)) return false
        var k = titleKept.slice(); k.push({ ref: ref, keep: keep }); titleKept = k
        return true
    }
    function tvTitleThumb(id, handle) {
        if (!titlesOffered(id) || typeof handle !== "string") return false
        titleThumbCalls += 1
        if (tvTitleThumbs[handle] !== undefined) return tvTitleThumbs[handle] !== ""
        if (titleThumbAsks.indexOf(handle) >= 0) return true
        var a = titleThumbAsks.slice(); a.push(handle); titleThumbAsks = a
        titleThumbsOut += 1
        if (titleThumbsOut > titleThumbsOutMost) titleThumbsOutMost = titleThumbsOut
        // More outstanding than the contract allows ends the session.
        if (titleThumbsOut > titleThumbsOutstandingMost) { drop(); return false }
        if (titleArt !== "never" && !titleThumbTimer.running) titleThumbTimer.restart()
        return true
    }
    // The pictures asked for arrive one at a time, in the order they were asked for.
    property Timer titleThumbTimer: Timer {
        interval: t.titleThumbMs
        onTriggered: {
            var next = {}, was = t.tvTitleThumbs, left = 0, done = false
            for (var k in was) next[k] = was[k]
            for (var i = 0; i < t.titleThumbAsks.length; ++i) {
                var h = t.titleThumbAsks[i]
                if (next[h] !== undefined) continue
                if (done) { ++left; continue }
                next[h] = t.titleArt === "all" && Titles.art[h] !== undefined ? Titles.art[h] : ""
                done = true
            }
            t.titleThumbsOut = left
            t.tvTitleThumbs = next
            if (left > 0 && t.titleArt !== "never") restart()
        }
    }
    // The gateway drops "opened from here" when a tablet presses HOME, SOURCE, a power key or an
    // app key (protocol/tv-titles-v1.md).
    function titleKeyPressed(name) {
        if (name === "home" || name === "source" || name.indexOf("power") === 0 || name.indexOf("app_") === 0) titleOpened = null
    }
    function titlesLost() {
        titleSearchTimer.stop(); titleOpenTimer.stop(); titleThumbTimer.stop()
        var asked = [], held = {}
        for (var k in tvTitleThumbs) if (tvTitleThumbs[k] !== "") { held[k] = tvTitleThumbs[k]; asked.push(k) }
        tvTitleThumbs = held; titleThumbAsks = asked; titleThumbsOut = 0
        if (titleSearchWaiting !== "") { var s = titleSearchWaiting; titleSearchWaiting = ""; tvTitleResults(s, "unavailable", []) }
        if (titleOpenWaiting !== "") { var o = titleOpenWaiting; titleOpenWaiting = ""; tvTitleResult(o, "unknown", "no-result") }
    }
    function titlesReset() {
        titleSearchTimer.stop(); titleOpenTimer.stop(); titleThumbTimer.stop()
        titleReported = true; titleNow = ""; titleRecent = Titles.recent(titleClock()); titleOpened = null
        titleSearchAnswer = "found"; titleOpenOutcome = "opened"; titleOpenReason = ""; titleMs = 250; titleArt = "all"
        tvTitleThumbs = ({}); titleSearches = []; titleOpens = []; titleRemoved = []; titleKept = []; titleThumbAsks = []
        titleSearchWaiting = ""; titleOpenWaiting = ""; titleOpenRef = ""; titleSearchWords = ""
        titleHeld = false; titleFrames = 0; titleResumes = []; titleResumeAnswers = true; titleThumbCalls = 0; titleThumbsOut = 0; titleThumbsOutMost = 0; titleThumbMs = 25
    }

    // What is on the TV (tv-app-v1). Simulator only: a few recents and one pin, relative to the
    // fixed clock the simulator renders with.
    property string tvFront: "app_netflix"
    property var tvRecent: sampleRecent()
    property var tvPins: samplePins()
    property var tvRemoved: []
    function sampleRecent() {
        return [{ app: "app_netflix", at: "2026-12-09T19:40:00Z" }, { app: "app_hbo", at: "2026-12-08T23:10:00Z" },
                { app: "app_youtube", at: "2026-12-08T17:05:00Z" }, { app: "app_disney", at: "2026-12-07T15:30:00Z" },
                { app: "app_plex", at: "2026-12-05T21:00:00Z" }]
    }
    function samplePins() { return [{ label: "House of the Lantern", app: "app_hbo" }, { label: "Comet", app: "app_disney" }] }
    readonly property var tvApps: !has("tv") || !has("apps") ? undefined
        : { tv: room + "_tv", front: tvPower ? tvFront : null, recent: tvRecent, pins: tvPins }
    function tvRecentRemove(id, app) {
        attempts += 1
        if (!ready || !has("apps") || id !== room + "_tv") return false
        var kept = []
        for (var i = 0; i < tvRecent.length; ++i) if (tvRecent[i].app !== app) kept.push(tvRecent[i])
        if (kept.length === tvRecent.length) return false
        tvRecent = kept; var r = tvRemoved.slice(); r.push(app); tvRemoved = r
        return true
    }

    // ---- RupertHome's weather (home-data-v1) ------------------------------------------------------
    // Like the real binding: undefined without the feature or a session. Invented numbers,
    // fetched weatherAgoMin before now.
    property int weatherAgoMin: 12
    property string weatherState: "fresh"
    property var weatherCurrent: ({ temp: 41, condition: "partly-cloudy", high: 47, low: 33 })
    property var weatherDays: [[44, 31, "clear"], [38, 27, "snow"], [41, 30, "rain"], [45, 33, "cloudy"], [43, 29, "wind"]]
    readonly property var weather: has("weather") && ready ? weatherMade() : undefined
    function weatherMade() {
        var now = (typeof fixtures !== "undefined") && fixtures.nowIso !== "" ? new Date(fixtures.nowIso) : new Date()
        var fetched = new Date(now.getTime() - weatherAgoMin * 60000), two = function(n) { return (n < 10 ? "0" : "") + n }
        return { state: weatherState, fetchedAt: fetched.toISOString(), units: "F", current: weatherCurrent,
                 daily: weatherDays.map(function(row, i) {
                     var d = new Date(fetched.getFullYear(), fetched.getMonth(), fetched.getDate() + i + 1)
                     return { date: d.getFullYear() + "-" + two(d.getMonth() + 1) + "-" + two(d.getDate()), high: row[0], low: row[1], condition: row[2] }
                 }) }
    }

    // ---- the doorbell (doorbell-v1) ---------------------------------------------------------------
    // Like the real binding: undefined without the feature or while not connected; the newest
    // event is kept across a dropped link. Events are made by the simulator's --doorbell option
    // or by tests: doorbellRing(kind) is a new event (the signal fires once); doorbellUpdate(id)
    // is the gateway sending the same id again with clip: true (no signal); doorbellClip(id,
    // state) is the tablet's own assembly ending: "ready" (the fixture GIF) or "none".
    signal doorbellEvent(string id, string kind)
    property bool doorbellAvailable: true
    property var doorbellLatest: null
    property var doorbellRecent: []        // newest first, at most eight, as the real binding
    property int doorbellCount: 0
    property int doorbellAgoMs: 0          // simulator: how long before now the event happened
    property string doorbellClipFile: "qrc:/simulator/doorbell-clip.gif"
    readonly property var doorbell: !has("doorbell") || !ready ? undefined
        : { id: "front_door", label: "Front door", available: doorbellAvailable, latest: doorbellLatest, recent: doorbellRecent }
    function doorbellNow() {
        var now = (typeof fixtures !== "undefined") && fixtures.nowIso !== "" ? new Date(fixtures.nowIso).getTime() : Date.now()
        return new Date(now - doorbellAgoMs).toISOString()
    }
    function doorbellRing(kind, clip) {
        if (!has("doorbell") || !ready) return ""
        doorbellCount += 1
        var id = "sim-" + doorbellCount
        doorbellPut({ id: id, kind: kind, at: doorbellNow(), clip: clip === true, clipUrl: "", clipState: clip === true ? "loading" : "waiting" }, true)
        doorbellEvent(id, kind)
        return id
    }
    function doorbellFind(id) { for (var i = 0; i < doorbellRecent.length; ++i) if (doorbellRecent[i].id === id) return doorbellRecent[i]; return null }
    // A new event goes first; an update replaces its own row wherever it is.
    function doorbellPut(row, fresh) {
        var next = fresh ? [row] : []
        for (var i = 0; i < doorbellRecent.length && next.length < 8; ++i) next.push(!fresh && doorbellRecent[i].id === row.id ? row : doorbellRecent[i])
        doorbellRecent = next; doorbellLatest = next.length > 0 ? next[0] : null
    }
    function doorbellUpdate(id) {
        var r = doorbellFind(id)
        if (!has("doorbell") || !ready || r === null || r.clip) return
        var l = kCopy(r); l.clip = true; l.clipState = "loading"; doorbellPut(l, false)
    }
    function doorbellClip(id, state) {
        var r = doorbellFind(id)
        if (r === null) return
        var l = kCopy(r); l.clip = true; l.clipState = state; l.clipUrl = state === "ready" ? doorbellClipFile : ""
        doorbellPut(l, false)
    }

    // ---- the doorbell call (doorbell-call-v1) ----------------------------------------------------
    // Like the real binding: undefined without the feature, the doorbell or a session. Answer
    // (doorbellAnswer) starts a call, connecting; the gateway's part is played by callLive(),
    // callFail(reason), callEnd(reason), callPicture() (the fixture picture) and callLevelTo(x).
    // doorbellHangUp() ends it here, as the real one, and is recorded in callSent.
    property bool callAnswerable: true
    property string callState: "idle"
    property string callReason: ""
    property string callId: ""
    property int callCount: 0
    property var callSent: []
    property string doorbellCallFrame: ""
    property real doorbellCallLevel: 0
    property string callFrameFile: "qrc:/simulator/doorbell-call-frame.jpg"
    readonly property var doorbellCall: !has("doorbellcall") || doorbell === undefined ? undefined
        : { answerable: callAnswerable && doorbellAvailable && callState !== "connecting" && callState !== "live",
            call: callId, state: callState, reason: callReason, since: 0 }
    function doorbellAnswer() {
        if (doorbellCall === undefined || !doorbellCall.answerable) return false
        callCount += 1; callId = "call-" + callCount
        var s = callSent.slice(); s.push("start"); callSent = s
        callSet("connecting", "")
        return true
    }
    function doorbellHangUp() {
        if (callState !== "connecting" && callState !== "live") return
        var s = callSent.slice(); s.push("end"); callSent = s
        callSet("ended", "hangup")
    }
    function callSet(state, reason) {
        callState = state; callReason = reason
        if (state !== "live" && state !== "connecting") { doorbellCallFrame = ""; doorbellCallLevel = 0 }
    }
    function callLive() { if (callState === "connecting") callSet("live", "") }
    function callFail(reason) { if (callState === "connecting" || callState === "live") callSet("failed", reason) }
    function callEnd(reason) { if (callState === "connecting" || callState === "live") callSet("ended", reason) }
    function callPicture() { if (callState === "live") doorbellCallFrame = callFrameFile }
    function callLevelTo(x) { if (callState === "live") doorbellCallLevel = x }

    Component.onCompleted: {
        kitchenStart()
        // Open already mid-command, so the pending and not-confirmed states can be captured.
        if (many) {
            if (scenario === "pending" || scenario === "unconfirmed" || scenario === "notsent") {
                if (openWith === "room") roomLightSet("room", "power", !kAnyOn)
                else if (openWith === "scene") roomLightSet("room", "scene", kitchenScenes[2].id)
                else roomLightSet(kLights[1].id, "level", 55)
            }
            return
        }
        if (scenario === "pending" || scenario === "unconfirmed") {
            if (openWith === "room") setGroupPower(room, !anyOn); else setLight(lampPair[1].id, true)
        }
    }
}
