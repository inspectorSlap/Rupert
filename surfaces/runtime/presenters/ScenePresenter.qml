import QtQuick
// Scene presets, from the `transport.scenes` binding agreed in signal 0005 R2: rows of
// { id, available, enabled, active, pending, outcome }. What a preset sets is private to the
// gateway; the tablet knows only ids. The pack supplies the words.
//
// States per scene: unavailable | idle | pending | active, plus an `unconfirmed` mark.
QtObject {
    id: root
    // The scenes this surface expects, in display order: [{ id, label }].
    property var expected: []
    property string link: "offline"
    // True while a light or level command is outstanding.
    property bool blocked: false
    // Its capability, by name (runtime/capabilities.h); a host without the registry gives the
    // transport, which has the same names.
    property var source: typeof capabilities !== "undefined" && capabilities ? capabilities.capability("light-groups") : transport
    property var rows: source && source.scenes !== undefined && source.scenes !== null ? source.scenes : []

    readonly property ListModel items: ListModel {}
    property bool present: false       // latched once any expected scene is reported available
    property string pendingId: ""
    readonly property bool busy: pendingId !== ""

    onRowsChanged: refresh()
    onLinkChanged: refresh()
    onBlockedChanged: refresh()
    onExpectedChanged: refresh()
    Component.onCompleted: refresh()

    function refresh() {
        var byId = {}, i
        for (i = 0; i < rows.length; ++i) byId[rows[i].id] = rows[i]
        var next = [], active = ""
        for (i = 0; i < expected.length; ++i) {
            var row = byId[expected[i].id]
            var ok = link === "live" && row !== undefined && row.available === true
            if (ok) present = true
            var pending = ok && row.pending === true
            if (pending) active = expected[i].id
            next.push({ sceneId: expected[i].id, label: expected[i].label,
                        state: !ok ? "unavailable" : pending ? "pending" : row.active === true ? "active" : "idle",
                        // "active" is the gateway's judgement that every lamp reports the preset.
                        // It is never inferred here, and an unknown result is never active.
                        unconfirmed: ok && !pending && row.outcome === "unknown",
                        canPick: ok && row.enabled === true && !pending })
        }
        for (i = 0; i < next.length; ++i) if (active !== "" || blocked) next[i].canPick = false
        if (items.count !== next.length) { items.clear(); for (i = 0; i < next.length; ++i) items.append(next[i]) }
        else for (i = 0; i < next.length; ++i) items.set(i, next[i])
        pendingId = active
    }

    // Ask for a scene. Returns false, and sends nothing, unless it can be picked right now.
    function pick(id) {
        for (var i = 0; i < items.count; ++i) {
            var item = items.get(i)
            if (item.sceneId !== id) continue
            if (!item.canPick || busy || blocked || link !== "live") return false
            source.setScene(id)
            return true
        }
        return false
    }
}
