import QtQuick
import "../system/TvApps.js" as TvApps
// Finding a title and opening it on one room's TV (protocol/tv-titles-v1.md), from the
// `tv-titles` capability: `tvTitles` ({ tv, services, opened, recent [, held] }, undefined until
// the gateway says), `tvTitleThumbs`, `tvTitleSearch(tv, text)`, `tvTitleOpen(tv, ref)`,
// `tvTitleRemove(tv, ref)`, `tvTitleResume(tv)`, `tvTitleThumb(tv, handle)` and the signals
// `tvTitleResults(search, state, titles)` and `tvTitleResult(action, outcome, reason)`.
//
// One presenter per TV, owned by the frame (system/frame/SurfaceFrame.qml), so the Search page,
// its title sheet and the TV page's card all say the same. It decides what every state means;
// the pages only draw it. Contract: protocol/tv-titles-v1.md.
//
// - `present` gates the SEARCH page: the runtime advertises tv-titles (the unit manifest's
//   feature, only with the TV, and only a gateway whose room has titles takes it), the TV is
//   reported and the gateway has sent this TV's titles. It latches, as every control does.
// - Room-specific: everything here is this gateway's one TV. Nothing is shared between rooms.
// - One search per FIND, one open per tap, each sent once. Nothing is sent while the link is
//   down. Nothing is ever sent again.
// - The tablet's on / off label for the TV is never a gate: it comes from Home Assistant and can
//   trail the TV by 20 s or more. A tap goes to the gateway, which asks the TV itself; if the TV
//   really is off the answer is refused / tv-off and the card says TV IS OFF.
// - After an open the gateway could not confirm, it holds every later open (`held`). The pages
//   then show one notice with one button, TV IS WORKING, which sends one tv_title_resume; no
//   open is sent while the notice shows. Searching and the recents go on as before.
// - A tablet sends back a ref the gateway gave it and nothing else.
// - "Opened from here" states a past fact with its time, never a playback state: the TV reports
//   no title. The gateway clears it (TV off, HOME, SOURCE, power or an app key, another title,
//   four hours, a restart); here it is also never shown on a TV reported off.
QtObject {
    id: root
    property string tvId: ""
    property string link: "offline"          // the gateway session (ConnectionPresenter.state)
    property var television: null            // the TV's TvPresenter
    property var clock: null                 // ClockPresenter: "2 H AGO" and the card's time
    // Its capability by name (runtime/capabilities.h); null on a runtime without it.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("tv-titles") : null

    readonly property bool advertised: source !== null && source !== undefined && source.advertised === true
    readonly property bool live: link === "live"
    // What the gateway says of this TV's titles in this session, or null.
    readonly property var report: advertised && source.tvTitles !== undefined && source.tvTitles !== null && source.tvTitles.tv === tvId ? source.tvTitles : null
    property bool present: false
    readonly property bool usable: live && report !== null
    // What the TV's row says. A label for the card only: nothing here holds a tap back on it.
    readonly property string power: television !== null ? television.power : "unknown"
    readonly property bool tvOff: power === "off"

    // The household's services this TV searches and the titles opened from this room, as last
    // reported: kept (and drawn dimmed) while the link is down, as every stale row is.
    property var services: []
    property var recent: []
    onReportChanged: follow()
    onTelevisionChanged: follow()
    property Connections tvFollow: Connections {
        target: root.television
        ignoreUnknownSignals: true
        function onPresentChanged() { root.follow() }
    }
    function follow() {
        if (report === null) return
        if (television !== null && television.present) present = true
        services = report.services ? report.services.slice(0) : []
        recent = report.recent ? report.recent.slice(0) : []
        heldReported = report.held === true
        if (report.opened) landed = null
    }
    Component.onCompleted: follow()

    // ---- pictures ---------------------------------------------------------------------------
    // handle -> url of a picture held, or "" where there is none. A picture is only ever drawn
    // from this map: no address reaches a page.
    readonly property var thumbs: advertised && source.tvTitleThumbs !== undefined && source.tvTitleThumbs !== null ? source.tvTitleThumbs : ({})
    function art(handle) {
        if (handle === undefined || handle === null || handle === "") return ""
        var url = thumbs[handle]
        return url !== undefined && url !== null ? String(url) : ""
    }
    // A place that is about to draw a picture wants it (TvTitleArt, only while it is in or near
    // view); one that leaves before it was asked for no longer does. At most `thumbsAtOnce` are
    // out at a time, the next going when one is answered, and a handle is asked for once in a
    // session: a list of thirty asks for what is looked at, a few at a time, never for all of it
    // at once. Nothing is asked for while the link is down. False: it cannot be asked for now.
    readonly property int thumbsAtOnce: 4
    property var thumbWants: ({})            // handle -> how many places want it now
    property var thumbQueue: []              // wanted and not yet asked for, oldest first
    property var thumbAsked: ({})            // asked for in this session
    function thumbsOut() {
        var n = 0
        for (var h in thumbAsked) if (thumbs[h] === undefined) ++n
        return n
    }
    function want(handle) {
        if (!usable || handle === undefined || handle === null || handle === "") return false
        var h = String(handle)
        thumbWants[h] = (thumbWants[h] || 0) + 1
        if (thumbs[h] === undefined && thumbAsked[h] !== true && thumbQueue.indexOf(h) < 0) thumbQueue.push(h)
        thumbPump()
        return true
    }
    function unwant(handle) {
        var h = String(handle)
        if (thumbWants[h] === undefined) return
        if (--thumbWants[h] > 0) return
        delete thumbWants[h]
        var at = thumbQueue.indexOf(h)
        if (at >= 0) thumbQueue.splice(at, 1)
    }
    function thumbPump() {
        if (!usable) return
        var out = thumbsOut()
        while (out < thumbsAtOnce && thumbQueue.length > 0) {
            var h = thumbQueue.shift()
            if (thumbs[h] !== undefined || thumbAsked[h] === true) continue
            if (source.tvTitleThumb(tvId, h) === false) continue
            thumbAsked[h] = true; ++out
        }
    }
    onThumbsChanged: {
        // A picture the runtime let go (its bound) may be asked for again if it is drawn again,
        // and is, in its turn, if a place still wants it.
        for (var h in thumbAsked) if (thumbs[h] === undefined && thumbSeen[h] === true) {
            delete thumbAsked[h]
            if (thumbWants[h] > 0 && thumbQueue.indexOf(h) < 0) thumbQueue.push(h)
        }
        var seen = {}
        for (var k in thumbs) seen[k] = true
        thumbSeen = seen
        thumbPump()
    }
    property var thumbSeen: ({})
    // The session ending forgets what was asked for and what waited: the next one asks afresh.
    onUsableChanged: if (!usable) { thumbQueue = []; thumbAsked = ({}); thumbWants = ({}); resumeSent = false }

    // ---- the Search page ----------------------------------------------------------------------
    property string tab: "search"            // search | recents: arrive() says where the page opens
    property string words: ""                // the words of the last search made
    property string search: "ready"          // ready | searching | found | none | unavailable
    // Every title of the gateway's answer, in its order (those on the household's services
    // first). How many there may be is the contract's bound, checked by the runtime.
    property var results: []
    property var sheet: null                 // the result whose title sheet is up, or null

    // Something was searched or opened from here: this tablet is the TV's remote (TvHoldPresenter).
    signal used()
    // The Search page was picked: it opens on Recents, or on Search while there is nothing there.
    function arrive() {
        var pins = television !== null && television.pins ? television.pins.length : 0
        tab = recent.length + pins > 0 ? "recents" : "search"
    }

    // FIND: one catalogue search, never one per letter. False: nothing was sent.
    function find(text) {
        var t = String(text).trim()
        if (!usable || search === "searching" || t.length < 2 || t.length > 80) return false
        sheet = null
        if (source.tvTitleSearch(tvId, t) === false) {
            words = t; results = []; search = "unavailable"
            return false
        }
        words = t; results = []; search = "searching"
        used()
        return true
    }
    // The X: the words and their results go. A search that is out keeps its place.
    function clear() {
        if (search === "searching") return false
        words = ""; results = []; sheet = null; search = "ready"
        return true
    }
    function show(index) {
        if (index < 0 || index >= results.length || results[index].offers.length === 0) return false
        sheet = results[index]
        return true
    }
    function hide() { sheet = null }

    // What the words say in the search line (README, States).
    readonly property var word: search === "searching" ? ["SEARCHING", "muted"]
        : search === "found" ? [results.length + " FOUND", "accent"]
        : search === "none" ? ["NONE FOUND", "muted"]
        : search === "unavailable" ? ["CAN’T SEARCH NOW", "amber"] : ["", "muted"]

    // ---- opening ----------------------------------------------------------------------------
    // The one open that is out: { ref, title, service, thumb } until its one result.
    property var opening: null
    // After a result that needs a hand: { words, service } in amber for `noticeMs`.
    property var notice: null
    property int noticeMs: 10000
    // `opened` reported by the tablet's own result until the gateway's tv_titles says it.
    property var landed: null
    property int landedMs: 5000
    // An open was handed to the gateway: the surface shows the TV page (the profile picker is
    // next, and the d-pad is there).
    signal went()

    property Timer noticeClear: Timer { interval: root.noticeMs; onTriggered: root.notice = null }
    property Timer landedClear: Timer { interval: root.landedMs; onTriggered: root.landed = null }

    // One open, once. False: nothing was sent (link down, the hold notice showing, an open
    // already out, or a ref the gateway did not give). Whether the TV is on is the gateway's to
    // say, at the moment of the tap: the row's on / off is never looked at here.
    function open(ref, title, service, thumb, fromSearch) {
        if (!usable || held || opening !== null) return false
        if (source.tvTitleOpen(tvId, ref) === false) return false
        // fromSearch: a result of `words`, which a refused / ref searches again (not a recents tile).
        opening = { ref: String(ref), title: String(title), service: String(service), thumb: thumb ? String(thumb) : "", fromSearch: fromSearch === true }
        notice = null; noticeClear.stop(); landed = null; landedClear.stop()
        sheet = null
        used()
        went()
        return true
    }
    // A service row of the title sheet, and a tile of the recents.
    function openOffer(index) {
        if (sheet === null || index < 0 || index >= sheet.offers.length) return false
        var o = sheet.offers[index]
        return open(o.ref, sheet.title, o.service, sheet.thumb, true)
    }
    function reopen(ref) {
        for (var i = 0; i < recent.length; ++i)
            if (recent[i].ref === ref) return open(ref, recent[i].title, recent[i].service, recent[i].thumb)
        return false
    }
    // A pinned app on the Recents tab: its ordinary key (tv-app-v1), once, then the TV page.
    function openApp(key) {
        if (!live || television === null || !television.press(key)) return false
        went()
        return true
    }
    // Take one title out of this TV's recents. The gateway sends the shortened list back.
    function remove(ref) { return usable && source.tvTitleRemove(tvId, ref) !== false }

    function label(service) { return TvApps.app(service).label }
    function outcomeWords(outcome, reason, service, fromSearch) {
        if (outcome === "opened-app-only") return label(service) + " OPENED · NOT AT THE TITLE"
        if (outcome === "unknown") return "NOT CONFIRMED"
        if (outcome === "refused") return reason === "busy" ? "NOT OPENED · TV BUSY" : reason === "tv-off" ? "TV IS OFF"
                                        : reason === "held" ? "LAST OPEN WASN’T CONFIRMED"
                                        : reason === "ref" && fromSearch === true && words !== "" ? "RESULTS WERE OLD · SEARCHING AGAIN" : "NOT OPENED · SEARCH AGAIN"
        return reason === "gone" ? "NOT OPENED · NOT ON " + label(service) : "NOT OPENED"
    }

    // ---- the hold ---------------------------------------------------------------------------
    // After an open that ended uncertain the gateway holds every later open until a person who
    // can see the TV says it works. It says so in its state (`held`, present only as true); an
    // open that crossed it comes back refused / held, which is the same news. While held the
    // pages show the notice (system/TvTitleHold.qml) and send no open. Its one button sends one
    // tv_title_resume; the notice goes when a tv_titles arrives without `held`. With the link
    // down it stays as last reported, dimmed like the rest, and its button sends nothing.
    property bool heldReported: false
    property bool heldByResult: false
    readonly property bool held: heldReported || heldByResult
    property bool resumeSent: false
    // An open came back held: the surface shows the Search page again, where the notice is.
    signal heldBack()
    // An open came back refused / ref: the result was from before the gateway restarted, or more
    // than six hours old. The same words are searched again and the Search page shows them.
    signal searchedAgain()
    // TV IS WORKING. False: nothing was sent (no hold, the link down, or already sent for this hold).
    function resume() {
        if (!usable || !held || resumeSent) return false
        if (source.tvTitleResume === undefined || source.tvTitleResume(tvId) === false) return false
        resumeSent = true
        return true
    }
    // Every tv_titles the gateway sends, the same as the last one or not (the capability's
    // `changed`).
    property Connections said: Connections {
        target: root.advertised ? root.source : null
        ignoreUnknownSignals: true
        function onChanged() {
            var now = root.source.tvTitles
            if (now === undefined || now === null || now.tv !== root.tvId) return
            if (now.held !== true) { root.heldByResult = false; root.resumeSent = false }
        }
    }
    property Connections answers: Connections {
        target: root.advertised ? root.source : null
        ignoreUnknownSignals: true
        function onTvTitleResults(search, state, titles) {
            if (root.search !== "searching") return
            root.results = state === "found" && titles ? titles.slice(0) : []
            root.search = state === "found" || state === "none" ? state : "unavailable"
        }
        // Exactly one per open. Never answered by sending again.
        function onTvTitleResult(action, outcome, reason) {
            if (root.opening === null) return
            var was = root.opening
            root.opening = null
            if (outcome === "opened") {
                root.landed = { ref: was.ref, title: was.title, service: was.service, at: "", by: "here" }
                root.landedClear.restart()
                return
            }
            root.notice = { words: root.outcomeWords(outcome, reason, was.service, was.fromSearch === true), service: was.service }
            root.noticeClear.restart()
            if (outcome === "refused" && reason === "held") { root.heldByResult = true; root.heldBack() }
            if (outcome === "refused" && reason === "ref" && was.fromSearch === true && root.words !== "" && root.find(root.words)) root.searchedAgain()
        }
    }

    // ---- the TV page's card ---------------------------------------------------------------------
    // What a tablet of this room opened last, or null. Never shown on a TV that is off or while
    // the link is down (what the card shows; taps are another matter and never look at it).
    readonly property var opened: !live || tvOff ? null : report !== null && report.opened ? report.opened : landed
    // "" | opening | notice | opened
    readonly property string heroKind: opening !== null ? "opening" : notice !== null ? "notice" : opened !== null ? "opened" : ""
    readonly property string heroService: opening !== null ? opening.service : notice !== null ? notice.service : opened !== null ? String(opened.service) : ""
    // A title tapped while the TV is off: the gateway turns it on first, then opens the title.
    readonly property string heroLabel: opening !== null ? (tvOff ? "TURNING THE TV ON · " : "OPENING · ") + label(opening.service)
        : notice !== null ? notice.words
        : opened !== null ? "OPENED FROM HERE · " + label(opened.service) + (clockTime(opened.at) !== "" ? " · " + clockTime(opened.at) : "") : ""
    // The title line, or "" where the card keeps its own: a notice is only the label, over what
    // the TV page says anyway (the app that opened without the title is in front, as after its key).
    readonly property string heroTitle: opening !== null ? opening.title : notice !== null ? "" : opened !== null ? String(opened.title) : ""
    readonly property bool heroAmber: opening === null && notice !== null
    // The picture's handle: the open's own, or the recent of the same ref.
    readonly property string heroThumb: {
        if (opening !== null) return opening.thumb
        if (notice !== null || opened === null) return ""
        for (var i = 0; i < recent.length; ++i) if (recent[i].ref === opened.ref) return recent[i].thumb ? String(recent[i].thumb) : ""
        return ""
    }

    // ---- words ------------------------------------------------------------------------------
    function kindWord(kind) { return kind === "movie" ? "FILM" : kind === "series" ? "SERIES" : "" }
    // "2023 · SERIES", or what there is of it.
    function meta(title) {
        var y = title.year !== undefined && title.year !== null ? String(title.year) : "", k = kindWord(title.kind)
        return y !== "" && k !== "" ? y + " · " + k : y + k
    }
    // "8:41 PM" in the tablet's own time, from the gateway's UTC second.
    function clockTime(iso) {
        if (!iso || clock === null || !clock.valid) return ""
        var d = new Date(iso)
        if (isNaN(d.getTime())) return ""
        var h = d.getHours() % 12 === 0 ? 12 : d.getHours() % 12
        return h + ":" + (d.getMinutes() < 10 ? "0" : "") + d.getMinutes() + (d.getHours() < 12 ? " AM" : " PM")
    }
    // "NOW", "12 MIN AGO", "3 H AGO", "YESTERDAY", "4 DAYS AGO", from the tablet's clock.
    function ago(iso) {
        if (!iso || clock === null || !clock.valid) return ""
        var minutes = Math.floor((clock.now.getTime() - new Date(iso).getTime()) / 60000)
        if (isNaN(minutes)) return ""
        if (minutes < 2) return "NOW"
        if (minutes < 60) return minutes + " MIN AGO"
        if (minutes < 24 * 60) return Math.floor(minutes / 60) + " H AGO"
        var days = Math.floor(minutes / (24 * 60))
        return days === 1 ? "YESTERDAY" : days + " DAYS AGO"
    }

    // The link going down ends what was out: the runtime reports the search unavailable and the
    // open unknown through the signals above. A sheet over a page that can send nothing closes.
    onLiveChanged: if (!live) sheet = null
}
