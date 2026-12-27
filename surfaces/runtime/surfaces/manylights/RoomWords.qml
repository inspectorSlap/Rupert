import QtQuick
// What the room is doing, in one short line, for Home's scene strip and the Lights page's title.
QtObject {
    property var room          // RoomLightsPresenter
    property var link          // ConnectionPresenter
    function sceneLabel(id) {
        for (var i = 0; i < room.scenes.count; ++i) if (room.scenes.get(i).sceneId === id) return room.scenes.get(i).label
        return id
    }
    // The scene whose last request did not go through, " · not confirmed" or " · not sent".
    readonly property string failed: {
        room.refreshCount
        for (var i = 0; i < room.scenes.count; ++i) if (room.scenes.get(i).flag !== "") return room.scenes.get(i).label + " · " + room.scenes.get(i).flag.toLowerCase()
        return ""
    }
    readonly property bool warns: room.present && (room.roomState === "pending" || room.pendingKind === "scene" || room.roomResult !== "" || failed !== "")
    readonly property string line: {
        if (!room.present || room.roomState === "offline" || room.roomState === "syncing") return link.state === "live" ? "" : link.label
        if (room.roomState === "pending") return (room.switchOn ? "All on" : "All off") + " · sending"
        if (room.busy && room.pendingKind === "scene") return sceneLabel(String(room.pendingValue)) + " · sending"
        if (room.roomResult !== "") return (room.outcome.value === true ? "All on" : "All off") + (room.roomResult === "unknown" ? " · not confirmed" : " · not sent")
        if (failed !== "") return failed
        if (room.adjustedScene !== "") return sceneLabel(room.adjustedScene) + " · adjusted"
        return room.onCount + " of " + room.total + " on"
    }
}
