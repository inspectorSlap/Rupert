import QtQuick
// Whether a pack should cover itself with its wake screen.
//
// Measured on a tablet: after a wake from sleep the interface was
// drawn 5 to 8 s before it had a gateway session again, and for those seconds it showed
// OFFLINE flags and dashes. That is true, and reads as a fault. So for a bounded time after
// the pack starts, or after the panel is shown again, a pack shows its wake screen instead
// of a state it is about to leave.
//
// An episode begins when the pack is created with the panel showing, and every time the panel
// goes from covered (dimmed, off, or the window not shown) to showing. While an episode runs,
// `covering` is true whenever the link is not "live". The episode ends at the first of:
//   - the link becoming live after having been anything else;
//   - `limitMs` passing with the link down, after which the true state shows;
//   - `armMs` passing with the link live throughout: nothing was wrong;
//   - the panel being covered again.
// A link that drops outside an episode is shown at once as what it is. Nothing here decides
// what the connection is: that is ConnectionPresenter, from `transport.connectionPhase`. The
// one timer here bounds how long the truth may be covered and can only shorten that.
//
// A wake screen takes every touch and passes none on. Nothing is queued: the pack sends
// nothing while it is covered, and what was touched then is never sent later.
QtObject {
    id: root
    property string link: "offline"       // ConnectionPresenter.state
    property bool covered: false          // PowerPresenter.covered

    // Simulator and tests only. Device builds contain no `fixtures` object.
    readonly property var fx: (typeof fixtures !== "undefined") ? fixtures : null
    readonly property bool wanted: fx === null || fx.wakeCover !== false
    readonly property int limitMs: fx !== null && fx.wakeLimitMs > 0 ? fx.wakeLimitMs : 10000
    readonly property int armMs: Math.min(3000, limitMs)

    property bool episode: false
    property bool wasDown: false
    // The last episode ran out of time with the link still down.
    property bool expired: false
    readonly property bool covering: wanted && episode && link !== "live"

    function begin() {
        wasDown = link !== "live"; expired = false; episode = true
        limit.interval = wasDown ? limitMs : armMs
        limit.restart()
    }
    function end() { episode = false; limit.stop() }
    onCoveredChanged: if (covered) end(); else begin()
    onLinkChanged: {
        if (!episode) return
        if (link === "live") { if (wasDown) end(); return }
        if (!wasDown) { wasDown = true; limit.interval = limitMs; limit.restart() }
    }
    Component.onCompleted: if (!covered) begin()
    property Timer limit: Timer { onTriggered: { root.expired = root.wasDown; root.end() } }
}
