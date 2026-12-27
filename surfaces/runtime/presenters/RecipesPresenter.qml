import QtQuick
// The recipes a person sent to the kitchen (protocol/recipes-v1.md), from the `recipes` capability (runtime/household.h
// RecipesCapability): which one is open, what is ticked off and which step is current.
// One that is sent takes the screen at once.
//
// - `arrived` fires for one sent now: the pack shows its page, whatever was on screen. One sent long before this
//   tablet heard of it is only in the list.
// - Ticks and the step belong to each recipe, and stay while another is looked at; they are this tablet's, in memory.
// - While `watched` (a recipe is open and on screen) the panel is kept awake, up to three hours after the last touch.
QtObject {
    id: p
    property var clock: null                // ClockPresenter
    property bool watched: false            // the pack: the open recipe is on screen
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("recipes") : null
    property var waker: typeof screenWake !== "undefined" ? screenWake : null
    readonly property var rows: source !== null && source !== undefined && source.recipes !== undefined && source.recipes !== null ? source.recipes : []
    readonly property bool present: source !== null && source !== undefined && source.recipes !== undefined && source.recipes !== null
    readonly property bool usable: present && source.enabled === true
    readonly property var sent: present && source.sent !== undefined ? source.sent : ({})

    // Where the page to send one from is, or "".
    readonly property string address: present && source.page ? String(source.page) : ""

    // ---- the open recipe ----------------------------------------------------------------------------------------
    property string openId: ""              // "": the list
    readonly property var row: { for (var i = 0; i < rows.length; ++i) if (rows[i].id === openId) return rows[i]; return null }
    readonly property var recipe: present && openId !== "" && source.full[openId] !== undefined ? source.full[openId] : null
    readonly property string title: recipe !== null ? recipe.name : row !== null ? row.name : ""
    readonly property string meta: line(recipe !== null ? recipe : row)
    readonly property var ingredients: recipe !== null ? recipe.ingredients : []
    readonly property var steps: recipe !== null ? recipe.steps : []
    // Why there is nothing to read yet.
    readonly property string waiting: openId === "" || recipe !== null ? "" : present && source.missing === openId || !usable ? "It cannot be opened just now." : "Opening…"
    property var marks: ({})                // id -> { got: { <line>: true }, step, view }
    readonly property var mark: marks[openId] !== undefined ? marks[openId] : ({ got: {}, step: 0, view: "ingredients" })
    readonly property string view: mark.view
    readonly property int step: Math.min(mark.step, Math.max(0, steps.length - 1))
    readonly property bool lastStep: step >= steps.length - 1

    signal arrived()
    function change(id, what) {
        var all = {}, was = marks[id] !== undefined ? marks[id] : { got: {}, step: 0, view: "ingredients" }
        for (var k in marks) all[k] = marks[k]
        all[id] = { got: what.got !== undefined ? what.got : was.got, step: what.step !== undefined ? what.step : was.step, view: what.view !== undefined ? what.view : was.view }
        marks = all
        used()
    }
    function open(id) { used(); asking = ""; openId = id; fetch() }
    function close() { used(); openId = "" }
    function show(which) { change(openId, { view: which }) }
    function heading(text) { return text.charAt(text.length - 1) === ":" }
    function tick(i) {
        var got = {}
        for (var k in mark.got) if (mark.got[k]) got[k] = true
        if (got[i]) delete got[i]; else got[i] = true
        change(openId, { got: got })
    }
    function to(i) { change(openId, { step: Math.max(0, Math.min(i, steps.length - 1)) }) }
    // Next step; after the last, the recipe is done: its marks are cleared and the list shows.
    function next() {
        if (!lastStep) { to(step + 1); return }
        change(openId, { got: {}, step: 0, view: "ingredients" }); close()
    }
    // Asked for when it is not here, or was changed on the recipes page since.
    function fetch() { if (openId !== "" && usable && row !== null && (recipe === null || recipe.rev !== row.rev)) source.fetch(openId) }
    onRowChanged: if (openId !== "" && row === null && usable) openId = ""; else fetch()
    onUsableChanged: fetch()

    // ---- one that is sent now -----------------------------------------------------------------------------------
    property int seen: -1
    onSentChanged: {
        if (sent === null || sent.n === undefined || sent.n === seen) return
        var fresh = sent.ago < (seen < 0 ? 600 : 3600)
        seen = sent.n
        if (!fresh) return
        open(sent.id)
        if (waker !== null) waker.wake()
        arrived()
    }
    Component.onCompleted: sentChanged()

    // ---- the list -----------------------------------------------------------------------------------------------
    property string asking: ""              // held: "Remove it?" is asked on this row
    function hold(id) { used(); if (usable) asking = id }
    function keep() { used(); asking = "" }
    function remove() { used(); if (asking !== "" && usable) source.remove(asking); asking = "" }
    function line(o) { return o === null || o === undefined ? "" : [o.serves, o.time].filter(function(x) { return x !== "" }).join(" · ") }
    function count(n, one) { return n + " " + one + (n === 1 ? "" : "s") }
    function about(r) {
        var m = marks[r.id], out = [when(r.shown)]
        if (m !== undefined && m.step > 0) out.push("on step " + (m.step + 1))
        else out.push([r.ingredients > 0 ? count(r.ingredients, "ingredient") : "", r.steps > 0 ? count(r.steps, "step") : ""].filter(function(x) { return x !== "" }).join(", "))
        return out.filter(function(x) { return x !== "" }).join(" · ")
    }
    function when(at) {
        if (clock === null || !clock.valid) return ""
        var d = new Date(at), now = clock.now
        var day = function(x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime() }
        var days = Math.round((day(now) - day(d)) / 86400000)
        return days <= 0 ? "Sent today" : days === 1 ? "Sent yesterday" : days < 7 ? "Sent " + Qt.formatDate(d, "dddd") : "Sent " + Qt.formatDate(d, "MMMM d")
    }

    // ---- the screen stays on -----------------------------------------------------------------------------------
    readonly property int keepMostMs: 3 * 3600 * 1000
    property real touched: 0
    function used() { touched = Date.now() }
    onWatchedChanged: if (watched) { used(); if (waker !== null) waker.wake() }
    property Timer keeping: Timer {
        interval: 60000; repeat: true; running: p.watched && p.waker !== null
        onTriggered: if (Date.now() - p.touched < p.keepMostMs) p.waker.wake()
    }
}
