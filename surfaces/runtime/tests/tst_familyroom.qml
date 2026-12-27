import QtQuick
import QtTest
// Family room pack v2.2, driven through its real QML with the simulator's scripted transport.
// These are simulator checks. They say nothing about touch, timing or power on the tablet.
TestCase {
    id: test
    name: "FamilyRoomPack"
    width: 400; height: 640
    visible: true
    when: windowShown

    Loader { id: host; anchors.fill: parent }

    readonly property var everything: ["level", "room", "scenes", "tv"]
    // Screen positions: content starts at (22, 48).
    readonly property point lampsTile: Qt.point(131, 152)
    readonly property point ceilingTile: Qt.point(315, 152)
    readonly property point ceilingAlone: Qt.point(85, 152)       // no lamp group: Ceiling moves left
    readonly property point leftPill: Qt.point(74, 246)
    readonly property point rightPill: Qt.point(188, 246)
    readonly property point toneDot: Qt.point(370, 302)
    readonly property point holidayTab: Qt.point(386, 246)
    readonly property point chill: Qt.point(108, 466)
    readonly property point movie: Qt.point(291, 466)
    readonly property point allOff: Qt.point(291, 534)
    readonly property point rewind: Qt.point(48, 204)
    readonly property point power: Qt.point(352, 204)
    readonly property point netflix: Qt.point(96, 500)
    property bool waking: false     // open with the wake screen allowed to cover

    // home: the room whose names the simulated home reports. mock: fixture capabilities.
    function open(scenario, features, home, mock, phase, lamps, tab) {
        host.source = ""
        transportModel.resultMs = 30
        transportModel.room = home || "familyroom"
        transportModel.features = features || []
        transportModel.startLamps = lamps || "both"
        transportModel.season = true
        transportModel.reset(scenario)
        transportModel.tvKeys = ["power_on", "power_off", "volume_up", "volume_down", "mute_on", "mute_off",
                                 "up", "down", "left", "right", "ok", "back", "home",
                                 "play", "pause", "play_pause", "rewind", "fast_forward", "app_netflix"]
        screenBrightness.phase = phase || "awake"
        screenBrightness.available = true
        panelWindow.exposed = true
        screenBrightness.writeState = "idle"
        fixtures.capabilities = mock || []
        fixtures.playing = true
        fixtures.tab = tab || ""
        fixtures.toneOpen = false
        fixtures.wakeCover = waking
        fixtures.nowIso = "2026-12-09T19:58:00"
        battery.percent = 82; battery.charging = false
        screenBrightness.dimSeconds = 120; screenBrightness.offSeconds = 300; screenBrightness.batterySleepSeconds = 600
        host.source = "qrc:/surfaces/familyroom/Surface.qml"
        compare(host.status, Loader.Ready)
        waitForRendering(host.item)
    }
    function part(name) { var p = findChild(host.item, name); verify(p !== null, name); return p }
    function maybe(name) { return findChild(host.item, name) }
    function scene(id) { return part("scene-" + id) }
    function tap(p) { mouseClick(test, p.x, p.y) }
    function settle() { tryVerify(function() { return transportModel.kind === "" }) }
    function cleanup() {
        host.source = ""; transportModel.room = "bedroom"; transportModel.startLamps = "left"; waking = false
        fixtures.capabilities = []; fixtures.wakeCover = true; fixtures.tab = ""
        transportModel.tvKeys = ["power_on", "power_off", "mute_on", "mute_off", "up", "down", "left", "right", "ok", "back", "home", "volume_up", "volume_down"]
    }

    function test_a_control_appears_only_when_its_binding_reports_it() {
        // Today's family room gateway: lights one by one and the TV; no group, no scenes.
        open("normal", ["tv"])
        compare(part("lamps").item, null); compare(part("scenes").item, null)
        verify(!part("lamps-level").visible); verify(!part("ceiling-level").visible)
        verify(!part("tone-toggle").visible); verify(!part("holiday").visible)
        verify(maybe("light-familyroom_left") !== null); verify(maybe("light-familyroom_main") !== null)
        // The ceiling takes the Lamps tile's place.
        tap(ceilingAlone)
        compare(transportModel.sent, 1); compare(transportModel.kind, "light"); compare(transportModel.activeId, "familyroom_main")
        settle()
        // With the lamp group, the ceiling group and the scenes, everything is there.
        open("normal", everything)
        verify(part("lamps").item !== null); verify(part("scenes").item !== null)
        verify(part("lamps-level").visible); verify(part("ceiling-level").visible); verify(part("tone-toggle").visible)
        verify(part("holiday").visible)
    }

    function test_lamps_is_one_command_for_both_lamps_and_ceiling_and_lamps_are_separate() {
        open("normal", everything)
        tap(lampsTile)
        compare(transportModel.sent, 1); compare(transportModel.kind, "power"); compare(transportModel.activeId, "familyroom")
        compare(transportModel.requested, false)
        settle()
        tap(ceilingTile)
        compare(transportModel.sent, 2); compare(transportModel.kind, "light"); compare(transportModel.activeId, "familyroom_main")
        settle()
        tap(leftPill)
        compare(transportModel.sent, 3); compare(transportModel.kind, "light"); compare(transportModel.activeId, "familyroom_left")
        settle()
        compare(transportModel.sent, 3)
    }

    function test_one_command_at_a_time_across_every_control() {
        open("normal", everything)
        transportModel.resultMs = 400
        tap(lampsTile)
        compare(transportModel.sent, 1)
        var attempts = transportModel.attempts
        tap(ceilingTile); tap(leftPill); tap(rightPill); tap(chill); tap(holidayTab)
        compare(transportModel.sent, 1); compare(transportModel.attempts, attempts)
        settle()
    }

    function test_each_level_goes_to_its_own_group_once_on_release() {
        open("normal", everything)
        mouseClick(test, 150, 302)
        compare(transportModel.sent, 1); compare(transportModel.kind, "level"); compare(transportModel.activeId, "familyroom")
        settle()
        mouseClick(test, 150, 358)
        compare(transportModel.sent, 2); compare(transportModel.kind, "level"); compare(transportModel.activeId, "familyroom_ceiling")
        settle()
        compare(transportModel.sent, 2)
    }

    function test_scenes_are_whole_room_and_all_off_takes_the_ceiling() {
        open("normal", everything)
        tap(chill)
        compare(transportModel.sent, 1); compare(transportModel.kind, "scene"); compare(transportModel.activeId, "chill")
        tryCompare(scene("chill"), "state", "active")
        tap(allOff)
        compare(transportModel.sent, 2); compare(transportModel.activeId, "all_off")
        tryCompare(scene("all_off"), "state", "active")
        compare(transportModel.ceilingOn, false)
        compare(transportModel.sent, 2)
    }

    function test_an_unconfirmed_scene_is_marked_and_never_resent() {
        open("unconfirmed", everything)
        settle()
        var before = transportModel.sent
        tap(movie)
        tryVerify(function() { return scene("movie").flagged })
        verify(!scene("movie").chosen)
        wait(200)
        compare(transportModel.sent, before + 1)
    }

    function test_colour_is_one_dot_then_the_swatches_in_the_scenes_place() {
        open("normal", everything)
        compare(part("lamp-tones").item, null); verify(part("scenes").visible)
        tap(toneDot)
        verify(part("lamp-tones").item !== null); verify(!part("scenes").visible)
        var red = part("tone-red")
        mouseClick(red, red.width / 2, red.height / 2)
        compare(transportModel.sent, 1); compare(transportModel.kind, "tone"); compare(transportModel.activeId, "familyroom")
        settle()
        tap(toneDot)
        verify(part("scenes").visible)
    }

    function test_the_holiday_button_steps_through_the_presets_one_tap_at_a_time() {
        open("normal", everything)
        // At the screen's very edge, outside the page: the whole tab takes the tap.
        tap(holidayTab)
        compare(transportModel.sent, 1); compare(transportModel.kind, "scene"); compare(transportModel.activeId, "xmas_red_green")
        settle()
        tryVerify(function() { return part("holiday").current === 0 })
        mouseClick(part("holiday"), 10, 26)
        compare(transportModel.sent, 2); compare(transportModel.activeId, "xmas_white")
        settle()
        mouseClick(part("holiday"), 10, 26)
        compare(transportModel.sent, 3); compare(transportModel.activeId, "xmas_green_red")
        settle()
    }

    function test_out_of_season_there_is_no_holiday_button() {
        open("normal", everything)
        transportModel.season = false
        transportModel.reset("normal")
        host.source = ""; host.source = "qrc:/surfaces/familyroom/Surface.qml"
        waitForRendering(host.item)
        verify(!part("holiday").visible)
        tap(holidayTab)
        compare(transportModel.sent, 0)
    }

    function test_the_remote_sends_a_listed_key_once_and_hides_the_rest() {
        open("normal", everything, "familyroom", [], "awake", "both", "tv")
        verify(part("tv").item !== null)
        tap(rewind); tap(netflix)
        compare(transportModel.tvSent, ["rewind", "app_netflix"])
        // Apps the gateway does not list are absent, not dead.
        verify(!part("tv-app_hulu").visible); verify(part("tv-app_netflix").visible)
        tap(power)
        compare(transportModel.tvSent, ["rewind", "app_netflix", "power_off"])
    }

    function test_another_rooms_lights_are_not_this_rooms() {
        open("normal", everything, "bedroom")
        compare(part("lamps").item, null)
        verify(!part("ceiling-level").visible)
        compare(scene("chill").state, "unavailable")
        tap(leftPill); tap(chill); tap(ceilingAlone)
        compare(transportModel.sent, 0)
    }

    function test_nothing_is_sent_while_offline_idle_or_waking() {
        open("normal", everything)
        transportModel.drop()
        tryCompare(part("status-text"), "text", "SYNCING")
        tap(chill); tap(lampsTile); tap(leftPill); tap(holidayTab)
        compare(transportModel.sent, 0)
        // Dimmed: the idle screen is up and the touch that wakes the panel reaches no control.
        open("normal", everything, "familyroom", [], "dim")
        verify(part("idle").item !== null)
        tap(chill); tap(lampsTile)
        compare(transportModel.sent, 0)
        // Waking: the wake screen says so and takes every touch.
        waking = true
        open("connecting", everything)
        tryVerify(function() { return part("wake").item !== null })
        compare(part("wake-word").text, "WAKING UP")
        tap(chill); tap(lampsTile)
        compare(transportModel.sent, 0)
    }

    // ---- what is on the TV, and Recents (tv-app-v1) ---------------------------------------------

    function test_without_the_apps_binding_there_is_no_recents_and_no_app_in_the_hero() {
        open("normal", everything, "", [], "awake", "both", "tv")
        compare(host.item.tabs, ["lights", "tv"])
        compare(part("recents-page").item, null)
        compare(part("hero-title").text, "On")
    }

    function test_the_hero_names_the_app_in_front_and_the_rail_rings_it() {
        open("normal", everything.concat(["apps"]), "", [], "awake", "both", "tv")
        transportModel.tvKeys = transportModel.tvKeys.concat(["app_hulu", "app_prime", "app_hbo", "app_disney", "app_plex", "app_youtube"])
        compare(host.item.tabs, ["lights", "tv", "recents"])
        compare(part("hero-title").text, "Netflix"); compare(part("hero-label").text, "ON TV")
        verify(part("front-app_netflix").visible); verify(!part("front-app_youtube").visible)
        tap(center(part("tv-app_youtube")))
        compare(transportModel.tvSent, ["app_youtube"])
        tryCompare(part("hero-title"), "text", "YouTube")
        verify(part("front-app_youtube").visible)
        transportModel.tvPower = false                                   // off: no app in front
        tryCompare(part("hero-title"), "text", "Off")
    }

    function test_tapping_an_app_says_loading_with_its_mark_then_on_tv() {
        open("normal", everything.concat(["apps"]), "", [], "awake", "both", "tv")
        transportModel.tvKeys = transportModel.tvKeys.concat(["app_hulu", "app_plex"])
        var page = part("hero").parent
        page.loadingMs = 300
        tap(center(part("tv-app_hulu")))
        compare(transportModel.tvSent, ["app_hulu"])
        compare(part("hero-label").text, "LOADING"); compare(part("hero-title").text, "Hulu")
        verify(part("hero-mark").visible)
        tryCompare(part("hero-label"), "text", "ON TV")
        compare(part("hero-title").text, "Hulu"); verify(part("hero-mark").visible)
        // Turned down by the gateway: the loading line ends at once.
        transportModel.tvOutcome = "refused"
        tap(center(part("tv-app_plex")))
        tryCompare(part("hero-label"), "text", "ON TV")
    }

    function test_recents_open_an_app_with_one_tap_and_pins_come_first() {
        open("normal", everything.concat(["apps"]), "", [], "awake", "both", "recents")
        transportModel.tvKeys = transportModel.tvKeys.concat(["app_hulu", "app_prime", "app_hbo", "app_disney", "app_plex", "app_youtube"])
        tryVerify(function() { return findChild(host.item, "recent-app_youtube") !== null })
        var grid = part("recents")
        verify(part("pin-app_hbo").y <= part("recent-app_netflix").y)
        tap(center(part("pin-app_hbo")))
        waitForRendering(host.item)                                      // the recents reorder: HBO is newest now
        tap(center(part("recent-app_youtube")))
        compare(transportModel.tvSent, ["app_hbo", "app_youtube"])     // one key each, once
    }

    function test_press_and_hold_asks_before_removing_a_recent_and_never_a_pin() {
        open("normal", everything.concat(["apps"]), "", [], "awake", "both", "recents")
        transportModel.tvKeys = transportModel.tvKeys.concat(["app_hulu", "app_prime", "app_hbo", "app_disney", "app_plex", "app_youtube"])
        tryVerify(function() { return findChild(host.item, "recent-app_plex") !== null })
        var plex = center(part("recent-app_plex"))
        mousePress(test, plex.x, plex.y); wait(800); mouseRelease(test, plex.x, plex.y)
        verify(part("ask-app_plex").visible)
        compare(transportModel.tvSent, [])                               // holding opened nothing
        tap(center(part("keep-app_plex")))
        verify(!part("ask-app_plex").visible); compare(transportModel.tvRemoved, [])
        mousePress(test, plex.x, plex.y); wait(800); mouseRelease(test, plex.x, plex.y)
        tap(center(part("remove-app_plex")))
        compare(transportModel.tvRemoved, ["app_plex"])
        tryVerify(function() { return findChild(host.item, "recent-app_plex") === null })
        var pin = center(part("pin-app_disney"))
        mousePress(test, pin.x, pin.y); wait(800); mouseRelease(test, pin.x, pin.y)
        verify(!part("ask-app_disney").visible)                          // a pin has no remove
        compare(transportModel.tvRemoved, ["app_plex"])
    }

    // ---- system controls: the settings gear and the display sheet (shared, every surface) -----

    function center(item) { return item.mapToItem(test, item.width / 2, item.height / 2) }
    function sheetOpen() { var l = part("display-sheet"); return l.item !== null && l.status === Loader.Ready }

    function test_settings_gear_sits_between_the_battery_and_the_link_badge() {
        open("normal", everything)
        battery.percent = 82; battery.charging = true
        var gear = part("settings-gear"), cell = part("battery"), badge = part("link-badge"), bolt = part("charging")
        verify(gear.visible); verify(cell.visible); verify(bolt.visible)
        var g0 = gear.mapToItem(host.item, 0, 0).x, g1 = gear.mapToItem(host.item, gear.width, 0).x
        verify(cell.mapToItem(host.item, cell.width, 0).x <= g0, "battery left of the gear")
        verify(g1 <= badge.mapToItem(host.item, 0, 0).x, "gear left of the link badge")
        verify(bolt.mapToItem(host.item, bolt.width, 0).x < cell.mapToItem(host.item, 0, 0).x)
        verify(gear.width >= 44 && gear.height >= 44, "touch target")
        var y = gear.mapToItem(host.item, 0, gear.height / 2).y
        verify(y > 20 && y < 46, "in the top bar: " + y)
        compare(host.item.tabs.indexOf("display"), -1)    // no Display tab any more
    }

    function test_the_gear_opens_display_settings_over_the_page_and_closes_again() {
        open("normal", everything)
        verify(!sheetOpen())
        tap(center(part("settings-gear")))
        tryVerify(sheetOpen)
        verify(host.item.settingsOpen)
        compare(part("brightness-value").text, String(screenBrightness.percent))
        compare(findChild(host.item, "surface-row").visible, true)
        var rows = 0
        for (var i = 0; i < 3; ++i) if (host.item.power.timings[i] !== undefined) ++rows
        compare(rows, 3)
        // The page under it takes nothing.
        tap(lampsTile)
        compare(transportModel.attempts, 0)
        // The gear closes it again, and so does the close mark.
        tap(center(part("settings-gear")))
        tryVerify(function() { return !host.item.settingsOpen })
        tap(center(part("settings-gear")))
        tryVerify(sheetOpen)
        tap(center(part("settings-close")))
        tryVerify(function() { return !host.item.settingsOpen })
        // The navigation stays under the sheet, and a tab is a way out too.
        tap(center(part("settings-gear")))
        tryVerify(sheetOpen)
        var sheet = part("display-sheet")
        verify(sheet.mapToItem(host.item, 0, sheet.height).y <= 569, "the sheet ends above the navigation")
        tap(Qt.point(330, 600))                                          // the right-hand tab
        tryVerify(function() { return !host.item.settingsOpen })
        compare(host.item.tab, "tv")
        compare(transportModel.attempts, 0)
    }

    function test_brightness_is_written_once_on_release() {
        open("normal", everything)
        host.item.settingsOpen = true
        tryVerify(sheetOpen)
        var slider = part("brightness-slider")
        var writes = 0
        var count = function() { ++writes }
        screenBrightness.changed.connect(count)
        var a = slider.mapToItem(test, slider.width * 0.25, slider.height / 2)
        var b = slider.mapToItem(test, slider.width * 0.75, slider.height / 2)
        mousePress(test, a.x, a.y); mouseMove(test, b.x, b.y)
        compare(writes, 0)                                 // nothing while the finger is down
        mouseRelease(test, b.x, b.y)
        compare(writes, 1)
        verify(screenBrightness.percent > 60 && screenBrightness.percent < 90, String(screenBrightness.percent))
        screenBrightness.changed.disconnect(count)
        compare(transportModel.attempts, 0)                // a display setting is not a home command
        screenBrightness.writeState = "failed"
        verify(part("brightness-failed").visible)
        screenBrightness.writeState = "applied"
        verify(!part("brightness-failed").visible)
    }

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

    function test_display_settings_close_when_the_panel_dims() {
        open("normal", everything)
        host.item.settingsOpen = true
        tryVerify(sheetOpen)
        screenBrightness.phase = "dim"
        tryVerify(function() { return !host.item.settingsOpen })
        screenBrightness.phase = "awake"
    }

    function test_without_brightness_the_sheet_says_unavailable() {
        open("normal", everything)
        screenBrightness.available = false
        host.item.settingsOpen = true
        tryVerify(sheetOpen)
        verify(!part("brightness-value").visible)
        verify(!part("brightness-slider").enabled)
        screenBrightness.available = true
    }

    // ---- the shared shell (runtime/system/frame/SurfaceFrame.qml) ----------------------------
    // Every room's layers in the same order, the doorbell's included.
    function frameLayers() {
        var names = ["display-sheet", "system-status", "doorbell-banner", "idle", "wake", "doorbell-card", "doorbell-call", "shield"]
        var z = [5, 6, 6, 10, 10, 10.5, 10.6, 11]
        for (var i = 0; i < names.length; ++i) compare(part(names[i]).z, z[i], names[i])
        compare(part("display-sheet").parent, host.item); compare(part("shield").parent, host.item)
    }
    // The doorbell is the frame's, in every room: nothing without its binding, the ring card with it.
    function frameRings() {
        compare(part("doorbell-card").item, null)
        verify(transportModel.doorbellRing("ring", false) !== "", "the binding made an event")
        tryVerify(function() { return part("doorbell-card").item !== null })
        compare(findChild(part("doorbell-card").item, "doorbell-title").text, "Someone's at the door")
        compare(transportModel.attempts, 0); compare(transportModel.sent, 0)
    }
    function test_the_frame_layers_the_family_room_as_every_room() {
        open("normal", everything)
        frameLayers()
        compare(transportModel.doorbellRing("ring", false), "")
        verify(!host.item.doorbell.present); compare(part("doorbell-card").item, null)
    }
    function test_with_the_doorbell_binding_the_family_room_shows_the_ring_card() {
        open("normal", everything.concat(["doorbell"]))
        frameRings()
    }

    // ---- the TV keyboard (tv-text-v1) -----------------------------------------------------------
    function keyboardKey() { var k = findChild(part("tv").item, "tv-keyboard"); verify(k !== null); return k }
    function test_the_keyboard_key_exists_only_with_the_tv_text_capability() {
        open("normal", ["level", "scenes", "tv"])
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null })
        verify(!keyboardKey().visible)
        verify(!host.item.typing.present)
        verify(!host.item.raiseKeyboard())
        compare(transportModel.tvKeyboardSent, [])
        open("normal", ["level", "scenes", "tv", "tvtext"])
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null && keyboardKey().visible })
        verify(!host.item.keyboard.open)                 // nothing opens it by itself
        compare(transportModel.tvKeyboardSent, [])
    }
    function test_the_keyboard_key_raises_the_slider_and_send_types_one_line_once() {
        open("normal", ["level", "scenes", "tv", "tvtext"])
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
        open("normal", ["level", "scenes", "tv", "tvtext"])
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

    // ---- the TV's titles (tv-titles-v1): SEARCH in place of RECENTS ------------------------------
    // The page's own logic is tested once for every surface (tst_tvtitles.qml); here, that the
    // family room has it only with the capability, in its own place and tokens, for its own TV,
    // and that its Recents tab takes the RECENTS page's place.
    function test_without_the_tv_titles_the_family_room_keeps_recents() {
        open("normal", everything.concat(["apps"]))
        compare(host.item.tabs, ["lights", "tv", "recents"])
        verify(maybe("nav-search") === null); verify(!host.item.titles.present)
        verify(part("search").item === null)
        // Advertised, but the room's gateway has no titles: RECENTS as built.
        host.source = ""
        transportModel.features = everything.concat(["apps", "tvtitles"]); transportModel.reset("normal"); transportModel.titleReported = false
        host.source = "qrc:/surfaces/familyroom/Surface.qml"
        waitForRendering(host.item)
        compare(host.item.tabs, ["lights", "tv", "recents"])
        verify(maybe("nav-search") === null)
        transportModel.titleReported = true
    }
    function test_with_the_tv_titles_search_takes_the_place_of_recents() {
        open("normal", everything.concat(["apps", "tvtitles"]))
        transportModel.titleMs = 30; transportModel.titleNow = "2026-12-09T19:42:00"
        tryVerify(function() { return host.item.titles.present })
        compare(host.item.tabs, ["lights", "tv", "search"])
        compare(part("recents-page").item, null)                 // its Recents tab is in SEARCH now
        compare(part("nav-lights").width, part("nav-search").width)
        mouseClick(part("nav-search"))
        compare(host.item.tab, "search")
        tryVerify(function() { return part("search").item !== null })
        var page = part("search").item
        compare(host.item.titles.tab, "recents")                 // it opens on Recents, with no keyboard
        verify(!host.item.findKeyboard.open)
        mouseClick(part("titles-tab-search"))
        compare(page.width, 356); compare(page.height, 521)
        compare(host.item.titles.tvId, "familyroom_tv"); compare(page.tvName, "FAMILY ROOM TV")
        var kb = host.item.findKeyboard
        verify(kb.open); tryCompare(kb, "y", 569 - 300)
        verify(Qt.colorEqual(kb.sheet, "#0E0F14"))
        var keys = "harbor"
        for (var i = 0; i < keys.length; ++i) mouseClick(findChild(kb, "kb-key-" + keys.charAt(i)))
        mouseClick(findChild(kb, "kb-send"))
        compare(transportModel.titleSearches, ["harbor"])
        tryCompare(host.item.titles, "search", "found")
        mouseClick(part("result-1"))
        tryVerify(function() { return maybe("offer-0") !== null })
        compare(part("sheet-open-on").text, "OPEN ON FAMILY ROOM TV")
        mouseClick(part("offer-0"))
        compare(transportModel.titleOpens, ["rfLanternfish0004"])
        compare(host.item.tab, "tv")
        tryVerify(function() { return part("tv").item !== null && host.item.titles.report.opened !== null })
        var remote = part("tv").item
        tryVerify(function() { return findChild(remote, "hero-titled").visible })
        compare(findChild(remote, "hero-titled-label").text, "OPENED FROM HERE · NETFLIX · 7:42 PM")
        // The Recents tab is the family room TV's.
        mouseClick(part("nav-search")); mouseClick(part("titles-tab-recents"))
        tryVerify(function() { return maybe("recent-rfLanternfish0004") !== null })
        compare(part("recents-heading").children[0].text, "FAMILY ROOM TV")
        compare(transportModel.sent, 0)                          // the lights are untouched
    }
}
