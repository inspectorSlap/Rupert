import QtQuick
// Decides what each light tile shows. Packs draw this model and never read transport rows, so
// no pack can show "Off" for a light whose state is unknown.
//
// Display states: offline | syncing | pending | on | off, plus an `unconfirmed` mark on on/off.
QtObject {
    id: root

    // The lights this surface expects, in display order: [{ id, label }]. Expected lights get a
    // tile even before the gateway has reported them, so an offline start is not an empty page.
    property var expected: []
    // "live" | "syncing" | "offline", from ConnectionPresenter.
    property string link: "offline"
    // True while a level or scene command is outstanding: one command at a time, of any kind.
    property bool blocked: false
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("lights") : transport

    readonly property ListModel tiles: ListModel {}
    // Id of the light with a command outstanding, or "". One command at a time.
    property string pendingId: ""
    readonly property bool busy: pendingId !== ""

    property var rows: source ? source.lights : []

    onRowsChanged: refresh()
    onLinkChanged: refresh()
    onBlockedChanged: refresh()
    onExpectedChanged: refresh()
    Component.onCompleted: refresh()

    // Reads only the structured bindings: available, on (nullable), pending, enabled and
    // outcome (idle | sending | received | confirmed | unknown). Never the status prose.
    // Order matters: link state first, then availability, then the light's own state.
    function derive(entry, row) {
        var t = { lightId: entry.id, label: entry.label, state: "offline", word: "—", flag: "OFFLINE",
                  outcome: "idle", lit: false, unconfirmed: false, canToggle: false, dimmed: false }
        if (link !== "live") {
            // Rows kept from an earlier session are not live truth. Show the link state instead.
            if (link === "syncing") { t.state = "syncing"; t.flag = "SYNCING" }
        } else if (!row || row.available !== true) {
            // Connected, but this light is missing or unavailable.
        } else if (row.on !== true && row.on !== false) {
            t.state = "syncing"; t.flag = "SYNCING"
        } else if (row.pending === true) {
            // While pending, the transport reports the requested position in `on`.
            t.outcome = String(row.outcome)
            t.state = "pending"; t.flag = "SENDING"; t.lit = row.on; t.word = row.on ? "On" : "Off"
        } else {
            // "unknown" is the transport's verdict on the last command for this light: a timeout
            // or a lost connection. It stays until a new command for the same light is accepted.
            t.outcome = String(row.outcome)
            t.unconfirmed = row.outcome === "unknown"
            t.state = row.on ? "on" : "off"; t.lit = row.on; t.word = row.on ? "On" : "Off"
            // The flag is about the last tap, not the lamp: the word above it is what the
            // lamp reports now, and a later report never clears or confirms the tap.
            // Two lines: the tile is too narrow for it on one.
            t.flag = t.unconfirmed ? "LAST TAP\nNOT CONFIRMED" : ""
            t.canToggle = row.enabled === true
        }
        return t
    }

    function refresh() {
        var list = rows || [], byId = {}, order = [], i
        for (i = 0; i < list.length; ++i) byId[list[i].id] = list[i]
        for (i = 0; i < expected.length; ++i) order.push({ id: expected[i].id, label: expected[i].label })
        for (i = 0; i < list.length; ++i) {
            var known = false
            for (var j = 0; j < order.length; ++j) if (order[j].id === list[i].id) known = true
            if (!known) order.push({ id: list[i].id, label: String(list[i].label).toUpperCase() })
        }
        var next = [], active = ""
        for (i = 0; i < order.length; ++i) {
            var t = derive(order[i], byId[order[i].id])
            if (t.state === "pending") active = t.lightId
            next.push(t)
        }
        for (i = 0; i < next.length; ++i) {
            var settled = next[i].state === "on" || next[i].state === "off"
            next[i].dimmed = (active !== "" || blocked) && settled
            if (active !== "" || blocked) next[i].canToggle = false
        }
        var same = tiles.count === next.length
        for (i = 0; same && i < next.length; ++i) same = tiles.get(i).lightId === next[i].lightId
        if (!same) { tiles.clear(); for (i = 0; i < next.length; ++i) tiles.append(next[i]) }
        else for (i = 0; i < next.length; ++i) tiles.set(i, next[i])
        pendingId = active
    }

    // Ask for the opposite of what is shown. Returns false, and sends nothing, unless the light
    // is settled, enabled and no other command is outstanding. Nothing is ever resent.
    function toggle(id) {
        for (var i = 0; i < tiles.count; ++i) {
            var t = tiles.get(i)
            if (t.lightId !== id) continue
            if (!t.canToggle || busy || blocked || link !== "live") return false
            source.setLight(id, !t.lit)
            return true
        }
        return false
    }
}
