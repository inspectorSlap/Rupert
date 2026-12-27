import QtQuick
// Typing into one TV (protocol/tv-text-v1.md), from the `tv-text` capability: `tvText`
// ({ tv, link, field }, undefined until the gateway says), `tvKeyboard(id, open)`,
// `tvTextSend(id, text)`, `tvTextEnd(id)` and the `tvTextResult(action, outcome)` signal.
//
// `present` is what gates the KEYBOARD key: the runtime advertises tv-text (the unit manifest's
// feature, only with the TV, and only a gateway with the keyboard path to its TV takes it) and
// the TV is reported. Nothing here is read from the TV by itself: the gateway connects to the TV
// only after open(), and closes when close() is sent, the session ends or two minutes pass idle.
QtObject {
    id: root
    property string tvId: ""
    property string link: "offline"          // the gateway session (ConnectionPresenter.state)
    property var television: null            // the TV's TvPresenter
    // Its capability by name (runtime/capabilities.h); null on a runtime without it.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("tv-text") : null

    readonly property bool advertised: source !== null && source !== undefined && source.advertised === true
    readonly property bool present: advertised && tvId !== "" && television !== null && television.present
    readonly property bool live: link === "live"

    // The gateway's keyboard connection to this TV, as it last said; "closed" until it has.
    readonly property var report: advertised && source.tvText !== undefined && source.tvText !== null && source.tvText.tv === tvId ? source.tvText : null
    readonly property string textLink: live && report !== null ? String(report.link) : "closed"
    readonly property var field: live && report !== null && report.link === "open" ? report.field : null

    // Whether this tablet told the gateway its keyboard is open (and has not closed it since). The
    // gateway closes it with the session, so a lost session clears it.
    property bool holding: false
    onLiveChanged: if (!live) holding = false

    function open() {
        if (!present || !live) return false
        var ok = source.tvKeyboard(tvId, true) !== false
        if (ok) holding = true
        return ok
    }
    function close() {
        if (!holding) return false
        holding = false
        return live && source.tvKeyboard(tvId, false) !== false
    }
    // One line, or the end of the input. False: nothing was sent (the caller shows NOT SENT).
    // Something was sent from here: this tablet is the TV's remote (TvHoldPresenter).
    signal used()
    function send(text) {
        if (!present || !live || source.tvTextSend(tvId, text) === false) return false
        used()
        return true
    }
    function end() { return present && live && source.tvTextEnd(tvId) !== false }

    // The one result of each request this tablet sent (sent | unknown | not-sent | refused).
    signal result(string outcome)
    property Connections results: Connections {
        target: root.advertised ? root.source : null
        ignoreUnknownSignals: true
        function onTvTextResult(action, outcome) { root.result(outcome) }
    }
}
