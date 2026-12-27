import QtQuick
import "../../presenters"
import ".."
import "."
// The shell every room's surface is: a
// pack's Surface.qml is `SurfaceFrame { ... }` and gives only its room. The frame owns, the same
// way for every room:
//
//   presenters  connection, power phase, wake, battery, clock and the doorbell (with its call):
//               `connection`, `power`, `wake`, `cellState`, `clock`, `doorbell`
//   top bar     the mark, the system group (bolt, battery, settings gear) and the link badge
//   navigation  the line and the page names at `navTop`; `tab` and `settingsOpen`
//   sheet       Display settings behind the gear
//   loaders     the idle screen (the pack's `idleScreen`), the wake screen (`wakeScreen`), the
//               doorbell's person pill, ring card and call, and the wake shield
//   keyboard    the TV keyboard slider (TvKeyboard.qml) and its presenter (`typing`), for a pack
//               that gives its TV (`television`); its remote's KEYBOARD key calls raiseKeyboard()
//   titles      the TV's titles (tv-titles-v1): their presenter (`titles`), the Search page's
//               keyboard docked above the navigation (`findKeyboard`) and the title sheet, for a
//               pack that gives its TV and has a page named `searchTab`
//
// Z-order, bottom to top, for every room: background, the pack's pages (in the order the pack
// declares them), the navigation (z 0); the TV keyboard and the Search page's keyboard (4); the
// title sheet (4.5); the Display sheet (5); the top bar and the doorbell pill
// (6); the scene-save sheet (7); the idle and wake screens (10); the ring card (10.5); the call (10.6); the wake shield
// (11). The doorbell's layers are in every room and appear only once the doorbell capability
// reports an event, so a room whose tablet does not advertise the doorbell shows nothing of it.
//
// What a pack gives: `theme` (its Tokens), `assets` (Qt.resolvedUrl("assets/"), resolved in the
// pack so the frame finds the pack's art), `backdrop`, `tabs`, `defaultTab`, `caps` (its
// Capabilities), `surfaceName`, `idleScreen` and `wakeScreen` (Components), and its pages as the
// frame's children. The looks that differ between rooms are options with the room's values:
// `background` (an image; none: the backdrop colour), the badge (`badge.liveColor`,
// `badge.offlineColor`, `badge.tracking`, `badge.text`), the navigation (`navTop`, `navLine`,
// `navInset`, `navItemHeight`, `navTracking`, `navIdleColor`), the sheet (`sheetBackground`,
// `sheetMargin`), the doorbell's colours (`doorbellPanel`, `doorbellLine`, ...; defaults that
// suit a pack without them) and the keyboard's sheet colour (`keyboardSheet`). No layering is an option: the order above is the same in every room.
Item {
    id: frame

    // ---- what the pack gives ----------------------------------------------------------------
    property var theme                      // the pack's Tokens
    property url assets                     // the pack's assets/ directory
    property color backdrop: "black"        // behind everything; Main.qml colours the window with it
    property url background: ""             // a full-screen image; none: the backdrop colour
    property var tabs: []
    property string defaultTab: "lights"
    property var caps: null                 // the pack's Capabilities (brightness, fixtures)
    property string surfaceName: ""         // the Display sheet's "assigned surface"
    property Component idleScreen: null
    property Component wakeScreen: null
    // Controls on the idle screen itself (the kitchen's strips; none: every touch only wakes the
    // tablet): the idle screen says `held` while one is pressed, and `idleControls(x, y)` says whether a point is on one of them; those touches pass the
    // shield while the panel is dimmed, never while it is dark. The tablet then wakes on
    // `idleTab`, which must have the same controls in the same places.
    property var idleControls: null
    property string idleTab: ""
    // The top bar and the mark in it: a pack with pages that fill the screen hides the bar there,
    // and one with a face of its own draws that instead of the Rupert mark.
    property bool barShown: true
    property bool markShown: true
    // The TV keyboard (tv-text-v1): the pack's TvPresenter, the tab that shows its remote and the
    // slider's colour (the TV page's own).
    property var television: null
    property string tvTab: "tv"
    property color keyboardSheet: theme && theme.icons === "dark" ? "#FFFFFF" : "#121016"
    // The TV's titles (tv-titles-v1): the tab that shows the Search page (system/TvSearch.qml)
    // and the TV's name on it ("BEDROOM TV"). A pack without that tab shows nothing of them.
    property string searchTab: "search"
    property string tvName: ""
    // The pack's pages and its own presenters.
    default property alias pages: pageLayer.data

    // Navigation (FrameNav's defaults unless the pack says otherwise).
    property real navTop: 569
    property color navLine: theme ? theme.fade(theme.text, 0.08) : "transparent"
    property real navInset: 12
    property real navItemHeight: 56
    property real navTracking: 0.18
    property color navIdleColor: theme ? theme.fade(theme.text, 0.55) : "transparent"
    // The Display sheet.
    property url sheetBackground: ""
    property color sheetBackdrop: backdrop
    property int sheetMargin: 22
    // The doorbell's pill, card and the card's link word, in the pack's colours where its Tokens
    // name them (surface, border), otherwise the backdrop and a faint line of its text colour.
    property color doorbellBackdrop: backdrop
    property color doorbellPanel: theme && theme.surface !== undefined ? theme.surface : backdrop
    property color doorbellLine: theme && theme.border !== undefined ? theme.border : (theme ? theme.fade(theme.text, 0.16) : "transparent")
    property color doorbellLive: linkBadge.liveColor
    property color doorbellSyncing: linkBadge.syncingColor
    property color doorbellOffline: linkBadge.offlineColor
    // The scene-save sheet's colours (runtime/system/SaveSheet.qml): the pack's where its Tokens name them.
    property color saveCard: theme && theme.surface !== undefined ? theme.surface : backdrop
    property color saveYes: theme ? theme.text : "transparent"
    property color saveYesText: saveCard
    property color saveVeil: Qt.rgba(0.07, 0.07, 0.09, 0.38)
    property color saveEdge: Qt.darker(saveCard, 1.06)
    property color saveEyebrow: theme ? theme.accent : "transparent"
    property color saveLine: theme ? theme.fade(theme.text, 0.18) : "transparent"

    // ---- what the frame gives ---------------------------------------------------------------
    readonly property alias connection: linkState
    readonly property alias power: panel
    readonly property alias wake: wakeState
    readonly property alias cellState: cell
    readonly property alias clock: wallClock
    readonly property alias doorbell: bell
    readonly property alias badge: linkBadge
    readonly property alias systemStatus: systemGroup
    readonly property alias typing: tvTyping
    readonly property alias keyboard: tvKeyboard
    readonly property alias titles: tvTitles
    readonly property alias weather: outdoors
    readonly property alias findKeyboard: searchKeyboard
    readonly property alias tvHold: tvHold
    readonly property alias saveSheet: sceneSave
    // Simulator and tests only: device builds contain no `fixtures` object.
    readonly property var fx: (typeof fixtures !== "undefined") ? fixtures : null
    property string tab: fx !== null && tabs.indexOf(fx.tab) >= 0 ? fx.tab : defaultTab
    // Display settings sit behind the gear in the top bar.
    property bool settingsOpen: fx !== null && fx.tab === "display"

    // Presenter ids must not share a name with the properties they are passed to: inside a
    // Loader's component the object's own, still unset, property would shadow the outer id.
    ConnectionPresenter { id: linkState }
    PowerPresenter { id: panel }
    WakePresenter { id: wakeState; link: linkState.state; covered: panel.covered }
    BatteryPresenter { id: cell }
    ClockPresenter { id: wallClock }
    // The weather from RupertHome (home-data-v1): only where the gateway has sent it.
    WeatherPresenter { id: outdoors; clock: wallClock }
    // The front door (protocol/doorbell-v1.md): a ring card and a person pill, only once the
    // doorbell capability sends an event.
    DoorbellPresenter { id: bell }
    // Typing into the TV: only where the runtime advertises tv-text and the TV is reported.
    TvTextPresenter { id: tvTyping; tvId: frame.television ? frame.television.tvId : ""; link: linkState.state; television: frame.television }
    // Finding a title and opening it on the TV: only where the runtime advertises tv-titles and
    // the gateway has sent this TV's titles.
    TvTitlesPresenter { id: tvTitles; tvId: frame.television ? frame.television.tvId : ""; link: linkState.state; television: frame.television; clock: wallClock }
    // While this tablet is the TV's remote it stays in its idle screen: never dark, never asleep.
    TvHoldPresenter { id: tvHold; television: frame.television; titles: tvTitles; typing: tvTyping }

    // ---- z 0: background, pages, navigation -------------------------------------------------
    Rectangle { anchors.fill: parent; color: frame.backdrop; visible: frame.background == "" }
    Image { anchors.fill: parent; source: frame.background; visible: frame.background != "" }
    Item { id: pageLayer; anchors.fill: parent }
    Rectangle { y: frame.navTop; width: parent.width; height: 1; color: frame.navLine }
    FrameNav {
        y: frame.navTop + 5; span: frame.width
        theme: frame.theme; tabs: frame.tabs; current: frame.tab
        inset: frame.navInset; itemHeight: frame.navItemHeight; tracking: frame.navTracking; idleColor: frame.navIdleColor
        onPicked: (page) => {
            if (page === frame.searchTab && frame.tab !== page && tvTitles.present) tvTitles.arrive()
            if (page === frame.searchTab || page === frame.tvTab) tvHold.used()
            frame.settingsOpen = false; frame.tab = page
        }
    }

    // ---- z 6: the top bar ---------------------------------------------------------------------
    FrameMark { theme: frame.theme; x: frame.theme.margin; y: 18; z: 6; visible: frame.barShown && frame.markShown }
    // Bolt, battery and settings gear: the shared system controls, left of the link badge.
    SystemStatus {
        id: systemGroup
        objectName: "system-status"
        z: 6; visible: frame.barShown
        anchors.right: linkBadge.left; anchors.rightMargin: 6; y: 18
        theme: frame.theme; battery: cell; open: frame.settingsOpen
        onToggled: frame.settingsOpen = !frame.settingsOpen
    }
    LinkBadge {
        id: linkBadge
        z: 6; visible: frame.barShown
        anchors.right: parent.right; anchors.rightMargin: frame.theme.margin; y: 18
        theme: frame.theme; link: linkState; assets: frame.assets
    }

    // ---- z 4: the TV keyboard, over the TV page and the navigation -----------------------------
    // Raised only by the remote's KEYBOARD key. Raising it tells the gateway
    // the keyboard is open (it connects to the TV); HIDE or a drag down only lowers the slider,
    // and the key keeps a dot while the connection is held. Leaving the TV page, opening settings,
    // the panel dimming or the session ending lowers it and tells the gateway it is done.
    readonly property bool keyboardUsable: tvTyping.present && frame.tab === frame.tvTab && !frame.settingsOpen && !panel.covered && linkState.state === "live"
    onKeyboardUsableChanged: if (!keyboardUsable) lowerKeyboard()
    function raiseKeyboard() {
        if (!keyboardUsable) return false
        tvKeyboard.open = true
        tvTyping.open()             // a second open only renews the gateway's idle limit
        return true
    }
    function lowerKeyboard() {
        tvKeyboard.open = false
        tvTyping.close()
    }
    TvKeyboard {
        id: tvKeyboard
        objectName: "tv-keyboard-slider"
        z: 4
        theme: frame.theme; sheet: frame.keyboardSheet
        link: tvTyping.textLink; field: tvTyping.field
        power: frame.television ? frame.television.power : "unknown"
        online: frame.television ? frame.television.usable : false
        // A request the binding turns down at once is NOT SENT; it is never tried again.
        onSendText: (text) => { if (!tvTyping.send(text)) answer("not-sent") }
        onEndText: { if (!tvTyping.end()) answer("not-sent") }
        onHideRequested: open = false
    }
    Connections { target: tvTyping; function onResult(outcome) { tvKeyboard.answer(outcome) } }
    // Simulator renders only (fixtures; a device has none): the keyboard raised as the KEYBOARD
    // key raises it, typed into a key at a time, and SEND.
    Timer {
        running: frame.fx !== null && frame.fx.tvKeyboard !== undefined && frame.fx.tvKeyboard !== ""
        interval: 300
        onTriggered: {
            if (!frame.raiseKeyboard()) return
            for (var i = 0; i < frame.fx.tvType.length; ++i) tvKeyboard.insert(frame.fx.tvType.charAt(i))
            if (frame.fx.tvSend) tvKeyboard.submit()
            if (frame.fx.tvKeyboard === "hidden") tvKeyboard.open = false
        }
    }

    // ---- z 4 and 4.5: the Search page's keyboard and the title sheet (tv-titles-v1) --------------
    // The keyboard is docked above the navigation on the Search page's SEARCH tab: its bar is
    // always there, and arriving at the tab raises it by itself. It edits the
    // page's search line; FIND asks the presenter for one search and lowers it, and so does a
    // flick of the results (the page's own doing, TvSearch.qml): the results then run down to its
    // bar, which raises it again. Nothing typed there goes to the TV. The sheet is one result,
    // with a row per service; it closes when the page is left and when the panel dims. An open
    // that was sent shows the TV page; one that came back held shows the Search page again.
    readonly property bool searchShown: tvTitles.present && frame.tabs.indexOf(frame.searchTab) >= 0 && frame.tab === frame.searchTab && !frame.settingsOpen
    readonly property bool findShown: searchShown && tvTitles.tab === "search"
    // Arriving at the SEARCH tab raises the keyboard when the line is empty, unless a search is
    // out or the link is down. With words in the line it stays down: the results under them are
    // for flicking; the line or the bar raises it, and the X empties the line.
    function findArrive() { searchKeyboard.open = findShown && searchKeyboard.text === "" && tvTitles.usable && tvTitles.search !== "searching" && tvTitles.sheet === null }
    onFindShownChanged: findArrive()
    Component.onCompleted: findArrive()
    onSearchShownChanged: if (!searchShown) tvTitles.hide()
    Connections {
        target: tvTitles
        function onWent() { frame.settingsOpen = false; if (frame.tabs.indexOf(frame.tvTab) >= 0) frame.tab = frame.tvTab }
        // An open came back held: back to the Search page, where the hold notice and its button are.
        // What was found stays in view under it: the keyboard, raised by the arrival, is put away.
        function onHeldBack() {
            if (frame.tab !== frame.tvTab || frame.tabs.indexOf(frame.searchTab) < 0) return
            frame.settingsOpen = false; frame.tab = frame.searchTab
            if (tvTitles.tab === "search" && tvTitles.results.length > 0) searchKeyboard.open = false
        }
        // An open of a result the gateway no longer held (it had restarted, or six hours had
        // passed): the same words were searched again, and the Search page shows the new answer.
        function onSearchedAgain() {
            if (frame.tab !== frame.tvTab || frame.tabs.indexOf(frame.searchTab) < 0) return
            frame.settingsOpen = false; tvTitles.tab = "search"; frame.tab = frame.searchTab
            searchKeyboard.open = false
        }
        function onSheetChanged() { if (tvTitles.sheet !== null) searchKeyboard.open = false }
        // Nothing to show under the words: the keyboard comes back up to change them.
        function onSearchChanged() { if ((tvTitles.search === "none" || tvTitles.search === "unavailable") && frame.findShown && tvTitles.usable) searchKeyboard.open = true }
    }
    Connections { target: panel; function onCoveredChanged() { if (panel.covered) tvTitles.hide() } }
    // The dock ends at the navigation and clips the slider there: lowered, only its bar shows.
    Item {
        objectName: "tv-find-dock"
        z: 4
        width: parent.width; height: frame.navTop; clip: true
        visible: frame.findShown
        TvKeyboard {
            id: searchKeyboard
            objectName: "tv-find-keyboard"
            mode: "find"; most: 80; rest: 48
            theme: frame.theme; sheet: frame.keyboardSheet
            online: tvTitles.usable; searching: tvTitles.search === "searching"
            onFind: (text) => { if (tvTitles.find(text)) open = false }
            onHideRequested: open = false
            onRaiseRequested: if (tvTitles.usable) open = true
        }
    }
    Loader {
        objectName: "tv-title-sheet"
        width: parent.width; height: frame.navTop; z: 4.5
        active: frame.searchShown && tvTitles.sheet !== null
        sourceComponent: TvTitleSheet { theme: frame.theme; titles: tvTitles; tvName: frame.tvName; panel: frame.keyboardSheet; margin: frame.theme.margin }
    }

    // ---- z 5: Display settings, over the page, under the top bar and above the navigation ------
    // The gear, the sheet's close mark and any tab close it. Down to the navigation, which stays:
    // a tab is a way out of settings too.
    Loader {
        objectName: "display-sheet"
        width: parent.width; height: frame.navTop; z: 5
        active: frame.settingsOpen
        sourceComponent: DisplaySheet {
            theme: frame.theme; caps: frame.caps; panelState: panel; surfaceName: frame.surfaceName
            margin: frame.sheetMargin; backdrop: frame.sheetBackdrop; background: frame.sheetBackground
            onCloseRequested: frame.settingsOpen = false
        }
    }

    // ---- z 7: "Save as the new Dinner?" (scene-save-v1) -----------------------------------------
    // Over the top bar and the navigation, under the idle and wake screens. A pack asks it (saveSheet.ask) after a
    // scene was held; it is put away, nothing saved, when the panel dims or the link drops.
    SaveSheet {
        id: sceneSave
        z: 7
        theme: frame.theme; card: frame.saveCard; yes: frame.saveYes; yesText: frame.saveYesText; veil: frame.saveVeil
        edge: frame.saveEdge; eyebrow: frame.saveEyebrow; line: frame.saveLine
    }
    Connections {
        target: panel
        function onPhaseChanged() { if (panel.phase !== "awake") sceneSave.cancel() }
    }
    Connections {
        target: linkState
        function onStateChanged() { if (linkState.state !== "live") sceneSave.cancel() }
    }

    // ---- z 6: a person seen at the door -------------------------------------------------------
    // A slim pill in the top bar, between the mark and the system group, so it covers nothing on
    // any page. Under the idle and wake screens.
    Loader {
        objectName: "doorbell-banner"
        x: 60; y: 18; height: 30; z: 6
        width: Math.max(0, systemGroup.x - systemGroup.extent - 8 - x)
        active: bell.bannerShown
        sourceComponent: DoorbellBanner { theme: frame.theme; doorbell: bell; fill: frame.doorbellBackdrop; line: frame.doorbellLine }
    }

    // ---- z 10: idle and wake ------------------------------------------------------------------
    // Idle screen, driven by the power phase; a touch on its own controls keeps it until that
    // touch is over (`idleHeld`), because the touch itself wakes the panel and would otherwise
    // take the key away from under the finger.
    Loader {
        id: idleLoader
        objectName: "idle"
        anchors.fill: parent; z: 10
        active: (panel.idle || frame.idleHeld) && frame.idleScreen !== null
        sourceComponent: frame.idleScreen
    }
    // Nothing under the idle screen is ever touched through it (a key that is waiting takes none).
    MouseArea { anchors.fill: parent; z: 9.9; enabled: idleLoader.active }
    // The idle screen's `held`: a finger is on one of its controls now.
    readonly property bool idleFinger: idleLoader.item !== null && idleLoader.item.held === true
    onIdleFingerChanged: if (idleFinger) idleLinger.stop(); else if (idleHeld) idleLinger.restart()
    property bool idleHeld: false       // a touch on the idle screen's controls, and a moment after
    property bool idleUsed: false       // from that touch until the shield is down
    property bool idleSettled: false    // up for a moment: a touch aimed at the page is not taken here
    Timer { id: idleLinger; interval: 700; onTriggered: if (!frame.idleFinger) frame.idleHeld = false }
    Timer { running: panel.phase === "dim"; interval: 600; onTriggered: frame.idleSettled = true }
    Connections {
        target: panel
        function onPhaseChanged() {
            if (panel.phase !== "dim") frame.idleSettled = false
            if (panel.phase === "off") { idleLinger.stop(); frame.idleHeld = false; frame.idleUsed = false }
        }
    }
    onShieldedChanged: if (!shielded) idleUsed = false
    function idleLets(x, y) {
        if (idleControls === null || !panel.shown || panel.phase === "off" || wakeState.covering || bell.cardShown || bell.calling) return false
        return (idleSettled || idleUsed) && idleControls(x, y)
    }
    function idleTouched() {
        // Already handed over (the shield not yet down): the touch is the page's, same key, same place.
        if (!idleLoader.active) return
        idleHeld = true; idleUsed = true; idleLinger.restart()
        settingsOpen = false
        if (tabs.indexOf(idleTab) >= 0) tab = idleTab
    }
    // Wake screen: start-up and wake, until the first live data or the presenter's time limit.
    Loader {
        objectName: "wake"
        anchors.fill: parent; z: 10
        active: wakeState.covering && frame.wakeScreen !== null
        sourceComponent: frame.wakeScreen
    }

    // ---- z 10.5 and 10.6: the doorbell's ring card and call -----------------------------------
    // A ring: the card over everything, the idle and wake screens included. The runtime wakes the
    // panel and chimes by itself; until the panel is showing again the shield below still takes
    // every touch, so the touch that wakes it never reaches Dismiss.
    Loader {
        objectName: "doorbell-card"
        anchors.fill: parent; z: 10.5
        active: bell.cardShown
        sourceComponent: DoorbellCard {
            theme: frame.theme; doorbell: bell
            backdrop: frame.doorbellBackdrop; panel: frame.doorbellPanel; line: frame.doorbellLine
            linkWord: linkState.label
            linkColor: linkState.state === "live" ? frame.doorbellLive : linkState.state === "syncing" ? frame.doorbellSyncing : frame.doorbellOffline
        }
    }
    // The call (doorbell-call-v1): over everything, the ring card included, while it is up. End
    // returns to the page as it was.
    Loader {
        objectName: "doorbell-call"
        anchors.fill: parent; z: 10.6
        active: bell.calling
        sourceComponent: DoorbellCall { theme: frame.theme; doorbell: bell }
    }

    // ---- z 11: the wake shield (WakeShield.qml) -------------------------------------------------
    // While the panel is dimmed or off, the window is not shown, or the wake screen is up, every
    // touch lands there and nowhere else, and it stays until a short settle has passed and no
    // touch is held. The idle screen's own controls are the exception (`idleControls`, above).
    readonly property bool hidden: panel.covered || wakeState.covering || idleHeld
    readonly property alias shielded: shield.shielded
    readonly property alias waking: shield.waking
    WakeShield { id: shield; anchors.fill: parent; z: 11; hidden: frame.hidden; lets: frame.idleLets; onPassed: frame.idleTouched() }
}
