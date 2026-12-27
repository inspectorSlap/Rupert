import QtQuick
// Is this tablet the TV's remote just now? While it is, the tablet stays in its idle screen: it
// never goes dark or to sleep, on battery too, so one tap brings the remote back. It begins when
// the tablet is used for the TV (a key that was sent, a search, a title or an app opened, text
// typed, the TV or Search page picked), however the TV was turned on; it ends when the TV has been
// off for `offMs`. The other end, three hours without a touch, is the power service's own
// (runtime/appliance/power.py), so it holds whatever happens here.
//
// Whether the TV is on is the row every page already shows: nothing is asked of the TV for this.
// An unknown row (the link down, a TV that does not answer) ends nothing. The TV's screensaver
// cannot be told from watching: both are "on".
QtObject {
    id: root
    property var television: null            // the TV's TvPresenter, or null
    property var titles: null                // TvTitlesPresenter
    property var typing: null                // TvTextPresenter
    // The way to the power service (runtime/tv_hold.h); null on a host without it.
    property var keeper: typeof powerHold !== "undefined" ? powerHold : null

    property bool engaged: false
    readonly property string power: television !== null ? television.power : "unknown"
    readonly property bool holding: engaged && television !== null

    // Off this long, and not a moment: Home Assistant has reported a TV that was on as off for ten
    // seconds, and an app tapped while the TV is off first turns it on.
    property int offMs: 60000
    property int beatMs: 20000               // the service forgets a hold after 90 s
    function used() {
        if (television === null) return
        engaged = true
        if (power === "off") offWait.restart()
    }
    // The interface restarted during a viewing (an update, the watchdog): it is still the remote.
    // A TV that turns out to be off ends it as ever, a minute later.
    function takeUp() { if (keeper !== null && keeper.resumed === true) { engaged = true; if (power === "off") offWait.restart() } }
    Component.onCompleted: takeUp()
    onKeeperChanged: takeUp()
    onPowerChanged: if (power === "off" && engaged) offWait.restart(); else offWait.stop()
    onHoldingChanged: if (!holding && keeper !== null) keeper.done()

    property Timer offWait: Timer { interval: root.offMs; onTriggered: root.engaged = false }
    property Timer beat: Timer {
        interval: root.beatMs; repeat: true; triggeredOnStart: true
        running: root.holding
        onTriggered: if (root.keeper !== null) root.keeper.keep()
    }
    property Connections keys: Connections { target: root.television; ignoreUnknownSignals: true; function onUsed() { root.used() } }
    property Connections finds: Connections { target: root.titles; ignoreUnknownSignals: true; function onUsed() { root.used() } }
    property Connections types: Connections { target: root.typing; ignoreUnknownSignals: true; function onUsed() { root.used() } }
}
