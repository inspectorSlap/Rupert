import QtQuick
// The family's messages (comms-v1): what every state means, for any surface that shows them.
// Whose voice it is, how a thread is carried and what may be sent into it all come from the
// gateway; nothing here knows a service or a family.
//
// `list` holds the open thread, newest first. A voice counts as heard once it has begun to play;
// words and pictures once the thread has been on the screen for a moment (`looking`).
QtObject {
    id: root
    property string link: "offline"                 // ConnectionPresenter.state
    property var clock: null                        // ClockPresenter
    property bool looking: false                    // the open thread is on the screen, and the screen is on
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("comms") : null
    readonly property var note: typeof voice !== "undefined" ? voice : null        // VoiceNote: recording and playing
    readonly property var lens: typeof camera !== "undefined" ? camera : null      // the camera, where the runtime has one

    readonly property var said: source ? source.comms : undefined
    readonly property bool present: said !== undefined && said !== null && said.threads.length > 0
    // Messages go out now. Without it what is written stays here, and says so.
    readonly property bool online: present && link === "live" && said.online === true
    readonly property bool quiet: present && said.quiet === true
    readonly property string me: present ? said.me : ""
    readonly property var threads: present ? said.threads : []
    property string threadId: ""
    readonly property var thread: {
        for (var i = 0; i < threads.length; ++i) if (threads[i].id === threadId) return threads[i]
        return threads.length > 0 ? threads[0] : null
    }
    readonly property string openId: thread !== null ? thread.id : ""
    function can(kind) { return thread !== null && thread.can.indexOf(kind) >= 0 && (kind !== "photo" || (lens !== null && lens.available === true)) && (kind !== "voice" || note !== null) }
    function others(t) { return t === null || t === undefined ? [] : t.people.filter(function(p) { return p.id !== root.me }) }
    readonly property string toWords: others(thread).map(function(p) { return p.name }).join(" + ")
    function nameOf(id, t) {
        var people = (t || thread) ? (t || thread).people : []
        for (var i = 0; i < people.length; ++i) if (people[i].id === id) return people[i].name
        return ""
    }
    // Which of the others this is, for the pack's colours.
    function place(id, t) { var o = others(t || thread); for (var i = 0; i < o.length; ++i) if (o[i].id === id) return i; return 0 }
    readonly property int unseen: threads.reduce(function(n, t) { return n + t.unseen }, 0)

    // ---- the newest one not yet heard or seen, in any thread ---------------------------------------
    readonly property var chats: source ? source.chats : ({})
    readonly property var latest: {
        var best = null
        for (var i = 0; i < threads.length; ++i) {
            var chat = chats[threads[i].id]
            if (chat) for (var j = 0; j < chat.messages.length; ++j) {
                var m = chat.messages[j]
                if (m.state === "received" && !m.seen && (best === null || m.at >= best.at)) best = m
            }
        }
        return best
    }
    function threadOf(m) { for (var i = 0; i < threads.length; ++i) if (m && threads[i].id === m.thread) return threads[i]; return null }
    function kindWord(m) { return m.kind === "voice" ? "VOICE · " + length(m.seconds) : m.kind === "photo" ? "PHOTO" : m.kind === "text" ? "MESSAGE" : otherWord(m) }
    function otherWord(m) { return m.text !== "" ? m.text.toUpperCase() : "MESSAGE" }

    // ---- words for times and states ---------------------------------------------------------------
    function length(seconds) { var s = Math.max(0, Math.floor(seconds)); return Math.floor(s / 60) + ":" + (s % 60 < 10 ? "0" : "") + s % 60 }
    function timeWords(at) {
        var d = new Date(at * 1000), h = d.getHours()
        return (h % 12 === 0 ? 12 : h % 12) + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes() + (h < 12 ? " AM" : " PM")
    }
    function dayWords(at) {
        var d = new Date(at * 1000), today = clock !== null && clock.valid ? new Date(clock.now) : new Date()
        d.setHours(0, 0, 0, 0); today.setHours(0, 0, 0, 0)
        var ago = Math.round((today - d) / 86400000)
        if (ago <= 0) return "TODAY"
        if (ago === 1) return "YESTERDAY"
        var names = ["SUNDAY", "MONDAY", "TUESDAY", "WEDNESDAY", "THURSDAY", "FRIDAY", "SATURDAY"]
        var months = ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
        return ago < 7 ? names[d.getDay()] : months[d.getMonth()] + " " + d.getDate()
    }
    function agoWords(at) {
        var now = clock !== null && clock.valid ? clock.now.getTime() / 1000 : at
        return now - at < 90 ? "NOW" : timeWords(at)
    }
    // SENT is the carrier's word that it has it. Whether anyone has read it is not known.
    function stateWords(m) {
        if (m.state === "received") return timeWords(m.at) + (m.seen ? "" : " · NEW")
        if (m.state === "sending") return "SENDING"
        if (m.state === "sent") return "SENT · " + timeWords(m.at)
        return m.reason === "unconfirmed" ? "NOT SURE IT WENT" : "NOT SENT"
    }

    // ---- the open thread as a list, kept row by row so that nothing on the screen jumps ------------
    property ListModel list: ListModel { dynamicRoles: false }
    readonly property bool more: chats[openId] ? chats[openId].more === true : false
    readonly property bool loaded: chats[openId] ? chats[openId].loaded === true : false
    onChatsChanged: refresh()
    onOpenIdChanged: { list.clear(); refresh(); look.restart() }
    onMeChanged: refresh()
    function refresh() {
        var rows = chats[openId] ? chats[openId].messages : []
        for (var i = 0; i < rows.length; ++i) {
            var m = rows[rows.length - 1 - i], older = i + 1 < rows.length ? rows[rows.length - 2 - i] : null
            var row = { mid: m.id, who: m.from, at: m.at, kind: m.kind, mstate: m.state, words: m.text, seconds: m.seconds, reason: m.reason, seen: m.seen, waiting: m.waiting === true,
                        mine: m.from === me, day: older === null || dayWords(older.at) !== dayWords(m.at) ? dayWords(m.at) : "" }
            var found = -1
            for (var j = i; j < list.count; ++j) if (list.get(j).mid === m.id) { found = j; break }
            if (found < 0) list.insert(i, row)
            else {
                if (found !== i) list.move(found, i, 1)
                var old = list.get(i)
                for (var key in row) if (old[key] !== row[key]) list.setProperty(i, key, row[key])
            }
        }
        if (list.count > rows.length) list.remove(rows.length, list.count - rows.length)
        if (looking) look.restart()
    }
    function open(id) { threadId = id }
    function older() { return source ? source.older(openId) : false }

    // ---- seen -----------------------------------------------------------------------------------------
    onLookingChanged: if (looking) look.restart(); else look.stop()
    property Timer look: Timer {
        interval: 900
        onTriggered: {
            if (!root.looking || !root.online) return
            for (var i = 0; i < root.list.count; ++i) {
                var m = root.list.get(i)
                if (m.mstate === "received" && !m.seen && m.kind !== "voice") root.source.seen(root.openId, m.mid)
            }
        }
    }
    onOnlineChanged: if (online && looking) look.restart()

    // ---- recordings and pictures that arrived -----------------------------------------------------------
    readonly property var media: source ? source.media : ({})
    function file(id, variant) { var u = media[id + "/" + variant]; return typeof u === "string" ? u : "" }
    function gone(id, variant) { return media[id + "/" + variant] === "" }
    function need(id, variant) { if (source && online && file(id, variant) === "" && !gone(id, variant)) source.fetch(id, variant) }
    property string wanted: ""                      // a voice tapped before its recording was here
    property string wantedThread: ""
    readonly property string playing: note !== null ? note.playing : ""
    readonly property real position: note !== null ? note.position : 0
    function play(id, threadOf) {
        if (note === null) return false
        if (playing === id) { note.stopPlaying(); return true }
        if (wanted === id) { wanted = ""; return true }
        var url = file(id, "full")
        if (url === "") { if (gone(id, "full") || !online) return false; wanted = id; wantedThread = threadOf || openId; return source.fetch(id, "full") }
        if (!note.play(id, url)) return false
        source.seen(threadOf || openId, id)
        return true
    }
    onMediaChanged: {
        if (wanted === "") return
        var id = wanted
        if (file(id, "full") !== "") { wanted = ""; play(id, wantedThread) }
        else if (gone(id, "full")) wanted = ""
    }
    function hush() { wanted = ""; if (note !== null) note.stopPlaying() }

    // ---- out -------------------------------------------------------------------------------------------
    function sendWords(text) { return source ? source.sendText(openId, text) !== "" : false }
    function sendVoice() { return note !== null && note.send(openId) !== "" }
    function sendPhoto() { return lens !== null && lens.send(openId) !== "" }
    function again(id) { return source ? source.again(id) : false }
    function drop(id) { return source ? source.drop(id) : false }

    // A message that has just come, once (a pack may show it over what was on the screen).
    signal arrived(string id, bool quiet)
    property Connections news: Connections {
        target: root.source
        ignoreUnknownSignals: true
        function onArrived(thread, id, quiet) { root.arrived(id, quiet) }
    }
}
