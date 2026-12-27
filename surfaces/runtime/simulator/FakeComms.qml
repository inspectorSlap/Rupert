import QtQuick
// Simulator stand-in for CommsCapability (runtime/comms.h), with the same names. Nothing in it is
// real. `answerMs` after a message was sent it is SENT, or what `outcome` says.
QtObject {
    id: fake
    property bool on: false                 // the runtime advertises comms and the gateway has it
    property bool online: true
    property bool quiet: false
    property var can: ["text", "voice", "photo"]
    property string outcome: "sent"         // sent | offline | refused | unconfirmed | never
    property int answerMs: 60
    property var rows: []                   // of the family thread, oldest first
    property var second: null               // a second conversation, or none
    property var media: ({})
    property bool arrives: true             // recordings and pictures asked for do come
    property var asked: []                  // tests: what was called
    property int number: 100
    readonly property var people: [{ id: "robin", name: "Robin" }, { id: "alex", name: "Alex" }, { id: "sam", name: "Sam" }]
    readonly property var comms: !on ? undefined : {
        "online": online, "me": "robin", "quiet": quiet,
        "threads": [{ id: "family", title: "Family", people: people, can: can, unseen: count(rows) }].concat(second === null ? [] : [second])
    }
    readonly property var chats: !on ? ({}) : ({ "family": { messages: rows, more: false, loaded: true }, "gran": { messages: [], more: false, loaded: true } })
    signal arrived(string thread, string id, bool quiet)
    function count(list) { return list.filter(function(m) { return m.state === "received" && !m.seen }).length }
    function row(from, kind, text, seconds, at, state, seen, id) {
        return { id: id || "m" + (++number), thread: "family", from: from, at: at, kind: kind, state: state || (from === "robin" ? "sent" : "received"), text: text, seconds: seconds, reason: "", seen: seen === true || from === "robin", seq: ++number, waiting: false }
    }
    function change(id, with_) { rows = rows.map(function(m) { if (m.id !== id) return m; var c = {}; for (var k in m) c[k] = m[k]; for (k in with_) c[k] = with_[k]; return c }) }
    function note(what) { asked = asked.concat([what]) }
    function receive(from, kind, text, seconds, at) { var m = row(from, kind, text, seconds, at); rows = rows.concat([m]); arrived("family", m.id, quiet); return m.id }
    property string out: ""
    property Timer answer: Timer {
        interval: fake.answerMs
        onTriggered: fake.change(fake.out, fake.outcome === "sent" ? { state: "sent", waiting: false } : { state: "failed", reason: fake.outcome, waiting: fake.outcome === "offline" })
    }
    function send(kind, text, seconds) {
        if (!on || can.indexOf(kind) < 0) return ""
        var m = row("robin", kind, text, seconds, Math.floor(Date.now() / 1000), "sending"); m.waiting = true
        rows = rows.concat([m]); note("send " + kind + " " + text); out = m.id
        if (outcome !== "never") answer.restart()
        return m.id
    }
    function sendText(thread, text) { return text.trim() === "" ? "" : send("text", text.trim(), 0) }
    function again(id) { note("again " + id); out = id; outcome = "sent"; change(id, { state: "sending", reason: "" }); answer.restart(); return true }
    function drop(id) { note("drop " + id); rows = rows.filter(function(m) { return m.id !== id }); return true }
    function older(thread) { return false }
    function seen(thread, id) { note("seen " + id); change(id, { seen: true }); return true }
    function fetch(id, variant) {
        note("fetch " + id + "/" + variant)
        if (!arrives) return true
        var m = rows.filter(function(r) { return r.id === id })[0], next = {}
        for (var k in media) next[k] = media[k]
        next[id + "/" + variant] = m && m.kind === "photo" ? "qrc:/simulator/title-art/lanternfish.jpg" : "file:///simulated/" + id + ".ogg"
        media = next
        return true
    }
    function show(which, at) {
        sample(at)
        if (which === "nothing") rows = []
        if (which === "none" || which === "two" || which === "failed") rows = rows.map(function(m) { m.seen = true; return m })
        if (which === "two") second = { id: "gran", title: "Grandma", people: [people[0], { id: "gran", name: "Grandma" }], can: ["text", "photo"], unseen: 1 }
        if (which === "words" || which === "quiet") { rows = rows.slice(0, 3).concat([row("sam", "text", "Dinner in ten minutes. Wash your hands!", 0, at - 30)]) }
        if (which === "picture") rows = rows.slice(0, 3).concat([row("alex", "photo", "Look who came to visit", 0, at - 30), row("sam", "other", "video", 0, at - 20)])
        if (which === "failed") {
            rows = rows.slice(3).concat([row("robin", "voice", "", 11, at - 15), row("robin", "text", "We are having pizza", 0, at - 10, "sending"), row("robin", "text", "Can I have some too?", 0, at - 5, "failed")])
            change(rows[3].id, { reason: "offline", waiting: true })
        }
    }
    function reset() { on = false; online = true; quiet = false; can = ["text", "voice", "photo"]; outcome = "sent"; rows = []; second = null; media = ({}); arrives = true; asked = []; answer.stop() }
    // A day's conversation, for pictures of the screens. `at` is the fixed clock's time in seconds.
    function sample(at) {
        rows = [row("sam", "text", "How did the rocket come out?", 0, at - 2940, "", true), row("robin", "photo", "", 0, at - 2280), row("sam", "text", "WOW. Fly it Saturday?", 0, at - 2160, "", true),
                row("alex", "voice", "", 12, at - 20)]
    }
}
