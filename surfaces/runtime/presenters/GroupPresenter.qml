import QtQuick
// Room-level lamp brightness and tone, from the `transport.lightGroups` binding
// (protocol/light-groups-v1.md): rows of { id, available, enabled, dimmable, level, mixed,
// pending, outcome, tone, tones, tonePending, toneOutcome } and, from a gateway that can
// switch the room as one, { switchable, any_on, all_on, switchEnabled, powerPending,
// powerRequested, powerOutcome }.
//
// The control exists only once the gateway has reported a dimmable, available group while
// connected. A runtime without the binding, or a group the gateway has not qualified, leaves
// `present` false and the pack creates no slider.
QtObject {
    id: root
    property string groupId: ""
    // "live" | "syncing" | "offline", from ConnectionPresenter.
    property string link: "offline"
    // True while a light or scene command is outstanding: one command at a time, of any kind.
    property bool blocked: false
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("light-groups") : transport
    property var rows: source && source.lightGroups !== undefined && source.lightGroups !== null ? source.lightGroups : []

    property bool present: false       // latched for the session, so a dropped link does not reshuffle the layout
    property bool usable: false        // may be set right now
    property bool pending: false
    property bool unconfirmed: false   // the last level command ended unknown
    property bool mixed: false         // the lamps disagree; no single level is claimed
    property int level: -1             // reported level 1..100, or -1 when there is none to show
    property int requested: -1         // what was asked for, while pending
    readonly property int shown: pending && requested > 0 ? requested : level

    // Tone: one of the names the gateway lists. What a name sets is private to the gateway.
    property var tones: []
    property string tone: ""           // the tone the lamps report, or "" when they report none
    property bool tonePending: false
    property bool toneUnconfirmed: false
    property string requestedTone: ""
    readonly property string shownTone: tonePending && requestedTone !== "" ? requestedTone : tone

    // Room power: every lamp on or off with one command. It exists only where the gateway
    // can switch the room as one, and unlike level and tone it does not need a lamp to be on.
    property bool switchPresent: false     // latched for the session, like `present`
    property bool canSwitch: false         // may be switched right now
    property bool anyOn: false
    property bool allOn: false
    property bool powerPending: false
    property bool powerUnconfirmed: false  // the last room power command ended unknown
    property bool requestedPower: false    // what was asked for, while pending
    // offline | syncing | unavailable | pending | on | partial | off. "partial": some lamps on.
    property string roomState: "offline"
    // What a tap asks for: off when any lamp is on, on when none is.
    readonly property bool lit: powerPending ? requestedPower : anyOn
    readonly property bool busy: pending || tonePending || powerPending

    onRowsChanged: refresh()
    onLinkChanged: refresh()
    onBlockedChanged: refresh()
    onGroupIdChanged: refresh()
    Component.onCompleted: refresh()

    function refresh() {
        var row = null
        for (var i = 0; i < rows.length; ++i) if (rows[i].id === groupId) row = rows[i]
        var live = link === "live" && row !== null && row.available === true
        var ok = live && row.dimmable === true
        if (ok) present = true
        var room = live && row.switchable === true
        if (room) switchPresent = true
        powerPending = room && row.powerPending === true
        requestedPower = powerPending && row.powerRequested === true
        powerUnconfirmed = room && !powerPending && row.powerOutcome === "unknown"
        anyOn = live && row.any_on === true
        allOn = live && row.all_on === true
        canSwitch = room && row.switchEnabled === true && !blocked
        // Rows kept from an earlier session are not live truth: show the link state instead.
        roomState = link === "offline" ? "offline" : link !== "live" ? "syncing" : !room ? "unavailable"
                  : powerPending ? "pending" : allOn ? "on" : anyOn ? "partial" : "off"
        pending = ok && row.pending === true
        unconfirmed = ok && !pending && row.outcome === "unknown"
        mixed = ok && row.mixed === true
        // A level is shown only when the gateway reports one. Unlike lamps are never averaged.
        level = ok && !mixed && typeof row.level === "number" && row.level >= 1 && row.level <= 100 ? Math.round(row.level) : -1
        tonePending = ok && row.tonePending === true
        toneUnconfirmed = ok && !tonePending && row.toneOutcome === "unknown"
        var names = []
        if (ok && row.tones) for (var n = 0; n < row.tones.length; ++n) names.push(String(row.tones[n]))
        tones = names
        // Shown only when the gateway reports one. An unconfirmed request is never shown as set.
        tone = ok && typeof row.tone === "string" && names.indexOf(row.tone) >= 0 ? row.tone : ""
        usable = ok && row.enabled === true && !pending && !tonePending && !powerPending && !blocked
        if (!pending) requested = -1
        if (!tonePending) requestedTone = ""
    }

    // Ask for a tone. Sent once. Returns false, and sends nothing, unless the group can be
    // set right now and the gateway lists that name. Like level, it never turns a lamp on.
    function setTone(name) {
        if (!usable || tones.indexOf(name) < 0 || typeof source.setGroupTone !== "function") return false
        requestedTone = name
        source.setGroupTone(groupId, name)
        return true
    }

    // Ask for every lamp on, or every lamp off. Sent once, as one command for the room.
    // Returns false, and sends nothing, unless the room can be switched right now.
    function setPower(on) {
        if (!canSwitch || typeof source.setGroupPower !== "function") return false
        source.setGroupPower(groupId, on === true)
        return true
    }
    // The tap on the room tile: off when any lamp is on, on when none is.
    function toggle() { return setPower(!anyOn) }

    // Ask for a level. Sent once, on release. Returns false, and sends nothing, unless the
    // group can be set right now. Nothing is ever resent.
    function setLevel(percent) {
        if (!usable) return false
        var value = Math.max(1, Math.min(100, Math.round(percent)))
        requested = value
        source.setGroupLevel(groupId, value)
        return true
    }
}
