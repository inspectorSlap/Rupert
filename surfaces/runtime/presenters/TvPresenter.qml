import QtQuick
// One TV, from the `transport.tvs` binding (protocol/tv-keys-v1.md): rows of
// { id, available, enabled, power, muted, keys }, `transport.tvKey(id, key)`, and the
// `transport.tvResult(action, key, outcome)` signal for what became of each key.
//
// `keys` is what the gateway says this TV supports. A pack shows a control only for a listed
// key, so an unsupported button is absent, not dead. Listing a key grants nothing: the
// gateway's own allowlist decides what is sent.
QtObject {
    id: root
    property string tvId: ""
    property string link: "offline"
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("tv") : transport
    property var rows: source && source.tvs !== undefined && source.tvs !== null ? source.tvs : []

    property bool present: false       // latched once the TV is reported available
    property bool usable: false
    property string power: "unknown"   // on | off | unknown. Unknown is never drawn as off
    property string muted: "unknown"   // on | off | unknown
    property var keys: []
    // The TV did not answer the gateway while Home Assistant said off: its row says power null.
    // A small amber mark, nothing more: every key is still sent, as the person can see the TV.
    property bool unanswered: false

    // What is on the TV (tv-app-v1): the app key in front, the apps seen there lately (newest
    // first, from any remote) and hand-written pins. Never a title. `appsPresent` latches once
    // the gateway reports them; until then a pack shows no Recents and no app in the hero.
    property var apps: source && source.tvApps !== undefined && source.tvApps !== null ? source.tvApps : null
    property bool appsPresent: false
    property string front: ""          // app key, or "" when none of the TV's apps is in front
    property var recent: []            // [{ app, at }]
    property var pins: []              // [{ label, app }]

    onRowsChanged: refresh()
    onLinkChanged: refresh()
    onTvIdChanged: refresh()
    onAppsChanged: refresh()
    Component.onCompleted: refresh()

    function tri(value) { return value === true ? "on" : value === false ? "off" : "unknown" }

    function refresh() {
        var row = null
        for (var i = 0; i < rows.length; ++i) if (rows[i].id === tvId) row = rows[i]
        var ok = link === "live" && row !== null && row.available === true
        if (ok) present = true
        usable = ok && row.enabled === true
        power = ok ? tri(row.power) : "unknown"
        muted = ok ? tri(row.muted) : "unknown"
        unanswered = ok && row.power === null
        var list = []
        if (ok && row.keys) for (var k = 0; k < row.keys.length; ++k) list.push(String(row.keys[k]))
        keys = list
        var a = apps !== null && apps.tv === tvId ? apps : null
        if (a !== null) appsPresent = true
        front = a !== null && ok && power !== "off" && a.front ? String(a.front) : ""
        recent = a !== null && a.recent ? a.recent.slice(0) : []
        pins = a !== null && a.pins ? a.pins.slice(0) : []
    }

    // Take one app out of the recents. The gateway sends the shortened list back.
    function removeRecent(app) {
        if (!usable) return false
        return source.tvRecentRemove !== undefined && source.tvRecentRemove(tvId, app) !== false
    }

    function offers(key) { return keys.indexOf(key) >= 0 }

    // A key that was handed to the gateway and then not sent, or sent with an uncertain or
    // unconfirmed result. The pack shows it on that key. Nothing is sent again.
    signal rejected(string key)
    // An app key that went to the TV, after the TV was turned on for it if it was off.
    signal accepted(string key)
    // A key was handed to the gateway: this tablet is the TV's remote (TvHoldPresenter).
    signal used()
    readonly property var failures: ["refused", "expired", "unavailable", "unknown", "unconfirmed"]
    // A result that shows the TV is on, whatever the row still says: an app key that was sent
    // (the gateway opens an app only on a TV that says it is on), or power's own confirmation.
    function showsOn(key, outcome) {
        return (outcome === "sent" && key.indexOf("app_") === 0) || (outcome === "confirmed" && key === "power_on")
    }
    property Connections results: Connections {
        target: root.source
        ignoreUnknownSignals: true
        function onTvResult(action, key, outcome) {
            if (root.failures.indexOf(outcome) >= 0) root.rejected(key)
            else if (root.powering === "on" && root.showsOn(key, outcome)) { root.powerWait.stop(); root.powering = "" }
            if (outcome === "sent" && key.indexOf("app_") === 0) root.accepted(key)
        }
    }

    // Send one key. Returns false when nothing was sent or the gateway refused it (for
    // example a full queue), so the pack can show the refusal. Keys are never repeated here.
    // `powering` is not looked at: a tap made while the TV comes on is sent like any other, and
    // the gateway decides what becomes of it (it may hold an app a few seconds, once).
    function press(key) {
        if (!usable || !offers(key)) return false
        if (source.tvKey(tvId, key) === false) return false
        used()
        return true
    }

    // Prefer the explicit command that matches the reported state. Fall back to a toggle only
    // when the state is unknown and the TV offers one.
    function choose(state, turnOn, turnOff, toggle) {
        if (state === "on" && offers(turnOff)) return turnOff
        if (state === "off" && offers(turnOn)) return turnOn
        return offers(toggle) ? toggle : ""
    }
    // Unknown sends the toggle; where the TV offers none, On, which the gateway sends to a TV
    // that does not answer: the person can see which way it is.
    readonly property string powerKey: unanswered && !offers("power_toggle") && offers("power_on") ? "power_on"
                                     : choose(power, "power_on", "power_off", "power_toggle")
    readonly property string muteKey: choose(muted, "mute_on", "mute_off", "mute_toggle")

    // The tap on power, acknowledged at once: a TV takes many seconds to report on, so a power
    // key that was sent says TURNING ON (or OFF); a long "Off" after a tap looks broken. One state
    // per TV, so every view of it (the remote, the kitchen's Home) says the same. It is the tap
    // that is shown; nothing is read from the TV. It is a label only and never holds a tap back. It
    // ends as soon as anything says the TV is there:
    //   - the TV's row reports that state (the gateway's row says on as soon
    //     as the TV itself has said so for a tap, without waiting for Home Assistant);
    //   - a result shows the TV on (showsOn): an app key that was sent, or power confirmed;
    //   - the power key is turned down;
    //   - or `poweringMs` pass, and the views fall back to the reported state.
    property string powering: ""        // "on" | "off" while waiting, else ""
    // 24 s. Home Assistant's report of on took up to 20 s. The gateway's own last word on a power
    // key (confirmed or unconfirmed) comes about 22.5 s after the tap: 2.5 s for Home Assistant's
    // answer, then 20 s of confirmation reads. 24 s is just past that, so this timer only matters
    // when that word never arrives. Shorter would fall back to a stale "Off" while Home Assistant
    // still trails the TV.
    property int poweringMs: 24000
    property Timer powerWait: Timer { interval: root.poweringMs; onTriggered: root.powering = "" }
    // Call with the key that was sent (press() returned true).
    function powerTapped(key) {
        var target = key === "power_on" ? "on" : key === "power_off" ? "off"
                   : power === "on" ? "off" : power === "off" ? "on" : ""
        if (target === "" || target === power) return
        powering = target; powerWait.restart()
    }
    onRejected: (key) => { if (key.indexOf("power") === 0 && powering !== "") { powerWait.stop(); powering = "" } }
    onPowerChanged: if (powering !== "" && power === powering) { powerWait.stop(); powering = "" }
}
