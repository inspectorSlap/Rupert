import QtQuick
// The tablet's battery, from the `battery` binding.
//
// percent: a number 0 to 100, or undefined when the runtime has none to report (or has no
// such binding).
// charging: true only when the binding says current is flowing into the battery. Undefined,
// a runtime without the property, or anything that is not exactly `true` shows no mark: a
// charger that is merely plugged in is never drawn as charging.
QtObject {
    property var source: (typeof battery !== "undefined") ? battery : null
    readonly property var raw: source ? source.percent : undefined
    readonly property bool present: typeof raw === "number" && raw >= 0 && raw <= 100
    readonly property int percent: present ? Math.round(raw) : -1
    readonly property bool low: present && percent <= 20
    readonly property bool charging: present && source.charging === true
}
