import QtQuick
import "frame"
// The TV keyboard, one file for every surface. Contract:
// protocol/tv-text-v1.md.
//
// A slider 324 tall at the bottom of its parent. You type into a line on the tablet. With LIVE
// on (the default: the TV's text command replaces what its box holds, so the
// box follows the line), the whole line is handed to the pack (`sendText`) 400 ms after the last
// key, one at a time. SEND sends the line if the TV does not have it yet and, once that is
// answered `sent`, asks for the end of the input (`endText`: the TV closes its keyboard and runs
// the search). With LIVE off, nothing goes until SEND. Nothing is sent while the tablet is
// offline or the TV is off, nothing is sent twice, and the line is never stored.
//
// Sending never waits for the TV to say its own keyboard is up (`field`): some TVs and apps never
// say. The gateway opens its connection on demand, so the link's state is shown, not obeyed.
// "NO TEXT BOX ON TV" (the TV closed its keyboard) is a soft hint in the muted colour.
//
// Placed by the shared frame (frame/SurfaceFrame.qml) over every pack's TV page; raised only by
// the remote's KEYBOARD key (TvRemote.qml), which exists only where the tv-text capability is
// advertised and the TV is reported. The binding's side: presenters/TvTextPresenter.qml.
//
// `mode: "find"` is the same keys for the Search page (tv-titles-v1), always present
// there above the navigation, and it opens by itself. There it edits the search line, which
// the page draws: the slider has no line of its own, only a bar that stays in view when it is
// lowered (`rest`) and raises it on a tap or a drag up. Its send key reads FIND and asks for one
// search (`find`); there is no LIVE key, and nothing typed there goes to the TV. It works with
// the TV off: a search asks the catalogue, not the TV.
Item {
    id: kb
    property var theme                     // the pack's Tokens
    property color sheet: theme && theme.icons === "dark" ? "#FFFFFF" : "#121016"
    property bool open: false
    property string mode: "text"           // text: types into the TV | find: edits the Search page's line
    readonly property bool finding: mode === "find"
    // Where its lower edge sits (the frame docks the find keyboard above the navigation, in an
    // item that ends there and clips it) and how much of it stays in view when lowered.
    property real base: parent ? parent.height : 640
    property real rest: 0
    property bool searching: false         // find: a search is out, FIND waits
    // find: what the send key says and the fewest characters it takes (the messages: SEND, 1).
    property string findWord: "FIND"
    property int findLeast: 2
    // From the binding (tv-text-v1) and the TV's presenter.
    property string link: "closed"         // closed | connecting | pairing | open | refused | unavailable
    property var field: null               // the TV's own keyboard: true | false | null (not said)
    property string power: "unknown"       // TvPresenter.power: on | off | unknown
    property bool online: true             // TvPresenter.usable: the gateway session is live

    // The line and its keys.
    property string text: ""
    property int most: 200                 // UTF-16 units, as the contract counts (a QML string's length)
    property string page: "letters"        // letters | symbols
    property bool shift: false
    property bool live: true
    property int liveMs: 400
    property int sentMs: 2000

    // What is out: "" | "send" | "end". One at a time.
    property string pending: ""
    property bool ending: false            // SEND asked for the end after the send's answer
    property string status: ""             // "" | sent | unknown | not-sent
    property string liveSent: ""           // in LIVE, the line the TV has

    signal sendText(string text)
    signal endText()
    signal hideRequested()
    signal raiseRequested()
    signal find(string text)               // find: FIND was tapped, with the line as typed

    readonly property bool dark: !(theme && theme.icons === "dark")
    readonly property color ink: dark ? sheet : "#FFFFFF"           // on the accent (SEND)
    readonly property color keyFill: theme.fade(theme.text, dark ? 0.06 : 0.035)
    readonly property color keyLine: theme.fade(theme.text, dark ? 0.14 : 0.12)
    // Never held back by the TV's row: the person can see the TV.
    readonly property bool canType: online
    // SEND: a line to send, and nothing waiting but (in LIVE) a line already on its way.
    // FIND: two characters or more, and no search out.
    readonly property bool canSend: finding ? canType && !searching && text.trim().length >= findLeast
                                            : canType && text.length > 0 && !ending && (pending === "" || (live && pending === "send"))

    // SEND's request is out (a LIVE line on its way while typing is not shown as sending).
    readonly property bool busy: pending === "end" || (pending === "send" && (ending || !live))

    // The word at the right of the line (README, States).
    readonly property var word: {
        if (!online) return ["", "muted"]
        if (busy) return ["SENDING", "muted"]
        if (status === "sent") return ["SENT", "accent"]
        if (status === "unknown") return ["NOT CONFIRMED", "amber"]
        if (status === "not-sent") return ["NOT SENT", "amber"]
        if (link === "connecting") return ["CONNECTING", "muted"]
        if (link === "pairing") return ["ALLOW ON TV", "amber"]
        if (link === "refused") return ["NOT ALLOWED ON TV", "amber"]
        if (link === "unavailable") return ["TV NOT ANSWERING", "amber"]
        if (link === "open" && field === true) return ["TV READY", "accent"]
        if (link === "open" && field === false) return ["NO TEXT BOX ON TV", "muted"]
        return ["", "muted"]
    }

    width: parent ? parent.width : 400
    height: finding ? 300 : 324
    y: open ? base - height : base - rest
    visible: open || slide.running || rest > 0
    Behavior on y { NumberAnimation { id: slide; duration: kb.theme.motionMs; easing.type: Easing.OutCubic } }

    // -- what the keys do ----------------------------------------------------------------------
    function fresh() { if (status !== "") { status = ""; shown.stop() } }
    function insert(ch) {
        if (!canType) return false
        var c = shift && page === "letters" ? ch.toUpperCase() : ch
        if (text.length + c.length > most) return false
        text += c
        shift = false
        fresh()
        if (live && !finding) liveTimer.restart()
        return true
    }
    function backspace() {
        if (!canType || text.length === 0) return
        var cut = 1
        var last = text.charCodeAt(text.length - 1)
        if (last >= 0xDC00 && last <= 0xDFFF && text.length > 1) cut = 2      // a whole emoji
        text = text.slice(0, text.length - cut)
        fresh()
        if (live && !finding) liveTimer.restart()
    }
    function clearLine() {
        if (!canType) return
        text = ""
        fresh()
    }
    // SEND: the line (unless the TV has it already), then the end of the input.
    function submit() {
        if (!canSend) return false
        if (finding) { find(text); return true }      // one search; the page lowers the slider
        status = ""
        liveTimer.stop()
        if (pending === "send") { ending = true; return true }    // LIVE: the end follows its answer
        if (live && text === liveSent) {
            pending = "end"; ending = false
            endText()
            return true
        }
        pending = "send"; ending = true
        if (live) liveSent = text
        sendText(text)
        return true
    }
    function liveSend() {
        if (finding || !live || !canType || pending !== "" || text.length === 0 || text === liveSent) return
        pending = "send"; ending = false
        liveSent = text
        sendText(text)
    }
    Timer { id: liveTimer; interval: kb.liveMs; onTriggered: kb.liveSend() }
    Timer { id: shown; interval: kb.sentMs; onTriggered: if (kb.status === "sent") kb.status = "" }

    // The one result for what is out (tv_text_result). Never answered by sending again.
    function answer(outcome) {
        if (pending === "") return
        var was = pending
        pending = ""
        if (outcome !== "sent") {
            ending = false
            if (was === "send" && live) liveSent = ""
            status = outcome === "unknown" ? "unknown" : "not-sent"
            return
        }
        if (was === "send" && ending) {
            if (live && text !== "" && text !== liveSent) {   // typed on while it was out: that line first
                pending = "send"; liveSent = text
                sendText(text)
                return
            }
            pending = "end"; ending = false
            endText()
            return
        }
        if (was === "send") {                       // LIVE: the next line, if it moved on
            if (text !== liveSent) liveTimer.restart()
            return
        }
        // The end, answered: done.
        status = "sent"
        text = ""
        liveSent = ""
        shown.restart()
    }

    onLiveChanged: { liveSent = ""; liveTimer.stop() }
    onOpenChanged: if (!open) { shift = false; liveTimer.stop() }

    // -- the slider ------------------------------------------------------------------------------
    component Label: FrameMono { theme: kb.theme; tracking: 0.12 }
    component Words: FrameText { theme: kb.theme }

    // Nothing under the slider is reachable through it.
    MouseArea { anchors.fill: parent; preventStealing: true }
    Rectangle {
        anchors.fill: parent; anchors.bottomMargin: -24; radius: 22
        color: kb.sheet
        border.width: 1; border.color: kb.dark ? kb.theme.fade(kb.theme.accent, 0.28) : kb.keyLine
    }

    // The grip: a drag down past 60 px hides it.
    Item {
        objectName: "kb-grip"
        visible: !kb.finding
        width: parent.width; height: 14
        Rectangle { x: (parent.width - 36) / 2; y: 6; width: 36; height: 4; radius: 2; color: kb.theme.fade(kb.theme.text, 0.22) }
        MouseArea {
            anchors.fill: parent; anchors.bottomMargin: -10
            property real from: 0
            onPressed: (m) => from = m.y
            onReleased: (m) => { if (m.y - from > 60) kb.hideRequested() }
        }
    }
    // Find: the bar that stays in view above the navigation. A tap raises or lowers the slider;
    // so does a drag up or down.
    Item {
        id: bar
        objectName: "kb-bar"
        visible: kb.finding
        width: parent.width; height: 48
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button; Accessible.name: kb.open ? "Hide keyboard" : "Keyboard"
        function toggle() { if (kb.open) kb.hideRequested(); else kb.raiseRequested() }
        Keys.onSpacePressed: toggle()
        Keys.onReturnPressed: toggle()
        Rectangle { x: (parent.width - 36) / 2; y: 6; width: 36; height: 4; radius: 2; color: kb.theme.fade(kb.theme.text, 0.22) }
        Image {
            x: 22; y: 17; width: 22; height: 22
            source: "assets/keyboard" + (kb.theme.icons === "dark" ? "-dark" : "") + ".png"
            opacity: (kb.theme.icons === "dark" ? 0.85 : 0.9) * (kb.canType ? 1 : 0.45)
        }
        Label { x: 54; y: 14; height: 28; size: 10; text: "KEYBOARD"; color: kb.open ? kb.theme.textMuted : kb.theme.text; opacity: kb.canType ? 1 : 0.45 }
        // A drawn chevron: up while lowered, down while raised.
        Item {
            x: parent.width - 22 - 24; y: 16; width: 24; height: 24
            rotation: kb.open ? 0 : 180
            Rectangle { x: 3; y: 11; width: 12; height: 2; radius: 1; rotation: 40; color: kb.theme.fade(kb.theme.text, 0.7); antialiasing: true }
            Rectangle { x: 10; y: 11; width: 12; height: 2; radius: 1; rotation: -40; color: kb.theme.fade(kb.theme.text, 0.7); antialiasing: true }
        }
        Rectangle {
            visible: bar.activeFocus
            anchors.fill: parent; anchors.margins: 3; radius: 14
            color: "transparent"; border.width: 2; border.color: kb.theme.accent
        }
        MouseArea {
            anchors.fill: parent
            property real from: 0
            onPressed: (m) => from = m.y
            onReleased: (m) => {
                var moved = m.y - from
                if (moved > 30) { if (kb.open) kb.hideRequested() }
                else if (moved < -30) { if (!kb.open) kb.raiseRequested() }
                else bar.toggle()
            }
        }
    }

    // The line, with its state word.
    Rectangle {
        id: line
        objectName: "kb-line"
        visible: !kb.finding
        x: 12; y: 16; width: parent.width - 76; height: 48; radius: 14
        color: kb.keyFill; border.width: 1; border.color: kb.keyLine
        clip: true
        Accessible.role: Accessible.EditableText; Accessible.name: kb.text !== "" ? kb.text : "Type for the TV"
        Words {
            id: typed
            objectName: "kb-text"
            x: 14; height: parent.height
            width: Math.min(implicitWidth, parent.width - 28 - stateWord.width)
            elide: Text.ElideLeft
            size: 20; wght: kb.text !== "" ? 400 : 300
            opacity: kb.busy ? 0.5 : 1
            color: kb.text !== "" ? kb.theme.text : kb.theme.fade(kb.theme.text, 0.38)
            text: kb.text !== "" ? kb.text : "Type for the TV"
        }
        Rectangle {
            objectName: "kb-caret"
            visible: kb.canType && !kb.busy
            x: kb.text !== "" ? typed.x + typed.width + 2 : 13; y: 12; width: 2; height: 24
            color: kb.theme.accent
        }
        Label {
            id: stateWord
            objectName: "kb-state"
            anchors.right: parent.right; anchors.rightMargin: 12; height: parent.height
            size: 9
            text: kb.word[0]
            color: kb.word[1] === "accent" ? kb.theme.accent : kb.word[1] === "amber" ? kb.theme.amber : kb.theme.textMuted
        }
    }
    // HIDE.
    Item {
        objectName: "kb-hide"
        visible: !kb.finding
        x: parent.width - 56; y: 16; width: 48; height: 48
        activeFocusOnTab: visible
        Accessible.role: Accessible.Button; Accessible.name: "Hide keyboard"
        Keys.onSpacePressed: kb.hideRequested()
        Keys.onReturnPressed: kb.hideRequested()
        // A drawn chevron until the shared icon exists.
        Rectangle { x: 15; y: 22; width: 12; height: 2; radius: 1; rotation: 40; color: kb.theme.fade(kb.theme.text, 0.7); antialiasing: true }
        Rectangle { x: 22; y: 22; width: 12; height: 2; radius: 1; rotation: -40; color: kb.theme.fade(kb.theme.text, 0.7); antialiasing: true }
        Rectangle {
            visible: parent.activeFocus
            anchors.fill: parent; anchors.margins: 2; radius: 22
            color: "transparent"; border.width: 2; border.color: kb.theme.accent
        }
        MouseArea { anchors.fill: parent; onClicked: kb.hideRequested() }
    }

    // One key. `label` is drawn; `kind` says what it does.
    component Key: Rectangle {
        id: key
        property string label: ""
        property string kind: "char"        // char | shift | delete | page | live | space | send
        property string value: label
        property bool mono: false
        property bool lit: false
        // The touch area reaches into the gaps around it, so no tap falls between keys.
        property real reach: 2
        height: 52; radius: 10
        color: kind === "send" ? kb.theme.accent : lit ? kb.theme.fade(kb.theme.accent, 0.14) : kb.keyFill
        border.width: 1
        border.color: kind === "send" ? kb.theme.accent : lit ? kb.theme.fade(kb.theme.accent, 0.6) : kb.keyLine
        opacity: kind === "send" ? (kb.canSend ? 1 : 0.4) : kb.canType ? 1 : 0.45
        activeFocusOnTab: true
        Accessible.role: Accessible.Button
        Accessible.name: kind === "char" ? value : label
        Rectangle {
            visible: area.pressed
            anchors.fill: parent; radius: parent.radius
            color: kb.theme.fade(kb.theme.accent, 0.22)
        }
        Rectangle {
            visible: key.activeFocus
            anchors.fill: parent; anchors.margins: -3; radius: key.radius + 3
            color: "transparent"; border.width: 2; border.color: kb.theme.accent
        }
        Words {
            visible: !key.mono
            anchors.centerIn: parent
            text: key.kind === "char" && kb.shift && kb.page === "letters" ? key.label.toUpperCase() : key.label
            size: 20; wght: 400
        }
        Label {
            visible: key.mono
            anchors.centerIn: parent
            text: key.label; size: 10
            color: key.kind === "send" ? kb.ink : key.lit ? kb.theme.accent : kb.theme.text
            font.bold: key.kind === "send"
        }
        function fire() {
            if (kind === "char") kb.insert(value)
            else if (kind === "space") kb.insert(" ")
            else if (kind === "delete") kb.backspace()
            else if (kind === "shift") { if (kb.canType) kb.shift = !kb.shift }
            else if (kind === "page") kb.page = kb.page === "letters" ? "symbols" : "letters"
            else if (kind === "live") kb.live = !kb.live
            else if (kind === "send") kb.submit()
        }
        Keys.onSpacePressed: fire()
        Keys.onReturnPressed: fire()
        MouseArea {
            id: area
            anchors.fill: parent; anchors.margins: -key.reach
            pressAndHoldInterval: 500
            onClicked: key.fire()
            onPressAndHold: { if (key.kind === "delete") kb.clearLine(); else key.fire() }
        }
    }

    // The keys: 35 wide on a 39 pitch, rows 60 apart (README, Layout).
    readonly property var rows: page === "letters"
        ? ["qwertyuiop", "asdfghjkl", "zxcvbnm"]
        : ["1234567890", "-/:;()&@\"", ".,?!'#%"]
    readonly property real pitch: 39
    readonly property real keyWidth: 35
    readonly property real inset: (width - (10 * keyWidth + 9 * 4)) / 2
    readonly property real side: (width - 2 * inset - 7 * pitch - 4) / 2

    Item {
        objectName: "kb-keys"
        y: kb.finding ? 50 : 74; width: parent.width; height: 232
        Repeater {
            model: kb.rows[0].length
            delegate: Key {
                required property int index
                objectName: "kb-key-" + kb.rows[0].charAt(index)
                x: kb.inset + index * kb.pitch; width: kb.keyWidth
                label: kb.rows[0].charAt(index)
            }
        }
        Repeater {
            model: kb.rows[1].length
            delegate: Key {
                required property int index
                objectName: "kb-key-" + kb.rows[1].charAt(index)
                x: kb.inset + kb.pitch / 2 + index * kb.pitch; y: 60; width: kb.keyWidth
                label: kb.rows[1].charAt(index)
            }
        }
        Key {
            objectName: kb.page === "letters" ? "kb-shift" : "kb-key-+"
            x: kb.inset; y: 120; width: kb.side
            kind: kb.page === "letters" ? "shift" : "char"
            label: kb.page === "letters" ? "SHIFT" : "+"
            mono: kb.page === "letters"
            lit: kb.page === "letters" && kb.shift
        }
        Repeater {
            model: kb.rows[2].length
            delegate: Key {
                required property int index
                objectName: "kb-key-" + kb.rows[2].charAt(index)
                x: kb.inset + kb.side + 4 + index * kb.pitch; y: 120; width: kb.keyWidth
                label: kb.rows[2].charAt(index)
            }
        }
        Key {
            objectName: "kb-delete"
            x: kb.width - kb.inset - kb.side; y: 120; width: kb.side
            kind: "delete"; label: "DEL"; mono: true
            Accessible.name: "Delete"
        }
        Key {
            objectName: "kb-page"
            x: kb.inset; y: 180; width: 56
            kind: "page"; label: kb.page === "letters" ? "123" : "ABC"; mono: true
        }
        Key {
            objectName: "kb-live"
            visible: !kb.finding                     // find: nothing goes anywhere until FIND
            x: kb.inset + 60; y: 180; width: 56
            kind: "live"; label: "LIVE"; mono: true; lit: kb.live
        }
        Key {
            objectName: "kb-space"
            x: kb.inset + (kb.finding ? 60 : 120); y: 180; width: kb.width - 2 * kb.inset - (kb.finding ? 60 : 120) - 100
            kind: "space"; label: ""
            Accessible.name: "Space"
        }
        Key {
            objectName: "kb-send"
            x: kb.width - kb.inset - 96; y: 180; width: 96
            kind: "send"; label: kb.finding ? kb.findWord : "SEND"; mono: true
        }
    }
}
