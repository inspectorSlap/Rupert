import QtQuick
// "Save as the new Evening?" for a room of lamps and a ceiling (the family room and the bedroom, scene-save-v1): the
// lamps as one, at the level they show and their colour, and the ceiling, as this tablet shows them now. A group the
// room cannot read keeps the level it had in the scene (the gateway's reading decides at the moment of saving), and
// the note names it. On Yes, one save.
QtObject {
    id: asker
    property var lamps                  // GroupPresenter for the lamps
    property var ceiling: null          // GroupPresenter for the ceiling, or null
    property var saving: null           // SceneSavePresenter
    property var sheet: null            // the frame's SaveSheet
    function known(g) { return g.roomState === "on" || g.roomState === "off" || g.roomState === "partial" || g.roomState === "pending" }
    function value(g, tones) {
        if (!g.lit) return "off"
        return (g.shown > 0 ? String(g.shown) : "on") + (tones && g.shownTone !== "" ? " · " + g.shownTone : "")
    }
    function ask(sceneId, label) {
        if (sheet === null || saving === null) return
        var parts = [{ id: "lamps", label: "Lamps", g: lamps, tones: true }]
        if (ceiling !== null && ceiling.present) parts.push({ id: "ceiling", label: "Ceiling", g: ceiling, tones: false })
        var rows = [], away = []
        parts.forEach(function(p) {
            if (known(p.g)) { rows.push({ label: p.label, value: value(p.g, p.tones) }); return }
            var was = saving.savedLevel(sceneId, p.id)
            rows.push({ label: p.label, value: (was === null ? "—" : was.level > 0 ? String(was.level) : "off") + "*" })
            away.push(p.label)
        })
        var note = away.length === 0 ? "" : "* " + away.join(" and ") + (away.length === 1 ? " is" : " are") + " offline, so "
                 + (away.length === 1 ? "it keeps the " + label + " level it had." : "they keep the " + label + " levels they had.")
        var keep = asker.saving
        sheet.ask(label, rows, note, function() { keep.save(sceneId, label) })
    }
}
