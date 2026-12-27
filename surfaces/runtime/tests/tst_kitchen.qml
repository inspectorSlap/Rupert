import QtQuick
import QtTest
// Kitchen pack v2, driven through its real QML with the simulator's scripted transport and its
// room-lights binding (protocol/room-lights-v1.md). These are simulator checks. They say
// nothing about touch, timing or power on the tablet.
TestCase {
    id: test
    name: "KitchenPack"
    width: 400; height: 640
    visible: true
    when: windowShown

    Loader { id: host; anchors.fill: parent }

    readonly property var everything: ["roomlights", "tv"]
    // Screen positions.
    readonly property point roomSwitch: Qt.point(348, 80)
    // The scene strip on Lights: six columns across 20 to 380, y 108 to 182.
    function keyAt(i, y) { return Qt.point(28 + (i + 0.5) * 344 / 6, y) }
    readonly property point morning: keyAt(0, 150)
    readonly property point cooking: keyAt(1, 150)
    readonly property point dinner: keyAt(2, 150)
    readonly property point evening: keyAt(3, 150)
    readonly property point fullOn: keyAt(4, 150)
    readonly property point allOff: keyAt(5, 150)
    // Light rows (Lights v4: a stack of sliders under area headings): a point on a light's name, and the screen x of a
    // level on its track.
    function rowAt(id) { var n = findChild(row(id), "row-name-area"); verify(n !== null, id); return n.mapToItem(test, 40, n.height / 2) }
    function trackX(id, level) { var t = findChild(row(id), "row-track"); return t.mapToItem(test, t.width * level / 100, 0).x }
    // Home: the TV card's keys.
    readonly property point homePower: Qt.point(154, 366)
    readonly property point homeVolumeDown: Qt.point(214, 366)
    readonly property point homeVolumeUp: Qt.point(300, 366)
    readonly property point homeMute: Qt.point(350, 366)
    property bool waking: false

    // start: which state the simulated kitchen opens in: "" (Cooking), "none" or "adjusted".
    // extra: { nine: the kitchen's nine lights, offline: a light switched off at the wall,
    //         save: "off" for a gateway that keeps no saved scenes, outcome: how a save is answered }.
    function open(scenario, features, start, tab, phase, extra) {
        host.source = ""
        var more = extra || {}
        transportModel.resultMs = 30
        transportModel.nine = more.nine === true
        transportModel.offlineLight = more.offline || ""
        sceneSave.reset(); sceneSave.answerMs = 40
        sceneSave.on = more.save !== "off"; sceneSave.outcome = more.outcome || "saved"
        recipeModel.reset(); screenWake.woken = 0
        transportModel.room = "kitchen"
        transportModel.features = features || []
        transportModel.startLamps = start || "cooking"
        transportModel.reset(scenario || "normal")
        transportModel.tvKeys = ["power_on", "power_off", "volume_up", "volume_down", "mute_on", "mute_off",
                                 "up", "down", "left", "right", "ok", "back", "home", "app_netflix"]
        screenBrightness.phase = phase || "awake"
        screenBrightness.available = true
        panelWindow.exposed = true
        fixtures.capabilities = []
        fixtures.tab = tab || ""
        fixtures.toneOpen = false
        fixtures.modeOpen = false
        fixtures.wakeCover = waking
        fixtures.nowIso = "2026-12-09T17:42:00"
        battery.percent = 82; battery.charging = false
        host.source = "qrc:/surfaces/kitchen/Surface.qml"
        compare(host.status, Loader.Ready)
        waitForRendering(host.item)
    }
    function part(name) { var p = findChild(host.item, name); verify(p !== null, name); return p }
    function maybe(name) { return findChild(host.item, name) }
    function row(id) { return part("row-" + id) }
    function inRow(id, name) { var p = findChild(row(id), name); verify(p !== null, id + " " + name); return p }
    function scene(id) { var p = findChild(part("scenes"), "scene-" + id); verify(p !== null, id); return p }
    function homeScene(id) { var p = findChild(part("home-scenes"), "scene-" + id); verify(p !== null, id); return p }
    function adjustedDot(id) { return findChild(scene(id), "scene-adjusted").visible }
    function center(item) { return item.mapToItem(test, item.width / 2, item.height / 2) }
    function tap(p) { mouseClick(test, p.x, p.y) }
    function settle() { tryVerify(function() { return transportModel.kPending === null }) }
    function asked(target, kind, value) {
        var p = transportModel.kPending
        verify(p !== null, "a request is out")
        compare(p.target, target); compare(p.kind, kind); compare(p.value, value)
    }
    // ---- SEARCH: the TV's titles (tv-titles-v1) ---------------------------------------------------
    readonly property var withTv: ["room-lights", "tv", "apps"]
    function test_without_the_tvs_titles_the_kitchen_is_as_built() {
        open("normal", withTv)
        compare(host.item.tabs, ["home", "lights", "tv"])
        verify(maybe("nav-search") === null); verify(!host.item.titles.present); compare(part("search").item, null)
    }
    function test_with_the_tvs_titles_the_kitchen_has_search_in_its_own_look() {
        open("normal", withTv.concat(["tvtitles"]))
        transportModel.titleMs = 30; transportModel.titleNow = "2026-12-09T17:42:00"
        tryVerify(function() { return host.item.titles.present })
        compare(host.item.tabs, ["home", "lights", "tv", "search"])
        compare(host.item.tab, "lights")                         // it opens where it always did
        compare(part("nav-home").width, part("nav-search").width)
        mouseClick(part("nav-search"))
        tryVerify(function() { return part("search").item !== null })
        var page = part("search").item, kb = host.item.findKeyboard
        compare(host.item.titles.tab, "recents"); verify(!kb.open)      // Recents first, no keyboard
        compare(page.width, 360); compare(page.height, 521)
        compare(host.item.titles.tvId, "kitchen_tv"); compare(page.tvName, "KITCHEN TV")
        verify(Qt.colorEqual(page.ground, "#F4F5F7")); verify(Qt.colorEqual(kb.sheet, "#FFFFFF"))
        mouseClick(part("titles-tab-search"))
        verify(kb.open); tryCompare(kb, "y", 569 - 300)
        var keys = "harbor"
        for (var i = 0; i < keys.length; ++i) mouseClick(findChild(kb, "kb-key-" + keys.charAt(i)))
        mouseClick(findChild(kb, "kb-send"))
        compare(transportModel.titleSearches, ["harbor"])
        tryCompare(host.item.titles, "search", "found")
        mouseClick(part("result-1"))
        tryVerify(function() { return maybe("offer-0") !== null })
        compare(part("sheet-open-on").text, "OPEN ON KITCHEN TV")
        mouseClick(part("offer-0"))
        compare(transportModel.titleOpens, ["rfLanternfish0004"])
        compare(host.item.tab, "tv")
        verify(host.item.tvHold.holding)                         // this tablet is the TV's remote now
        tryVerify(function() { return part("tv").item !== null && host.item.titles.report.opened !== null })
        var remote = part("tv").item
        tryVerify(function() { return findChild(remote, "hero-titled").visible })
        mouseClick(part("nav-search"))
        tryVerify(function() { return maybe("recent-rfLanternfish0004") !== null })
        compare(part("recents-heading").children[0].text, "KITCHEN TV")
        compare(transportModel.kPending, null)                   // the lights are untouched
    }

    function light(id) { var l = transportModel.kLights; for (var i = 0; i < l.length; ++i) if (l[i].id === id) return l[i]; return null }
    // A finger along a row, from one x to another (screen coordinates), in small steps.
    function slide(y, from, to) {
        mousePress(test, from, y)
        var step = from < to ? 8 : -8
        for (var x = from + step; (step > 0 ? x < to : x > to); x += step) mouseMove(test, x, y, 5)
        mouseMove(test, to, y, 5)
        mouseRelease(test, to, y)
    }
    function cleanup() {
        host.source = ""; transportModel.room = "bedroom"; transportModel.startLamps = "left"; waking = false
        transportModel.features = []
        transportModel.reset("normal")
        fixtures.capabilities = []; fixtures.wakeCover = true; fixtures.tab = ""; fixtures.toneOpen = false; fixtures.modeOpen = false
        fixtures.doorbellRingMs = 0; fixtures.doorbellPersonMs = 0; fixtures.doorbellFailedMs = 0; fixtures.doorbellCallSeconds = 0
        transportModel.tvKeys = ["power_on", "power_off", "mute_on", "mute_off", "up", "down", "left", "right", "ok", "back", "home", "volume_up", "volume_down"]
    }

    // ---- Lights ---------------------------------------------------------------------------------

    function test_nothing_until_the_room_is_reported() {
        // A gateway without room lights: no switch, no scenes, no rows; nothing can be asked.
        open("normal", ["tv"])
        verify(!host.item.room.present)
        compare(part("room-switch").item, null); compare(part("scenes").item, null)
        verify(!part("rows").visible)
        compare(maybe("row-kitchen"), null)
        tap(roomSwitch); tap(cooking); tap(Qt.point(60, 240))
        compare(transportModel.attempts, 0); compare(transportModel.sent, 0)
        // With the binding, everything is there, labelled by the gateway.
        open("normal", everything)
        verify(host.item.room.present)
        verify(part("room-switch").item !== null); verify(part("scenes").item !== null)
        verify(part("rows").visible)
        compare(row("corner_lamp").entry.label, "Corner lamp")
        compare(row("corner_lamp").entry.area, "Sitting")
    }

    function test_rows_are_absent_offline_at_start_and_kept_unknown_when_the_link_drops() {
        open("offline", everything)
        verify(!host.item.room.present)
        compare(part("room-switch").item, null); verify(!part("rows").visible)
        compare(part("lights-line").text, "OFFLINE")
        // Live, then the session is lost: the rows stay where they are and nothing is off.
        open("normal", everything)
        transportModel.drop()
        tryCompare(part("status-text"), "text", "SYNCING")
        verify(part("rows").visible)
        for (var i = 0; i < 5; ++i) compare(host.item.room.lights.get(i).word, "—")
        compare(part("room-switch").item.known, false)                  // the knob in the middle
        tap(roomSwitch); tap(cooking); tap(rowAt("kitchen")); slide(rowAt("counter").y, trackX("counter", 10), trackX("counter", 80))
        compare(transportModel.attempts, 0)
        transportModel.restore()
        tryCompare(part("status-text"), "text", "LIVE")
        compare(row("counter").entry.word, "80")
    }

    function test_scenes_come_in_the_gateways_order_and_show_their_state() {
        open("normal", everything)
        var s = host.item.room.scenes
        compare(s.count, 5)
        compare([s.get(0).label, s.get(1).label, s.get(2).label, s.get(3).label, s.get(4).label], ["Morning", "Cooking", "Dinner", "Evening", "Full on"])
        compare(scene("cooking").state, "active"); compare(scene("dinner").state, "idle")
        verify(scene("cooking").chosen); verify(!scene("dinner").chosen)
        transportModel.resultMs = 300
        tap(dinner)
        compare(transportModel.sent, 1); asked("room", "scene", "dinner")
        compare(scene("dinner").state, "pending")
        verify(scene("dinner").sending); verify(!scene("dinner").chosen)     // asked for is never shown as done
        compare(part("lights-line").text, "DINNER · SENDING")
        tryCompare(scene("dinner"), "state", "active")
        compare(scene("cooking").state, "idle")
        // Dinner sets the kitchen ceiling bright; Morning and Evening use its evening mode.
        compare(light("kitchen").mode, "bright"); compare(light("hall").level, 20)
        tap(morning)
        tryCompare(scene("morning"), "state", "active")
        compare(light("kitchen").mode, "evening"); compare(light("table").on, false)
        compare(row("kitchen").entry.mode, "evening")
        compare(inRow("kitchen", "mode-tag-text").text, "EVENING")
        compare(transportModel.sent, 2)
        // The scene shown can be applied again.
        tap(morning)
        compare(transportModel.sent, 3); asked("room", "scene", "morning")
        settle()
    }

    function test_the_switch_turns_every_light_off_and_on_and_is_not_a_scene() {
        open("normal", everything)
        compare(part("lights-line").text, "5 OF 5 ON")
        var sw = part("room-switch").item
        verify(sw.on)
        tap(roomSwitch)
        compare(transportModel.sent, 1); asked("room", "power", false)
        tryCompare(part("lights-line"), "text", "0 OF 5 ON")
        verify(!sw.on)
        for (var i = 0; i < 5; ++i) verify(host.item.room.scenes.get(i).state !== "active")
        verify(scene("all_off").chosen)
        tap(roomSwitch)
        compare(transportModel.sent, 2); asked("room", "power", true)
        tryCompare(part("lights-line"), "text", "5 OF 5 ON")
        verify(sw.on)
        // Any light on is on: one light on and a tap asks for all off.
        tap(roomSwitch); settle()
        tap(rowAt("hall")); settle()
        compare(part("lights-line").text, "1 OF 5 ON"); verify(sw.on)
        tap(roomSwitch)
        asked("room", "power", false)
        settle()
    }

    function test_full_on_is_every_light_at_full_and_all_off_is_the_room_switch() {
        open("normal", everything)
        tap(fullOn)
        compare(transportModel.sent, 1); asked("room", "scene", "full_on")
        settle()
        tryVerify(function() { return scene("full_on").chosen })
        for (var i = 0; i < 5; ++i) { compare(transportModel.kLights[i].on, true); compare(transportModel.kLights[i].level, 100) }
        verify(!scene("all_off").chosen)
        tap(allOff)
        compare(transportModel.sent, 2); asked("room", "power", false)
        settle()
        tryCompare(part("lights-line"), "text", "0 OF 5 ON")
        verify(scene("all_off").chosen); verify(!scene("full_on").chosen)
        // Full on again from off: full, not as it was left.
        tap(allOff); settle(); tap(fullOn); settle()
        compare(light("table").level, 100)
    }

    function test_home_has_the_same_six_keys_under_the_tv() {
        open("normal", everything, "", "home")
        var strip = part("home-scenes").item
        compare(part("home-scenes").y, 416); compare(strip.height, 130)
        verify(part("home-scenes").y + strip.height < 569)                // clear of the navigation
        var ids = ["morning", "cooking", "dinner", "evening", "full_on", "all_off"], last = 0
        for (var i = 0; i < ids.length; ++i) {
            var k = homeScene(ids[i])
            verify(k.width >= 56 && k.height >= 48, ids[i]); verify(k.x >= last - 0.01); last = k.x + k.width
            verify(!findChild(k, "scene-label").truncated, ids[i] + " fits")
        }
        compare(findChild(strip, "strip-line").text, "5 OF 5 ON")
        tap(keyAt(2, 490))
        compare(transportModel.sent, 1); asked("room", "scene", "dinner")
        compare(findChild(strip, "strip-line").text, "DINNER · SENDING")
        settle()
        tryVerify(function() { return homeScene("dinner").chosen })
        verify(scene("dinner").chosen)                                   // Lights says the same
        tap(keyAt(5, 490)); asked("room", "power", false); settle()
        tryCompare(findChild(strip, "strip-line"), "text", "0 OF 5 ON")
        compare(transportModel.tvSent, [])                               // the TV is its own lane
        // Without the room's lights Home is the clock and the TV.
        open("normal", ["tv"], "", "home")
        compare(part("home-scenes").item, null); verify(part("home-tv").item !== null)
    }

    function test_nine_lights_in_four_areas_fit_and_a_choice_stays_by_its_light() {
        // Nine lights, headed by their areas in the gateway's order.
        open("normal", everything, "", "", "", { nine: true })
        compare(host.item.room.lights.count, 9)
        verify(!part("rows").interactive)                                // no scrolling for nine
        var hall = row("hall")
        verify(hall.mapToItem(test, 0, hall.height).y <= 569)          // the last row above the navigation
        compare(part("area-kitchen").text, "KITCHEN"); compare(part("area-table").text, "EATING")
        compare(part("area-sofa").text, "SITTING"); compare(part("area-hall").text, "HALL")
        verify(!part("area-counter").visible); verify(!part("area-window_seat").visible)    // one heading an area
        tap(center(inRow("kitchen", "mode-tag")))
        var card = part("mode-sheet").children[1]
        verify(card.y >= row("kitchen").mapToItem(test, 0, 32).y)       // under the first row
        verify(card.y + card.height <= 569)
        tap(Qt.point(200, 90))
        tap(center(inRow("corner_lamp", "tone-dot")))
        card = part("tone-sheet").children[1]
        var lamp = row("corner_lamp").mapToItem(test, 0, 0).y
        verify(card.y + card.height <= lamp || card.y >= lamp + 32)     // the lamp in view
        verify(card.y >= 48 && card.y + card.height <= 569)
    }

    function test_a_light_off_at_the_wall_says_offline_and_takes_nothing() {
        open("normal", everything, "dinner", "", "", { nine: true, offline: "stove" })
        compare(row("stove").state, "unavailable")
        compare(inRow("stove", "row-value").text, "OFFLINE")
        verify(!inRow("stove", "row-knob").visible)
        tap(rowAt("stove"))
        slide(rowAt("stove").y, trackX("stove", 10), trackX("stove", 80))
        compare(transportModel.attempts, 0)
        // The rest of the room is the room: Dinner is still Dinner, and a scene can be picked.
        compare(scene("dinner").state, "active")
        tap(cooking)
        compare(transportModel.sent, 1)
    }

    // ---- holding a scene saves it (scene-save-v1) ---------------------------------
    function hold(p, ms) { mousePress(test, p.x, p.y); wait(ms); mouseRelease(test, p.x, p.y) }
    // A part of the hint line under the Lights page's strip.
    function said(name) { var p = findChild(part("hint"), name); verify(p !== null, name); return p }
    function test_a_held_scene_asks_and_yes_saves_the_room_as_it_is() {
        open("normal", everything, "dinner", "", "", { nine: true, offline: "stove" })
        compare(part("hint").visible, true)
        compare(said("save-hint").text, "HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE")
        transportModel.kitchenReport("table", true, 40)                  // the room changed since Dinner
        tryCompare(scene("dinner"), "state", "adjusted")
        // Held for a second: the ring fills, the hint says so, and nothing is applied.
        mousePress(test, dinner.x, dinner.y); wait(400)
        verify(findChild(scene("dinner"), "scene-hold").progress > 0)
        compare(said("save-hint").text, "KEEP HOLDING TO SAVE DINNER")
        wait(800)
        verify(part("save-sheet").visible)
        mouseRelease(test, dinner.x, dinner.y)
        compare(transportModel.sent, 0); compare(sceneSave.asked, [])
        // The sheet: the scene's name, the question, every light at its level, the offline light named.
        verify(host.item.saveSheet.open)
        compare(part("save-title").text, "Save as the new Dinner?")
        compare(part("save-body").text, "Do you want to save this as the new setting?")
        var rows = host.item.saveSheet.rows
        compare(rows.length, 9)
        compare(rows[2].label, "Table"); compare(rows[2].value, "40")
        compare(rows[4].label, "Wood stove"); compare(rows[4].value, "50*")
        compare(rows[7].value, "40 · warm"); compare(rows[8].value, "off")
        compare(part("save-remark").text, "* Wood stove is offline, so it keeps the Dinner level it had.")
        // Yes: one save, then DINNER SAVED · UNDO under the strip.
        tap(center(part("save-yes")))
        verify(!host.item.saveSheet.open)
        compare(sceneSave.asked, ["room dinner save"])
        tryCompare(said("save-hint"), "text", "DINNER SAVED · ")
        verify(said("save-undo").visible)
        compare(transportModel.sent, 0)                                   // saving sends nothing to a light
        // UNDO: one more request, and the hint says it was put back.
        tap(center(said("save-undo-area")))
        compare(sceneSave.asked, ["room dinner save", "room dinner undo"])
        tryCompare(said("save-hint"), "text", "DINNER PUT BACK")
    }

    function test_letting_go_early_does_nothing_and_a_tap_still_applies_the_scene() {
        open("normal", everything, "", "", "", { nine: true })
        hold(dinner, 700)                                                  // after a tap, before the second
        verify(!host.item.saveSheet.open); compare(transportModel.sent, 0); compare(sceneSave.asked, [])
        tap(dinner)
        compare(transportModel.sent, 1); asked("room", "scene", "dinner")
        verify(!host.item.saveSheet.open)
        settle()
        // Cancel and a tap outside save nothing.
        hold(evening, 1200)
        verify(host.item.saveSheet.open)
        tap(center(part("save-cancel")))
        verify(!host.item.saveSheet.open)
        hold(evening, 1200)
        tap(Qt.point(200, 60))
        verify(!host.item.saveSheet.open)
        compare(sceneSave.asked, [])
    }

    function test_full_on_and_all_off_do_not_save_and_no_hold_without_the_gateway() {
        open("normal", everything)
        hold(fullOn, 1300)
        verify(!host.item.saveSheet.open)
        compare(transportModel.sent, 1); asked("room", "scene", "full_on")   // held is a tap on Full on
        settle()
        hold(allOff, 1300)
        verify(!host.item.saveSheet.open)
        settle()
        // A gateway that keeps no saved scenes: no hint, and a hold is a tap.
        open("normal", everything, "", "", "", { save: "off" })
        verify(!part("hint").visible)
        hold(dinner, 1300)
        verify(!host.item.saveSheet.open)
        compare(transportModel.sent, 1)
    }

    function test_a_failed_save_says_so_and_home_saves_too() {
        open("normal", everything, "", "home", "", { outcome: "failed" })
        var key = center(homeScene("evening"))
        hold(key, 1200)
        verify(host.item.saveSheet.open)
        tap(center(part("save-yes")))
        compare(sceneSave.asked, ["room evening save"])
        tryCompare(findChild(part("home-scenes"), "save-hint"), "text", "EVENING NOT SAVED")
        verify(!findChild(part("home-scenes"), "save-undo").visible)
    }

    function test_the_resting_screen_has_no_hold() {
        open("normal", everything, "", "", "dim")
        var strip = part("idle-scenes")
        verify(!findChild(strip.item, "scene-area").holdable)           // a dimmed screen's tap acts at once
    }

    function test_a_changed_light_after_a_scene_shows_adjusted() {
        // Dinner applied, then the Counter raised at its wall switch.
        open("normal", everything, "adjusted")
        compare(scene("dinner").state, "adjusted")
        verify(scene("dinner").chosen); verify(adjustedDot("dinner")); verify(!adjustedDot("cooking"))
        compare(part("lights-line").text, "DINNER · ADJUSTED")
        compare(inRow("counter", "row-flag").text, "ADJUSTED")
        compare(inRow("table", "row-flag").text, "")
        // Another change elsewhere is added; the scene is never put back on its own.
        transportModel.kitchenReport("table", true, 20)
        tryCompare(inRow("table", "row-flag"), "text", "ADJUSTED")
        compare(transportModel.sent, 0)
        // Tapping Dinner applies it again, and it is Dinner once more.
        tap(dinner)
        tryCompare(scene("dinner"), "state", "active")
        compare(inRow("counter", "row-flag").text, ""); verify(!adjustedDot("dinner"))
        compare(part("lights-line").text, "5 OF 5 ON")
        // Changed from the tablet: the same.
        tap(rowAt("hall"))                                                    // the hall off
        tryCompare(scene("dinner"), "state", "adjusted")
        verify(adjustedDot("dinner")); compare(inRow("hall", "row-flag").text, "ADJUSTED")
    }

    function test_a_tap_on_a_row_switches_that_light_once() {
        open("normal", everything)
        tap(rowAt("hall"))
        compare(transportModel.sent, 1); asked("hall", "power", false)
        settle()
        compare(row("hall").entry.word, "OFF")
        tap(rowAt("hall"))
        compare(transportModel.sent, 2); asked("hall", "power", true)
        settle()
        compare(row("hall").entry.word, "30")                          // back as it was
        tap(rowAt("counter"))
        compare(transportModel.sent, 3); asked("counter", "power", false)
        settle()
        compare(row("counter").entry.word, "OFF")
        compare(transportModel.sent, 3)
    }

    function test_sliding_along_a_row_sends_one_level_when_the_finger_lifts() {
        open("normal", everything, "none")
        transportModel.resultMs = 300
        var y = rowAt("table").y, to = trackX("table", 56)
        mousePress(test, trackX("table", 10), y)
        for (var x = trackX("table", 10) + 10; x <= to; x += 10) mouseMove(test, x, y, 5)
        mouseMove(test, to, y, 5)
        verify(row("table").dragging)
        compare(transportModel.attempts, 0)                              // nothing while the finger moves
        compare(inRow("table", "row-value").text, "56")
        mouseRelease(test, to, y)
        compare(transportModel.sent, 1); compare(transportModel.attempts, 1)
        asked("table", "level", 56)
        compare(row("table").state, "pending"); compare(inRow("table", "row-flag").text, "SENDING")
        settle()
        compare(light("table").level, 56)
        // A level turns an off light on: the hall, slid to the right.
        slide(rowAt("hall").y, trackX("hall", 5), trackX("hall", 75))
        compare(transportModel.sent, 2); asked("hall", "level", 75)
        settle()
        compare(light("hall").on, true)
        compare(transportModel.sent, 2)
    }

    function test_the_kitchen_ceiling_shows_its_mode_and_both_mode_requests() {
        open("normal", everything)
        compare(inRow("kitchen", "mode-tag-text").text, "BRIGHT")
        verify(!inRow("counter", "mode-tag").visible)
        verify(!part("mode-sheet").visible)
        tap(center(inRow("kitchen", "mode-tag")))
        verify(part("mode-sheet").visible)
        compare(transportModel.attempts, 0)                              // opening sends nothing
        compare(part("mode-now").text, "NOW BRIGHT")
        verify(!part("mode-set-bright").can)                             // already in it
        tap(center(part("mode-set-evening")))
        compare(transportModel.sent, 1); asked("kitchen", "mode", "evening")
        verify(!part("mode-sheet").visible)
        compare(inRow("kitchen", "mode-tag-text").text, "EVENING")       // what was asked, while sending
        settle()
        compare(light("kitchen").mode, "evening")
        // Saying what the fixture shows: nothing is sent to the light.
        tap(center(inRow("kitchen", "mode-tag")))
        compare(maybe("mode-is-evening"), null)                          // the tracked mode is not offered
        tap(center(part("mode-is-bright")))
        compare(transportModel.sent, 2); asked("kitchen", "mode_is", "bright")
        settle()
        compare(row("kitchen").entry.mode, "bright")
        compare(light("kitchen").level, 100)
        // A press and hold on the row opens the same choice and switches nothing.
        var p = rowAt("kitchen")
        mousePress(test, p.x, p.y); wait(800); mouseRelease(test, p.x, p.y)
        verify(part("mode-sheet").visible)
        compare(transportModel.sent, 2)
        // A tap outside the card puts it away.
        tap(Qt.point(200, 90))
        verify(!part("mode-sheet").visible)
        compare(transportModel.sent, 2)
    }

    function test_the_ceiling_flips_mode_each_time_it_comes_on() {
        open("normal", everything)
        tap(rowAt("kitchen")); settle()
        compare(row("kitchen").entry.word, "OFF")
        compare(inRow("kitchen", "mode-tag-text").text, "BRIGHT")        // a dark fixture keeps its tracked mode
        tap(rowAt("kitchen")); settle()
        compare(inRow("kitchen", "mode-tag-text").text, "EVENING")
        tap(rowAt("kitchen")); settle(); tap(rowAt("kitchen")); settle()
        compare(inRow("kitchen", "mode-tag-text").text, "BRIGHT")
    }

    function test_the_corner_lamp_dot_opens_its_colours() {
        open("normal", everything)
        verify(inRow("corner_lamp", "tone-dot").visible)
        verify(!inRow("table", "tone-dot").visible)
        tap(center(inRow("corner_lamp", "tone-dot")))
        verify(part("tone-sheet").visible)
        compare(transportModel.attempts, 0)
        // One swatch for each tone the binding lists.
        transportModel.toneNames = ["warm", "red"]
        transportModel.kitchenStart()
        tryVerify(function() { return maybe("tone-candle") === null })
        verify(maybe("tone-warm") !== null)
        tap(center(part("tone-red")))
        compare(transportModel.sent, 1); asked("corner_lamp", "tone", "red")
        verify(!part("tone-sheet").visible)
        settle()
        compare(light("corner_lamp").tone, "red")
        // A lamp that is off takes no colour.
        tap(rowAt("corner_lamp")); settle()
        tap(center(inRow("corner_lamp", "tone-dot")))
        verify(part("tone-sheet").visible)
        verify(!part("tone-warm").can)
        tap(center(part("tone-warm")))
        compare(transportModel.sent, 2)
        transportModel.toneNames = ["candle", "warm", "neutral", "daylight", "red", "green", "blue", "purple"]
    }

    function test_one_request_at_a_time_across_every_control() {
        open("normal", everything)
        transportModel.resultMs = 400
        tap(evening)
        compare(transportModel.sent, 1)
        var attempts = transportModel.attempts
        tap(cooking); tap(roomSwitch); tap(rowAt("kitchen")); tap(rowAt("hall")); slide(rowAt("counter").y, trackX("counter", 10), trackX("counter", 80))
        tap(center(inRow("kitchen", "mode-tag")))
        compare(transportModel.sent, 1); compare(transportModel.attempts, attempts)
        verify(host.item.room.lights.get(0).dimmed)
        settle()
        tap(rowAt("hall"))
        compare(transportModel.sent, 2)
        settle()
    }

    function test_unknown_and_not_sent_are_shown_plainly_and_never_resent() {
        open("unconfirmed", everything)
        tap(dinner)
        tryCompare(part("lights-line"), "text", "DINNER · NOT CONFIRMED"); verify(scene("dinner").flagged)
        verify(scene("dinner").state !== "active")
        compare(scene("cooking").state, "active")                        // the room is as it reports
        wait(200)
        compare(transportModel.sent, 1)
        tap(roomSwitch)
        tryCompare(part("lights-line"), "text", "ALL OFF · NOT CONFIRMED")
        verify(!scene("dinner").flagged); verify(scene("all_off").flagged)       // that result was replaced
        open("notsent", everything)
        tap(rowAt("counter"))
        tryCompare(inRow("counter", "row-flag"), "text", "NOT SENT")
        compare(row("counter").entry.word, "80")
        wait(200)
        compare(transportModel.sent, 1)
        // The next request, to anything, replaces it.
        tap(rowAt("hall"))
        tryCompare(inRow("hall", "row-flag"), "text", "NOT SENT")
        compare(inRow("counter", "row-flag").text, "")
    }

    function test_a_request_lost_with_the_session_is_not_confirmed_and_not_replayed() {
        open("pending", everything)
        tap(evening)
        compare(transportModel.sent, 1)
        compare(scene("evening").state, "pending")
        transportModel.drop()
        transportModel.restore()
        tryCompare(part("status-text"), "text", "LIVE")
        tryCompare(part("lights-line"), "text", "EVENING · NOT CONFIRMED"); verify(scene("evening").flagged)
        compare(scene("cooking").state, "active")
        compare(transportModel.sent, 1)
    }

    // ---- Home and TV ----------------------------------------------------------------------------

    function test_the_tv_tab_and_home_tv_keys_only_with_a_tv() {
        open("normal", ["roomlights"])
        compare(host.item.tabs, ["home", "lights"])
        compare(part("tv").item, null)
        host.item.tab = "home"
        compare(part("home-tv").item, null)
        open("normal", everything)
        compare(host.item.tabs, ["home", "lights", "tv"])
        verify(part("tv").item !== null)
    }

    function test_home_has_the_clock_and_tv_keys_and_no_calendar_or_recipes() {
        open("normal", everything, "", "home")
        compare(part("home-clock").text, "5:42")
        compare(part("home-date").text, "WED 09 DEC")
        // Not built: no source for either yet.
        compare(maybe("home-calendar"), null); compare(maybe("recipe-search"), null)
        verify(part("home-tv").item !== null)
        compare(part("home-tv-word").text, "On")
        tap(homeVolumeUp); tap(homeVolumeDown); tap(homeMute)
        compare(transportModel.tvSent, ["volume_up", "volume_down", "mute_on"])
        tap(homePower)
        compare(transportModel.tvSent, ["volume_up", "volume_down", "mute_on", "power_off"])
        tryCompare(part("home-tv-word"), "text", "Off")
        compare(transportModel.sent, 0)                                  // TV keys are their own lane
        // A key the gateway does not list is absent.
        transportModel.tvKeys = ["power_on", "power_off"]
        tryVerify(function() { return !part("home-tv-mute").visible })
        verify(part("home-tv-power").visible)
    }

    // ---- RupertHome's weather (home-data-v1): now and the next three days ---------------------------
    readonly property var withWeather: everything.concat(["weather"])
    function weather(state, ago, current) {
        transportModel.weatherCurrent = current || { temp: 41, condition: "partly-cloudy", high: 47, low: 33 }
        transportModel.weatherDays = [[44, 31, "clear"], [38, 27, "snow"], [41, 30, "rain"], [45, 33, "cloudy"], [43, 29, "wind"]]
        transportModel.weatherAgoMin = ago; transportModel.weatherState = state
    }
    function inCard(where, name) { var p = findChild(part(where), name); verify(p !== null, name); return p }
    function threeDays(where) { return [0, 1, 2].map(function(i) { return inCard(where, "weather-day-" + i).said }) }
    // Everything drawn in the card is inside it, and no day's numbers reach the next day's.
    function fits(where) {
        var card = part(where)
        for (var i = 0; i < 3; ++i) {
            var day = inCard(where, "weather-day-" + i), range = findChild(day, "weather-day-range")
            verify(range.width <= day.width, "day " + i + " is " + range.width + " wide"); verify(range.y + range.height <= card.height)
        }
        for (var name of ["weather-temp", "weather-word", "weather-range"]) {
            var text = inCard(where, name), end = text.mapToItem(card, Math.max(text.contentWidth, 0), text.height)
            verify(end.x <= 174, name + " ends at " + end.x); verify(end.y <= card.height)
        }
    }
    function test_home_has_the_weather_now_and_the_next_three_days() {
        weather("fresh", 12)
        open("normal", withWeather, "", "home")
        compare(inCard("home-weather", "weather-temp").text, "41°"); compare(inCard("home-weather", "weather-word").text, "Partly cloudy")
        compare(inCard("home-weather", "weather-range").text, "H 47° L 33°")
        compare(threeDays("home-weather"), ["THU clear 44° 31°", "FRI snow 38° 27°", "SAT rain 41° 30°"])
        fits("home-weather")
        var card = part("home-weather")
        verify(card.y >= part("home-clock").y + part("home-clock").height); verify(card.y + card.height <= part("home-tv").y)
        compare(part("home-date").text, "WED 09 DEC")
    }
    function test_the_resting_screen_has_it_too_between_the_date_and_the_strips() {
        weather("fresh", 12)
        open("normal", withWeather, "", "", "dim")
        compare(threeDays("idle-weather"), ["THU clear 44° 31°", "FRI snow 38° 27°", "SAT rain 41° 30°"])
        var card = part("idle-weather"), date = part("idle-date")
        fits("idle-weather")
        verify(card.y >= date.y + date.height); verify(card.y + card.height <= part("idle-tv").y)
        transportModel.tvPower = false
        tryVerify(function() { return card.height > 98 })
        fits("idle-weather"); verify(card.y + card.height <= part("idle-scenes").y)
    }
    function test_without_weather_the_kitchen_is_as_it_was() {
        open("normal", everything, "", "", "dim")
        compare(part("idle-weather").item, null); compare(part("idle-clock").y, 82); compare(part("idle-date").y, 214)
        open("normal", everything, "", "home")
        compare(part("home-weather").item, null); compare(part("home-date").text, "WED 09 DEC")
    }
    function test_every_sky_has_its_pictures_and_an_unknown_one_has_none() {
        weather("fresh", 12)
        open("normal", withWeather, "", "home")
        var skies = ["clear", "partly-cloudy", "cloudy", "fog", "drizzle", "rain", "snow", "sleet", "thunderstorm", "wind"]
        for (var night of [false, true]) {
            fixtures.nowIso = night ? "2026-12-09T22:42:00" : "2026-12-09T12:42:00"
            for (var sky of skies) {
                transportModel.weatherCurrent = { temp: 41, condition: sky, high: 47, low: 33 }
                transportModel.weatherDays = [[44, 31, sky], [38, 27, sky], [41, 30, sky]]
                var icon = inCard("home-weather", "weather-icon")
                verify(icon.visible, sky); compare(icon.status, Image.Ready, sky)
                compare(host.item.weather.icon, night && (sky === "clear" || sky === "partly-cloudy") ? sky + "-night" : sky)
                verify(host.item.weather.word !== ""); fits("home-weather")
            }
        }
        transportModel.weatherCurrent = { temp: -3, condition: "unknown", high: null, low: null }
        verify(!inCard("home-weather", "weather-icon").visible)
        compare([inCard("home-weather", "weather-temp").text, inCard("home-weather", "weather-word").text, inCard("home-weather", "weather-range").text], ["-3°", "", ""])
    }
    function test_the_widest_numbers_still_fit() {
        for (var phase of ["awake", "dim"]) {
            weather("fresh", 12, { temp: -18, condition: "partly-cloudy", high: -12, low: -24 })
            open("normal", withWeather, "", "home", phase)
            var where = phase === "dim" ? "idle-weather" : "home-weather"
            transportModel.weatherDays = [[-10, -12, "snow"], [104, 88, "clear"], [100, 79, "clear"]]
            fits(where)
            transportModel.weatherCurrent = { temp: 104, condition: "partly-cloudy", high: 107, low: 88 }
            fits(where)
        }
    }
    function test_old_weather_says_its_age_and_then_goes() {
        weather("stale", 130)
        open("normal", withWeather, "", "home")
        compare(inCard("home-weather", "weather-range").text, "2 H AGO")
        weather("stale", 40); compare(inCard("home-weather", "weather-range").text, "40 MIN AGO")
        weather("stale", 361); compare(part("home-weather").item, null)
    }
    function test_the_days_are_the_ones_after_today_even_past_midnight() {
        weather("fresh", 12)
        open("normal", withWeather, "", "home")
        fixtures.nowIso = "2026-12-10T00:10:00"; transportModel.weatherAgoMin = 30       // fetched yesterday, 11:40 pm
        compare(threeDays("home-weather").map(function(s) { return s.substr(0, 3) }), ["FRI", "SAT", "SUN"])
        transportModel.weatherDays = [[44, 31, "clear"], [38, 27, "snow"]]
        compare(host.item.weather.days.length, 0); verify(part("home-weather").item !== null)
    }
    function test_the_sun_is_up_by_the_season() {
        open("normal", withWeather)
        var at = function(iso) { fixtures.nowIso = iso; return host.item.weather.night }
        compare([at("2026-12-09T12:00:00"), at("2026-12-09T17:42:00"), at("2026-12-09T06:00:00")], [false, true, true])
        compare([at("2026-06-20T04:00:00"), at("2026-06-20T12:00:00"), at("2026-06-20T22:30:00")], [true, false, true])
    }
    function test_the_weather_stays_through_a_lost_link_and_says_its_age_after_an_hour() {
        weather("fresh", 12)
        open("normal", withWeather, "", "", "dim")
        var y = part("idle-clock").y
        transportModel.drop()
        compare(part("idle-clock").y, y); compare(inCard("idle-weather", "weather-range").text, "H 47° L 33°")
        fixtures.nowIso = "2026-12-09T18:42:00"; compare(inCard("idle-weather", "weather-range").text, "1 H AGO")
        fixtures.nowIso = "2026-12-10T02:42:00"; compare(part("idle-weather").item, null)
        transportModel.reset("normal"); verify(part("idle-weather").item !== null)
    }
    function test_a_touch_on_the_weather_only_wakes() {
        weather("fresh", 12)
        open("normal", withWeather, "", "", "dim")
        verify(!host.item.idleControls(100, 270)); verify(!host.item.idleControls(300, 270))
        tap(Qt.point(300, 270)); compare(transportModel.kPending, null)
    }
    function test_home_tv_keys_are_sent_while_it_says_turning_on() {
        // TURNING ON is a label: the Home card's
        // keys go to the gateway while it shows, and it ends when the gateway's row says on.
        open("normal", everything, "", "home")
        transportModel.tvPower = false
        tryCompare(part("home-tv-word"), "text", "Off")
        transportModel.tvOutcome = "held"                                // taken; the gateway answers later
        tap(homePower)
        compare(transportModel.tvSent, ["power_on"]); compare(part("home-tv-label").text, "TURNING ON")
        tap(homeVolumeUp); tap(homeVolumeDown)
        compare(transportModel.tvSent, ["power_on", "volume_up", "volume_down"])
        compare(part("home-tv-label").text, "TURNING ON")
        transportModel.tvPower = true
        tryCompare(part("home-tv-label"), "text", "TV"); compare(part("home-tv-word").text, "On")
    }

    function test_home_and_the_remote_say_the_same_after_a_power_tap() {
        // One TURNING OFF per TV (TvPresenter), so Home and the TV tab never disagree.
        open("normal", everything, "", "home")
        transportModel.tvOutcome = "unknown"                             // sent; no report comes
        tap(homePower)
        compare(transportModel.tvSent, ["power_off"])
        compare(part("home-tv-label").text, "TURNING OFF")
        compare(part("home-tv-word").text, "On")                          // the TV still says on
        host.item.tab = "tv"
        compare(part("hero-title").text, "Turning off")
        compare(host.item.tv.powering, "off")
        transportModel.tvPower = false                                   // the TV reports off
        tryCompare(part("hero-title"), "text", "Off")
        host.item.tab = "home"
        compare(part("home-tv-label").text, "TV"); compare(part("home-tv-word").text, "Off")
        compare(transportModel.tvSent, ["power_off"])                    // nothing repeated
    }

    function test_the_remote_is_the_shared_one_with_kitchen_assets() {
        open("normal", everything, "", "tv")
        var ok = part("tv-ok")
        tap(center(ok))
        compare(transportModel.tvSent, ["ok"])
        verify(String(part("hero").children[0].source).indexOf("surfaces/manylights/assets/tv-art-slim.png") >= 0)
    }

    // ---- shared parts, idle and wake ------------------------------------------------------------

    function test_system_controls_are_the_shared_ones_drawn_in_ink() {
        open("normal", everything)
        battery.charging = true
        verify(String(part("settings-gear-icon").source).indexOf("gear-dark.png") >= 0)
        verify(String(part("charging").source).indexOf("bolt-dark.png") >= 0)
        tap(center(part("settings-gear")))
        tryVerify(function() { return host.item.settingsOpen && part("display-sheet").item !== null })
        tap(roomSwitch)
        compare(transportModel.attempts, 0)                              // the sheet covers the page
        tap(center(part("settings-close")))
        tryVerify(function() { return !host.item.settingsOpen })
    }

    function sheetOpen() { var l = part("display-sheet"); return l.item !== null && l.status === Loader.Ready }
    function test_the_tablets_volume_is_in_settings_and_written_once_on_release() {
        open("normal", everything)
        speaker.percent = 71; speaker.available = true; speaker.writeState = "idle"
        var asked = speaker.reads
        host.item.settingsOpen = true
        tryVerify(sheetOpen)
        compare(speaker.reads, asked + 1)                  // read when the sheet opens, and not again
        compare(part("volume-value").text, "71")
        var slider = part("volume-slider"), bright = screenBrightness.percent, writes = 0
        var count = function() { ++writes }
        speaker.changed.connect(count)
        var a = slider.mapToItem(test, slider.width * 0.5, slider.height / 2)
        var b = slider.mapToItem(test, slider.width * 0.9, slider.height / 2)
        mousePress(test, a.x, a.y); mouseMove(test, b.x, b.y)
        compare(writes, 0); verify(Number(part("volume-value").text) > 80)
        mouseRelease(test, b.x, b.y)
        compare(writes, 1); verify(speaker.percent > 80, String(speaker.percent))
        mouseClick(test, slider.mapToItem(test, 2, 22).x, a.y)
        compare(speaker.percent, 0); compare(part("volume-value").text, "0")
        speaker.changed.disconnect(count)
        compare(screenBrightness.percent, bright); compare(transportModel.attempts, 0); compare(transportModel.tvSent, [])
        speaker.writeState = "failed"; verify(part("volume-failed").visible); verify(!part("brightness-failed").visible)
        speaker.available = false
        verify(!part("volume-value").visible); verify(!part("volume-slider").enabled); verify(part("brightness-slider").enabled)
        // Everything fits above the navigation.
        var row = findChild(host.item, "surface-row")
        verify(row.mapToItem(host.item, 0, row.height).y <= 569, String(row.mapToItem(host.item, 0, row.height).y))
        speaker.available = true; speaker.percent = 71; speaker.writeState = "idle"
    }

    function test_nothing_is_sent_while_idle_or_waking() {
        open("normal", everything, "", "", "dim")
        verify(part("idle").item !== null)
        compare(part("idle-scene").text, "SCENE · COOKING")
        tap(cooking); tap(roomSwitch); tap(rowAt("kitchen"))
        compare(transportModel.attempts, 0)
        waking = true
        open("connecting", everything)
        tryVerify(function() { return part("wake").item !== null })
        compare(part("wake-word").text, "WAKING UP")
        tap(cooking); tap(roomSwitch)
        compare(transportModel.attempts, 0)
    }

    // ---- the resting screen's own strips ---------------------------------------
    // The scenes in Home's place: six columns, y 416 to 546.
    function restKey(i) { return keyAt(i, 480) }
    function resting(features, start, tab) {
        open("normal", features || everything, start, tab)
        screenBrightness.phase = "dim"
        tryVerify(function() { return host.item.idleSettled })
    }
    function test_one_tap_on_the_resting_screen_sets_a_scene_and_wakes_on_home() {
        resting(everything, "", "tv")
        verify(findChild(part("idle-scenes"), "scene-dinner") !== null)
        mousePress(test, restKey(2).x, restKey(2).y)
        // The touch itself wakes the panel: the key stays under the finger until it is lifted.
        screenBrightness.phase = "awake"
        wait(900)
        verify(part("idle").item !== null); compare(transportModel.attempts, 0)
        mouseRelease(test, restKey(2).x, restKey(2).y)
        compare(transportModel.attempts, 1)
        tryVerify(function() { return host.item.room.activeScene === "dinner" })
        tryVerify(function() { return part("idle").item === null })
        compare(host.item.tab, "home")
        compare(transportModel.attempts, 1)
        tryVerify(function() { return !host.item.shielded }, 2000)
    }
    function test_a_finger_on_the_resting_screen_sets_a_scene_too() {
        resting()
        var t = touchEvent(test)
        t.press(0, test, restKey(3).x, restKey(3).y).commit()
        screenBrightness.phase = "awake"
        wait(120)
        t.release(0, test, restKey(3).x, restKey(3).y).commit()
        compare(transportModel.attempts, 1)
        tryVerify(function() { return host.item.room.activeScene === "evening" })
        tryVerify(function() { return part("idle").item === null })
    }
    function test_the_tv_is_on_the_resting_screen_only_while_it_is_on() {
        resting()
        tryVerify(function() { return part("idle-tv").item !== null })
        compare(part("home-tv").y, part("idle-tv").y); compare(part("home-scenes").y, part("idle-scenes").y)
        // Several taps on volume, through the wake and after it: each one is sent.
        tap(homeVolumeUp); screenBrightness.phase = "awake"
        for (var i = 0; i < 6; ++i) { wait(250); tap(homeVolumeUp) }
        wait(800); tap(homeVolumeUp); wait(200); tap(homeVolumeUp)
        compare(transportModel.tvSent.length, 9)
        for (i = 0; i < 9; ++i) compare(transportModel.tvSent[i], "volume_up")
        transportModel.tvPower = false
        screenBrightness.phase = "dim"
        tryVerify(function() { return host.item.idleSettled })
        compare(part("idle-tv").item, null)
        tap(homePower); tap(homeVolumeUp)
        compare(transportModel.tvSent.length, 9)                         // nothing there to tap
        verify(part("idle-scenes").item !== null)
    }
    function test_any_other_touch_on_the_resting_screen_only_wakes() {
        resting(everything, "", "lights")
        tap(Qt.point(200, 150)); tap(Qt.point(200, 300)); tap(Qt.point(348, 590)); tap(Qt.point(10, 480))
        compare(transportModel.attempts, 0); compare(transportModel.tvSent, [])
        screenBrightness.phase = "awake"
        tryVerify(function() { return !host.item.shielded }, 2000)
        compare(host.item.tab, "lights")                                 // as it was left
    }
    function test_a_dark_screen_takes_no_blind_tap() {
        resting()
        screenBrightness.phase = "off"
        tap(restKey(4)); tap(homeVolumeUp)
        screenBrightness.phase = "awake"
        tap(restKey(4)); tap(homeVolumeUp)                               // the shield has not settled yet
        compare(transportModel.attempts, 0); compare(transportModel.tvSent, [])
    }
    function test_a_tap_as_the_screen_dims_is_not_taken_by_the_resting_screen() {
        open("normal", everything)
        screenBrightness.phase = "dim"
        tap(restKey(5))
        compare(transportModel.attempts, 0)
    }
    function test_a_key_that_is_waiting_lets_nothing_through_to_the_page() {
        resting(everything, "", "lights")
        transportModel.resultMs = 4000
        tap(restKey(0)); compare(transportModel.attempts, 1)
        tap(restKey(1)); tap(restKey(5))                                 // one request at a time
        compare(transportModel.attempts, 1)
    }

    // ---- the doorbell (doorbell-v1, boards 1 and 4) -----------------------------------------------

    readonly property var withBell: ["roomlights", "tv", "doorbell"]
    readonly property point dismissKey: Qt.point(200, 560)
    readonly property point clipStrip: Qt.point(200, 425)
    readonly property point cardBlank: Qt.point(200, 240)
    // The person pill in the top bar: its words, and its ✕.
    function bannerBody() { return center(bannerPart("doorbell-banner-text")) }
    function bannerClear() { return center(bannerPart("doorbell-banner-clear")) }
    function card() { return part("doorbell-card").item }
    function banner() { return part("doorbell-banner").item }
    function cardPart(name) { var p = findChild(card(), name); verify(p !== null, name); return p }
    function bannerPart(name) { var p = findChild(banner(), name); verify(p !== null, name); return p }
    function ring(kind) { var id = transportModel.doorbellRing(kind || "ring", false); verify(id !== "", "the binding made an event"); return id }
    function nothingSent() { compare(transportModel.attempts, 0); compare(transportModel.sent, 0); compare(transportModel.kPending, null); compare(transportModel.tvSent, []) }

    function test_doorbell_nothing_without_the_binding() {
        open("normal", everything)
        compare(transportModel.doorbellRing("ring", false), "")
        compare(transportModel.doorbellRing("person", false), "")
        verify(!host.item.doorbell.present)
        compare(card(), null); compare(banner(), null)
        // With it: present, and still nothing until an event arrives.
        open("normal", withBell)
        verify(host.item.doorbell.present)
        compare(card(), null); compare(banner(), null)
    }

    function test_a_ring_card_comes_over_any_page_and_dismiss_returns_to_it() {
        var places = [["home", false], ["lights", false], ["tv", false], ["lights", true]]
        for (var i = 0; i < places.length; ++i) {
            open("normal", withBell, "", places[i][0])
            if (places[i][1]) { tap(center(part("settings-gear"))); tryVerify(function() { return part("display-sheet").item !== null }) }
            ring()
            tryVerify(function() { return card() !== null }, 1000, places[i][0])
            compare(cardPart("doorbell-title").text, "Someone's at the door")
            compare(cardPart("doorbell-eyebrow").text, "FRONT DOOR · NOW")
            compare(cardPart("doorbell-link").text, "LIVE")
            verify(!cardPart("doorbell-answer").visible)                     // no call binding: no Answer
            compare(cardPart("doorbell-dismiss").width, 360)
            tap(dismissKey)
            tryVerify(function() { return card() === null })
            compare(host.item.tab, places[i][0]); compare(host.item.settingsOpen, places[i][1])
        }
        nothingSent()
    }

    function test_a_ring_comes_over_the_idle_screen_and_the_waking_touch_dismisses_nothing() {
        open("normal", withBell, "", "", "dim")
        verify(part("idle").item !== null)
        ring()
        tryVerify(function() { return card() !== null })
        verify(part("doorbell-card").z > part("idle").z); verify(part("doorbell-card").z < part("shield").z)
        // Still dim: the shield takes the touch, and the card stays.
        tap(dismissKey); wait(50)
        verify(card() !== null)
        // The power service wakes the panel (here, by hand); after the shield settles, Dismiss works.
        screenBrightness.phase = "awake"
        tryVerify(function() { return part("idle").item === null })
        tryVerify(function() { return !host.item.shielded }, 2000)
        tap(dismissKey)
        tryVerify(function() { return card() === null })
        nothingSent()
    }

    function test_the_ring_card_goes_after_its_time_unless_touched() {
        fixtures.doorbellRingMs = 400
        open("normal", withBell)
        ring()
        tryVerify(function() { return card() !== null })
        wait(250); tap(cardBlank); wait(250)
        verify(card() !== null, "a touch keeps it up")
        tryVerify(function() { return card() === null }, 1000)
        compare(host.item.tab, "lights")
    }

    function test_a_repeated_id_is_only_an_update() {
        open("normal", withBell)
        var id = ring()
        tryVerify(function() { return card() !== null })
        tap(dismissKey); tryVerify(function() { return card() === null })
        // The gateway sends the same id with its clip, then the clip is assembled: no new card.
        transportModel.doorbellUpdate(id); wait(50); compare(card(), null)
        transportModel.doorbellClip(id, "ready"); wait(50); compare(card(), null)
        // The same for a person: cleared, its update does not bring the banner back.
        var who = ring("person")
        tryVerify(function() { return banner() !== null })
        tap(bannerClear()); tryVerify(function() { return banner() === null })
        transportModel.doorbellUpdate(who); transportModel.doorbellClip(who, "ready"); wait(50)
        compare(banner(), null); compare(card(), null)
    }

    function test_the_clip_shows_once_assembled_plays_once_and_replays_on_a_tap() {
        open("normal", withBell)
        var id = ring()
        tryVerify(function() { return card() !== null })
        compare(cardPart("doorbell-clip-badge").text, "CLIP · LOADING")
        verify(!cardPart("doorbell-clip-image").visible)
        transportModel.doorbellUpdate(id)
        compare(cardPart("doorbell-clip-badge").text, "CLIP · LOADING")
        transportModel.doorbellClip(id, "ready")
        var image = cardPart("doorbell-clip-image")
        tryVerify(function() { return image.visible && image.status === AnimatedImage.Ready })
        verify(image.frameCount > 1)
        tryCompare(image, "playing", false, 4000)                            // once through, then still
        compare(image.currentFrame, image.frameCount - 1)
        compare(cardPart("doorbell-clip-badge").text, "CLIP · TAP TO REPLAY")
        tap(clipStrip)
        verify(image.playing); compare(cardPart("doorbell-clip-badge").text, "CLIP")
        verify(card() !== null)                                              // the tap did not dismiss
        // A clip that will not come says so.
        var next = ring()
        tryVerify(function() { return host.item.doorbell.ringId === next })
        transportModel.doorbellClip(next, "none")
        tryCompare(cardPart("doorbell-clip-badge"), "text", "NO CLIP")
        nothingSent()
    }

    function test_a_person_is_a_quiet_banner_that_clears_and_opens_its_clip() {
        open("normal", withBell)
        transportModel.doorbellAgoMs = 130000
        var id = ring("person")
        tryVerify(function() { return banner() !== null })
        compare(card(), null)                                                // no takeover
        compare(bannerPart("doorbell-banner-text").text, "PERSON · FRONT DOOR")
        compare(bannerPart("doorbell-banner-age").text, " · 2M")
        // In the top bar, between the mark and the system group, overlapping neither.
        var pill = part("doorbell-banner")
        compare(pill.y, 18); compare(pill.height, 30); compare(pill.x, 60)
        var gear = part("settings-gear").mapToItem(test, 0, 0)
        var battery = part("battery").mapToItem(test, 0, 0)
        verify(pill.x + pill.width <= Math.min(gear.x, battery.x) - 4, "clear of the system group")
        // No clip yet: the bell in its thumbnail, and a tap on it opens nothing.
        tap(bannerBody()); wait(50); compare(card(), null)
        transportModel.doorbellUpdate(id); transportModel.doorbellClip(id, "ready")
        tryVerify(function() { return host.item.doorbell.canOpen })
        // It covers nothing: every scene stays reachable while it is up.
        tap(morning); asked("room", "scene", "morning"); settle()
        transportModel.attempts = 0; transportModel.sent = 0
        tap(bannerBody())
        tryVerify(function() { return card() !== null })
        compare(cardPart("doorbell-title").text, "Person at the front door")
        compare(cardPart("doorbell-eyebrow").text, "FRONT DOOR · 2 MIN AGO")
        tap(dismissKey); tryVerify(function() { return card() === null })
        verify(banner() !== null)                                            // still there until cleared
        tap(bannerClear())
        tryVerify(function() { return banner() === null })
        nothingSent()
    }

    function test_the_person_banner_clears_itself_and_a_ring_comes_over_it() {
        fixtures.doorbellPersonMs = 300
        open("normal", withBell)
        ring("person")
        tryVerify(function() { return banner() !== null })
        compare(bannerPart("doorbell-banner-age").text, " · NOW")
        tryVerify(function() { return banner() === null }, 1500)
        fixtures.doorbellPersonMs = 0
        ring("person")
        tryVerify(function() { return banner() !== null })
        ring()
        tryVerify(function() { return card() !== null })
        verify(part("doorbell-card").z > part("doorbell-banner").z)
        tap(dismissKey); tryVerify(function() { return card() === null })
        verify(banner() !== null)
    }

    function test_a_ring_and_a_person_together_each_get_their_own_clip() {
        open("normal", withBell)
        var r = ring(), p = ring("person")
        tryVerify(function() { return card() !== null && banner() !== null })
        transportModel.doorbellUpdate(p); transportModel.doorbellClip(p, "ready")
        tryVerify(function() { return host.item.doorbell.canOpen })
        compare(cardPart("doorbell-clip-badge").text, "CLIP · LOADING")      // the ring's clip is not the person's
        transportModel.doorbellUpdate(r); transportModel.doorbellClip(r, "ready")
        tryVerify(function() { return cardPart("doorbell-clip-image").status === AnimatedImage.Ready })
    }

    function test_the_person_pill_is_in_the_bar_on_every_page_and_under_the_idle_screen() {
        var tabs = ["home", "lights", "tv"]
        for (var i = 0; i < tabs.length; ++i) {
            open("normal", withBell, "", tabs[i])
            battery.charging = true
            ring("person")
            tryVerify(function() { return banner() !== null })
            var pill = part("doorbell-banner")
            compare(pill.y, 18, tabs[i])
            var bolt = part("charging").mapToItem(test, 0, 0)
            verify(pill.x + pill.width <= bolt.x - 4, "clear of the bolt on " + tabs[i])
            verify(bannerPart("doorbell-banner-text").width > 40)
        }
        open("normal", withBell, "", "", "dim")
        ring("person")
        tryVerify(function() { return banner() !== null })
        verify(part("doorbell-banner").z < part("idle").z)
        nothingSent()
    }

    function test_a_dropped_link_keeps_the_card_and_shows_the_link() {
        open("normal", withBell)
        ring()
        tryVerify(function() { return card() !== null })
        transportModel.drop()
        tryCompare(cardPart("doorbell-link"), "text", "SYNCING")
        verify(card() !== null)
        verify(!host.item.doorbell.present)
    }

    // ---- the call (doorbell-call-v1, board 2: listening and watching, no talk) --------------------

    readonly property var withCall: ["roomlights", "tv", "doorbell", "doorbellcall"]
    readonly property point answerKey: Qt.point(107, 560)
    readonly property point endKey: Qt.point(200, 526)
    function callScreen() { return part("doorbell-call").item }
    function callPart(name) { var p = findChild(callScreen(), name); verify(p !== null, name); return p }
    function answered() { var id = ring(); tryVerify(function() { return card() !== null }); tap(answerKey); tryVerify(function() { return callScreen() !== null }); return id }

    function test_the_ring_card_offers_answer_beside_dismiss() {
        open("normal", withCall)
        ring()
        tryVerify(function() { return card() !== null })
        var answer = cardPart("doorbell-answer"), dismiss = cardPart("doorbell-dismiss")
        verify(answer.visible); compare(answer.opacity, 1)
        compare([answer.x, answer.y, answer.width, answer.height], [20, 528, 174, 64])
        compare([dismiss.x, dismiss.width], [206, 174])
        // While it cannot start one, Answer is dimmed and does nothing.
        transportModel.callAnswerable = false
        verify(cardPart("doorbell-answer").opacity < 1)
        tap(answerKey); wait(50)
        compare(transportModel.callSent, []); verify(card() !== null); compare(callScreen(), null)
        tap(Qt.point(293, 560)); tryVerify(function() { return card() === null })      // Dismiss, beside Answer
    }

    function test_answer_listens_and_watches_and_end_returns_to_the_page() {
        open("normal", withCall, "", "home")
        answered()
        compare(transportModel.callSent, ["start"])
        compare(card(), null)                                                // the card is put away
        verify(part("doorbell-call").z > part("doorbell-card").z); verify(part("doorbell-call").z < part("shield").z)
        // Connecting: Google wakes the doorbell first.
        compare(callPart("doorbell-call-badge").text, "CONNECTING · FRONT DOOR")
        verify(callPart("doorbell-call-line").text.indexOf("CONNECTING · 0:0") === 0)
        compare(callPart("doorbell-call-waiting").text, "WAKING THE DOORBELL")
        verify(!callPart("doorbell-call-bars").visible)
        compare(callPart("doorbell-call-talk-note").text, "TALK: USE THE GOOGLE HOME APP")
        // Live, sound first: listening, with the level, and no picture yet.
        fixtures.doorbellCallSeconds = 12
        transportModel.callLive()
        compare(callPart("doorbell-call-badge").text, "● LIVE · FRONT DOOR")
        compare(callPart("doorbell-call-line").text, "LISTENING · 0:12")
        compare(callPart("doorbell-call-waiting").text, "SOUND ONLY · NO PICTURE YET")
        verify(callPart("doorbell-call-bars").visible)
        transportModel.callLevelTo(1)
        var bars = callPart("doorbell-call-bars")
        tryVerify(function() { return bars.children[2].height === 16 })
        transportModel.callLevelTo(0.25)
        tryVerify(function() { return bars.children[2].height === 4 })
        // The picture: shown once loaded, never blank in between.
        transportModel.callPicture()
        tryVerify(function() { return callPart("doorbell-call-image-1").visible || callPart("doorbell-call-image-0").visible })
        verify(!callPart("doorbell-call-waiting").visible)
        // End: one hang-up, and the page as it was.
        tap(endKey)
        tryVerify(function() { return callScreen() === null })
        compare(transportModel.callSent, ["start", "end"])
        compare(host.item.tab, "home"); compare(card(), null)
    }

    function test_a_call_the_gateway_ends_closes_by_itself() {
        var reasons = ["limit", "stream", "gateway"]
        for (var i = 0; i < reasons.length; ++i) {
            open("normal", withCall)
            answered(); transportModel.callLive()
            transportModel.callEnd(reasons[i])
            tryVerify(function() { return callScreen() === null }, 1000, reasons[i])
            compare(transportModel.callSent, ["start"]); compare(host.item.tab, "lights")
        }
    }

    function test_a_failed_call_says_why_until_closed() {
        var words = { busy: "ANOTHER CALL IS ON", unavailable: "NO CAMERA SET UP", refused: "GOOGLE SAID NO", timeout: "THE DOOR DID NOT ANSWER", error: "SOMETHING WENT WRONG" }
        for (var reason in words) {
            open("normal", withCall)
            answered()
            transportModel.callFail(reason)
            compare(callPart("doorbell-call-failed").text, "Couldn't connect")
            compare(callPart("doorbell-call-reason").text, words[reason])
            compare(callPart("doorbell-call-line").text, "NOT CONNECTED")
            tap(endKey)                                                      // Close: nothing to hang up
            tryVerify(function() { return callScreen() === null })
            compare(transportModel.callSent, ["start"])
        }
        // Untouched, it goes by itself.
        fixtures.doorbellFailedMs = 300
        open("normal", withCall)
        answered(); transportModel.callFail("timeout")
        tryVerify(function() { return callScreen() === null }, 1500)
    }

    function test_answer_from_the_person_card() {
        open("normal", withCall)
        var id = ring("person")
        tryVerify(function() { return banner() !== null })
        transportModel.doorbellUpdate(id); transportModel.doorbellClip(id, "ready")
        tryVerify(function() { return host.item.doorbell.canOpen })
        tap(bannerBody())
        tryVerify(function() { return card() !== null })
        verify(cardPart("doorbell-answer").visible)
        tap(answerKey)
        tryVerify(function() { return callScreen() !== null })
        compare(card(), null); compare(transportModel.callSent, ["start"])
        tap(endKey); tryVerify(function() { return callScreen() === null })
        verify(banner() !== null)                                            // the pill stays until cleared
    }

    function test_a_dropped_link_ends_the_call() {
        open("normal", withCall)
        answered(); transportModel.callLive(); transportModel.callPicture()
        transportModel.drop()
        tryVerify(function() { return callScreen() === null })
        compare(transportModel.callSent, ["start"])
    }

    function test_a_ring_during_a_call_waits_under_it() {
        open("normal", withCall)
        answered(); transportModel.callLive()
        ring()
        tryVerify(function() { return card() !== null })
        verify(part("doorbell-call").z > part("doorbell-card").z)
        verify(!cardPart("doorbell-answer").enabled || cardPart("doorbell-answer").opacity < 1)   // one call at a time
        tap(endKey); tryVerify(function() { return callScreen() === null })
        verify(card() !== null)
    }

    // ---- the shared shell (runtime/system/frame/SurfaceFrame.qml) ----------------------------
    function test_the_frame_layers_the_kitchen_as_every_room() {
        open("normal", withBell)
        var names = ["display-sheet", "system-status", "doorbell-banner", "idle", "wake", "doorbell-card", "doorbell-call", "shield"]
        var z = [5, 6, 6, 10, 10, 10.5, 10.6, 11]
        for (var i = 0; i < names.length; ++i) compare(part(names[i]).z, z[i], names[i])
        compare(part("display-sheet").parent, host.item); compare(part("shield").parent, host.item)
    }

    // ---- the TV keyboard (tv-text-v1) -----------------------------------------------------------
    function keyboardKey() { var k = findChild(part("tv").item, "tv-keyboard"); verify(k !== null); return k }
    function test_the_keyboard_key_exists_only_with_the_tv_text_capability() {
        open("normal", ["roomlights", "tv"])
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null })
        verify(!keyboardKey().visible)
        verify(!host.item.typing.present)
        verify(!host.item.raiseKeyboard())
        compare(transportModel.tvKeyboardSent, [])
        open("normal", ["roomlights", "tv", "tvtext"])
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null && keyboardKey().visible })
        verify(!host.item.keyboard.open)                 // nothing opens it by itself
        compare(transportModel.tvKeyboardSent, [])
    }
    function test_the_keyboard_key_raises_the_slider_and_send_types_one_line_once() {
        open("normal", ["roomlights", "tv", "tvtext"])
        transportModel.tvTextMs = 20
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null && keyboardKey().visible })
        mouseClick(keyboardKey())
        var kb = part("tv-keyboard-slider")
        verify(kb.open)
        verify(kb.live)                                  // LIVE is on by default
        compare(transportModel.tvKeyboardSent, [true])
        tryCompare(kb, "y", 640 - 324)
        mouseClick(findChild(kb, "kb-key-o")); mouseClick(findChild(kb, "kb-key-k"))
        compare(kb.text, "ok")
        mouseClick(findChild(kb, "kb-send"))             // the line, then the end of the input
        tryCompare(kb, "status", "sent")
        compare(JSON.stringify(transportModel.tvTextSent), JSON.stringify([{ action: "send", text: "ok" }, { action: "end" }]))
        compare(kb.text, "")
        verify(findChild(keyboardKey(), "tv-keyboard-held").visible)
        // HIDE only lowers it; leaving the TV page tells the gateway it is done.
        mouseClick(findChild(kb, "kb-hide"))
        verify(!kb.open)
        compare(transportModel.tvKeyboardSent, [true])
        host.item.tab = "lights"
        compare(transportModel.tvKeyboardSent, [true, false])
        verify(!findChild(keyboardKey(), "tv-keyboard-held").visible)
        compare(transportModel.tvTextSent.length, 2)
    }
    function test_live_typing_sends_the_whole_line_after_a_pause() {
        open("normal", ["roomlights", "tv", "tvtext"])
        transportModel.tvTextMs = 20
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null && keyboardKey().visible })
        verify(host.item.raiseKeyboard())
        var kb = part("tv-keyboard-slider")
        kb.insert("u"); kb.insert("p")
        tryCompare(transportModel, "tvTextSent", [{ action: "send", text: "up" }], 3000)
        kb.insert("s")
        tryVerify(function() { return transportModel.tvTextSent.length === 2 }, 3000)
        compare(transportModel.tvTextSent[1].text, "ups")
        compare(kb.status, "")
    }

    // ---- the recipes sent to the kitchen (recipes-v1) ------------------------------------------------------------
    readonly property string pie: "r00000000000000a1"
    readonly property string chili: "r00000000000000c3"
    function test_recipes_are_a_key_on_home_and_never_a_page_name() {
        open("normal", everything, "", "home")
        verify(!part("home-recipes").visible)                    // a gateway without them
        recipeModel.tell()
        verify(part("home-recipes").visible)
        verify(maybe("nav-recipes") === null)
        compare(host.item.tab, "home")                           // kept before, not sent now
        mouseClick(part("home-recipes"))
        compare(host.item.tab, "recipes"); verify(part("recipes-list").visible)
        compare(part("recipes-list").count, 3)
        mouseClick(part("nav-lights")); compare(host.item.tab, "lights"); verify(part("lights-page").visible)
    }
    function test_one_that_is_sent_takes_the_screen_and_wakes_it() {
        open("normal", everything, "", "lights")
        recipeModel.send(pie)
        compare(host.item.tab, "recipes"); verify(part("recipe-title").visible)
        compare(part("recipe-title").text, "Lemon chicken with potatoes and green beans")
        compare(part("recipe-meta").text, "Serves 4 · 55 min")
        verify(screenWake.woken > 0)
        // The gateway says the same again after a dropped link: nothing happens to the screen.
        mouseClick(part("nav-lights"))
        recipeModel.sent = { id: pie, n: 1, ago: 40 }
        compare(host.item.tab, "lights")
        // Sent a day ago, first heard of now: only in the list.
        open("normal", everything, "", "lights")
        recipeModel.send(pie, 80000)
        compare(host.item.tab, "lights")
    }
    function test_ticks_and_the_step_stay_with_each_recipe() {
        open("normal", everything, "", "home")
        recipeModel.send(pie)
        waitForRendering(host.item)
        var got = host.item.recipes.mark
        mouseClick(part("ingredient-1"))
        verify(host.item.recipes.mark.got[1])
        mouseClick(part("ingredient-0")); verify(!host.item.recipes.mark.got[0])          // a heading
        mouseClick(part("ingredient-1")); verify(!host.item.recipes.mark.got[1])
        mouseClick(part("ingredient-2"))
        mouseClick(part("recipe-steps"))
        verify(part("recipe-step-list").visible)
        mouseClick(part("recipe-next")); compare(host.item.recipes.step, 1)
        tryVerify(function() { return Math.abs(part("recipe-step-list").contentY - part("step-1").y) < 1 })
        // Another arrives: it takes the screen, and this one is as it was.
        recipeModel.send(chili)
        compare(part("recipe-title").text, "Turkey chili"); compare(host.item.recipes.step, 0); compare(host.item.recipes.view, "ingredients")
        mouseClick(part("recipe-back"))
        waitForRendering(host.item)
        mouseClick(part("recipe-row-" + pie))
        compare(host.item.recipes.view, "steps"); compare(host.item.recipes.step, 1); verify(host.item.recipes.mark.got[2])
        for (var i = 0; i < 3; ++i) mouseClick(part("recipe-next"))
        compare(host.item.recipes.step, 4)
        mouseClick(part("recipe-next"))                          // Done
        compare(host.item.recipes.openId, ""); compare(host.item.recipes.marks[pie].step, 0)
    }
    function test_one_is_removed_only_by_a_hold_and_a_yes() {
        open("normal", everything, "", "home")
        recipeModel.tell(); mouseClick(part("home-recipes")); waitForRendering(host.item)
        var at = center(part("recipe-row-" + pie))
        mousePress(test, at.x, at.y); wait(1150); mouseRelease(test, at.x, at.y)
        compare(host.item.recipes.asking, pie); compare(host.item.recipes.openId, "")
        mouseClick(part("recipe-keep")); compare(host.item.recipes.asking, ""); compare(recipeModel.asked.length, 0)
        host.item.recipes.hold(pie); mouseClick(part("recipe-remove"))
        compare(recipeModel.asked, ["remove " + pie]); compare(part("recipes-list").count, 2)
    }
    function test_a_change_made_on_the_computer_shows_and_the_link_going_down_leaves_it_readable() {
        open("normal", everything, "", "home")
        recipeModel.send(pie)
        var was = recipeModel.kept[pie], other = {}
        for (var k in was) other[k] = was[k]
        other.rev = 2; other.name = "My chicken"
        recipeModel.kept[pie] = other; recipeModel.tell()
        compare(part("recipe-title").text, "My chicken")
        recipeModel.kept[pie] = was
        recipeModel.enabled = false
        compare(part("recipe-title").text, "My chicken"); verify(part("ingredient-1").visible)
        host.item.recipes.open(chili)
        compare(part("recipe-waiting").text, "It cannot be opened just now.")
        recipeModel.enabled = Qt.binding(function() { return recipeModel.recipes !== undefined })
        compare(part("recipe-title").text, "Turkey chili"); verify(!part("recipe-waiting").visible)
    }
    function test_the_screen_is_kept_on_only_while_a_recipe_is_open() {
        open("normal", everything, "", "home")
        recipeModel.send(pie)
        verify(host.item.recipes.keeping.running)
        host.item.recipes.touched = Date.now() - 3 * 3600 * 1000 - 1
        screenWake.woken = 0; host.item.recipes.keeping.triggered(); compare(screenWake.woken, 0)     // three hours untouched
        host.item.recipes.used(); host.item.recipes.keeping.triggered(); compare(screenWake.woken, 1)
        mouseClick(part("recipe-back")); verify(!host.item.recipes.keeping.running)
    }
}
