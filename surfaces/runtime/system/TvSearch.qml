import QtQuick
import "frame"
import "TvApps.js" as TvApps
// The SEARCH page, one file for every surface (tv-titles-v1). Two tabs under the top bar, RECENTS on the left,
// where the page opens, and SEARCH:
//
//   SEARCH   the search line with the X that clears it, clear of the top bar and the tabs; the
//            services that are searched; after FIND the results, every one the gateway sent (the
//            contract's most is thirty, those on the household's services first), in a list that
//            is flicked. Each is one button: the thumbnail (or the service's app mark), title, year
//            and kind, and the marks of the household's services that have it. A result opens its
//            title sheet. Five rows show whole and the next peeks in; a slim mark at the right says
//            where in the list the page is. Pictures are wanted only for the rows in or beside the
//            part in view. The keyboard is the frame's find keyboard, docked above the navigation:
//            always there on this tab, raised by itself when the tab is arrived at with the line
//            empty (with words and results there it stays down, so the results can be flicked),
//            lowered by FIND and by a flick of the results (they then have the page down to its
//            bar), raised again by its bar or the line; while it is up the list
//            ends at its top edge and still scrolls. It edits the line here; nothing typed goes
//            to the TV, and one search goes out per FIND.
//   RECENTS  this room's TV and what was opened from this room: three tiles in a row, pins
//            first, then newest first. A tile is the thumbnail, or the service's app mark when
//            there is no art, with the name underneath, year and kind, and when. A tap opens it
//            again; press and hold shows REMOVE, and a tap anywhere else puts it away.
//
// A pack places it in its content area and gives its tokens as `theme`, the frame's presenter
// (`titles`) and find keyboard (`keyboard`), and the TV's name. Everything a state means is the
// presenter's (presenters/TvTitlesPresenter.qml); the title sheet is the frame's
// (TvTitleSheet.qml). With the link down everything is dimmed and nothing is sent or kept for
// later. The TV's on / off label holds nothing back here: a tap on a recent goes to the gateway,
// which asks the TV itself and answers (the TV page's card says TV IS OFF if it is). While the
// gateway holds opens after one it could not confirm, the hold notice (TvTitleHold.qml) sits
// under the tabs on both tabs and no open is sent; searching and removing go on as before.
Item {
    id: page
    property var theme             // the pack's Tokens
    property var titles            // TvTitlesPresenter
    property var keyboard: null    // the frame's find keyboard (TvKeyboard, mode "find")
    property string tvName: ""     // "BEDROOM TV": heads the recents
    property color ground: theme && theme.icons === "dark" ? "#FFFFFF" : "#121016"   // behind REMOVE

    component Label: FrameMono { theme: page.theme; tracking: 0.14 }
    component Words: FrameText { theme: page.theme }

    readonly property bool onSearch: titles.tab === "search"
    readonly property string typed: keyboard !== null ? keyboard.text : ""
    readonly property bool raised: keyboard !== null && keyboard.open
    // The state word belongs to the words that were searched, not to what is being typed now.
    readonly property bool current: titles.words !== "" && typed.trim() === titles.words
    readonly property color hairline: theme.fade(theme.text, 0.12)
    readonly property color plain: theme.fade(theme.text, 0.04)
    // The hold notice sits under the tabs and moves what is below it down by its height.
    readonly property real drop: titles.held ? 92 : 0
    // Where the find keyboard's top edge is, in the page's own coordinates: the results end
    // there (at its bar when it is lowered). The page's own place is read so this follows it.
    readonly property real floor: {
        var placed = page.x + page.y + page.width + page.height + (page.visible ? 1 : 0)
        if (keyboard === null || !keyboard.visible || !keyboard.parent) return page.height
        return Math.max(0, Math.min(page.height, page.mapFromItem(keyboard.parent, 0, keyboard.y).y))
    }
    // A result row: 62 tall, 66 apart.
    readonly property real rowHeight: 62
    readonly property real rowPitch: 66

    // ---- the two tabs ---------------------------------------------------------------------------
    Rectangle {
        objectName: "titles-tabs"
        y: 8; width: page.width; height: 48; radius: 24
        color: "transparent"; border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14)
        Repeater {
            // Recents on the left, and where the page opens (presenter's arrive()).
            model: [{ id: "recents", label: "RECENTS" }, { id: "search", label: "SEARCH" }]
            delegate: Item {
                id: half
                required property var modelData
                required property int index
                readonly property bool on: page.titles.tab === modelData.id
                objectName: "titles-tab-" + modelData.id
                x: index * parent.width / 2; width: parent.width / 2; height: parent.height
                activeFocusOnTab: true
                Accessible.role: Accessible.PageTab; Accessible.name: modelData.label
                Keys.onSpacePressed: page.titles.tab = modelData.id
                Keys.onReturnPressed: page.titles.tab = modelData.id
                Rectangle {
                    visible: half.on
                    anchors.fill: parent; radius: 24
                    color: page.theme.fade(page.theme.accent, 0.14); border.width: 1; border.color: page.theme.fade(page.theme.accent, 0.50)
                }
                Label { anchors.centerIn: parent; text: half.modelData.label; size: 10; color: half.on ? page.theme.text : page.theme.fade(page.theme.text, 0.50) }
                Rectangle {
                    visible: half.activeFocus
                    anchors.fill: parent; anchors.margins: -3; radius: 27
                    color: "transparent"; border.width: 2; border.color: page.theme.accent
                }
                MouseArea { anchors.fill: parent; onClicked: page.titles.tab = half.modelData.id }
            }
        }
    }

    // ---- the hold notice, on both tabs -------------------------------------------------------------
    Loader {
        objectName: "hold"
        y: 66; width: page.width; height: 84
        active: page.titles.held
        opacity: page.titles.usable ? 1 : 0.5
        sourceComponent: TvTitleHold { theme: page.theme; titles: page.titles; tag: "hold" }
    }

    // ---- SEARCH -----------------------------------------------------------------------------------
    Item {
        objectName: "search-tab"
        visible: page.onSearch
        anchors.fill: parent
        opacity: page.titles.usable ? 1 : 0.5

        // The line: what is typed, or the prompt. A tap raises the keyboard.
        Rectangle {
            id: line
            objectName: "search-line"
            y: 72 + page.drop; width: page.width - 56; height: 48; radius: 14
            color: page.plain; border.width: 1; border.color: page.raised ? page.theme.fade(page.theme.accent, 0.45) : page.hairline
            clip: true
            activeFocusOnTab: true
            Accessible.role: Accessible.EditableText; Accessible.name: page.typed !== "" ? page.typed : "Find a title"
            Keys.onSpacePressed: page.raise()
            Keys.onReturnPressed: page.raise()
            Words {
                id: lineText
                objectName: "search-text"
                x: 14; height: parent.height
                width: Math.min(implicitWidth, parent.width - 28 - (stateWord.text !== "" ? stateWord.width + 10 : 0))
                elide: Text.ElideLeft
                size: 20; wght: page.typed !== "" ? 400 : 300
                color: page.typed !== "" ? page.theme.text : page.theme.fade(page.theme.text, 0.42)
                text: page.typed !== "" ? page.typed : "Find a title"
            }
            Rectangle {
                objectName: "search-caret"
                visible: page.raised && page.titles.usable
                x: page.typed !== "" ? lineText.x + lineText.width + 2 : 13; y: 12; width: 2; height: 24
                color: page.theme.accent
            }
            Label {
                id: stateWord
                objectName: "search-state"
                anchors.right: parent.right; anchors.rightMargin: 12; height: parent.height
                size: 9
                text: page.current ? page.titles.word[0] : ""
                color: page.titles.word[1] === "accent" ? page.theme.accent : page.titles.word[1] === "amber" ? page.theme.amber : page.theme.textMuted
            }
            MouseArea { anchors.fill: parent; onClicked: page.raise() }
        }
        // The X: clears the search. Alone at the end of the line, only when there is one.
        Item {
            id: clearKey
            objectName: "search-clear"
            visible: page.typed !== "" || page.titles.words !== ""
            x: page.width - 48; y: 72 + page.drop; width: 48; height: 48
            opacity: page.titles.search === "searching" ? 0.4 : 1
            activeFocusOnTab: visible
            Accessible.role: Accessible.Button; Accessible.name: "Clear the search"
            Keys.onSpacePressed: page.clearSearch()
            Keys.onReturnPressed: page.clearSearch()
            Rectangle {
                anchors.fill: parent; anchors.margins: 2; radius: 22
                color: clearArea.pressed ? page.theme.fade(page.theme.text, 0.10) : "transparent"
                border.width: 1; border.color: page.theme.fade(page.theme.text, 0.14)
            }
            Image {
                anchors.centerIn: parent; width: 16; height: 16
                source: "assets/close" + (page.theme.icons === "dark" ? "-dark" : "") + ".png"; opacity: 0.7
            }
            Rectangle {
                visible: clearKey.activeFocus
                anchors.fill: parent; anchors.margins: -1; radius: 25
                color: "transparent"; border.width: 2; border.color: page.theme.accent
            }
            MouseArea { id: clearArea; anchors.fill: parent; onClicked: page.clearSearch() }
        }

        // Nothing searched: the services that are searched.
        Item {
            objectName: "search-services"
            visible: page.titles.search === "ready" && page.titles.services.length > 0
            y: 136 + page.drop; width: page.width; height: 52
            Label { x: 2; height: 14; size: 9; text: "YOUR SERVICES" }
            Row {
                y: 22; spacing: 8
                Repeater {
                    model: page.titles.services
                    delegate: Rectangle {
                        required property var modelData
                        readonly property var look: TvApps.app(modelData)
                        objectName: "service-" + modelData
                        width: 30; height: 30; radius: 9
                        color: look.bg; border.width: 1; border.color: page.hairline
                        Words { anchors.centerIn: parent; text: parent.look.mark; size: Math.max(7, Math.round(parent.look.size * 30 / 44)); wght: 700; color: parent.look.ink }
                    }
                }
            }
        }

        // A search is out: the rows drawn empty. No spinner; it ends with the answer.
        Repeater {
            model: page.titles.search === "searching" ? 3 : 0
            delegate: Rectangle {
                required property int index
                objectName: "search-skeleton-" + index
                y: 130 + page.drop + index * page.rowPitch; width: page.width; height: page.rowHeight; radius: 16
                color: page.plain; border.width: 1; border.color: page.hairline
                Rectangle { x: 8; y: 4; width: 36; height: 54; radius: 6; color: page.theme.fade(page.theme.text, 0.06) }
                Rectangle { x: 54; y: 16; width: 128; height: 10; radius: 5; color: page.theme.fade(page.theme.text, 0.08) }
                Rectangle { x: 54; y: 38; width: 74; height: 8; radius: 4; color: page.theme.fade(page.theme.text, 0.06) }
            }
        }

        // The results: every title the gateway sent, in its order, in a list that is flicked. It
        // runs from under the line to the keyboard's top edge (its bar, when lowered): five rows
        // whole and the next peeking in. A row is one button and opens its sheet. A title none of
        // the household's services has is dimmed and is not a button.
        Flickable {
            id: list
            objectName: "results"
            visible: page.titles.results.length > 0
            y: 130 + page.drop; width: page.width; height: Math.max(0, page.floor - y)
            contentWidth: width; contentHeight: Math.max(0, page.titles.results.length * page.rowPitch - (page.rowPitch - page.rowHeight))
            clip: true
            flickableDirection: Flickable.VerticalFlick
            boundsBehavior: Flickable.StopAtBounds
            interactive: contentHeight > height
            // A flick of the results puts the keyboard away: they have the page.
            onMovementStarted: page.lower()
            // Pictures are wanted for the rows in view and two beyond each end, no further.
            readonly property real nearBy: 2 * page.rowPitch
            Repeater {
                model: page.titles.results
                delegate: Rectangle {
                    id: row
                    required property var modelData
                    required property int index
                    readonly property var offers: modelData.offers ? modelData.offers : []
                    readonly property bool offered: offers.length > 0
                    readonly property bool near: y + height > list.contentY - list.nearBy && y < list.contentY + list.height + list.nearBy
                    objectName: "result-" + index
                    // Placed by its number, not by a positioner: a row is where it will be from the start.
                    y: index * page.rowPitch; width: list.width; height: page.rowHeight; radius: 16
                    color: rowArea.pressed ? page.theme.fade(page.theme.accent, 0.10) : page.plain
                    border.width: 1; border.color: rowArea.pressed ? page.theme.fade(page.theme.accent, 0.70) : page.hairline
                    activeFocusOnTab: offered
                    Accessible.role: Accessible.Button
                    Accessible.name: modelData.title + (offered ? "" : ", not on your services")
                    Keys.onSpacePressed: page.titles.show(index)
                    Keys.onReturnPressed: page.titles.show(index)
                    TvTitleArt {
                        objectName: "result-art-" + row.index
                        x: 8; y: 4; width: 36; height: 54
                        theme: page.theme; titles: page.titles; near: row.near
                        thumb: row.modelData.thumb; service: row.offered ? row.offers[0].service : ""; markSize: 30
                        opacity: row.offered ? 1 : 0.55
                    }
                    Words {
                        objectName: "result-title-" + row.index
                        x: 54; y: 9; height: 22; width: (row.offered ? marks.x : notOn.x) - 54 - 10
                        text: row.modelData.title; size: 16; wght: 500; elide: Text.ElideRight
                        opacity: row.offered ? 1 : 0.55
                    }
                    Label {
                        objectName: "result-meta-" + row.index
                        x: 54; y: 37; height: 14; size: 9
                        text: page.titles.meta(row.modelData)
                        opacity: row.offered ? 1 : 0.55
                    }
                    // The household's services that have it, in the household's order; the sheet lists all.
                    Row {
                        id: marks
                        objectName: "result-marks-" + row.index
                        visible: row.offered
                        spacing: 6
                        x: row.width - 12 - width; y: 18
                        Repeater {
                            model: row.offers.slice(0, 3)
                            delegate: Rectangle {
                                required property var modelData
                                readonly property var look: TvApps.app(modelData.service)
                                width: 26; height: 26; radius: 8
                                color: look.bg
                                border.width: 1; border.color: page.hairline
                                Words { anchors.centerIn: parent; text: parent.look.mark; size: Math.max(6, Math.round(parent.look.size * 26 / 44)); wght: 700
                                        color: parent.look.ink }
                                // An offer that opens only the app: the same amber dot as its sheet row.
                                Rectangle {
                                    objectName: "result-app-only"
                                    visible: !parent.modelData.link
                                    x: parent.width - 5; y: -3; width: 8; height: 8; radius: 4
                                    color: page.theme.amber
                                }
                            }
                        }
                    }
                    Label {
                        id: notOn
                        objectName: "result-none-" + row.index
                        visible: !row.offered
                        x: row.width - 14 - width; y: 24; height: 14; size: 8; tracking: 0.10
                        text: "NOT ON YOUR SERVICES"
                    }
                    Rectangle {
                        visible: row.activeFocus
                        anchors.fill: parent; anchors.margins: 3; radius: row.radius - 3
                        color: "transparent"; border.width: 2; border.color: page.theme.accent
                    }
                    MouseArea { id: rowArea; anchors.fill: parent; enabled: row.offered && page.titles.usable; onClicked: page.titles.show(row.index) }
                }
            }
        }
        // Where in the list the page is: a slim mark in the margin, only when there is more than fits.
        Rectangle {
            objectName: "results-scroll-track"
            visible: scrollMark.visible
            x: scrollMark.x; y: list.y; width: 3; height: list.height; radius: 1.5
            color: page.theme.fade(page.theme.text, 0.08)
        }
        Rectangle {
            id: scrollMark
            objectName: "results-scroll"
            readonly property real span: list.contentHeight - list.height
            visible: list.visible && span > 0 && list.height >= 48
            x: page.width + 7; width: 3; radius: 1.5
            height: Math.max(24, list.height * list.height / Math.max(1, list.contentHeight))
            y: list.y + (list.height - height) * Math.max(0, Math.min(1, span > 0 ? list.contentY / span : 0))
            color: page.theme.fade(page.theme.text, 0.34)
        }
        // A new answer starts at its top.
        Connections { target: page.titles; function onResultsChanged() { list.contentY = 0 } }
    }

    function raise() { if (keyboard !== null && titles.usable) keyboard.open = true }
    function lower() { if (keyboard !== null && keyboard.open) keyboard.open = false }
    function clearSearch() {
        if (!titles.clear()) return
        if (keyboard !== null) { keyboard.text = ""; if (titles.usable) keyboard.open = true }
    }

    // ---- RECENTS ----------------------------------------------------------------------------------
    // Pins first (the TV's hand-written pins, tv-app-v1, then titles that are kept), then the
    // rest as the gateway orders them: newest first.
    readonly property var tiles: {
        var out = [], tv = titles.television
        if (tv !== null && tv.pins) for (var p = 0; p < tv.pins.length; ++p)
            out.push({ kind: "pin", key: "pin-" + tv.pins[p].app + "-" + p, app: String(tv.pins[p].app), title: String(tv.pins[p].label) })
        for (var pass = 0; pass < 2; ++pass) for (var i = 0; i < titles.recent.length; ++i) {
            var r = titles.recent[i]
            if ((r.keep === true) !== (pass === 0)) continue
            out.push({ kind: "title", key: "recent-" + r.ref, ref: String(r.ref), app: String(r.service), title: String(r.title),
                       thumb: r.thumb ? String(r.thumb) : "", meta: titles.meta(r), at: String(r.at), keep: r.keep === true })
        }
        return out
    }
    // The title whose tile shows REMOVE (press and hold), or "". Put away by a tap anywhere
    // else, by leaving the tab or the page, and when it leaves the list.
    property string asking: ""
    property point askingAt: Qt.point(0, 0)
    onVisibleChanged: if (!visible) asking = ""
    onOnSearchChanged: asking = ""
    onTilesChanged: {
        if (asking === "") return
        for (var i = 0; i < tiles.length; ++i) if (tiles[i].kind === "title" && tiles[i].ref === asking) return
        asking = ""
    }

    Item {
        objectName: "recents-tab"
        visible: !page.onSearch
        anchors.fill: parent
        opacity: page.titles.usable ? 1 : 0.5

        // Whose list it is: this room's TV, and nothing of any other room.
        Row {
            objectName: "recents-heading"
            x: 2; y: 68 + page.drop; height: 14
            Label { height: 14; size: 9; text: page.tvName; color: page.theme.accent2 }
            Label { height: 14; size: 9; text: (page.tvName !== "" ? " · " : "") + "OPENED FROM THIS ROOM" }
        }
        // Nothing yet: said plainly, once.
        Label {
            objectName: "recents-empty"
            visible: page.tiles.length === 0
            x: 2; y: 104 + page.drop; height: 16; size: 10
            text: "TITLES YOU OPEN SHOW UP HERE"
        }

        // Two rows show whole and the next peeks in: more is a flick away. Wider than the page
        // by the ring and the corner mark, which stand a little outside their tile.
        Flickable {
            id: scroller
            objectName: "recents"
            x: -8; y: 94 + page.drop; width: page.width + 16; height: page.height - 94 - page.drop
            contentWidth: width; contentHeight: grid.height + 10
            clip: true
            flickableDirection: Flickable.VerticalFlick
            boundsBehavior: Flickable.StopAtBounds
            interactive: contentHeight > height
            Grid {
                id: grid
                x: 8; y: 4; columns: 3; columnSpacing: 16; rowSpacing: 14
                Repeater {
                    model: page.tiles
                    delegate: Item {
                        id: tile
                        required property var modelData
                        readonly property bool isTitle: modelData.kind === "title"
                        readonly property bool here: isTitle && page.titles.opened !== null && page.titles.opened.ref === modelData.ref
                        // A tap is sent whatever the TV's on / off label says: the gateway asks the
                        // TV itself. Only the hold keeps a title back (the notice says why); a
                        // pinned app is a key of the remote and is not held.
                        readonly property bool sendable: page.titles.usable && !(isTitle && page.titles.held)
                        objectName: modelData.key
                        width: (page.width - 32) / 3; height: 184
                        opacity: sendable || !page.titles.usable ? 1 : 0.5
                        activeFocusOnTab: true
                        Accessible.role: Accessible.Button
                        Accessible.name: modelData.title + ", " + TvApps.app(modelData.app).name + (isTitle ? "" : ", pinned")
                        function go() { if (isTitle) page.titles.reopen(modelData.ref); else page.titles.openApp(modelData.app) }
                        Keys.onSpacePressed: go()
                        Keys.onReturnPressed: go()
                        // The title that was opened from here carries the accent.
                        Rectangle {
                            objectName: "here-" + tile.modelData.key
                            visible: tile.here
                            x: -3; y: -3; width: tile.width + 6; height: 138; radius: 11
                            color: "transparent"; border.width: 2; border.color: page.theme.accent
                        }
                        TvTitleArt {
                            objectName: "art-" + tile.modelData.key
                            width: tile.width; height: 132; radius: 9
                            theme: page.theme; titles: page.titles
                            thumb: tile.isTitle ? tile.modelData.thumb : null; service: tile.modelData.app
                            markSize: 48; badge: true
                        }
                        Words {
                            objectName: "name-" + tile.modelData.key
                            y: 138; width: tile.width; height: 18
                            text: tile.modelData.title; size: 13; wght: 500; elide: Text.ElideRight
                        }
                        Label {
                            objectName: "meta-" + tile.modelData.key
                            y: 158; width: tile.width; height: 11; size: 8; tracking: 0.06; elide: Text.ElideRight
                            text: tile.isTitle ? tile.modelData.meta : "PINNED"
                            color: tile.isTitle ? page.theme.textMuted : page.theme.accent2
                        }
                        Label {
                            objectName: "when-" + tile.modelData.key
                            y: 170; width: tile.width; height: 11; size: 8; tracking: 0.06; elide: Text.ElideRight
                            text: tile.here ? "OPENED HERE" : tile.isTitle ? page.titles.ago(tile.modelData.at) : TvApps.app(tile.modelData.app).label
                            color: tile.here ? page.theme.accent : page.theme.textMuted
                        }
                        Rectangle {
                            visible: tile.activeFocus
                            x: -3; y: -3; width: tile.width + 6; height: tile.height + 6; radius: 12
                            color: "transparent"; border.width: 2; border.color: page.theme.accent
                        }
                        MouseArea {
                            anchors.fill: parent
                            enabled: tile.sendable || (tile.isTitle && page.titles.usable)
                            pressAndHoldInterval: 600
                            onClicked: if (tile.sendable) tile.go()
                            // Press and hold a title: REMOVE. Pins are written on the gateway and stay.
                            onPressAndHold: if (tile.isTitle && page.titles.usable) {
                                page.askingAt = tile.mapToItem(page, 0, 0)
                                page.asking = tile.modelData.ref
                            }
                        }
                    }
                }
            }
        }
    }

    // While a tile asks, a tap anywhere else on the page puts it away and does nothing more.
    MouseArea {
        objectName: "remove-away"
        visible: page.asking !== ""
        anchors.fill: parent; z: 5
        onClicked: page.asking = ""
    }
    // REMOVE, over the tile's picture and its corner mark. No KEEP: tapping away keeps it.
    Rectangle {
        objectName: "remove-card"
        visible: page.asking !== ""
        z: 6
        x: page.askingAt.x - 6; y: page.askingAt.y - 6; width: (page.width - 32) / 3 + 12; height: 144; radius: 13
        color: page.ground; border.width: 1; border.color: page.theme.fade(page.theme.text, 0.16)
        MouseArea { anchors.fill: parent }          // the card itself is not "away"
        Rectangle {
            id: removeKey
            objectName: "remove-key"
            anchors.centerIn: parent; width: parent.width - 20; height: 48; radius: 14
            color: page.theme.fade(page.theme.red, removeArea.pressed ? 1 : 0.85)
            activeFocusOnTab: visible
            Accessible.role: Accessible.Button; Accessible.name: "Remove from recents"
            function fire() { page.titles.remove(page.asking); page.asking = "" }
            Keys.onSpacePressed: fire()
            Keys.onReturnPressed: fire()
            Label { anchors.centerIn: parent; text: "REMOVE"; size: 10; tracking: 0.10; color: page.theme.text }
            MouseArea { id: removeArea; anchors.fill: parent; onClicked: removeKey.fire() }
        }
    }
}
