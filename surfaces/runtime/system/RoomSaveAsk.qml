import QtQuick
// "Save as the new Dinner?" for a room of separate lights (the kitchen, and any room on Rupert.Home; scene-save-v1): every light at the level it will be saved at, as
// this tablet shows it now, and a note naming a light that is offline, which keeps the level it had in the scene (the
// gateway's own reading decides at the moment of saving). On Yes, one save.
QtObject {
    id: asker
    property var room                   // RoomLightsPresenter (or HouseRoom, which is one)
    property var saving: null           // SceneSavePresenter
    property var sheet: null            // the frame's SaveSheet
    function ask(sceneId, label) {
        if (sheet === null || saving === null) return
        var rows = [], away = []
        for (var i = 0; i < room.lights.count; ++i) {
            var l = room.lights.get(i)
            if (l.state === "on" || l.state === "off" || l.state === "pending") {
                var lit = l.lit && l.state !== "off"
                rows.push({ label: l.label, value: !lit ? "off" : (l.shown > 0 ? String(l.shown) : "on") + (l.tone !== "" ? " · " + l.tone : "") })
            } else {
                var was = saving.savedLevel(sceneId, l.lightId)
                rows.push({ label: l.label, value: (was === null ? "—" : was.level > 0 ? String(was.level) : "off") + "*" })
                away.push(l.label)
            }
        }
        var note = away.length === 0 ? "" : "* " + (away.length === 1 ? away[0] + " is offline, so it keeps the " + label + " level it had."
                                                    : away.slice(0, -1).join(", ") + " and " + away[away.length - 1] + " are offline, so they keep the " + label + " levels they had.")
        var keep = asker.saving
        sheet.ask(label, rows, note, function() { keep.save(sceneId, label) })
    }
}
