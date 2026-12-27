import QtQuick
// The front door's doorbell (protocol/doorbell-v1.md)
// from the `transport.doorbell` binding
//   { id, label, available, latest: { id, kind, at, clip, clipUrl, clipState } or null,
//     recent: [ the last eight events, newest first ] }
// and its `doorbellEvent(id, kind)` signal, which fires once per new event id. A ring and a
// person are usually seen together and each clip arrives later, so both are followed by id.
//
// A ring opens the ring card over everything (any page, the settings sheet, the idle clock).
// Dismiss, or 60 s with no touch on the card, puts it away and the page is as it was. A person
// seen is a slim pill in the top bar that covers nothing: no sound, the screen not woken; it
// clears itself after 10 minutes, and its ✕ clears it. A repeated event id is only an update (its clip arriving):
// it never opens a card, restarts a timer or shows a second banner. Without the binding no
// event ever arrives, so nothing here appears.
//
// The wake and the chime are not here: the runtime does them itself on the same signal
// (doorbell_alert.h), so a ring is heard even on a pack that shows nothing for it.
//
// Clip states, per event: waiting (Google has sent none yet) | loading | ready | none.
//
// The call (protocol/doorbell-call-v1.md, board 2): `transport.doorbellCall` { answerable, call,
// state, reason, since } or undefined without the binding; `doorbellCallFrame` (a file: URL of the
// newest picture) and `doorbellCallLevel` (0 to 1). Answer on the ring card (or on a person's
// card) starts a call and puts the card away; the call screen is up while `calling`. End hangs up
// and the page is as it was. A call the gateway ends (5 minutes, the stream gone) closes by
// itself; one that fails says why until Close, or 10 s. Listening only: Google refuses sound sent
// to the doorbell, so there is no Talk.
QtObject {
    id: root
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("doorbell") : transport
    // The call is a capability of its own (doorbell-call-v1), only ever advertised with the doorbell.
    property var callSource: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("doorbell-call") : transport
    readonly property var report: source && source.doorbell !== undefined && source.doorbell !== null ? source.doorbell : null
    readonly property bool present: report !== null
    // The door's name as the gateway reports it, kept through a dropped link.
    property string label: "Front door"

    // Simulator and tests only. Device builds contain no `fixtures` object.
    readonly property var fx: (typeof fixtures !== "undefined") ? fixtures : null
    readonly property int ringMs: fx !== null && fx.doorbellRingMs > 0 ? fx.doorbellRingMs : 60000
    readonly property int personMs: fx !== null && fx.doorbellPersonMs > 0 ? fx.doorbellPersonMs : 600000
    readonly property int failedMs: fx !== null && fx.doorbellFailedMs > 0 ? fx.doorbellFailedMs : 10000
    function nowMs() { return fx !== null && fx.nowIso !== "" ? new Date(fx.nowIso).getTime() : Date.now() }

    // The ring card: shown for a ring, or for a person's clip opened from the banner.
    property bool ringing: false
    property bool viewing: false
    readonly property bool cardShown: ringing || viewing
    readonly property string cardKind: ringing ? "ring" : "person"
    property string ringId: ""
    property string ringClipState: "waiting"
    property string ringClipUrl: ""

    // The person banner.
    property bool bannerShown: false
    property string personId: ""
    property real personAt: 0           // ms since the epoch
    property string personClipState: "waiting"
    property string personClipUrl: ""
    property real clockMs: nowMs()      // refreshed while the banner is up, for "N MIN AGO"

    readonly property string cardClipState: ringing ? ringClipState : personClipState
    readonly property string cardClipUrl: ringing ? ringClipUrl : personClipUrl
    readonly property string eyebrow: label.toUpperCase() + " · " + (ringing ? "NOW" : ago)
    readonly property string cardTitle: ringing ? "Someone's at the door" : "Person at the " + label.toLowerCase()
    readonly property string bannerTitle: "Person at the " + label.toLowerCase()
    readonly property int agoMinutes: Math.max(0, Math.floor((clockMs - personAt) / 60000))
    readonly property string ago: agoMinutes < 1 ? "JUST NOW" : agoMinutes + " MIN AGO"
    readonly property bool canOpen: personClipState === "ready"
    readonly property string bannerLine: ago + (canOpen ? " · TAP TO SEE" : "")
    // The top-bar pill: "PERSON · FRONT DOOR" (cut short if it must be) and its age, apart.
    readonly property string pillText: "PERSON · " + label.toUpperCase()
    readonly property string pillAge: agoMinutes < 1 ? "NOW" : agoMinutes + "M"

    onReportChanged: take()
    function take() {
        if (report === null) return
        label = String(report.label)
        var rows = report.recent !== undefined && report.recent !== null ? report.recent : (report.latest ? [report.latest] : [])
        for (var i = 0; i < rows.length; ++i) {
            var l = rows[i]
            if (String(l.id) === ringId) { ringClipState = String(l.clipState); ringClipUrl = String(l.clipUrl) }
            if (String(l.id) === personId) { personClipState = String(l.clipState); personClipUrl = String(l.clipUrl) }
        }
    }
    function find(id) {
        var rows = report !== null && report.recent ? report.recent : []
        for (var i = 0; i < rows.length; ++i) if (String(rows[i].id) === id) return rows[i]
        return null
    }
    // The time the gateway gives the event, unless the tablet's clock cannot be trusted or the
    // two disagree by more than a minute; then the moment it arrived.
    function eventTime(at) {
        var now = nowMs(), t = Date.parse(String(at))
        if (new Date(now).getFullYear() < 2026 || !isFinite(t) || t > now + 60000) return now
        return Math.min(t, now)
    }
    property Connections events: Connections {
        target: root.source
        ignoreUnknownSignals: true
        function onDoorbellEvent(id, kind) { root.arrived(String(id), String(kind)) }
    }
    function arrived(id, kind) {
        var l = find(id)
        if (kind === "ring") {
            ringId = id; ringClipState = "waiting"; ringClipUrl = ""
            ringing = true; viewing = false
            ringTimer.restart()
        } else if (kind === "person") {
            personId = id; personClipState = "waiting"; personClipUrl = ""
            personAt = eventTime(l !== null ? l.at : "")
            clockMs = nowMs()
            bannerShown = true
            personTimer.restart()
        }
        take()
    }
    // Any touch on the card keeps it up for another full minute.
    function touched() { if (cardShown) ringTimer.restart() }
    function dismiss() { ringing = false; viewing = false; ringTimer.stop() }
    function clearBanner() { bannerShown = false; personTimer.stop(); if (viewing) dismiss() }
    function openPerson() {
        if (!bannerShown || !canOpen || ringing) return
        viewing = true; ringTimer.restart()
    }

    // ---- the call -------------------------------------------------------------------------------
    readonly property var call: callSource && callSource.doorbellCall !== undefined && callSource.doorbellCall !== null ? callSource.doorbellCall : null
    readonly property bool canCall: call !== null                  // the binding exists: Answer is drawn
    readonly property bool answerable: call !== null && call.answerable === true
    readonly property string callState: call !== null ? String(call.state) : "idle"
    readonly property string callReason: call !== null ? String(call.reason) : ""
    property bool calling: false                                    // the call screen is up
    readonly property string frame: callSource && callSource.doorbellCallFrame !== undefined && callSource.doorbellCallFrame !== null ? String(callSource.doorbellCallFrame) : ""
    readonly property real level: callSource && callSource.doorbellCallLevel !== undefined ? Number(callSource.doorbellCallLevel) : 0
    property real phaseAt: Date.now()                               // when connecting or live began, here
    property real clockNow: Date.now()
    readonly property int seconds: fx !== null && fx.doorbellCallSeconds > 0 ? fx.doorbellCallSeconds : Math.max(0, Math.floor((clockNow - phaseAt) / 1000))
    readonly property string elapsed: Math.floor(seconds / 60) + ":" + ("0" + (seconds % 60)).slice(-2)
    readonly property string callBadge: callState === "connecting" ? "CONNECTING · " + label.toUpperCase()
                                      : callState === "live" ? "● LIVE · " + label.toUpperCase() : label.toUpperCase()
    readonly property string callLine: callState === "connecting" ? "CONNECTING · " + elapsed
                                     : callState === "live" ? "LISTENING · " + elapsed : "NOT CONNECTED"
    readonly property string failure: callReason === "busy" ? "ANOTHER CALL IS ON"
                                    : callReason === "unavailable" ? "NO CAMERA SET UP"
                                    : callReason === "refused" ? "GOOGLE SAID NO"
                                    : callReason === "timeout" ? "THE DOOR DID NOT ANSWER"
                                    : "SOMETHING WENT WRONG"
    function answer() {
        if (!answerable || !callSource.doorbellAnswer()) return
        calling = true; ringing = false; viewing = false; ringTimer.stop()
        phaseAt = Date.now(); clockNow = phaseAt
    }
    function hangUp() { if (callSource && callSource.doorbellHangUp) callSource.doorbellHangUp(); calling = false; failedTimer.stop() }
    function closeCall() { if (callState === "connecting" || callState === "live") hangUp(); else { calling = false; failedTimer.stop() } }
    onCallStateChanged: {
        if (callState === "live" || callState === "connecting") { phaseAt = Date.now(); clockNow = phaseAt }
        if (!calling) return
        if (callState === "ended" || callState === "idle") calling = false
        else if (callState === "failed") failedTimer.restart()
    }
    // Moves "m:ss" on while the call screen is up; nothing else on it moves.
    property Timer callTick: Timer {
        interval: 1000; repeat: true; running: root.calling && (root.callState === "live" || root.callState === "connecting")
        onTriggered: root.clockNow = Date.now()
    }
    property Timer failedTimer: Timer { interval: root.failedMs; onTriggered: root.calling = false }

    property Timer ringTimer: Timer { interval: root.ringMs; onTriggered: root.dismiss() }
    property Timer personTimer: Timer { interval: root.personMs; onTriggered: root.clearBanner() }
    // Only while the banner is up, and only to move its "N MIN AGO" on; nothing is drawn moving.
    property Timer agoTick: Timer {
        interval: 30000; repeat: true; running: root.bannerShown && (root.fx === null || root.fx.nowIso === "")
        onTriggered: root.clockMs = root.nowMs()
    }
}
