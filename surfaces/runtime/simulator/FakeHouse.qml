import QtQuick
// Simulator stand-in for HouseCapability (runtime/household.h), with the same names: a made-up house. A request is
// answered `answerMs` later as `outcome` says, and the house then shows it.
QtObject {
    id: fake
    property var rooms: undefined
    property var request: null
    property bool online: true
    readonly property bool enabled: online && rooms !== undefined && (request === null || (request.result !== "sending" && request.result !== "received"))
    property int answerMs: 60
    property string outcome: "confirmed"    // confirmed | unknown | not-sent | never
    property var asked: []
    readonly property var tones: ["candle", "warm", "neutral", "daylight", "red", "green", "blue", "purple"]
    function light(id, label, area, level, tone, modes) {
        return { id: id, label: label, area: area, available: level !== null, on: level === null ? null : level > 0, level: level > 0 ? level : null, tone: level > 0 && tone ? tone : null,
                 tones: tone ? tones : [], mode: modes && level !== null ? "bright" : null, modes: modes ? ["bright", "evening"] : [] }
    }
    function scenes(list, on) { return list.map(function(n) { return { id: n.toLowerCase().replace(/ /g, "_"), label: n, available: true, active: n === on, adjusted: [] } }) }
    function made() {
        return [
            { id: "kitchen", label: "Kitchen", tv: { on: true }, scenes: scenes(["Morning", "Cooking", "Dinner", "Evening"], "Cooking"),
              lights: [light("kitchen", "Ceiling", "Kitchen", 100, "", true), light("counter", "Counter", "Kitchen", 70), light("table", "Table", "Eating", 40), light("corner_lamp", "Floor lamp", "Sitting", 35, "warm"), light("hall", "Hall", "Hall", 0)] },
            { id: "familyroom", label: "Family room", tv: { on: false }, scenes: scenes(["Movie", "Relax", "Bright"], ""), lights: [light("lamps", "Lamps", "Family room", 0, "warm"), light("main", "Ceiling", "Family room", 0)] },
            { id: "bedroom", label: "Bedroom", tv: { on: null }, scenes: scenes(["Relax", "Reading", "Night light"], "Relax"), lights: [light("lamps", "Lamps", "Bedroom", 30, "candle")] },
            { id: "sunroom", label: "Sunroom", tv: null, scenes: [], lights: [light("one", "Ceiling", "Sunroom", 80, "blue"), light("two", "Ceiling 2", "Sunroom", 80, "blue")] },
            { id: "garage", label: "Garage", tv: null, scenes: [], lights: [light("main", "Ceiling", "Garage", 0)] },
            { id: "porch", label: "Porch", tv: null, scenes: [], lights: [light("main", "Light", "Porch", null)] }]
    }
    function sum(r) {
        var known = r.lights.filter(function(l) { return l.available }), on = known.filter(function(l) { return l.on })
        r.room = { available: known.length > 0, any_on: on.length > 0, all_on: known.length > 0 && on.length === known.length }; return r
    }
    function mark(list) {                   // the rows as the runtime gives them
        var r = request, out = r !== null && (r.result === "sending" || r.result === "received")
        return list.map(function(room) {
            var here = out && (r.room === room.id || r.room === "house")
            room = sum(JSON.parse(JSON.stringify(room)))
            room.lights.forEach(function(l) { l.enabled = !out && l.available; l.pending = here && r.target === l.id })
            room.scenes.forEach(function(s) { s.enabled = !out && s.available; s.pending = here && r.kind === "scene" && r.value === s.id })
            room.pending = here; room.tvPending = here && r.target === "tv"
            return room
        })
    }
    property var truth: []
    function tell() { rooms = online ? mark(truth) : undefined }
    function reset() { answer.stop(); truth = []; rooms = undefined; request = null; online = true; outcome = "confirmed"; answerMs = 60; asked = [] }
    function show(count, state) {
        truth = made().slice(0, count); online = state !== "offline" && state !== "connecting"
        if (state === "pending") request = { room: "kitchen", target: "room", kind: "scene", value: "dinner", result: "received" }
        if (state === "unconfirmed") request = { room: "kitchen", target: "room", kind: "power", value: false, result: "unknown" }
        tell()
    }
    function drop() { online = false; request = null; rooms = undefined }
    function set(room, target, kind, value) {
        if (!enabled) return false
        asked = asked.concat([[room, target, kind, value].join(" ")])
        request = { room: room, target: target, kind: kind, value: value, result: "sending" }
        tell(); if (outcome !== "never") answer.restart()
        return true
    }
    property Timer answer: Timer {
        interval: fake.answerMs
        onTriggered: {
            var r = fake.request
            if (fake.outcome === "confirmed") fake.truth.forEach(function(room) {
                if (r.room !== room.id && r.room !== "house") return
                if (r.target === "tv") { if (room.tv) room.tv.on = false; return }
                room.lights.forEach(function(l) {
                    if (!l.available || (r.target !== "room" && r.target !== l.id)) return
                    if (r.kind === "power") { l.on = r.value; l.level = r.value ? (l.level || 100) : null; if (!r.value) l.tone = null; else if (l.tones.length) l.tone = l.tone || "warm" }
                    if (r.kind === "level") { l.on = true; l.level = r.value }
                    if (r.kind === "tone") l.tone = r.value
                    if (r.kind === "mode") l.mode = r.value
                    if (r.kind === "scene") { l.on = true; l.level = 50 }
                })
                room.scenes.forEach(function(s) { s.active = r.kind === "scene" && s.id === r.value })
            })
            fake.request = { room: r.room, target: r.target, kind: r.kind, value: r.value, result: fake.outcome }
            fake.tell()
        }
    }
}
