import QtQuick
import QtTest
import "../presenters"
import "../system"
import "../system/frame"
// The TV's titles (tv-titles-v1), shared by every surface: the Search page (TvSearch.qml), its
// keyboard in find mode (TvKeyboard.qml), the title sheet (TvTitleSheet.qml), a title's picture
// (TvTitleArt.qml), the hold notice (TvTitleHold.qml), "opened from here" on the TV page's card
// (TvRemote.qml) and the presenter
// that decides what each state means (presenters/TvTitlesPresenter.qml), wired by the shared
// frame. Driven here through a small surface of its own, in a dark look and a light one, with the
// simulator's scripted transport and its invented titles: the bedroom pack's own tests check
// that pack. Simulator checks: they say nothing about touch, timing or rendering on the tablet.
TestCase {
    id: test
    name: "TvTitles"
    width: 400; height: 640
    visible: true
    when: windowShown

    BaseTokens {
        id: darkTokens
        readonly property color text: "#E8E8EC"
        readonly property color textMuted: fade(text, 0.62)
        readonly property color accent: "#4ECDC4"
        readonly property color accent2: "#7EC8E3"
        readonly property color amber: "#F2C46D"
        readonly property color red: "#E0705A"
        markRing: fade(accent, 0.28); markInk: accent
    }
    BaseTokens {
        id: lightTokens
        readonly property string icons: "dark"
        readonly property color text: "#111217"
        readonly property color textMuted: "#5A6270"
        readonly property color accent: "#D4377A"
        readonly property color accent2: "#BB2E6B"
        readonly property color amber: "#B45309"
        readonly property color red: "#DC2626"
        markRing: fade(accent, 0.28); markInk: accent
    }
    property var look: darkTokens

    // A surface with a TV page and, with the TV's titles, a Search page: what a pack writes.
    Component {
        id: surface
        SurfaceFrame {
            id: root
            theme: test.look
            assets: "qrc:/surfaces/seasonal/assets/"
            backdrop: test.look === lightTokens ? "#F4F5F8" : "#0B0F12"
            keyboardSheet: test.look === lightTokens ? "#FFFFFF" : "#0E1214"
            television: tvModel; tvName: "DEN TV"
            defaultTab: "tv"
            tabs: abilities.tv ? (root.titles.present ? ["tv", "search"] : ["tv"]) : []
            caps: abilities
            readonly property alias tv: tvModel
            TvPresenter { id: tvModel; tvId: "bedroom_tv"; link: root.connection.state }
            Capabilities { id: abilities; television: tvModel }
            Item {
                x: 22; y: 48; width: root.width - 44; height: 521
                Loader {
                    objectName: "tv"
                    anchors.fill: parent; visible: root.tab === "tv"
                    active: abilities.tv
                    sourceComponent: TvRemote {
                        theme: test.look; assets: "qrc:/surfaces/seasonal/assets/"; remote: tvModel; caps: abilities
                        titles: root.titles.present ? root.titles : null
                    }
                }
                Loader {
                    objectName: "search"
                    anchors.fill: parent; visible: root.tab === "search"
                    active: abilities.tv && root.titles.present
                    sourceComponent: TvSearch { theme: test.look; titles: root.titles; keyboard: root.findKeyboard; tvName: root.tvName }
                }
            }
        }
    }
    Loader { id: host; anchors.fill: parent }

    readonly property var withTitles: ["tv", "apps", "tvtitles"]
    function open(features, scenario) {
        host.sourceComponent = undefined
        transportModel.resultMs = 30
        transportModel.room = "bedroom"
        transportModel.features = features || withTitles
        transportModel.reset(scenario || "normal")
        transportModel.titleMs = 30
        transportModel.titleNow = "2026-12-06T22:42:00"
        transportModel.tvPins = []
        screenBrightness.phase = "awake"; screenBrightness.available = true
        panelWindow.exposed = true
        fixtures.capabilities = []; fixtures.tab = ""; fixtures.toneOpen = false
        fixtures.nowIso = "2026-12-06T22:42:00"
        fixtures.wakeCover = false; fixtures.wakeLimitMs = 0
        battery.percent = 82; battery.charging = false
        host.sourceComponent = surface
        compare(host.status, Loader.Ready)
        waitForRendering(host.item)
    }
    function cleanup() { host.sourceComponent = undefined; test.look = darkTokens; transportModel.tvPins = transportModel.samplePins() }
    function part(name) { var p = findChild(host.item, name); verify(p !== null, name); return p }
    function maybe(name) { return findChild(host.item, name) }
    function tapItem(item) { mouseClick(item, item.width / 2, item.height / 2) }
    function tapPart(name) { tapItem(part(name)) }
    readonly property var titles: host.item ? host.item.titles : null
    readonly property var kb: host.item ? host.item.findKeyboard : null
    function key(name) { var k = findChild(kb, name); verify(k !== null, name); return k }
    // The slider at rest, raised or lowered: a key is tapped only once it has stopped moving.
    function settle() { tryCompare(kb, "y", kb.open ? 569 - 300 : 569 - 48) }
    function type(word) { settle(); for (var i = 0; i < word.length; ++i) tapItem(key(word.charAt(i) === " " ? "kb-space" : "kb-key-" + word.charAt(i))) }
    function press(name) { settle(); tapItem(key(name)) }
    // The Search page with the keyboard raised and at rest.
    function search() {
        host.item.tab = "search"
        tryVerify(function() { return maybe("search") !== null && part("search").item !== null })
        tryCompare(kb, "y", 569 - 300)
    }
    // Typed, FIND, answered.
    function find(word) {
        search()
        type(word)
        press("kb-send")
        tryVerify(function() { return titles.search !== "searching" && titles.search !== "ready" })
        settle()
    }
    function hero(name) { var p = findChild(part("tv").item, name); verify(p !== null, name); return p }
    function hold(item) { mousePress(item, item.width / 2, item.height / 2); wait(750); mouseRelease(item, item.width / 2, item.height / 2) }

    // ---- only with the capability ---------------------------------------------------------------
    function test_the_search_page_exists_only_with_the_tv_titles_capability() {
        // A runtime that does not advertise it.
        open(["tv", "apps"])
        verify(!titles.present); verify(!titles.advertised)
        compare(host.item.tabs, ["tv"])
        verify(part("search").item === null)
        verify(!part("tv-find-dock").visible)
        verify(maybe("nav-search") === null)
        verify(!hero("hero-titled").visible)
        // It advertises it, but the gateway's room has no titles: nothing either.
        host.sourceComponent = undefined
        transportModel.features = withTitles; transportModel.reset("normal"); transportModel.titleReported = false
        host.sourceComponent = surface
        waitForRendering(host.item)
        verify(titles.advertised); verify(!titles.present)
        compare(host.item.tabs, ["tv"])
        verify(maybe("nav-search") === null)
        // The gateway says the TV's titles: the page arrives, and stays when the link drops.
        transportModel.titleReported = true
        tryVerify(function() { return titles.present })
        compare(host.item.tabs, ["tv", "search"])
        verify(part("nav-search").visible)
        compare(host.item.tab, "tv")                     // nothing moves by itself
        transportModel.drop()
        tryVerify(function() { return !titles.usable })
        verify(titles.present)
        compare(host.item.tabs, ["tv", "search"])
        compare(transportModel.titleSearches, []); compare(transportModel.titleOpens, []); compare(transportModel.titleRemoved, [])
    }

    // ---- the keyboard, docked above the navigation -----------------------------------------------
    function test_the_keyboard_is_docked_above_the_navigation_and_rises_by_itself() {
        open()
        var dock = part("tv-find-dock")
        verify(!dock.visible)                            // not on the TV page
        verify(!kb.open)
        mouseClick(part("nav-search"))
        compare(host.item.tab, "search")
        // The page opens on RECENTS, where there is no keyboard.
        compare(titles.tab, "recents"); verify(!dock.visible); verify(!kb.open)
        tapPart("titles-tab-search")
        // Arriving at the SEARCH tab raises it, by itself.
        verify(dock.visible)
        verify(kb.open)
        tryCompare(kb, "y", 569 - 300)
        // The dock ends where the navigation begins and clips there: nothing covers the page names.
        compare(dock.y, 0); compare(dock.height, host.item.navTop); verify(dock.clip)
        compare(kb.y + kb.height, host.item.navTop)
        compare(kb.mode, "find")
        // In find mode: no line of its own, no HIDE key, no LIVE key; the send key reads FIND.
        verify(!key("kb-line").visible); verify(!key("kb-hide").visible); verify(!key("kb-live").visible)
        verify(key("kb-bar").visible)
        var labels = []
        function walk(item) { if (item.text !== undefined && item.visible) labels.push(item.text); for (var i = 0; i < item.children.length; ++i) walk(item.children[i]) }
        walk(key("kb-send"))
        verify(labels.indexOf("FIND") >= 0, labels.join(","))
        // A tap on its bar lowers it to the bar alone, still there above the navigation; again raises it.
        tapItem(key("kb-bar"))
        verify(!kb.open)
        tryCompare(kb, "y", 569 - 48)
        verify(kb.visible); verify(dock.visible)
        tapItem(key("kb-bar"))
        verify(kb.open)
        tryCompare(kb, "y", 569 - 300)
        // The search line raises it too.
        tapItem(key("kb-bar")); verify(!kb.open)
        tapPart("search-line"); verify(kb.open)
        // On RECENTS it is not there at all; back on SEARCH it rises again.
        tapPart("titles-tab-recents")
        verify(!dock.visible); verify(!kb.open)
        tapPart("titles-tab-search")
        verify(dock.visible); verify(kb.open)
        // RECENTS is the left tab, SEARCH the right.
        verify(part("titles-tab-recents").mapToItem(host.item, 0, 0).x < part("titles-tab-search").mapToItem(host.item, 0, 0).x)
        // With words in the line it stays down on arrival: the results are for flicking. Emptied
        // by the X, it rises again.
        type("ab")
        tapPart("titles-tab-recents"); tapPart("titles-tab-search")
        verify(dock.visible); verify(!kb.open)
        mouseClick(part("nav-tv")); mouseClick(part("nav-search"))
        compare(titles.tab, "recents"); tapPart("titles-tab-search")
        verify(!kb.open)
        mouseClick(part("nav-search")); compare(titles.tab, "search")       // picked again while there: nothing moves
        tapPart("search-clear")
        verify(kb.open)
        // Leaving the page puts it away; the TV's own keyboard is another slider.
        mouseClick(part("nav-tv"))
        verify(!dock.visible); verify(!kb.open)
        verify(!part("tv-keyboard-slider").open)
    }

    // ---- searching ----------------------------------------------------------------------------------
    function test_typing_edits_the_line_and_one_search_goes_out_per_find() {
        open(["tv", "apps", "tvtitles", "tvtext"])
        transportModel.titleSearchAnswer = ""            // not answered yet
        search()
        compare(part("search-text").text, "Find a title")
        verify(part("search-caret").visible)
        verify(!part("search-clear").visible)
        verify(part("search-services").visible)
        for (var s = 0; s < transportModel.tvKeys.length; ++s) if (transportModel.tvKeys[s].indexOf("app_") === 0) verify(part("service-" + transportModel.tvKeys[s]).visible)
        // One letter is not a search: FIND does nothing.
        type("l")
        compare(kb.text, "l"); compare(part("search-text").text, "l")
        verify(!kb.canSend)
        tapItem(key("kb-send"))
        compare(transportModel.titleSearches, [])
        type("antern")
        compare(part("search-text").text, "lantern")
        verify(part("search-clear").visible)
        // Nothing has gone anywhere while typing: not to the catalogue, not to the TV.
        compare(transportModel.titleSearches, []); compare(transportModel.tvTextSent, []); compare(transportModel.tvKeyboardSent, []); compare(transportModel.tvSent, [])
        compare(part("search-state").text, "")
        tapItem(key("kb-send"))
        compare(transportModel.titleSearches, ["lantern"])
        compare(titles.search, "searching")
        compare(part("search-state").text, "SEARCHING")
        // The slider lowers itself; the rows are drawn empty; FIND waits; nothing is sent again.
        verify(!kb.open)
        verify(part("search-skeleton-0").visible); verify(part("search-skeleton-2").visible)
        verify(!part("search-services").visible)
        verify(!kb.canSend)
        kb.open = true; press("kb-send"); kb.submit()
        compare(transportModel.titleSearches, ["lantern"])
        verify(!titles.find("lantern again"))
        compare(transportModel.titleSearches, ["lantern"])
        // Still nothing to the TV.
        compare(transportModel.tvTextSent, []); compare(transportModel.tvKeyboardSent, []); compare(transportModel.tvSent, [])
        compare(transportModel.titleOpens, [])
    }

    function test_every_result_is_a_row_with_its_words_and_services() {
        open()
        find("lantern")
        compare(titles.search, "found")
        compare(titles.results.length, 6)                // every title the gateway sent
        compare(part("search-state").text, "6 FOUND")
        verify(maybe("result-5") !== null)
        verify(maybe("search-skeleton-0") === null)
        verify(!kb.open)                                 // lowered: the results have the page
        compare(part("result-title-0").text, "The Lantern Keepers")
        compare(part("result-meta-0").text, "2023 · SERIES")
        compare(part("result-meta-1").text, "2019 · FILM")
        compare(part("result-marks-0").children.length - 1, 3)       // three marks (and the Repeater)
        compare(part("result-marks-1").children.length - 1, 1)
        // Five rows show whole above the keyboard's bar, the sixth peeks in under them, and every
        // row is a touch target.
        var fifth = part("result-4"), sixth = part("result-5"), list = part("results")
        var bottom = list.mapToItem(host.item, 0, list.height).y
        compare(bottom, 569 - 48)
        verify(fifth.mapToItem(host.item, 0, fifth.height).y <= bottom)
        verify(sixth.mapToItem(host.item, 0, 0).y < bottom); verify(sixth.mapToItem(host.item, 0, sixth.height).y > bottom)
        verify(list.clip)
        verify(fifth.height >= 48)
        // None of the household's services has the fifth: dimmed, says so, and is not a button.
        verify(part("result-none-4").visible); compare(part("result-none-4").text, "NOT ON YOUR SERVICES")
        verify(!part("result-marks-4").visible)
        tapPart("result-4")
        verify(titles.sheet === null)
        compare(transportModel.titleOpens, [])
        // The words typed since belong to no answer: the state word steps back.
        kb.open = true; type("s")
        compare(part("search-text").text, "lanterns")
        compare(part("search-state").text, "")
    }

    // ---- thirty results: a list that scrolls ----------------------------------------------------------
    function test_thirty_results_are_listed_and_the_list_scrolls() {
        open()
        find("star wars")
        compare(transportModel.titleSearches, ["star wars"])
        compare(titles.results.length, 30)               // the contract's most, all of them
        compare(part("search-state").text, "30 FOUND")
        for (var i = 0; i < 30; ++i) verify(maybe("result-" + i) !== null, "result-" + i)
        compare(part("result-title-0").text, "Star Wardens")
        compare(part("result-title-29").text, "Star Wardens Uncharted")
        var list = part("results"), mark = part("results-scroll"), track = part("results-scroll-track")
        // More than fits: the list can be moved, and a mark at the right says where it is.
        verify(list.contentHeight > list.height); verify(list.interactive)
        compare(list.contentHeight, 30 * 66 - 4)
        compare(list.contentY, 0)
        verify(mark.visible); verify(track.visible)
        compare(mark.y, list.y)                          // at the top
        verify(mark.height < list.height)
        // In the page's margin: on the panel, clear of the rows.
        var edge = mark.mapToItem(host.item, 0, 0).x
        verify(edge >= 22 + part("result-0").width && edge + mark.width <= 400)
        // A finger drags it.
        mouseDrag(list, list.width / 2, 250, 0, -180, Qt.LeftButton, Qt.NoModifier, 60)
        tryVerify(function() { return list.contentY > 60 && !list.moving })
        verify(mark.y > list.y)
        // The far end: the last row whole, the mark at the bottom, and it stops there.
        list.contentY = list.contentHeight - list.height
        var last = part("result-29")
        compare(last.mapToItem(host.item, 0, last.height).y, list.mapToItem(host.item, 0, list.height).y)
        compare(mark.y + mark.height, list.y + list.height)
        // A row that was scrolled to is the row that opens.
        list.contentY = 12 * 66
        tapPart("result-12")
        verify(titles.sheet !== null); compare(titles.sheet.title, "Star Wardens: Harbour Watch")
        titles.hide()
        // The titles on none of the household's services come last and are not buttons.
        list.contentY = list.contentHeight - list.height
        verify(part("result-none-29").visible)
        tapPart("result-29"); verify(titles.sheet === null)
        // The navigation and the keyboard's bar are still there under the list.
        verify(part("nav-tv").visible); verify(key("kb-bar").visible)
        compare(transportModel.titleOpens, [])
        // A new answer starts at its top.
        kb.open = true; type("x"); press("kb-send")
        tryCompare(titles, "search", "found")
        compare(list.contentY, 0)
    }

    function test_the_keyboard_and_the_results_share_the_page() {
        open()
        find("star wars")
        var list = part("results")
        // Lowered: the list runs down to the keyboard's bar.
        compare(list.mapToItem(host.item, 0, list.height).y, 569 - 48)
        // Its bar raises it over the lower rows: the list then ends at its top edge, still scrolls,
        // and what is typed still edits the line.
        tapItem(key("kb-bar")); verify(kb.open); settle()
        compare(list.mapToItem(host.item, 0, list.height).y, 569 - 300)
        verify(list.height >= 62)                        // a whole row and the edge of the next
        verify(list.interactive)
        type("x")
        compare(part("search-text").text, "star warsx")
        compare(titles.results.length, 30)               // the answer stays until the next FIND
        // A flick of the results puts it away again: they have the page.
        mouseDrag(list, list.width / 2, 70, 0, -50, Qt.LeftButton, Qt.NoModifier, 60)
        tryVerify(function() { return !kb.open })
        settle()
        compare(list.mapToItem(host.item, 0, list.height).y, 569 - 48)
        // The search line raises it too.
        tapPart("search-line"); verify(kb.open)
        compare(transportModel.titleSearches, ["star wars"])
    }

    function test_the_x_clears_the_search_and_brings_the_keyboard_back() {
        open()
        find("lantern")
        var x = part("search-clear")
        verify(x.visible)
        // Clear of the top bar and the tabs: under them, with air above, and a full touch target.
        var tabs = part("titles-tabs")
        verify(x.mapToItem(host.item, 0, 0).y >= tabs.mapToItem(host.item, 0, tabs.height).y + 12)
        verify(tabs.mapToItem(host.item, 0, 0).y >= 48)
        verify(x.width >= 48 && x.height >= 48)
        tapItem(x)
        compare(titles.words, ""); compare(titles.results.length, 0); compare(titles.search, "ready")
        compare(kb.text, ""); compare(part("search-text").text, "Find a title")
        verify(maybe("result-0") === null)
        verify(!x.visible)
        verify(kb.open)                                  // ready to type again
        verify(part("search-services").visible)
        // It sent nothing.
        compare(transportModel.titleSearches, ["lantern"])
        // Words typed and never searched are cleared by it too.
        type("ab"); verify(x.visible); tapItem(x)
        compare(kb.text, ""); compare(transportModel.titleSearches, ["lantern"])
    }

    function test_none_found_and_cannot_search_keep_the_words() {
        var cases = [["none", "NONE FOUND", "none"], ["unavailable", "CAN’T SEARCH NOW", "unavailable"], ["refused", "CAN’T SEARCH NOW", "unavailable"]]
        for (var i = 0; i < cases.length; ++i) {
            open()
            transportModel.titleSearchAnswer = cases[i][0]
            find("lantern")
            compare(titles.search, cases[i][2])
            compare(part("search-state").text, cases[i][1])
            compare(part("search-text").text, "lantern")     // the words are kept
            compare(titles.results.length, 0)
            verify(maybe("result-0") === null)
            verify(kb.open)                                  // back up, to change the words
            compare(transportModel.titleSearches, ["lantern"])   // and never sent again by itself
            // The next FIND is a new search.
            transportModel.titleSearchAnswer = "found"
            type("s"); press("kb-send")
            tryCompare(titles, "search", "found")
            compare(transportModel.titleSearches, ["lantern", "lanterns"])
        }
    }

    // ---- the title sheet ----------------------------------------------------------------------------
    function test_a_result_opens_its_sheet_with_a_row_per_service() {
        open()
        find("lantern")
        verify(maybe("sheet-body") === null)
        tapPart("result-0")
        verify(titles.sheet !== null)
        tryVerify(function() { return maybe("sheet-body") !== null })
        compare(part("sheet-title").text, "The Lantern Keepers")
        compare(part("sheet-meta").text, "2023 · SERIES")
        compare(part("sheet-description").text, "Three keepers tend a light that no chart has ever shown.")
        compare(part("sheet-open-on").text, "OPEN ON DEN TV")
        verify(maybe("sheet-tv-off") === null)          // the TV's on / off label is not this sheet's business
        verify(maybe("sheet-hold-notice") === null)
        // One line of description: all of it shows, and there is nothing to unfold.
        verify(!part("sheet-more").visible)
        compare(part("offer-name-0").text, "Hulu"); compare(part("offer-name-1").text, "Netflix"); compare(part("offer-name-2").text, "Prime Video")
        verify(maybe("offer-3") === null)
        for (var i = 0; i < 3; ++i) {
            // Nothing under the name of a service row (no tags) and no amber dot where the title opens.
            verify(!part("offer-tags-" + i).visible); verify(!part("offer-app-only-" + i).visible); verify(part("offer-" + i).height >= 48)
        }
        // Down to the navigation, which stays; the keyboard is under it.
        var sheet = part("tv-title-sheet")
        compare(sheet.height, host.item.navTop)
        var lastRow = part("offer-2")
        verify(lastRow.mapToItem(host.item, 0, lastRow.height).y <= host.item.navTop)
        verify(!kb.open)
        // The close mark.
        tapPart("sheet-close")
        verify(titles.sheet === null)
        tryVerify(function() { return maybe("sheet-body") === null })
        // A tap outside it.
        tapPart("result-1"); tryVerify(function() { return maybe("sheet-body") !== null })
        compare(part("sheet-title").text, "Lanternfish")
        mouseClick(test, 200, 56)
        verify(titles.sheet === null)
        // The panel dimming.
        tapPart("result-0"); verify(titles.sheet !== null)
        screenBrightness.phase = "dim"
        verify(titles.sheet === null)
        screenBrightness.phase = "awake"
        tryVerify(function() { return !host.item.shielded })
        // Leaving the page.
        tapPart("result-0"); verify(titles.sheet !== null)
        mouseClick(part("nav-tv"))
        verify(titles.sheet === null)
        // None of it sent anything.
        compare(transportModel.titleOpens, []); compare(transportModel.tvSent, [])
    }

    function test_a_row_says_what_a_tap_does_from_the_offers_own_field() {
        open()
        find("lantern")
        // Lantern Street: HBO Max opens at the title; Disney+ would open the app only.
        tapPart("result-2")
        tryVerify(function() { return maybe("offer-1") !== null })
        compare(part("offer-name-0").text, "HBO Max"); compare(part("offer-name-1").text, "Disney+")
        // A small amber dot at the right where only the app would open; the marks are drawn alike.
        verify(!part("offer-app-only-0").visible); verify(part("offer-app-only-1").visible)
        verify(part("offer-app-only-1").x > part("offer-name-1").x + part("offer-name-1").width - 1)
        verify(!Qt.colorEqual(part("offer-mark-1").color, "transparent"))
        verify(!Qt.colorEqual(part("offer-mark-0").color, "transparent"))
        titles.hide()
        // The Lantern Tapes: in a library server, the row carries that server's name.
        tapPart("result-3")
        tryVerify(function() { return maybe("offer-1") !== null && part("offer-name-1").text.indexOf("Plex") === 0 })
        compare(part("offer-name-1").text, "Plex · Attic")
        // Under a library copy's name, what tells it apart from another server's.
        verify(part("offer-tags-1").visible); compare(part("offer-tags-1").text, "4K · HDR · BLU-RAY · 58 MBPS")
        verify(!part("offer-tags-0").visible)
        verify(part("offer-name-1").y < part("offer-name-0").y)          // a row with tags lifts its name
    }

    // ---- opening ------------------------------------------------------------------------------------
    function test_a_service_row_sends_one_open_and_shows_the_tv_page() {
        open()
        transportModel.titleOpenOutcome = ""             // not answered yet
        find("lantern")
        tapPart("result-0")
        tryVerify(function() { return maybe("offer-0") !== null })
        tapPart("offer-0")
        // One open, by the ref the gateway gave for that offer, and nothing else.
        compare(transportModel.titleOpens, ["rfKeepersHulu0001"])
        compare(transportModel.tvSent, [])               // no key was pressed for it
        // The sheet closes and the TV page shows: OPENING, the service, the title.
        verify(titles.sheet === null)
        compare(host.item.tab, "tv")
        tryVerify(function() { return hero("hero-titled").visible })
        compare(hero("hero-titled-label").text, "OPENING · HULU")
        compare(hero("hero-titled-title").text, "The Lantern Keepers")
        verify(hero("hero-art").visible)
        verify(!hero("hero-label").visible); verify(!hero("hero-title").visible); verify(!hero("hero-mark").visible)
        // One at a time: nothing more can be opened while it is out.
        verify(!titles.reopen("rfRecentHarbor010"))
        verify(!titles.open("rfLanternfish0004", "Lanternfish", "app_netflix", ""))
        compare(transportModel.titleOpens, ["rfKeepersHulu0001"])
    }

    function test_opened_from_here_states_a_past_fact_with_its_time() {
        open()
        find("lantern")
        tapPart("result-0"); tryVerify(function() { return maybe("offer-0") !== null })
        tapPart("offer-0")
        tryVerify(function() { return titles.opening === null })
        tryCompare(titles, "heroKind", "opened")
        // The gateway's own report: what was opened from this room, the service and when.
        tryVerify(function() { return titles.report.opened !== null })
        compare(hero("hero-titled-label").text, "OPENED FROM HERE · HULU · 10:42 PM")
        compare(hero("hero-titled-title").text, "The Lantern Keepers")
        verify(hero("hero-art").visible)
        // Never a playback state.
        var words = hero("hero-titled-label").text + " " + hero("hero-titled-title").text
        verify(words.indexOf("PLAYING") < 0); verify(words.indexOf("PAUSED") < 0); verify(words.indexOf("NOW") < 0)
        // It heads the recents, and its tile says so.
        compare(titles.recent[0].ref, "rfKeepersHulu0001")
        mouseClick(part("nav-search")); tapPart("titles-tab-recents")
        tryVerify(function() { return maybe("when-recent-rfKeepersHulu0001") !== null })
        compare(part("when-recent-rfKeepersHulu0001").text, "OPENED HERE")
        verify(part("here-recent-rfKeepersHulu0001").visible)
        compare(transportModel.titleOpens, ["rfKeepersHulu0001"])
    }

    function test_the_card_is_cleared_when_the_gateway_clears_it_and_never_shown_on_a_tv_that_is_off() {
        open()
        transportModel.titleAlready()
        tryCompare(titles, "heroKind", "opened")
        verify(hero("hero-titled").visible)
        compare(hero("hero-titled-title").text, "The Lantern Keepers")
        // HOME on the remote: the person left on purpose, the gateway drops it.
        tapItem(hero("tv-home"))
        compare(transportModel.tvSent, ["home"])
        tryCompare(titles, "heroKind", "")
        verify(!hero("hero-titled").visible)
        verify(hero("hero-label").visible); verify(hero("hero-title").visible)
        compare(hero("hero-label").text, "ON TV")        // the app line, as built
        // An app key: LOADING comes first, at once, and the title is gone when the gateway says so.
        transportModel.titleAlready()
        tryCompare(titles, "heroKind", "opened")
        tapItem(hero("tv-app_prime"))
        verify(!hero("hero-titled").visible)
        compare(hero("hero-title").text, "Prime Video")
        tryCompare(titles, "heroKind", "")
        // The TV reported off: never a title, whatever was reported before.
        transportModel.titleAlready()
        tryCompare(titles, "heroKind", "opened")
        transportModel.tvPower = false
        tryCompare(titles, "heroKind", "")
        verify(!hero("hero-titled").visible)
        compare(hero("hero-title").text, "Off")
        transportModel.tvPower = true
        // The link down: nothing of it is shown, and nothing is kept for later.
        transportModel.titleAlready()
        tryCompare(titles, "heroKind", "opened")
        transportModel.drop()
        tryCompare(titles, "heroKind", "")
        verify(!hero("hero-titled").visible)
        compare(transportModel.titleOpens, [])
    }

    function test_an_open_that_did_not_go_says_so_in_amber_and_is_never_resent() {
        // (refused / held is the hold notice's: its own tests, below.)
        var cases = [["opened-app-only", "", "DISNEY OPENED · NOT AT THE TITLE"], ["not-sent", "gone", "NOT OPENED · NOT ON DISNEY"],
                     ["not-sent", "helper", "NOT OPENED"], ["refused", "busy", "NOT OPENED · TV BUSY"], ["refused", "tv-off", "TV IS OFF"],
                     ["unknown", "timeout", "NOT CONFIRMED"], ["unknown", "error", "NOT CONFIRMED"]]
        for (var i = 0; i < cases.length; ++i) {
            open()
            transportModel.titleOpenOutcome = cases[i][0]; transportModel.titleOpenReason = cases[i][1]
            find("lantern")
            titles.noticeMs = 600
            tapPart("result-2"); tryVerify(function() { return maybe("offer-1") !== null })
            tapPart("offer-1")
            compare(transportModel.titleOpens, ["rfStreetDisney006"])
            tryCompare(titles, "heroKind", "notice")
            compare(hero("hero-titled-label").text, cases[i][2])
            verify(Qt.colorEqual(hero("hero-titled-label").color, test.look.amber))
            // Only the label: the card's own line and mark stay (the app that opened is in front).
            verify(!hero("hero-art").visible); verify(hero("hero-title").visible)
            if (cases[i][0] === "opened-app-only") compare(hero("hero-title").text, "Disney+")
            // It is not a title that was opened: no recent, no "opened from here".
            verify(titles.opened === null)
            compare(titles.recent[0].ref, "rfKeepersHulu0001")
            compare(titles.recent.length, 8)
            // The word goes after its time; nothing was sent again.
            tryCompare(titles, "heroKind", "")
            verify(!hero("hero-titled").visible)
            compare(transportModel.titleOpens, ["rfStreetDisney006"])
        }
    }

    function test_with_nothing_opened_yet_the_page_opens_on_search() {
        open()
        titles.recent = []
        mouseClick(part("nav-search"))
        compare(titles.tab, "search"); verify(kb.open)
    }

    // ---- the tablet stays up while it is the TV's remote -------------------------
    QtObject { id: keeper; property var said: []; function keep() { said = said.concat("keep") } function done() { said = said.concat("done") } }
    function held(scenario) {
        open(scenario)
        keeper.said = []
        host.item.tvHold.keeper = keeper; host.item.tvHold.beatMs = 60; host.item.tvHold.offMs = 150
        return host.item.tvHold
    }
    function test_using_the_tv_from_here_holds_the_tablet_until_the_tv_is_off() {
        var hold = held()
        verify(!hold.holding); wait(150); compare(keeper.said, [])         // the TV being on is not enough
        tapItem(hero("tv-ok"))
        verify(hold.holding); tryVerify(function() { return keeper.said.length >= 3 })     // and it keeps asking
        verify(keeper.said.indexOf("done") < 0)
        // Off for a moment is Home Assistant's slip; off for good ends it, said once.
        transportModel.tvPower = false; wait(60); transportModel.tvPower = true; wait(250)
        verify(hold.holding)
        transportModel.tvPower = false
        tryVerify(function() { return !hold.holding })
        compare(keeper.said[keeper.said.length - 1], "done")
        var n = keeper.said.length; wait(200); compare(keeper.said.length, n)
        // The TV on again by its own remote: not this tablet's business until it is used.
        transportModel.tvPower = true; wait(150); verify(!hold.holding)
    }
    function test_a_search_or_a_title_from_here_moves_the_tv_to_this_tablet() {
        var hold = held()
        find("lantern"); verify(hold.holding)
        hold = held(); recents(); hold.engaged = false
        transportModel.titleOpenOutcome = ""
        tapPart("recent-rfRecentHarbor010"); verify(hold.holding)
        hold = held(); mouseClick(part("nav-search")); verify(hold.holding)         // picking the TV's pages too
        hold = held(); transportModel.tvKeys = []; verify(!host.item.television.press("ok")); verify(!hold.holding)   // a key that was not sent is nothing
    }
    QtObject { id: keeperAgain; property bool resumed: true; property var said: []; function keep() { said = said.concat("keep") } function done() { said = said.concat("done") } }
    function test_an_interface_that_restarts_mid_film_is_still_the_remote() {
        open(); keeperAgain.said = []
        var hold = host.item.tvHold
        hold.beatMs = 60; hold.offMs = 150; hold.keeper = keeperAgain
        verify(hold.holding); tryVerify(function() { return keeperAgain.said.length >= 2 })      // nobody has touched it
        transportModel.tvPower = false; tryVerify(function() { return !hold.holding })
        compare(keeperAgain.said[keeperAgain.said.length - 1], "done")
        // Started again with the TV already off: a minute, and it ends.
        open(); transportModel.tvPower = false; hold = host.item.tvHold; hold.offMs = 150
        tryVerify(function() { return host.item.television.power === "off" })
        hold.keeper = keeperAgain; verify(hold.holding); tryVerify(function() { return !hold.holding })
    }
    function test_a_link_that_drops_does_not_let_the_tablet_sleep_mid_film() {
        var hold = held()
        tapItem(hero("tv-ok")); verify(hold.holding)
        transportModel.drop(); wait(300)
        verify(hold.holding)                                               // the power service keeps the three hours
    }

    // ---- the TV's on / off label never holds a tap back ---------------------------------------------
    // Home Assistant's on / off for the TV can trail the TV by 20 s or more; the gateway asks the
    // TV itself at each tap. So the tablet sends the tap whatever its own label says.
    function test_a_recent_is_tappable_and_sends_its_open_while_the_tv_row_says_off() {
        open()
        transportModel.tvPower = false
        transportModel.titleOpenOutcome = ""             // not answered yet
        tryVerify(function() { return titles.tvOff })
        recents()
        var tile = part("recent-rfRecentHarbor010")
        compare(tile.opacity, 1)                         // not dimmed
        verify(maybe("recents-tv-off") === null)         // and no label saying it will not go
        tapItem(tile)
        compare(transportModel.titleOpens, ["rfRecentHarbor010"])
        compare(transportModel.tvSent, [])               // one open; no key, nothing else
        compare(host.item.tab, "tv")
        compare(titles.heroKind, "opening")
        compare(titles.heroLabel, "TURNING THE TV ON · " + titles.label(titles.heroService))     // the gateway does, then opens it
        transportModel.tvPower = true
        tryCompare(titles, "heroLabel", "OPENING · " + titles.label(titles.heroService))
        // One at a time, as ever.
        verify(!titles.reopen("rfRecentMarsh0012"))
        compare(transportModel.titleOpens, ["rfRecentHarbor010"])
    }

    function test_a_service_row_is_tappable_while_the_tv_row_says_off_and_searching_works() {
        open()
        transportModel.tvPower = false
        find("lantern")
        compare(transportModel.titleSearches, ["lantern"])       // the catalogue is asked, not the TV
        compare(titles.search, "found")
        tapPart("result-0"); tryVerify(function() { return maybe("offer-0") !== null })
        compare(part("offer-0").opacity, 1)
        tapPart("offer-0")
        compare(transportModel.titleOpens, ["rfKeepersHulu0001"])
        compare(host.item.tab, "tv")
        // The TV was on after all: the gateway opened it, and says so.
        tryVerify(function() { return titles.opening === null })
        compare(titles.notice, null)
    }

    function test_a_tv_that_really_is_off_is_said_in_a_few_plain_words() {
        open()
        transportModel.tvPower = false
        transportModel.titleOpenOutcome = "refused"; transportModel.titleOpenReason = "tv-off"
        var page = recents()
        titles.noticeMs = 600
        tapPart("recent-rfRecentHarbor010")
        compare(transportModel.titleOpens, ["rfRecentHarbor010"])    // it was sent: the gateway asked the TV
        compare(host.item.tab, "tv")
        tryCompare(titles, "heroKind", "notice")
        compare(titles.heroLabel, "TV IS OFF")
        compare(hero("hero-titled-label").text, "TV IS OFF")
        verify(hero("hero-titled").visible)
        verify(Qt.colorEqual(hero("hero-titled-label").color, test.look.amber))
        // No hold, nothing held back, nothing sent again; the word goes after its time.
        verify(!titles.held)
        tryCompare(titles, "heroKind", "")
        compare(transportModel.titleOpens, ["rfRecentHarbor010"]); compare(transportModel.titleResumes, [])
        // The next tap is sent like the first.
        mouseClick(part("nav-search"))
        tryVerify(function() { return maybe("recent-rfRecentMarsh0012") !== null && part("recent-rfRecentMarsh0012").y > 0 })
        tapPart("recent-rfRecentMarsh0012")
        compare(transportModel.titleOpens, ["rfRecentHarbor010", "rfRecentMarsh0012"])
    }

    function test_an_app_tile_is_sent_while_the_tv_row_says_off() {
        open()
        transportModel.tvPower = false
        tryVerify(function() { return titles.tvOff })
        tapItem(hero("tv-app_prime"))
        compare(transportModel.tvSent, ["app_prime"])
    }

    // ---- the hold: LAST OPEN WASN'T CONFIRMED, TV IS WORKING ------------------------------------------
    function test_the_hold_notice_comes_from_the_state_frame_and_one_button_lifts_it() {
        open()
        transportModel.titleResumeAnswers = false        // the gateway has not answered yet
        search()
        verify(!titles.held); verify(maybe("hold-notice") === null)
        var line = part("search-line"), lineY = line.y
        transportModel.titleHeld = true                  // tv_titles with held: true
        tryVerify(function() { return titles.held })
        tryVerify(function() { return maybe("hold-notice") !== null })
        var notice = part("hold-notice")
        compare(part("hold-title").text, "LAST OPEN WASN’T CONFIRMED")
        compare(part("hold-words").text, "If the TV is working normally, carry on.")
        verify(Qt.colorEqual(part("hold-title").color, test.look.amber))
        // One button, a finger's size, on the panel; the notice is under the tabs and over nothing.
        var button = part("hold-button")
        verify(button.width >= 48 && button.height >= 48)
        var tabs = part("titles-tabs")
        var top = notice.mapToItem(host.item, 0, 0).y
        verify(top >= tabs.mapToItem(host.item, 0, tabs.height).y)
        verify(line.mapToItem(host.item, 0, 0).y >= top + notice.height)
        compare(line.y, lineY + 92)                      // the line moved down for it
        verify(button.mapToItem(host.item, button.width, 0).x <= 400 - 22)
        verify(part("hold-words").lineCount <= 2); verify(!part("hold-words").truncated); verify(!part("hold-title").truncated)
        // Searching goes on as before.
        type("lantern"); press("kb-send")
        tryCompare(titles, "search", "found")
        compare(transportModel.titleSearches, ["lantern"])
        var first = part("result-0")
        verify(first.mapToItem(host.item, 0, 0).y >= line.mapToItem(host.item, 0, line.height).y)
        // The sheet carries the notice above its rows, and the rows send nothing.
        tapPart("result-0"); tryVerify(function() { return maybe("offer-0") !== null })
        var inSheet = part("sheet-hold-notice")
        verify(inSheet.visible)
        verify(part("offer-0").mapToItem(host.item, 0, 0).y >= inSheet.mapToItem(host.item, 0, inSheet.height).y)
        compare(part("offer-0").opacity, 0.5)
        tapPart("offer-0")
        verify(!titles.openOffer(0)); verify(!titles.open("rfKeepersHulu0001", "The Lantern Keepers", "app_hulu", ""))
        compare(transportModel.titleOpens, [])
        verify(titles.sheet !== null)
        titles.hide()
        // The recents: the notice again, the titles dimmed and not sent, removing still there.
        tapPart("titles-tab-recents")
        tryVerify(function() { return maybe("recent-rfRecentHarbor010") !== null && part("recent-rfRecentCopper013").y > 0 })
        verify(part("hold-notice").visible)
        var tile = part("recent-rfRecentHarbor010")
        verify(tile.mapToItem(host.item, 0, 0).y >= part("hold-notice").mapToItem(host.item, 0, 84).y)
        compare(tile.opacity, 0.5)
        tapItem(tile)
        compare(transportModel.titleOpens, []); compare(host.item.tab, "search")
        hold(part("recent-rfRecentOrbit0011")); verify(part("remove-card").visible)
        tapPart("remove-key")
        compare(transportModel.titleRemoved, ["rfRecentOrbit0011"])
        // TV IS WORKING: exactly one tv_title_resume, for this TV. Pressed again before the
        // gateway answers, nothing more goes.
        compare(transportModel.titleResumes, [])
        tapPart("hold-button")
        compare(transportModel.titleResumes, ["bedroom_tv"])
        verify(titles.resumeSent)
        compare(part("hold-button").opacity, 0.4)
        tapPart("hold-button"); verify(!titles.resume())
        compare(transportModel.titleResumes, ["bedroom_tv"])
        verify(part("hold-notice").visible)              // still held until the gateway says not
        compare(transportModel.titleOpens, [])
        // tv_titles without held: the notice goes, the page is as it was, and opens are sent again.
        transportModel.titleHeld = false
        tryVerify(function() { return !titles.held && maybe("hold-notice") === null })
        verify(!titles.resumeSent)
        tile = part("recent-rfRecentHarbor010")
        compare(tile.opacity, 1)
        waitForRendering(host.item, 200)                 // the row moves up where the notice was
        tapItem(tile)
        compare(transportModel.titleOpens, ["rfRecentHarbor010"])
        compare(transportModel.titleResumes, ["bedroom_tv"])
    }

    function test_a_result_the_gateway_no_longer_holds_is_searched_again() {
        // After a gateway restart the results on screen were refused (ref) again and again, nothing
        // sent to the TV, until the search was typed again.
        open()
        transportModel.titleOpenOutcome = "refused"; transportModel.titleOpenReason = "ref"
        find("lantern")
        compare(transportModel.titleSearches.length, 1)
        tapPart("result-2"); tryVerify(function() { return maybe("offer-1") !== null })
        tapPart("offer-1")
        compare(transportModel.titleOpens, ["rfStreetDisney006"])
        // The same words go out once more, and the Search page shows the new answer, keyboard down.
        tryVerify(function() { return transportModel.titleSearches.length === 2 })
        compare(transportModel.titleSearches[1], transportModel.titleSearches[0])
        compare(host.item.tab, "search"); compare(titles.tab, "search")
        compare(titles.notice.words, "RESULTS WERE OLD · SEARCHING AGAIN")
        tryVerify(function() { return titles.search === "found" })
        verify(!kb.open)
        compare(transportModel.titleOpens, ["rfStreetDisney006"])   // the open is never resent
        // A recents tile refused the same way searches nothing.
        tapPart("titles-tab-recents")
        tapItem(part("recent-rfKeepersHulu0001"))
        tryVerify(function() { return titles.opening === null })
        compare(transportModel.titleSearches.length, 2)
        compare(titles.notice.words, "NOT OPENED · SEARCH AGAIN")
    }

    function test_an_open_refused_as_held_shows_the_notice_and_the_button_sends_one_resume() {
        open()
        // The gateway holds opens, and this tablet has not been told (the state it has says nothing).
        transportModel.titleOpenOutcome = "refused"; transportModel.titleOpenReason = "held"
        find("lantern")
        verify(!titles.held)
        tapPart("result-0"); tryVerify(function() { return maybe("offer-0") !== null })
        tapPart("offer-0")
        compare(transportModel.titleOpens, ["rfKeepersHulu0001"])
        // Refused / held: back on the Search page, where the notice and its button are.
        tryVerify(function() { return titles.held })
        compare(host.item.tab, "search")
        tryVerify(function() { return maybe("hold-notice") !== null && part("hold-notice").visible })
        compare(part("hold-title").text, "LAST OPEN WASN’T CONFIRMED")
        compare(titles.notice.words, "LAST OPEN WASN’T CONFIRMED")
        // What was found is still there under it, the keyboard lowered to its bar.
        verify(!kb.open); settle()
        verify(part("result-0").mapToItem(host.item, 0, 62).y <= 569 - 48)
        verify(titles.opened === null)
        // No open is sent while it shows.
        tapPart("result-1"); tryVerify(function() { return maybe("offer-0") !== null })
        tapPart("offer-0")
        compare(transportModel.titleOpens, ["rfKeepersHulu0001"])
        titles.hide()
        // The button: one tv_title_resume with the TV's id; the gateway answers with its state,
        // without held, and the notice goes.
        tapPart("hold-button")
        compare(transportModel.titleResumes, ["bedroom_tv"])
        tryVerify(function() { return !titles.held && maybe("hold-notice") === null })
        // The same title opens now.
        tapPart("result-0"); tryVerify(function() { return maybe("offer-0") !== null })
        tapPart("offer-0")
        compare(transportModel.titleOpens, ["rfKeepersHulu0001", "rfKeepersHulu0001"])
        compare(host.item.tab, "tv")
        compare(transportModel.titleResumes, ["bedroom_tv"])
    }

    function test_an_open_that_ended_uncertain_leaves_the_notice_on_the_search_page() {
        open()
        transportModel.titleOpenOutcome = "unknown"; transportModel.titleOpenReason = "timeout"
        recents()
        tapPart("recent-rfRecentHarbor010")
        compare(host.item.tab, "tv")
        tryCompare(titles, "heroKind", "notice")
        compare(hero("hero-titled-label").text, "NOT CONFIRMED")
        // The gateway holds the TV from now on and says so.
        tryVerify(function() { return titles.held })
        mouseClick(part("nav-search"))
        tryVerify(function() { return maybe("hold-notice") !== null && part("hold-notice").visible })
        // With the link down the button sends nothing, and nothing is kept for later.
        transportModel.drop()
        tryVerify(function() { return !titles.usable })
        tapPart("hold-button"); verify(!titles.resume())
        compare(transportModel.titleResumes, [])
        transportModel.restore()
        tryVerify(function() { return titles.usable && titles.held })
        wait(60)
        compare(transportModel.titleResumes, [])
        tapPart("hold-button")
        compare(transportModel.titleResumes, ["bedroom_tv"])
        tryVerify(function() { return !titles.held })
    }

    // ---- the description: MORE and LESS ---------------------------------------------------------------
    function test_a_long_description_folds_to_three_lines_with_more_and_less() {
        open()
        find("star wars")
        tapPart("result-0"); tryVerify(function() { return maybe("sheet-body") !== null })
        var words = part("sheet-description"), more = part("sheet-more"), area = part("sheet-more-area"), scroll = part("sheet-scroll")
        var whole = titles.sheet.description
        verify(whole.length > 400)
        // Folded: three lines, and MORE.
        compare(words.text, whole)
        compare(words.lineCount, 3); verify(words.truncated)
        verify(more.visible); compare(part("sheet-more-word").text, "MORE")
        // A finger's worth to press, and it is on the sheet.
        verify(area.enabled); verify(area.height >= 48 && area.width >= 48)
        verify(more.mapToItem(host.item, 0, more.height).y <= host.item.navTop)
        // The rows are under it, on the sheet, as before.
        var offer = part("offer-0"), offerY = offer.mapToItem(host.item, 0, 0).y
        verify(offerY >= more.mapToItem(host.item, 0, more.height).y)
        verify(part("offer-1").mapToItem(host.item, 0, 64).y <= host.item.navTop)
        var folded = words.height
        // MORE: all of it, nothing cut; the word is LESS; the rows moved down under it.
        tapItem(more)
        verify(part("tv-title-sheet").item.expanded)
        verify(!words.truncated); verify(words.lineCount > 6)
        verify(words.height > folded)
        compare(part("sheet-more-word").text, "LESS"); verify(more.visible)
        verify(offer.mapToItem(host.item, 0, 0).y > offerY)
        // Taller than the sheet now: it scrolls, with its mark, down to the last row.
        verify(scroll.contentHeight > scroll.height); verify(scroll.interactive)
        verify(part("sheet-scroll-mark").visible)
        scroll.contentY = scroll.contentHeight - scroll.height
        var lastRow = part("offer-1")
        verify(lastRow.mapToItem(host.item, 0, lastRow.height).y <= host.item.navTop)
        // The picture, the title and the close mark did not move.
        verify(part("sheet-close").mapToItem(host.item, 0, 0).y >= 64)
        compare(part("sheet-title").text, "Star Wardens")
        // LESS: three lines again, from the top.
        scroll.contentY = 0
        tapItem(more)
        verify(!part("tv-title-sheet").item.expanded)
        compare(words.lineCount, 3); verify(words.truncated); compare(part("sheet-more-word").text, "MORE")
        compare(scroll.contentY, 0)
        compare(offer.mapToItem(host.item, 0, 0).y, offerY)
        // The text itself is the control too.
        mouseClick(words, 40, 20); verify(part("tv-title-sheet").item.expanded)
        // Another title starts folded.
        titles.hide()
        tapPart("result-1"); tryVerify(function() { return maybe("sheet-body") !== null && part("sheet-title").text === "Star Wardens: The Ember Gate" })
        verify(!part("tv-title-sheet").item.expanded)
        // None of it sent anything.
        compare(transportModel.titleOpens, [])
    }

    function test_a_title_with_no_description_shows_nothing_in_its_place() {
        open()
        find("star wars")
        part("results").contentY = 2 * 66               // the sixth row, whole
        tapPart("result-5"); tryVerify(function() { return maybe("sheet-body") !== null })
        compare(part("sheet-title").text, "Star Wardens: The Quiet Fleet")
        compare(titles.sheet.description, "")
        verify(!part("sheet-about").visible); compare(part("sheet-about").height, 0)
        verify(!part("sheet-more").visible)
        // The rows come straight after the heading.
        verify(part("sheet-open-on").visible)
        verify(part("offer-0").mapToItem(host.item, 0, 64).y <= host.item.navTop)
    }

    function test_with_the_link_down_nothing_is_sent_or_kept_for_later() {
        open()
        find("lantern")
        transportModel.drop()
        tryVerify(function() { return !titles.usable })
        // What was found stays, dimmed; nothing on the page sends anything.
        compare(part("search-tab").opacity, 0.5)
        compare(titles.results.length, 6)
        tapPart("result-0")
        verify(titles.sheet === null)
        tapPart("search-line"); tapItem(key("kb-bar"))
        verify(!kb.open)
        verify(!kb.canSend); verify(!titles.find("harbor"))
        tapPart("titles-tab-recents")
        compare(part("recents-tab").opacity, 0.5)
        tapPart("recent-rfRecentHarbor010")
        hold(part("recent-rfRecentHarbor010"))
        compare(part("search").item.asking, "")
        compare(transportModel.titleSearches, ["lantern"]); compare(transportModel.titleOpens, []); compare(transportModel.titleRemoved, [])
        // Back: nothing touched then goes out now.
        transportModel.restore()
        tryVerify(function() { return titles.usable })
        wait(100)
        compare(transportModel.titleSearches, ["lantern"]); compare(transportModel.titleOpens, []); compare(transportModel.titleRemoved, [])
    }

    function test_what_was_out_when_the_link_dropped_is_said_and_not_replayed() {
        open()
        transportModel.titleSearchAnswer = ""; transportModel.titleOpenOutcome = ""
        search(); type("lantern"); press("kb-send")
        compare(titles.search, "searching")
        transportModel.drop()
        tryCompare(titles, "search", "unavailable")
        compare(part("search-state").text, "CAN’T SEARCH NOW")
        transportModel.restore()
        tryVerify(function() { return titles.usable })
        // An open that was out is not confirmed.
        titles.noticeMs = 5000
        verify(titles.reopen("rfRecentHarbor010"))
        compare(titles.heroKind, "opening")
        transportModel.drop()
        // The link is down, so the card shows no title; the word is there when it returns.
        transportModel.restore()
        tryVerify(function() { return titles.usable })
        compare(titles.notice.words, "NOT CONFIRMED")
        wait(120)
        compare(transportModel.titleSearches, ["lantern"]); compare(transportModel.titleOpens, ["rfRecentHarbor010"])
    }

    // ---- recents --------------------------------------------------------------------------------------
    function recents() {
        host.item.tab = "search"
        tryVerify(function() { return maybe("search") !== null && part("search").item !== null })
        tapPart("titles-tab-recents")
        // The tiles are there and the grid has laid them out (a row below the first).
        tryVerify(function() { return maybe("recent-rfRecentHarbor010") !== null && part("recent-rfRecentCopper013").y > 0 })
        return part("search").item
    }
    function test_recents_are_this_tvs_three_in_a_row_pins_first_then_newest() {
        open()
        transportModel.tvPins = [{ label: "Morning news", app: "app_youtube" }]
        var page = recents()
        tryVerify(function() { return maybe("pin-app_youtube-0") !== null && part("recent-rfRecentOrbit0011").y > 0 })
        // Headed by this room's TV.
        var heading = part("recents-heading")
        compare(heading.children[0].text, "DEN TV"); compare(heading.children[1].text, " · OPENED FROM THIS ROOM")
        // The pin, the title that is kept, then the rest as the gateway orders them.
        var keys = []
        for (var i = 0; i < page.tiles.length; ++i) keys.push(page.tiles[i].key)
        compare(keys, ["pin-app_youtube-0", "recent-rfRecentHarbor010", "recent-rfKeepersHulu0001", "recent-rfRecentOrbit0011", "recent-rfRecentMarsh0012",
                       "recent-rfTapesYoutube007", "recent-rfRecentCopper013", "recent-rfRecentMarrow014", "recent-rfRecentKite00015"])
        // Three in a row: the fourth tile starts the second row under the first.
        var first = part(keys[0]), second = part(keys[1]), third = part(keys[2]), fourth = part(keys[3])
        var at = function(t) { return t.mapToItem(page, 0, 0) }
        compare(at(first).y, at(second).y); compare(at(second).y, at(third).y)
        verify(at(first).x < at(second).x && at(second).x < at(third).x)
        compare(at(fourth).x, at(first).x); verify(at(fourth).y > at(first).y)
        verify(at(third).x + third.width <= page.width)
        verify(first.width >= 100 && first.height >= 48)
        // The name underneath, year and kind, and when; a pin says so.
        compare(part("name-recent-rfRecentHarbor010").text, "Harbor Nine")
        compare(part("meta-recent-rfRecentHarbor010").text, "2024 · SERIES")
        compare(part("when-recent-rfRecentHarbor010").text, "2 H AGO")
        compare(part("when-recent-rfRecentOrbit0011").text, "YESTERDAY")
        compare(part("meta-recent-rfRecentKite00015").text, "FILM")          // no year from the source
        compare(part("name-pin-app_youtube-0").text, "Morning news"); compare(part("meta-pin-app_youtube-0").text, "PINNED")
        // Nothing was opened from here yet: no tile carries the accent.
        verify(!part("here-recent-rfKeepersHulu0001").visible)
        compare(part("when-recent-rfKeepersHulu0001").text, "NOW")
        // No keyboard on this tab.
        verify(!part("tv-find-dock").visible)
        compare(transportModel.titleOpens, [])
    }

    function test_a_tap_on_a_recent_opens_it_again_once() {
        open()
        transportModel.titleOpenOutcome = ""
        recents()
        tapPart("recent-rfRecentMarsh0012")
        compare(transportModel.titleOpens, ["rfRecentMarsh0012"])
        compare(host.item.tab, "tv")
        tryVerify(function() { return hero("hero-titled").visible })
        compare(hero("hero-titled-label").text, "OPENING · HBO")
        compare(hero("hero-titled-title").text, "Saltmarsh Road")
        compare(transportModel.tvSent, [])
    }

    function test_a_pinned_app_opens_with_its_own_key() {
        open()
        transportModel.tvPins = [{ label: "Morning news", app: "app_youtube" }]
        recents()
        tryVerify(function() { return maybe("pin-app_youtube-0") !== null && part("recent-rfRecentOrbit0011").y > 0 })
        tapPart("pin-app_youtube-0")
        compare(transportModel.tvSent, ["app_youtube"])
        compare(transportModel.titleOpens, [])
        compare(host.item.tab, "tv")
    }

    function test_press_and_hold_shows_remove_only_and_a_tap_away_puts_it_away() {
        open()
        transportModel.tvPins = [{ label: "Morning news", app: "app_youtube" }]
        var page = recents()
        tryVerify(function() { return maybe("pin-app_youtube-0") !== null && part("recent-rfRecentOrbit0011").y > 0 })
        var card = part("remove-card")
        verify(!card.visible)
        hold(part("recent-rfRecentOrbit0011"))
        compare(page.asking, "rfRecentOrbit0011")
        verify(card.visible)
        compare(transportModel.titleOpens, [])           // the hold opened nothing
        // REMOVE, alone: no KEEP anywhere on the page.
        verify(part("remove-key").visible); verify(part("remove-key").height >= 48)
        var words = []
        function walk(item) { if (item.visible && item.text !== undefined) words.push(String(item.text)); for (var i = 0; i < item.children.length; ++i) walk(item.children[i]) }
        walk(card)
        compare(words, ["REMOVE"])
        verify(maybe("keep-rfRecentOrbit0011") === null); verify(maybe("keep-key") === null)
        // The card sits over that tile.
        var tile = part("recent-rfRecentOrbit0011")
        var where = tile.mapToItem(page, 0, 0)
        verify(Math.abs(card.x - where.x) <= 6 && Math.abs(card.y - where.y) <= 6)
        // A tap anywhere else puts it away: nothing is removed, and the tile under the tap is not opened.
        tapPart("recent-rfRecentHarbor010")
        compare(page.asking, ""); verify(!card.visible)
        compare(transportModel.titleRemoved, []); compare(transportModel.titleOpens, []); compare(transportModel.titleKept, [])
        compare(host.item.tab, "search")
        // A tap on the card beside the button is not "away" and removes nothing.
        hold(part("recent-rfRecentOrbit0011")); verify(card.visible)
        mouseClick(card, card.width / 2, 8)
        verify(card.visible); compare(transportModel.titleRemoved, [])
        // REMOVE: one request for that title; the tile goes when the gateway sends the shorter list.
        tapPart("remove-key")
        compare(transportModel.titleRemoved, ["rfRecentOrbit0011"])
        compare(page.asking, "")
        tryVerify(function() { return maybe("recent-rfRecentOrbit0011") === null })
        compare(titles.recent.length, 7)
        compare(transportModel.titleOpens, []); compare(transportModel.titleKept, [])
        // Leaving the tab puts it away too; a pin is written on the gateway and never asks.
        hold(part("recent-rfRecentHarbor010")); verify(card.visible)
        titles.tab = "search"; compare(page.asking, "")
        titles.tab = "recents"
        hold(part("pin-app_youtube-0"))
        compare(page.asking, ""); verify(!card.visible)
        compare(transportModel.titleRemoved, ["rfRecentOrbit0011"])
    }

    function test_nothing_opened_yet_says_so_once() {
        open()
        transportModel.titleRecent = []
        host.item.tab = "search"
        tryVerify(function() { return maybe("search") !== null && part("search").item !== null })
        tapPart("titles-tab-recents")
        verify(part("recents-empty").visible)
        compare(part("recents-empty").text, "TITLES YOU OPEN SHOW UP HERE")
        compare(part("search").item.tiles.length, 0)
    }

    // ---- pictures --------------------------------------------------------------------------------------
    function test_a_picture_is_asked_for_only_when_it_is_about_to_be_drawn() {
        open()
        compare(transportModel.titleThumbAsks, [])       // the TV page draws no title
        find("lantern")
        // The results' handles, each once; none of the recents' yet.
        tryCompare(transportModel, "titleThumbAsks", ["thKeepers00000001", "thLanternfish0002", "thTapesStill00004", "thWinter000000005"])
        tapPart("titles-tab-recents")
        tryVerify(function() { return transportModel.titleThumbAsks.indexOf("thHarborNine00006") >= 0 })
        tryVerify(function() { return transportModel.titleThumbAsks.length === 8 })     // every handle once, shared ones not twice
        tryCompare(transportModel, "titleThumbsOut", 0)
        var asked = transportModel.titleThumbAsks.slice()
        tapPart("titles-tab-search"); tapPart("titles-tab-recents")
        wait(80)
        compare(transportModel.titleThumbAsks, asked)
        compare(transportModel.titleThumbCalls, 8)       // and no request was ever repeated
    }

    function test_a_long_list_asks_only_for_the_pictures_near_view_a_few_at_a_time() {
        open()
        transportModel.titleThumbMs = 40
        find("star wars")
        var list = part("results")
        var handle = function(i) { return titles.results[i].thumb }
        // In view and two rows beyond: the first eight rows (the fifth has no picture).
        var first = [handle(0), handle(1), handle(2), handle(3), handle(5), handle(6), handle(7)]
        tryCompare(transportModel, "titleThumbAsks", first)
        tryCompare(transportModel, "titleThumbsOut", 0)
        compare(transportModel.titleThumbAsks, first)    // and no more once those came
        // Never more than a handful out at once: far under the contract's bound.
        verify(transportModel.titleThumbsOutMost >= 1)
        verify(transportModel.titleThumbsOutMost <= titles.thumbsAtOnce)
        compare(titles.thumbsAtOnce, 4)
        verify(titles.thumbsAtOnce < transportModel.titleThumbsOutstandingMost)
        verify(transportModel.ready)                     // the session was never dropped for it
        // The pictures that came are drawn.
        verify(findChild(part("result-art-0"), "art-picture").visible)
        verify(!findChild(part("result-art-12"), "art-picture").visible)
        // The far end: its rows' pictures are asked for now; the rows passed over never were.
        list.contentY = list.contentHeight - list.height
        tryVerify(function() { return transportModel.titleThumbAsks.indexOf(handle(28)) >= 0 })
        tryCompare(transportModel, "titleThumbsOut", 0)
        verify(transportModel.titleThumbAsks.indexOf(handle(12)) < 0)
        verify(transportModel.titleThumbAsks.indexOf(handle(15)) < 0)
        var withPictures = 0
        for (var i = 0; i < 30; ++i) if (handle(i)) ++withPictures
        compare(withPictures, 24)
        verify(transportModel.titleThumbAsks.length < withPictures)
        verify(transportModel.titleThumbsOutMost <= titles.thumbsAtOnce)
        // Back at the top, and through the middle: a handle is asked for once, however often its row is passed.
        list.contentY = 0; wait(60)
        list.contentY = 12 * 66
        tryVerify(function() { return transportModel.titleThumbAsks.indexOf(handle(12)) >= 0 })
        list.contentY = 0; list.contentY = 12 * 66; list.contentY = 0
        tryCompare(transportModel, "titleThumbsOut", 0)
        wait(80)
        compare(transportModel.titleThumbCalls, transportModel.titleThumbAsks.length)
        verify(transportModel.titleThumbsOutMost <= titles.thumbsAtOnce)
    }

    function test_a_row_flicked_past_before_its_turn_is_not_asked_for() {
        open()
        transportModel.titleArt = "never"                // asked for; none has come yet
        find("star wars")
        var list = part("results")
        var handle = function(i) { return titles.results[i].thumb }
        // Seven are wanted: four go, three wait their turn here.
        var four = [handle(0), handle(1), handle(2), handle(3)]
        tryCompare(transportModel, "titleThumbAsks", four)
        compare(transportModel.titleThumbsOut, 4)
        compare(titles.thumbQueue, [handle(5), handle(6), handle(7)])
        // The far end and back: the far rows wanted theirs and no longer do; nothing more went.
        list.contentY = list.contentHeight - list.height
        verify(titles.thumbQueue.indexOf(handle(5)) < 0); verify(titles.thumbQueue.indexOf(handle(28)) >= 0)
        list.contentY = 0
        compare(titles.thumbQueue, [handle(5), handle(6), handle(7)])
        wait(60)
        compare(transportModel.titleThumbAsks, four)
        // The pictures come: the ones still wanted go next, the ones flicked past never.
        transportModel.titleArt = "all"; transportModel.titleThumbTimer.restart()
        tryCompare(transportModel, "titleThumbAsks", four.concat([handle(5), handle(6), handle(7)]))
        tryCompare(transportModel, "titleThumbsOut", 0)
        wait(60)
        compare(transportModel.titleThumbAsks.length, 7)
        compare(transportModel.titleThumbCalls, 7)
        verify(transportModel.titleThumbsOutMost <= titles.thumbsAtOnce)
        // The link dropping forgets what waited; back, what is in view is asked for afresh, bounded as before.
        list.contentY = 12 * 66
        tryCompare(transportModel, "titleThumbsOut", 0)
        transportModel.drop()
        tryVerify(function() { return !titles.usable })
        compare(titles.thumbQueue, [])
        transportModel.restore()
        tryVerify(function() { return titles.usable })
        tryCompare(transportModel, "titleThumbsOut", 0)
        verify(transportModel.titleThumbsOutMost <= titles.thumbsAtOnce)
    }

    function test_a_picture_is_drawn_when_it_arrives_and_the_services_mark_stands_in_until_then() {
        open()
        transportModel.titleArt = "never"                // asked for; none has come
        find("lantern")
        var art = part("result-art-0")
        var picture = findChild(art, "art-picture"), mark = findChild(art, "art-mark"), box = findChild(art, "art-box")
        verify(box.visible)                              // the box is always there
        verify(!picture.visible)
        verify(mark.visible)                             // the app's mark, not initials
        compare(mark.children[0].text, "hulu")           // the first service that has it
        // The row is complete without it.
        compare(part("result-title-0").text, "The Lantern Keepers")
        var size = Qt.size(art.width, art.height)
        // The source has none for the third: the same stand-in, and nothing was asked.
        verify(findChild(part("result-art-2"), "art-mark").visible)
        compare(findChild(part("result-art-2"), "art-mark").children[0].text, "max")
        verify(transportModel.titleThumbAsks.indexOf(null) < 0)
        // No service and no picture: the plain box alone.
        verify(!findChild(part("result-art-4"), "art-mark").visible)
        verify(!findChild(part("result-art-4"), "art-picture").visible)
        // They arrive: the picture takes the mark's place; nothing changes size.
        transportModel.titleArt = "all"; transportModel.titleThumbTimer.restart()
        tryVerify(function() { return picture.visible })
        verify(!mark.visible)
        compare(Qt.size(art.width, art.height), size)
        verify(String(picture.source).indexOf("qrc:/simulator/title-art/") === 0)
        // Still none for the third.
        verify(findChild(part("result-art-2"), "art-mark").visible)
    }

    function test_the_gateway_having_no_picture_leaves_the_mark() {
        open()
        transportModel.titleArt = "none"
        var page = recents()
        tryVerify(function() { return transportModel.tvTitleThumbs["thHarborNine00006"] === "" })
        var art = part("art-recent-rfRecentHarbor010")
        verify(!findChild(art, "art-picture").visible)
        verify(findChild(art, "art-mark").visible)
        compare(findChild(art, "art-mark").children[0].text, "N")
        verify(!findChild(art, "art-badge").visible)     // a corner mark only on a picture
        compare(part("name-recent-rfRecentHarbor010").text, "Harbor Nine")       // the name underneath is enough
    }

    function test_the_card_uses_the_recents_picture_or_the_services_mark() {
        open()
        transportModel.titleAlready()
        tryCompare(titles, "heroKind", "opened")
        compare(titles.heroThumb, "thKeepers00000001")
        var art = hero("hero-art")
        tryVerify(function() { return findChild(art, "art-picture").visible })
        verify(findChild(art, "art-badge").visible)      // the service's mark on its corner
        verify(!findChild(art, "art-mark").visible)
    }

    // ---- another look --------------------------------------------------------------------------------
    function test_a_light_pack_draws_the_same_page_in_its_own_tokens() {
        test.look = lightTokens
        open()
        find("lantern")
        compare(part("search-state").text, "6 FOUND")
        verify(Qt.colorEqual(part("search-state").color, lightTokens.accent))
        verify(Qt.colorEqual(part("result-title-0").color, lightTokens.text))
        verify(Qt.colorEqual(kb.sheet, "#FFFFFF"))
        tapPart("result-0"); tryVerify(function() { return maybe("sheet-body") !== null })
        verify(Qt.colorEqual(part("sheet-body").color, "#FFFFFF"))
        verify(Qt.colorEqual(part("sheet-open-on").color, lightTokens.accent2))
        tapPart("offer-1")
        compare(transportModel.titleOpens, ["rfKeepersNflx0002"])
        compare(host.item.tab, "tv")
        tryVerify(function() { return titles.report.opened !== null })
        compare(hero("hero-titled-label").text, "OPENED FROM HERE · NETFLIX · 10:42 PM")
        verify(Qt.colorEqual(hero("hero-titled-label").color, lightTokens.accent2))
    }
}
