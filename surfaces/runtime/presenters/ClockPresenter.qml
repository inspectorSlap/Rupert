import QtQuick
// Local time for the clock faces. The tablet's hardware clock reads 1970 until the network
// sets it, so a year before 2026 is shown as "time not set". That guard is a basic fallback,
// not proof the clock is right (signal 0001 B1).
QtObject {
    id: root
    property bool active: true
    readonly property string fixed: (typeof fixtures !== "undefined") ? fixtures.nowIso : ""
    property date now: fixed !== "" ? new Date(fixed) : new Date()

    readonly property bool valid: now.getFullYear() >= 2026
    readonly property int hour12: now.getHours() % 12 === 0 ? 12 : now.getHours() % 12
    readonly property string time: valid ? hour12 + ":" + (now.getMinutes() < 10 ? "0" : "") + now.getMinutes() : "--:--"
    readonly property string meridiem: valid ? (now.getHours() < 12 ? "am" : "pm") : ""
    readonly property var days: ["SUN", "MON", "TUE", "WED", "THU", "FRI", "SAT"]
    readonly property var months: ["JAN", "FEB", "MAR", "APR", "MAY", "JUN", "JUL", "AUG", "SEP", "OCT", "NOV", "DEC"]
    readonly property string dateLine: valid
        ? days[now.getDay()] + " " + (now.getDate() < 10 ? "0" : "") + now.getDate() + " " + months[now.getMonth()] : ""

    // One-second check; the value, and so the screen, only changes when the minute does.
    property Timer tick: Timer {
        interval: 1000; repeat: true
        running: root.active && root.fixed === ""
        onTriggered: {
            var d = new Date()
            if (d.getMinutes() !== root.now.getMinutes() || d.getHours() !== root.now.getHours()
                    || d.getDate() !== root.now.getDate() || d.getFullYear() !== root.now.getFullYear()) root.now = d
        }
    }
}
