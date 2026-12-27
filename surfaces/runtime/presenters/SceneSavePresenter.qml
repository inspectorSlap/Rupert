import QtQuick
// Saving a scene as the room is now, and UNDO (protocol/scene-save-v1.md), from the `scene-save` capability
// (runtime/household.h SceneSaveCapability): { saves: { <room>: { <scene>: { fixed, undo, lights } } }, request,
// enabled, save(room, scene, kind) }. Holding a scene sets it to what the lights are now, after a confirmation.
//
// The pack holds a key (runtime/system/HoldArea.qml), asks with the sheet (runtime/system/SaveSheet.qml) and on Yes
// calls save(). This says what the hint line under the scenes reads (runtime/system/SaveHint.qml):
//   HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE        nothing going on (only where saving is offered)
//   KEEP HOLDING TO SAVE DINNER                         while a key is held (`holding`)
//   SAVING DINNER / PUTTING DINNER BACK                 sent, not answered yet
//   DINNER SAVED · UNDO                                  for `undoMs` after the gateway said saved; UNDO tappable
//   DINNER PUT BACK                                      after an UNDO the gateway carried out
//   DINNER NOT SAVED / DINNER NOT PUT BACK               refused, failed or not answered (amber)
// Nothing is sent twice, nothing is kept for later; a hold while another light request is out is not offered.
QtObject {
    id: p
    property string link: "offline"         // ConnectionPresenter.state
    property string room: "room"            // the room's id in the frame: "room" on a room's own tablet
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("scene-save") : null
    property int undoMs: 10000
    property int afterMs: 5000              // how long PUT BACK and NOT SAVED stay
    readonly property var told: link === "live" && source && source.saves !== undefined && source.saves !== null ? source.saves : null
    readonly property var mine: told !== null && told[room] !== undefined ? told[room] : null
    readonly property bool present: mine !== null
    readonly property var request: source && source.request ? source.request : null
    readonly property bool usable: present && source.enabled === true

    // A scene as the gateway says it sets the room now: { fixed, undo, lights: [{ id, level, tone }] }, or null.
    function scene(id) { return mine !== null && mine[id] !== undefined ? mine[id] : null }
    // A key that reacts to a hold: a scene the gateway says may be saved. Full on and All off never do.
    function holdable(id) { var s = scene(id); return s !== null && s.fixed !== true }
    function savedLevel(sceneId, lightId) {
        var s = scene(sceneId)
        if (s !== null) for (var i = 0; i < s.lights.length; ++i) if (s.lights[i].id === lightId) return s.lights[i]
        return null
    }

    // What the pack is doing: the label of the scene held now, or "".
    property string holding: ""
    // The last thing asked of the gateway from here, and how it ended.
    property string askedScene: ""
    property string askedLabel: ""
    property string askedKind: ""
    property string shown: ""               // "" | sending | saved | undone | failed
    property bool waiting: false            // asked, not answered

    function save(id, label) {
        if (!usable || !holdable(id) || typeof source.save !== "function") return false
        if (source.save(room, String(id), "save") !== true) return false
        askedScene = String(id); askedLabel = String(label); askedKind = "save"; waiting = true; shown = "sending"; clear.stop()
        return true
    }
    // UNDO for the scene just saved, within its window.
    readonly property bool undoOffered: shown === "saved" && usable && askedKind === "save"
    function undo() {
        if (!undoOffered || typeof source.save !== "function") return false
        if (source.save(room, askedScene, "undo") !== true) return false
        askedKind = "undo"; waiting = true; shown = "sending"; clear.stop()
        return true
    }

    onRequestChanged: {
        var r = request
        if (!waiting || r === null || r.room !== room || r.scene !== askedScene || r.kind !== askedKind) return
        if (r.result === "sending" || r.result === "received") return
        waiting = false
        shown = r.result === "saved" ? "saved" : r.result === "undone" ? "undone" : "failed"
        clear.interval = shown === "saved" ? undoMs : afterMs; clear.restart()
    }
    // A session lost with a request out: it may or may not have been carried out, and it is not asked again.
    onLinkChanged: if (link !== "live" && waiting) { waiting = false; shown = "failed"; clear.interval = afterMs; clear.restart() }
    property Timer clear: Timer { onTriggered: p.shown = "" }

    readonly property string word: askedLabel.toUpperCase()
    readonly property string hint: holding !== "" ? "KEEP HOLDING TO SAVE " + holding.toUpperCase()
        : shown === "sending" ? (askedKind === "undo" ? "PUTTING " + word + " BACK" : "SAVING " + word)
        : shown === "saved" ? word + " SAVED · "
        : shown === "undone" ? word + " PUT BACK"
        : shown === "failed" ? word + (askedKind === "undo" ? " NOT PUT BACK" : " NOT SAVED")
        : present ? "HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE" : ""
    readonly property bool rose: holding !== ""
    readonly property bool warns: holding === "" && shown === "failed"
}
