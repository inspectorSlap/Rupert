import QtQuick
// One room of the whole house (HousePresenter.qml): its lights and scenes exactly as a room's own tablet has them
// (RoomLightsPresenter), and its TV, which can only be turned off.
RoomLightsPresenter {
    id: room
    property var home                   // HousePresenter
    property string roomId: ""
    property string name: ""
    link: home.link
    report: home.reportOf(roomId)
    source: QtObject { function roomLightSet(target, kind, value) { return room.home.send(room.roomId, target, kind, value) } }
    readonly property var row: home.rowOf(roomId)
    // "" (no TV here) | on | off | unknown | pending
    readonly property string tv: row === null || row.tv === null || row.tv === undefined ? "" : row.tvPending === true ? "pending"
                                 : row.tv.on === true ? "on" : row.tv.on === false ? "off" : "unknown"
    readonly property string tvFlag: home.flagOf(roomId, "tv")
    function tvOff() { return tv === "on" && home.send(roomId, "tv", "power", false) }
    readonly property bool lit: switchOn
    // A light here answers: one switched off at the wall, or a room that is not there, has nothing to switch.
    readonly property bool reachable: canSwitch && roomState !== "unavailable"
    readonly property string words: roomState === "offline" || roomState === "syncing" || roomState === "unavailable" ? "—"
                                    : roomState === "pending" ? (switchOn ? "Turning on" : "Turning off")
                                    : onCount === 0 ? "Off" : total === 1 ? "On" : onCount === total ? "All on" : onCount + " of " + total + " on"
}
