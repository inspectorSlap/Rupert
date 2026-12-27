import QtQuick
// LIVE / SYNCING / OFFLINE for the status badge and the other presenters.
//
// Source: `transport.connectionPhase`, one of
// offline | connecting | authenticating | synchronizing | synchronized. Only synchronized is
// LIVE; offline is OFFLINE; the rest are SYNCING. Nothing here keeps time or guesses: a
// transport that reports no phase is shown as offline, and the status prose is never read.
QtObject {
    id: root
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("system") : transport
    readonly property bool live: source ? source.synchronized === true : false
    readonly property var phase: source ? source.connectionPhase : undefined
    readonly property string state: typeof phase !== "string" || phase === "offline" ? "offline"
        : phase === "synchronized" && live ? "live" : "syncing"
    readonly property string label: state === "live" ? "LIVE" : state === "syncing" ? "SYNCING" : "OFFLINE"
}
