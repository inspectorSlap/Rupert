import QtQuick
// What a pack may know about the panel and its power policy. Everything here is read-only
// and comes from the power daemon through `screenBrightness`. Nothing here starts a timer or
// changes policy.
QtObject {
    id: root
    readonly property var sb: (typeof screenBrightness !== "undefined") ? screenBrightness : null

    // Panel phase (signal 0001 R2): awake | dim | off | unknown. A runtime without the binding,
    // or a phase of "unknown", is treated as awake, so an idle screen never appears on a guess.
    readonly property bool sourced: sb !== null && sb.phase !== undefined
    readonly property string phase: sourced ? sb.phase : "awake"
    // Dimmed or off: the idle screen covers the controls, so the touch that wakes the panel
    // lands on it and not on a control.
    readonly property bool idle: phase === "dim" || phase === "off"

    // Whether the compositor is showing the window at all (`panelWindow.exposed`). A runtime
    // without the binding counts as shown. This says nothing about why it is not shown.
    readonly property var win: (typeof panelWindow !== "undefined") ? panelWindow : null
    readonly property bool shown: win === null || win.exposed !== false
    // Nobody can be aiming at a control: the panel is dimmed or off, or the window is not on
    // screen even though the power phase says awake.
    readonly property bool covered: idle || !shown

    // Configured durations (signal 0005 R3), in seconds. A whole number is a real setting,
    // zero meaning that step is switched off. Anything else is missing and gets no row.
    // These are what is configured, not whether the current power source allows it.
    function known(value) { return typeof value === "number" && value >= 0 && Math.floor(value) === value }
    function words(seconds) {
        if (seconds === 0) return "NEVER"
        if (seconds % 3600 === 0) return (seconds / 3600) + " HR"
        if (seconds % 60 === 0) return (seconds / 60) + " MIN"
        if (seconds < 60) return seconds + " SEC"
        return Math.floor(seconds / 60) + " MIN " + (seconds % 60) + " SEC"
    }
    readonly property var timings: {
        var out = []
        if (sb === null) return out
        if (known(sb.dimSeconds)) out.push({ name: "Dim", value: words(sb.dimSeconds) })
        if (known(sb.offSeconds)) out.push({ name: "Screen off on battery", value: words(sb.offSeconds) })
        if (known(sb.batterySleepSeconds)) out.push({ name: "Sleep on battery", value: words(sb.batterySleepSeconds) })
        return out
    }

    // Result of the last brightness change (signal 0002 Q2): idle | pending | applied | failed |
    // unavailable, or "" on a runtime without the binding. The status prose is never read.
    readonly property string writeState: sb !== null && typeof sb.writeState === "string" ? sb.writeState : ""
}
