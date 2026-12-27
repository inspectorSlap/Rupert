import QtQuick
// Simulator only: open a page with a scene being saved, for a render (runtime/simulator/Fixtures.qml saveStage):
// holding (the ring or outline two thirds round), confirm (the sheet), saved (the hint with UNDO), undone, notsaved.
// Device builds have no fixtures, so this does nothing there.
Item {
    id: fixture
    property var fx: null               // Capabilities.fx
    property var saving: null           // SceneSavePresenter
    property Item within: null          // where the scene keys are (objectName "scene-<id>", a "scene-area" inside)
    property var ask: null              // function (sceneId, label): the pack's question
    property bool shown: true           // the page is in view
    property bool done: false
    readonly property bool ready: fx !== null && fx !== undefined && fx.saveStage !== "" && saving !== null && saving.present && shown && within !== null
    function find(item, name) {
        if (!item) return null
        for (var i = 0; i < item.children.length; ++i) {
            var c = item.children[i]
            if (c.objectName === name) return c
            var deeper = find(c, name); if (deeper) return deeper
        }
        return null
    }
    function run() {
        if (!ready || done) return
        done = true
        var id = fx.saveScene
        if (id === "") for (var k in saving.mine) if (id === "" && saving.holdable(k)) id = k
        var label = id.charAt(0).toUpperCase() + id.slice(1).replace("_", " ")
        var stage = fx.saveStage
        if (stage === "holding") {
            var key = find(within, "scene-" + id), area = key ? find(key, "scene-area") : null
            if (area) area.progress = 0.67
            saving.holding = label
        } else if (stage === "confirm") ask(id, label)
        else { saving.save(id, label); if (stage === "undone") later.start() }
    }
    onReadyChanged: Qt.callLater(run)
    Component.onCompleted: Qt.callLater(run)
    Timer { id: later; interval: 900; onTriggered: fixture.saving.undo() }
}
