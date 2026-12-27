import QtQuick
import QtTest
// Bedroom pack, driven through its real QML with the simulator's scripted transport.
// These are simulator checks. They say nothing about touch, timing or power on the tablet.
TestCase {
    id: test
    name: "BedroomPack"
    width: 400; height: 640
    visible: true
    when: windowShown

    Loader { id: host; anchors.fill: parent }

    readonly property var everything: ["level", "scenes", "tv"]
    // The family room's layout. A point inside each light control.
    // With room power: the Lamps tile, and the LEFT / RIGHT chips under it.
    readonly property var roomFirst: ["level", "scenes", "tv", "room"]
    readonly property point roomTile: Qt.point(20 + 109, 48 + 44 + 59)
    readonly property point leftShort: Qt.point(20 + 52, 48 + 176 + 21)
    readonly property point rightShort: Qt.point(20 + 116 + 52, 48 + 176 + 21)
    // Without room power each lamp is a tile across the top, beside the ceiling (the simulated bedroom has one).
    readonly property point leftTile: Qt.point(20 + 54, 48 + 44 + 59)
    readonly property point rightTile: Qt.point(20 + 116 + 54, 48 + 44 + 59)
    readonly property point ceilingTile: Qt.point(20 + 232 + 62, 48 + 44 + 59)

    // features: which not-yet-backed bindings the simulated gateway reports. [] is the first
    // bundle: two lamps, brightness, panel phase, power timings and the connection phase.
    // extra: { start: which lamps start on ("left", "both", "none"), save: "off" for a gateway that keeps no saved
    //         scenes, outcome: how a save is answered }.
    function open(scenario, features, phase, wakeCover, wakeLimitMs, extra) {
        host.source = ""
        var more = extra || {}
        transportModel.resultMs = 30
        transportModel.room = "bedroom"
        transportModel.startLamps = more.start || "left"
        sceneSave.reset(); sceneSave.answerMs = 40
        sceneSave.on = more.save !== "off"; sceneSave.outcome = more.outcome || "saved"
        transportModel.features = features || []
        transportModel.reset(scenario)
        screenBrightness.phase = phase || "awake"
        screenBrightness.available = true
        panelWindow.exposed = true
        screenBrightness.dimSeconds = 120
        screenBrightness.offSeconds = 300
        screenBrightness.batterySleepSeconds = 600
        screenBrightness.writeState = "idle"
        fixtures.capabilities = []
        fixtures.tab = ""
        fixtures.toneOpen = false
        fixtures.nowIso = "2026-12-06T22:42:00"
        // The wake screen has its own tests below; everywhere else a state is tested as it is
        // once the wake screen has given way.
        fixtures.wakeCover = wakeCover === true
        fixtures.wakeLimitMs = wakeLimitMs || 0
        battery.percent = 82; battery.charging = false
        host.source = "qrc:/surfaces/bedroom/Surface.qml"
        compare(host.status, Loader.Ready)
        waitForRendering(host.item)
    }
    function part(name) { var p = findChild(host.item, name); verify(p !== null, name); return p }
    function openTones() { part("lights-tab").toneOpen = true; tryVerify(function() { return findChild(host.item, "tone-warm") !== null }) }
    function tile(id) { return part("light-" + id) }
    function tap(p) { mouseClick(test, p.x, p.y) }
    function cleanup() { host.source = "" }

    // ---- the first bundle: what has a backend ------------------------------------------------

    function test_first_bundle_has_lights_only() {
        open("normal")
        compare(host.item.tabs, ["lights"])
        compare(part("tv").item, null)
        compare(part("lamp-level").item, null)
        compare(part("scenes").item, null)
        compare(part("idle").item, null)
        compare(host.item.power.timings.length, 3)
        compare(tile("bedroom_left").state, "on")
        compare(tile("bedroom_right").state, "off")
    }

    function test_each_control_appears_when_its_binding_reports_it() {
        open("normal", ["level"])
        verify(part("lamp-level").item !== null)
        compare(part("scenes").item, null)
        compare(host.item.tabs, ["lights"])
        open("normal", ["scenes"])
        compare(part("lamp-level").item, null)
        verify(part("scenes").item !== null)
        open("normal", ["tv"])
        compare(host.item.tabs, ["lights", "tv"])
        verify(part("tv").item !== null)
        // A binding that exists but reports the lamps unavailable creates nothing.
        open("unavailable", ["level", "scenes"])
        compare(part("lamp-level").item, null)
        compare(part("scenes").item, null)
    }

    // ---- lights ----------------------------------------------------------------------------------

    function test_one_tap_sends_one_request_and_stays_pending() {
        open("normal")
        transportModel.resultMs = 600                    // slow enough to observe the receipt
        tap(rightTile)
        compare(transportModel.sent, 1)
        compare(tile("bedroom_right").state, "pending")
        compare(tile("bedroom_right").word, "On")       // the requested position, not the old one
        compare(tile("bedroom_right").flag, "SENDING")
        tryCompare(tile("bedroom_right"), "outcome", "received")
        compare(tile("bedroom_right").state, "pending")  // receipt is not completion
        verify(tile("bedroom_left").dimmed)
        tap(rightTile); tap(leftTile); tap(rightTile)    // more taps while one is outstanding
        compare(transportModel.sent, 1)
        compare(transportModel.attempts, 1)              // the pack did not even ask
        tryCompare(tile("bedroom_right"), "state", "on")
        compare(tile("bedroom_right").flag, "")
        verify(!tile("bedroom_left").dimmed)
        compare(transportModel.sent, 1)
    }

    function test_unknown_result_is_marked_and_never_resent() {
        open("unconfirmed")
        tap(rightTile)
        compare(tile("bedroom_right").state, "pending")
        tryCompare(tile("bedroom_right"), "flag", "LAST TAP\nNOT CONFIRMED")
        compare(tile("bedroom_right").state, "off")      // reconciled to what was reported
        wait(200)
        compare(transportModel.sent, 1)
        tap(rightTile)                                   // a new tap is a new request
        compare(transportModel.sent, 2)
        compare(tile("bedroom_right").flag, "SENDING")
    }

    function test_unknown_outcome_survives_polling() {
        open("unconfirmed")
        tap(rightTile)
        tryCompare(tile("bedroom_right"), "flag", "LAST TAP\nNOT CONFIRMED")
        transportModel.poll("bedroom_left", false)       // an unrelated light changes
        compare(tile("bedroom_left").state, "off")
        compare(tile("bedroom_right").flag, "LAST TAP\nNOT CONFIRMED")
        transportModel.poll("bedroom_right", true)       // a later report for the same light
        compare(tile("bedroom_right").state, "on")       // the newest report is shown
        compare(tile("bedroom_right").flag, "LAST TAP\nNOT CONFIRMED")
        compare(tile("bedroom_left").flag, "")
        compare(transportModel.sent, 1)
    }

    function test_lost_connection_while_pending_is_not_replayed() {
        open("normal")
        tap(rightTile)
        compare(tile("bedroom_right").state, "pending")
        transportModel.drop()
        compare(tile("bedroom_right").state, "syncing")
        compare(tile("bedroom_left").state, "syncing")   // kept rows are not shown as live
        tap(leftTile); tap(rightTile)
        compare(transportModel.attempts, 1)
        transportModel.restore()
        compare(tile("bedroom_right").state, "off")
        compare(tile("bedroom_right").flag, "LAST TAP\nNOT CONFIRMED")
        compare(tile("bedroom_left").state, "on")
        compare(transportModel.sent, 1)
    }

    function test_disconnected_is_never_shown_as_off() {
        var scenarios = ["offline", "connecting"]
        for (var i = 0; i < scenarios.length; ++i) {
            open(scenarios[i])
            var flag = scenarios[i] === "offline" ? "OFFLINE" : "SYNCING"
            compare(tile("bedroom_left").word, "—")
            compare(tile("bedroom_right").word, "—")
            compare(tile("bedroom_right").flag, flag)
            tap(leftTile); tap(rightTile)
            compare(transportModel.attempts, 0)
        }
    }

    function test_unavailable_light_is_not_off_and_not_tappable() {
        open("unavailable")
        compare(tile("bedroom_right").state, "offline")
        compare(tile("bedroom_right").word, "—")
        tap(rightTile)
        compare(transportModel.attempts, 0)
    }

    // ---- connection ----------------------------------------------------------------------------

    function test_connection_label_follows_the_phase_and_nothing_else() {
        open("connecting")
        compare(host.item.connection.label, "SYNCING")
        wait(300)
        compare(host.item.connection.label, "SYNCING")   // no timer gives up on its own
        open("offline")
        compare(host.item.connection.label, "OFFLINE")
        open("normal")
        compare(host.item.connection.label, "LIVE")
        transportModel.drop()                            // reconnecting
        compare(host.item.connection.label, "SYNCING")
        transportModel.restore()
        compare(host.item.connection.label, "LIVE")
    }

    // ---- lamp level ---------------------------------------------------------------------------

    function test_level_is_sent_once_on_release_and_blocks_other_commands() {
        open("normal", everything)
        transportModel.resultMs = 400
        compare(host.item.level.shown, 70)
        var track = part("lamp-level-track")
        var where = track.mapToItem(test, track.width * 0.3, track.height / 2)
        mousePress(test, where.x, where.y)
        compare(transportModel.attempts, 0)              // nothing while the finger is down
        mouseMove(test, where.x + 20, where.y)
        compare(transportModel.attempts, 0)
        mouseRelease(test, where.x + 20, where.y)
        compare(transportModel.sent, 1)
        verify(host.item.level.pending)
        verify(host.item.level.shown !== 70)             // shows what was asked for
        var asked = host.item.level.shown
        // One command at a time, of any kind.
        verify(tile("bedroom_left").dimmed)
        tap(leftTile)
        verify(!host.item.scenes.pick("night"))
        verify(!host.item.level.setLevel(10))
        compare(transportModel.attempts, 1)
        tryCompare(host.item.level, "pending", false)
        compare(host.item.level.level, asked)
        verify(!host.item.level.unconfirmed)
        compare(transportModel.sent, 1)
    }

    function test_level_never_turns_a_lamp_on() {
        open("normal", everything)
        transportModel.poll("bedroom_left", false)       // now no lamp is on
        compare(host.item.level.level, -1)               // no level is claimed
        verify(!host.item.level.usable)
        verify(!host.item.level.setLevel(50))
        compare(transportModel.attempts, 0)
        compare(tile("bedroom_left").state, "off")
        compare(tile("bedroom_right").state, "off")
    }

    function test_unknown_level_result_keeps_the_reported_level() {
        open("unconfirmed", everything)
        verify(host.item.level.setLevel(20))
        compare(host.item.level.shown, 20)
        tryCompare(host.item.level, "unconfirmed", true)
        compare(host.item.level.level, 70)               // what the gateway reports, not what was asked
        wait(150)
        compare(transportModel.sent, 1)
    }

    // ---- tone ----------------------------------------------------------------------------------

    function test_tone_is_one_command_and_marked_only_when_reported() {
        open("normal", everything)
        var level = host.item.level
        openTones()
        compare(level.tone, "warm"); verify(part("tone-warm").chosen); verify(!part("tone-blue").chosen)
        var blue = part("tone-blue")
        var at = blue.mapToItem(test, blue.width / 2, blue.height / 2)
        mouseClick(test, at.x, at.y)
        compare(transportModel.sent, 1)
        verify(level.tonePending); verify(blue.sending)
        verify(!blue.chosen)                              // asked for, not yet reported
        compare(level.tone, "warm")
        // One command at a time: nothing else can be asked for meanwhile.
        verify(!level.setTone("red")); verify(!level.setLevel(40)); verify(!host.item.scenes.pick("night"))
        compare(tile("bedroom_right").canToggle, false)
        tryCompare(level, "tonePending", false)
        compare(level.tone, "blue"); verify(blue.chosen); verify(!part("tone-warm").chosen)
        verify(!level.toneUnconfirmed)
        compare(transportModel.sent, 1)
    }

    function test_unknown_tone_result_keeps_the_reported_tone() {
        open("unconfirmed", everything)
        openTones()
        verify(host.item.level.setTone("red"))
        tryCompare(host.item.level, "toneUnconfirmed", true)
        compare(host.item.level.tone, "warm")             // what the lamps report, not what was asked
        verify(part("tone-warm").chosen); verify(!part("tone-red").chosen)
        verify(Qt.colorEqual(part("tone-dot").color, "#FFD6A5"))   // the dot still shows the reported tone
        wait(150)
        compare(transportModel.sent, 1)                   // not sent again
    }

    function test_tone_swatches_follow_the_gateway_and_never_guess() {
        open("normal", everything)
        transportModel.reportedTone = null                // lamps that report no tone
        compare(host.item.level.tone, "")
        verify(Qt.colorEqual(part("tone-dot").color, "transparent"))   // an empty ring, never a guessed colour
        openTones()
        var names = ["candle", "warm", "neutral", "daylight", "red", "green", "blue", "purple"]
        for (var i = 0; i < names.length; ++i) { verify(part("tone-" + names[i]).visible); verify(!part("tone-" + names[i]).chosen) }
        verify(host.item.level.usable)                    // it can still be set
        var x = part("tone-blue").x
        transportModel.toneNames = ["warm", "blue"]        // the gateway lists fewer
        verify(!part("tone-red").visible); verify(part("tone-blue").visible)
        compare(part("tone-blue").x, x)                   // the others do not move
        verify(!host.item.level.setTone("red"))            // not listed: never asked for
        verify(!host.item.level.setTone("ffffff"))
        compare(transportModel.attempts, 0)
        // The row sits inside the tab at the panel's size.
        var row = part("lamp-tones")
        verify(row.y + row.height <= 521, "tone row ends at " + (row.y + row.height))
        verify(!part("tone-blue").chosen)
        // No lamp on: tone, like level, cannot be asked for and never turns one on.
        transportModel.poll("bedroom_left", false)
        verify(!host.item.level.setTone("blue"))
        compare(transportModel.attempts, 0)
    }

    function test_tones_stay_off_the_main_screen_until_asked_for() {
        open("normal", everything)
        var tab = part("lights-tab")
        compare(findChild(host.item, "tone-warm"), null)  // no swatch exists on the main screen
        verify(part("scenes").visible)
        var toggle = part("tone-toggle")
        verify(toggle.visible)
        verify(Qt.colorEqual(part("tone-dot").color, "#FFD6A5"))   // the dot alone shows the reported tone
        var at = toggle.mapToItem(test, toggle.width / 2, toggle.height / 2)
        mouseClick(test, at.x, at.y)
        verify(tab.toneOpen)
        tryVerify(function() { return findChild(host.item, "tone-warm") !== null })
        verify(!part("scenes").visible)                   // the swatches take the scenes' place
        compare(transportModel.attempts, 0)               // opening asks the gateway for nothing
        mouseClick(test, at.x, at.y)                      // the same dot puts them away
        verify(!tab.toneOpen); verify(part("scenes").visible)
        tryCompare(part("lamp-tones"), "item", null)
        // They also put themselves away, and when the tab is left.
        tab.toneOpen = true; host.item.tab = "tv"
        verify(!tab.toneOpen)
        host.item.tab = "lights"
        // A gateway that lists no tones: no dot at all, and the level row is as designed.
        transportModel.toneNames = []
        verify(!part("tone-toggle").visible)
    }

    function test_battery_is_a_quiet_outline_and_absent_when_unknown() {
        open("normal")
        battery.percent = 82
        var cell = part("battery"), fill = part("battery-fill")
        verify(cell.visible); compare(fill.width, 13)
        verify(!Qt.colorEqual(fill.color, "#F2C46D"))
        battery.percent = 20
        verify(Qt.colorEqual(fill.color, "#F2C46D")); compare(fill.width, 3)      // low: amber
        battery.percent = 0
        verify(cell.visible); compare(fill.width, 2)
        battery.percent = 100
        compare(fill.width, 16)
        var bad = [undefined, null, -1, 101, "82", NaN]
        for (var i = 0; i < bad.length; ++i) { battery.percent = bad[i]; verify(!cell.visible, String(bad[i])) }
        battery.percent = 82
        // It sits in the top bar, clear of the connection badge.
        var badge = part("link-badge")
        verify(cell.mapToItem(host.item, cell.width, 0).x < badge.mapToItem(host.item, 0, 0).x - 12)
    }

    function test_charging_bolt_only_when_the_battery_says_current_is_flowing_in() {
        open("normal")
        var bolt = part("charging"), cell = part("battery")
        verify(!bolt.visible)
        battery.charging = true
        verify(bolt.visible)
        // Beside the battery, on its left, clear of it and of the mark.
        verify(bolt.mapToItem(host.item, bolt.width, 0).x < cell.mapToItem(host.item, 0, 0).x)
        verify(bolt.mapToItem(host.item, 0, 0).x > 22 + 30 + 12)
        // Anything that is not exactly true shows nothing: unknown is never drawn as charging.
        var not = [false, undefined, null, 1, "true", "Charging"]
        for (var i = 0; i < not.length; ++i) { battery.charging = not[i]; verify(!bolt.visible, String(not[i])) }
        // No level, no bolt.
        battery.charging = true; battery.percent = undefined
        verify(!bolt.visible); verify(!cell.visible)
        battery.percent = 46
        verify(bolt.visible)
        battery.percent = 12                              // low and charging: both shown
        verify(bolt.visible); verify(Qt.colorEqual(part("battery-fill").color, "#F2C46D"))
    }

    // ---- scenes --------------------------------------------------------------------------------

    function test_scene_is_one_command_and_active_only_when_reported() {
        open("normal", everything)
        transportModel.resultMs = 400
        var pill = part("scene-night")
        compare(pill.state, "idle")
        var where = pill.mapToItem(test, pill.width / 2, pill.height / 2)
        mouseClick(test, where.x, where.y)
        compare(transportModel.sent, 1)
        compare(part("scene-night").state, "pending")
        mouseClick(test, where.x, where.y)               // again, and another scene, and a lamp
        verify(!host.item.scenes.pick("morning"))
        tap(leftTile)
        verify(!host.item.level.setLevel(40))
        compare(transportModel.attempts, 1)
        tryCompare(part("scene-night"), "state", "active")
        compare(tile("bedroom_left").state, "on")
        compare(tile("bedroom_right").state, "on")       // a scene applies to both lamps
        compare(host.item.level.level, 5)
        compare(part("scene-evening").state, "idle")
        // A change from outside ends "active": it is the gateway's judgement, not remembered here.
        transportModel.poll("bedroom_right", false)
        compare(part("scene-night").state, "idle")
    }

    function test_all_off_scene() {
        open("normal", everything)
        verify(host.item.scenes.pick("all_off"))
        tryCompare(part("scene-all_off"), "state", "active")
        compare(tile("bedroom_left").state, "off")
        compare(tile("bedroom_right").state, "off")
    }

    function test_unknown_scene_result_is_not_active_and_not_resent() {
        open("unconfirmed", everything)
        verify(host.item.scenes.pick("morning"))
        tryCompare(part("scene-morning"), "flagged", true)
        compare(part("scene-morning").state, "idle")
        wait(150)
        compare(transportModel.sent, 1)
    }

    // ---- TV -------------------------------------------------------------------------------------

    function test_tv_keys_send_once_and_explicit_power_matches_state() {
        open("normal", everything)
        var tv = host.item.tv
        compare(tv.power, "on")
        compare(tv.powerKey, "power_off")                // explicit, never a blind toggle
        verify(tv.press("up")); verify(tv.press("up")); verify(tv.press("ok"))
        compare(transportModel.tvSent, ["up", "up", "ok"])
        verify(tv.press(tv.powerKey))
        compare(tv.power, "off")
        compare(tv.powerKey, "power_on")
        compare(tv.muteKey, "mute_on")
        // TV keys are their own lane: they do not block, and are not blocked by, a lamp command.
        transportModel.resultMs = 400
        tap(leftTile)
        compare(tile("bedroom_left").state, "pending")
        verify(tv.press("down"))
        compare(transportModel.tvSent.length, 5)
        compare(transportModel.sent, 1)
    }

    function test_tv_buttons_send_the_listed_key() {
        open("normal", everything)
        host.item.tab = "tv"
        var ok = part("tv-ok")
        var where = ok.mapToItem(test, ok.width / 2, ok.height / 2)
        mouseClick(test, where.x, where.y)
        compare(transportModel.tvSent, ["ok"])
        var mute = part("tv-mute")
        where = mute.mapToItem(test, mute.width / 2, mute.height / 2)
        mouseClick(test, where.x, where.y)
        compare(transportModel.tvSent, ["ok", "mute_on"])
        compare(host.item.tv.muted, "on")
        mouseClick(test, where.x, where.y)
        compare(transportModel.tvSent, ["ok", "mute_on", "mute_off"])
    }

    function test_tv_keys_show_a_press_even_when_they_set_their_own_colour() {
        open("normal", everything)
        host.item.tab = "tv"
        transportModel.tvKeys = transportModel.tvKeys.concat(["play_pause"])
        var names = ["tv-power", "tv-ok", "tv-mute", "tv-play"]
        for (var i = 0; i < names.length; ++i) {
            var key = part(names[i])
            var mark = findChild(key, "key-pressed")
            verify(mark !== null, names[i])
            verify(!key.down); verify(!mark.visible)
            var where = key.mapToItem(test, key.width / 2, key.height / 2)
            mousePress(test, where.x, where.y)
            verify(key.down, names[i]); verify(mark.visible, names[i])
            compare(mark.width, key.width); compare(mark.radius, key.radius)
            mouseMove(test, where.x, where.y + 200)      // the finger slides off: nothing is sent
            mouseRelease(test, where.x, where.y + 200)
            verify(!key.down); verify(!mark.visible)
        }
        compare(transportModel.tvSent, [])
    }

    // ---- what is on, the streaming apps and transport (tv-app-v1), from the family room ----------
    function middle(item) { return item.mapToItem(test, item.width / 2, item.height / 2) }

    function test_the_bedroom_has_the_family_room_remote_in_its_own_colours() {
        open("normal", everything.concat(["apps"]))
        host.item.tab = "tv"
        compare(host.item.tabs, ["lights", "tv"])                    // no Recents in the bedroom
        compare(part("hero-title").text, "Netflix"); compare(part("hero-label").text, "ON TV")
        verify(part("front-app_netflix").visible)
        var page = part("hero").parent
        page.loadingMs = 200
        mouseClick(test, middle(part("tv-app_youtube")).x, middle(part("tv-app_youtube")).y)
        compare(transportModel.tvSent, ["app_youtube"])              // one key, once
        tryCompare(part("hero-label"), "text", "ON TV"); compare(part("hero-title").text, "YouTube")
        var names = ["tv-rewind", "tv-play", "tv-fast_forward"]
        for (var i = 0; i < names.length; ++i) { var w = middle(part(names[i])); mouseClick(test, w.x, w.y) }
        compare(transportModel.tvSent, ["app_youtube", "rewind", "play_pause", "fast_forward"])
        var apps = part("apps"); verify(apps.mapToItem(host.item, 0, apps.height).y <= 569)
    }

    function test_without_the_apps_binding_the_remote_has_no_apps_and_says_only_on() {
        open("normal", everything)
        host.item.tab = "tv"
        compare(part("hero-title").text, "On")
        verify(!part("tv-app_netflix").visible); verify(!part("tv-rewind").visible)
        verify(part("tv-ok").visible); verify(part("tv-back").visible)
    }

    function test_tapping_an_app_says_loading_with_its_mark_then_on_tv() {
        open("normal", everything.concat(["apps"]))
        host.item.tab = "tv"
        var page = part("hero").parent
        page.loadingMs = 300
        mouseClick(test, middle(part("tv-app_hulu")).x, middle(part("tv-app_hulu")).y)
        compare(transportModel.tvSent, ["app_hulu"])
        compare(part("hero-label").text, "LOADING"); compare(part("hero-title").text, "Hulu")
        verify(part("hero-mark").visible)
        tryCompare(part("hero-label"), "text", "ON TV")
        compare(part("hero-title").text, "Hulu"); verify(part("hero-mark").visible)
    }

    function test_an_app_tapped_on_a_tv_that_is_off_says_the_tv_is_being_turned_on() {
        // The gateway turns the TV on and then sends the app: ten to thirty seconds.
        open("normal", everything.concat(["apps"]))
        host.item.tab = "tv"
        transportModel.tvPower = false
        tryCompare(part("hero-title"), "text", "Off")
        transportModel.tvOutcome = "held"
        var page = part("hero").parent
        page.loadingMs = 200
        click("tv-app_hulu")
        compare(transportModel.tvSent, ["app_hulu"])             // one tap, one key: no power key from here
        compare(part("hero-label").text, "TURNING THE TV ON"); compare(part("hero-title").text, "Hulu")
        wait(400)                                                // longer than an app's own loading: it still says so
        compare(part("hero-label").text, "TURNING THE TV ON")
        transportModel.tvPower = true                            // the TV is on; the app has not gone yet
        compare(part("hero-label").text, "TURNING THE TV ON")
        transportModel.tvResult("a1", "app_hulu", "sent")
        compare(part("hero-label").text, "LOADING")
        transportModel.tvFront = "app_hulu"
        tryCompare(part("hero-label"), "text", "ON TV"); compare(part("hero-title").text, "Hulu")
    }

    function test_tapping_power_says_turning_on_until_the_tv_reports_on() {
        open("normal", everything)
        host.item.tab = "tv"
        transportModel.tvPower = false
        tryCompare(part("hero-title"), "text", "Off")
        transportModel.tvOutcome = "unknown"                     // sent; the TV reports on later
        var w = middle(part("tv-power")); mouseClick(test, w.x, w.y)
        compare(transportModel.tvSent, ["power_on"])
        compare(part("hero-title").text, "Turning on"); verify(part("hero-mark").visible)
        transportModel.tvPower = true                            // now it does
        tryCompare(part("hero-title"), "text", "On")
        var page = part("hero").parent
        page.remote.poweringMs = 300
        mouseClick(test, w.x, w.y)                               // off, which never comes
        compare(part("hero-title").text, "Turning off")
        tryCompare(part("hero-title"), "text", "On")             // timed out: the reported state again
    }

    // ---- the wait after power-on: TURNING ON is a label, never a gate --------------------------
    // With tvOutcome "held" the simulated gateway
    // takes a key without answering, as the real one does while Home Assistant answers a power
    // key or while it holds an app for the TV to come on; each result is then sent by hand.
    function turnOn() {
        open("normal", everything.concat(["apps"]))
        host.item.tab = "tv"
        transportModel.tvPower = false
        tryCompare(part("hero-title"), "text", "Off")
        transportModel.tvOutcome = "held"
        click("tv-power")
        compare(transportModel.tvSent, ["power_on"])
        transportModel.tvResult("p1", "power_on", "sent")        // the key went out; the row still says off
        compare(part("hero-title").text, "Turning on")
        return part("hero").parent
    }
    function click(name) { var w = middle(part(name)); mouseClick(test, w.x, w.y) }

    function test_turning_on_holds_no_tap_back() {
        var page = turnOn()
        click("tv-ok"); click("tv-volume-up"); click("tv-back"); click("tv-app_hulu")
        compare(transportModel.tvSent, ["power_on", "ok", "volume_up", "back", "app_hulu"])   // each sent, once
        compare(page.remote.powering, "on")                      // nothing has said the TV is on yet
        // The hero shows the newest tap: the app was heard, not swallowed.
        compare(part("hero-label").text, "TURNING THE TV ON"); compare(part("hero-title").text, "Hulu")
        click("tv-power")                                        // power too: it is the gateway that decides
        compare(transportModel.tvSent.length, 6); compare(transportModel.tvSent[5], "power_on")
    }

    function test_turning_on_ends_when_an_app_result_shows_the_tv_on() {
        var page = turnOn()
        page.loadingMs = 300
        click("tv-ok"); transportModel.tvResult("k1", "ok", "sent")
        compare(page.remote.powering, "on")                      // an ordinary key going out says nothing about the TV
        click("tv-app_hulu")
        compare(page.remote.powering, "on")
        transportModel.tvResult("a1", "app_hulu", "sent")        // held, then opened: only a TV that is on gets an app
        compare(page.remote.powering, "")
        transportModel.tvPower = true; transportModel.tvFront = "app_hulu"    // and the gateway's row and front say so
        tryCompare(part("hero-label"), "text", "ON TV"); compare(part("hero-title").text, "Hulu")
    }

    function test_turning_on_ends_when_power_is_confirmed_or_the_row_says_on() {
        var page = turnOn()
        transportModel.tvResult("p1", "power_on", "confirmed")
        compare(page.remote.powering, "")
        page = turnOn()
        transportModel.tvFront = ""                              // no app in front
        transportModel.tvPower = true                            // a tv frame: the row says on
        tryCompare(part("hero-title"), "text", "On"); compare(page.remote.powering, "")
        click("tv-app_hulu")
        compare(transportModel.tvSent, ["power_on", "app_hulu"])
    }

    function test_an_app_turned_down_while_the_tv_comes_on_goes_back_to_turning_on() {
        var page = turnOn()
        click("tv-app_hulu")
        compare(part("hero-label").text, "TURNING THE TV ON")
        transportModel.tvResult("a1", "app_hulu", "unavailable") // its one second attempt found the TV still not on
        compare(page.launching, ""); verify(part("tv-app_hulu").refused)
        compare(part("hero-title").text, "Turning on"); compare(page.remote.powering, "on")
        compare(transportModel.tvSent, ["power_on", "app_hulu"]) // and the tablet sends nothing again by itself
    }

    function test_turning_on_is_bounded_and_falls_back_to_the_reported_state() {
        var page = turnOn()
        compare(page.remote.poweringMs, 24000)                   // was 30 s; see TvPresenter.poweringMs
        page.remote.poweringMs = 300
        tryCompare(part("hero-title"), "text", "Off")            // nothing came: the normal state line again
        compare(page.remote.powering, "")
        click("tv-ok")
        compare(transportModel.tvSent, ["power_on", "ok"])
    }

    // ---- both lamps as the main control ------------------------------------------------------
    function room() { return part("room-tile") }
    function test_room_tile_leads_only_where_the_gateway_can_switch_the_room() {
        // Lights v4: the family room's layout. Without room power each lamp is a tile across the top.
        open("normal", everything)
        verify(findChild(host.item, "room-tile") === null)
        compare(tile("bedroom_left").height, 118); compare(tile("bedroom_left").parent.parent.y, 44)
        compare(tile("bedroom_right").parent.parent.y, 44)
        open("normal", roomFirst)
        var r = room()
        compare(r.width, 218); compare(r.height, 118)
        compare(r.label, "LAMPS")
        // Each lamp is a chip under it; the levels and the scenes are under those.
        compare(tile("bedroom_left").height, 42); compare(tile("bedroom_right").height, 42)
        compare(tile("bedroom_left").parent.parent.y, 176)
        verify(tile("bedroom_left").parent.parent.y >= 44 + r.height)
        compare(part("lamp-level").y, 232)
        verify(part("scenes").y >= part("ceiling-level").y + 44)
    }
    function test_one_tap_on_the_room_tile_is_one_command_for_both_lamps() {
        open("normal", roomFirst)
        transportModel.resultMs = 400
        // One lamp on: the tile names it, and a tap asks for everything off.
        compare(room().word, "Left on"); verify(room().lit); verify(room().canToggle)
        tap(roomTile)
        compare(transportModel.sent, 1); compare(transportModel.kind, "power"); compare(transportModel.requested, false)
        compare(room().state, "pending"); compare(room().word, "Off"); compare(room().flag, "SENDING")
        // While it is outstanding nothing else can be asked for, and a second tap sends nothing.
        var attempts = transportModel.attempts
        tap(roomTile); tap(leftShort); tap(rightShort)
        compare(transportModel.sent, 1); compare(transportModel.attempts, attempts)
        verify(!host.item.level.usable); verify(!host.item.scenes.items.get(0).canPick)
        tryCompare(room(), "state", "off")
        compare(room().word, "Off"); compare(room().flag, ""); verify(!room().lit)
        compare(tile("bedroom_left").state, "off"); compare(tile("bedroom_right").state, "off")
        // Nothing on: a tap asks for everything on.
        tap(roomTile)
        compare(transportModel.sent, 2); compare(transportModel.requested, true)
        compare(room().word, "On"); verify(room().lit)
        tryCompare(room(), "state", "on")
        compare(tile("bedroom_left").state, "on"); compare(tile("bedroom_right").state, "on")
        compare(transportModel.sent, 2)
    }
    function test_a_lamp_can_still_be_switched_by_itself_under_the_room_tile() {
        open("normal", roomFirst)
        tap(rightShort)
        compare(transportModel.sent, 1); compare(transportModel.kind, "light"); compare(transportModel.activeId, "bedroom_right")
        // And the room tile waits for it.
        verify(!room().canToggle); verify(room().dimmed)
        var attempts = transportModel.attempts
        tap(roomTile); compare(transportModel.attempts, attempts)
        tryCompare(tile("bedroom_right"), "state", "on")
        tryCompare(room(), "state", "on"); verify(room().canToggle); verify(!room().dimmed)
    }
    function test_unknown_room_result_is_marked_changes_nothing_and_is_never_resent() {
        open("unconfirmed", roomFirst)
        tap(roomTile)
        tryCompare(room(), "flag", "LAST TAP NOT CONFIRMED")
        compare(room().state, "partial"); compare(room().word, "Left on")       // what the lamps report, not what was asked
        var sent = transportModel.sent
        wait(200); compare(transportModel.sent, sent)
        // One line under the word, inside the tile.
        var f = findChild(room(), "flag"), w = findChild(room(), "word")
        compare(f.text, "LAST TAP NOT CONFIRMED"); verify(!f.truncated)
        verify(f.y >= w.y + w.height - 2, "flag runs into the word"); verify(f.y + f.height <= room().height)
        verify(room().Accessible.name.indexOf("LAST TAP NOT CONFIRMED") > 0)
    }
    function test_room_tile_is_never_shown_as_off_when_it_is_not_known() {
        open("normal", roomFirst)
        transportModel.drop()
        tryCompare(room(), "state", "syncing")
        compare(room().word, "—"); compare(room().flag, "SYNCING"); verify(!room().canToggle); verify(room().dead)
        var attempts = transportModel.attempts
        tap(roomTile); compare(transportModel.attempts, attempts)
        transportModel.restore()
        tryCompare(room(), "state", "partial")
        transportModel.scenario = "offline"
        tryCompare(room(), "state", "offline")
        compare(room().word, "—"); compare(room().flag, "OFFLINE")
        tap(roomTile); compare(transportModel.attempts, attempts)
        transportModel.scenario = "unconfirmed"       // connected again; the lamps report as before
        tryCompare(room(), "state", "partial")
        // The room gone while connected: unavailable, not off.
        transportModel.scenario = "unavailable"
        tryCompare(room(), "state", "unavailable")
        compare(room().word, "—"); compare(room().flag, "UNAVAILABLE")
        tap(roomTile); compare(transportModel.attempts, attempts)
    }
    function test_a_lamp_chip_marks_an_unconfirmed_tap_in_amber() {
        // Under the Lamps tile a lamp is a chip (Lights v4): an unconfirmed tap is its amber outline, and its words go
        // to the screen reader; nothing is drawn outside the chip.
        open("unconfirmed", roomFirst)
        tap(rightShort)
        var t = tile("bedroom_right")
        tryCompare(t, "flag", "LAST TAP\nNOT CONFIRMED")
        verify(t.unconfirmed)
        compare(String(t.border.color), String(Qt.rgba(0xF2 / 255, 0xC4 / 255, 0x6D / 255, 0.5)))
        verify(t.Accessible.name.indexOf("LAST TAP NOT CONFIRMED") > 0)
        for (var i = 0; i < t.children.length; ++i) {
            var c = t.children[i]
            if (c.visible && c.width > 0) verify(c.x >= -3 && c.x + c.width <= t.width + 3)
        }
    }
    function test_unconfirmed_flag_names_the_last_tap_and_fits_the_tile() {
        open("unconfirmed")
        tap(rightTile)
        tryCompare(tile("bedroom_right"), "flag", "LAST TAP\nNOT CONFIRMED")
        var t = tile("bedroom_right")
        // A lamp beside the ceiling is narrow: the flag takes two lines under the word.
        compare(t.flagLines.length, 2)
        var first = findChild(t, "flag-0"), last = findChild(t, "flag"), word = findChild(t, "word")
        compare(first.text, "LAST TAP"); compare(last.text, "NOT CONFIRMED")
        verify(!first.truncated); verify(!last.truncated)
        verify(first.y >= word.y + word.height - 2, "clear of the word above it")
        verify(last.y + last.height <= t.height)
        verify(t.Accessible.name.indexOf("LAST TAP NOT CONFIRMED") > 0)
        compare(tile("bedroom_left").flagLines.length, 0)
    }

    function test_tv_unknown_power_is_never_off_and_missing_keys_are_absent() {
        open("normal", everything)
        transportModel.tvKnown = false
        var tv = host.item.tv
        compare(tv.power, "unknown")
        verify(tv.unanswered)
        // An unknown row is a TV that did not answer. Power still works: On where
        // no toggle is offered (the gateway sends it; the person can see the TV), and a small
        // amber mark says the TV is not answering.
        compare(tv.powerKey, "power_on")
        host.item.tab = "tv"
        verify(part("tv-power").visible)
        verify(part("tv-unanswered").visible)
        verify(part("tv-ok").visible)
        verify(!tv.offers("shows"))
        verify(!tv.press("shows"))                       // not listed: never sent
        compare(transportModel.tvSent.length, 0)
        compare(transportModel.attempts, 0)
        transportModel.tvKeys = transportModel.tvKeys.concat(["power_toggle"])
        compare(tv.powerKey, "power_toggle")             // the toggle, where offered
        transportModel.tvKnown = true
        verify(!tv.unanswered)
        verify(!part("tv-unanswered").visible)
    }

    function test_tv_overflow_is_refused_and_not_retried() {
        open("normal", everything)
        transportModel.tvQueue = 4
        verify(!host.item.tv.press("up"))
        wait(100)
        compare(transportModel.tvSent.length, 0)
        compare(transportModel.attempts, 1)
    }

    function test_tv_key_turned_down_by_the_gateway_is_marked_and_not_resent() {
        open("normal", everything)
        host.item.tab = "tv"
        var ok = part("tv-ok")
        for (var i = 0, outcomes = ["refused", "expired", "unavailable", "unknown", "unconfirmed"]; i < outcomes.length; ++i) {
            transportModel.tvOutcome = outcomes[i]
            verify(host.item.tv.press("ok"))                 // handed over...
            verify(ok.refused, outcomes[i])                  // ...then turned down: marked on that key
            tryVerify(function() { return !ok.refused })
        }
        compare(transportModel.attempts, 5)                  // one call per press, none repeated
        // A normal result marks nothing, and a result for another key marks only that key.
        transportModel.tvOutcome = "sent"
        verify(host.item.tv.press("ok")); verify(!ok.refused)
        transportModel.tvOutcome = "confirmed"
        verify(host.item.tv.press("ok")); verify(!ok.refused)
        transportModel.tvOutcome = "expired"
        verify(host.item.tv.press("back")); verify(!ok.refused); verify(part("tv-back").refused)
    }

    function test_tv_is_unusable_when_disconnected() {
        open("normal", everything)
        transportModel.drop()
        verify(!host.item.tv.usable)
        compare(host.item.tv.power, "unknown")
        verify(!host.item.tv.press("up"))
        compare(transportModel.attempts, 0)
        compare(host.item.tabs, ["lights", "tv"])   // the layout does not reshuffle
    }

    // ---- display -------------------------------------------------------------------------------

    function test_power_timings() {
        open("normal")
        var shown = host.item.power.timings
        compare(shown[0].value, "2 MIN"); compare(shown[1].value, "5 MIN"); compare(shown[2].value, "10 MIN")
        screenBrightness.dimSeconds = undefined          // a daemon that does not publish it
        compare(host.item.power.timings.length, 2)
        screenBrightness.dimSeconds = 120
        screenBrightness.offSeconds = 0                  // switched off: shown as such, not hidden
        screenBrightness.batterySleepSeconds = null      // not available: no row
        var rows = host.item.power.timings
        compare(rows.length, 2)
        compare(rows[0].name, "Dim"); compare(rows[0].value, "2 MIN")
        compare(rows[1].name, "Screen off on battery"); compare(rows[1].value, "NEVER")
        screenBrightness.batterySleepSeconds = 90
        compare(host.item.power.timings[2].value, "1 MIN 30 SEC")
        screenBrightness.dimSeconds = 45
        compare(host.item.power.timings[0].value, "45 SEC")
        screenBrightness.dimSeconds = 1.5                // not a whole number: not a setting
        compare(host.item.power.timings.length, 2)
        screenBrightness.dimSeconds = "120"
        compare(host.item.power.timings.length, 2)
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
        tap(rightTile)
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

    // ---- idle and wake -------------------------------------------------------------------------

    function test_idle_screen_takes_the_waking_tap() {
        open("normal", [], "dim")
        verify(part("idle").item !== null)
        tap(rightTile)
        compare(transportModel.attempts, 0)
        screenBrightness.phase = "off"                   // panel off: still covered
        verify(part("idle").item !== null)
        tap(rightTile)
        compare(transportModel.attempts, 0)
        screenBrightness.phase = "awake"
        compare(part("idle").item, null)
        tap(rightTile)                                   // still inside the settle window
        compare(transportModel.attempts, 0)
        wait(500)
        tap(rightTile)
        compare(transportModel.sent, 1)
    }

    function test_a_touch_held_across_the_wake_never_reaches_a_lamp() {
        var phases = ["dim", "off"]
        for (var i = 0; i < phases.length; ++i) {
            open("normal", [], phases[i])
            mousePress(test, rightTile.x, rightTile.y)   // finger goes down over a lamp
            screenBrightness.phase = "awake"             // the panel wakes
            wait(700)                                    // well past the settle time, still held
            verify(host.item.waking)                     // the shield is still up
            mouseMove(test, rightTile.x + 3, rightTile.y + 3)
            mouseRelease(test, rightTile.x + 3, rightTile.y + 3)
            compare(transportModel.attempts, 0)
            verify(!host.item.waking)
            tap(rightTile)                               // a new touch is an ordinary touch
            compare(transportModel.sent, 1)
        }
    }

    // A fault once seen: the panel went dark with the phase still "awake" and touches
    // kept reaching the lamps. A window that is not being shown takes no command.
    function test_a_window_that_is_not_shown_takes_no_command() {
        open("normal", everything)
        panelWindow.exposed = false
        compare(screenBrightness.phase, "awake")
        compare(part("idle").item, null)                 // no idle screen is claimed
        tap(rightTile); tap(leftTile)
        verify(!host.item.lamps.busy)
        var pill = part("scene-night")
        var where = pill.mapToItem(test, pill.width / 2, pill.height / 2)
        mouseClick(test, where.x, where.y)
        compare(transportModel.attempts, 0)
        mousePress(test, rightTile.x, rightTile.y)       // a finger down when it comes back
        panelWindow.exposed = true
        wait(700)
        verify(host.item.waking)
        mouseRelease(test, rightTile.x, rightTile.y)
        compare(transportModel.attempts, 0)
        tap(rightTile)
        compare(transportModel.sent, 1)
    }

    // ---- wake screen ---------------------------------------------------------------------------

    function test_wake_screen_covers_start_up_until_the_first_live_data() {
        open("connecting", [], "awake", true)
        verify(part("wake").item !== null)
        verify(host.item.wake.covering)
        tap(rightTile); tap(leftTile)                    // lands on the shield
        compare(transportModel.attempts, 0)
        transportModel.scenario = "normal"               // the first live data arrives
        compare(part("wake").item, null)
        compare(host.item.connection.label, "LIVE")
        tap(rightTile)                                   // still inside the settle window
        compare(transportModel.attempts, 0)
        wait(500)
        compare(transportModel.attempts, 0)              // nothing touched earlier is sent later
        tap(rightTile)                                   // a new touch is an ordinary touch
        compare(transportModel.sent, 1)
        verify(!host.item.wake.expired)
    }

    function test_wake_screen_gives_way_to_the_true_offline_state_at_its_limit() {
        open("offline", [], "awake", true, 300)
        verify(part("wake").item !== null)
        tryVerify(function() { return part("wake").item === null }, 2000)
        verify(host.item.wake.expired)
        compare(host.item.connection.label, "OFFLINE")
        compare(tile("bedroom_left").state, "offline")   // never drawn as off
        compare(tile("bedroom_right").flag, "OFFLINE")
        wait(500)
        tap(rightTile)
        compare(transportModel.attempts, 0)
        // It does not come back while the link stays down, and a later drop is shown as it is.
        wait(400)
        compare(part("wake").item, null)
        transportModel.scenario = "normal"
        compare(host.item.connection.label, "LIVE")
        transportModel.drop()
        compare(part("wake").item, null)
        compare(host.item.connection.label, "SYNCING")
    }

    function test_wake_from_sleep_shows_the_wake_screen_not_a_dead_link() {
        open("normal", [], "off", true)
        verify(part("idle").item !== null)
        compare(part("wake").item, null)                 // the idle screen is the cover while off
        transportModel.drop()                            // the session ended as the tablet slept
        screenBrightness.phase = "awake"                 // the panel is shown again
        compare(part("idle").item, null)
        verify(part("wake").item !== null)
        tap(rightTile)
        compare(transportModel.attempts, 0)
        transportModel.restore()
        compare(part("wake").item, null)
        wait(500)
        compare(transportModel.attempts, 0)
        tap(rightTile)
        compare(transportModel.sent, 1)
    }

    function test_a_link_that_is_live_shows_no_wake_screen() {
        open("normal", [], "awake", true)
        compare(part("wake").item, null)
        tap(rightTile)                                   // no shield at start-up with a live link
        compare(transportModel.sent, 1)
        open("normal", [], "dim", true)                  // a wake with the session intact
        screenBrightness.phase = "awake"
        compare(part("wake").item, null)
        compare(part("idle").item, null)
    }

    // A session can look live for a moment after a wake and then turn out to be gone. Inside
    // the short window after the panel is shown that is still the wake; after it, a drop is a
    // drop and is shown as one.
    function test_a_link_lost_just_after_the_wake_is_covered_and_later_is_not() {
        open("normal", [], "off", true, 400)
        screenBrightness.phase = "awake"
        compare(part("wake").item, null)
        wait(100)
        transportModel.drop()
        verify(part("wake").item !== null)
        transportModel.restore()
        compare(part("wake").item, null)
        open("normal", [], "off", true, 400)
        screenBrightness.phase = "awake"
        wait(700)
        transportModel.drop()
        compare(part("wake").item, null)
        compare(tile("bedroom_left").state, "syncing")
    }

    function test_a_touch_held_across_the_wake_screen_never_reaches_a_lamp() {
        open("connecting", [], "awake", true)
        mousePress(test, rightTile.x, rightTile.y)       // finger down on the wake screen
        transportModel.scenario = "normal"
        compare(part("wake").item, null)
        wait(700)
        verify(host.item.waking)                         // the shield is still up
        mouseRelease(test, rightTile.x, rightTile.y)
        compare(transportModel.attempts, 0)
        verify(!host.item.waking)
        tap(rightTile)
        compare(transportModel.sent, 1)
    }

    function test_a_panel_that_dims_ends_the_wake_screen() {
        open("offline", [], "awake", true)
        verify(part("wake").item !== null)
        screenBrightness.phase = "dim"
        compare(part("wake").item, null)
        verify(part("idle").item !== null)
        tap(rightTile)
        compare(transportModel.attempts, 0)
    }

    function test_unknown_phase_shows_no_idle_screen() {
        open("normal", [], "unknown")
        compare(part("idle").item, null)
        tap(rightTile)
        compare(transportModel.attempts, 1)
    }

    function test_unset_clock_shows_no_time() {
        // Lights v4: the Lights tab has the date line and no clock (the family room's layout); the resting screen keeps
        // the clock. Neither shows a time or a date that is not set.
        open("normal", [], "dim")
        fixtures.nowIso = "1970-01-01T00:07:00"
        host.source = ""; host.source = "qrc:/surfaces/bedroom/Surface.qml"
        var labels = []
        function walk(item) {
            if (item.text !== undefined) labels.push(String(item.text))
            for (var i = 0; i < item.children.length; ++i) walk(item.children[i])
        }
        walk(host.item)
        verify(labels.indexOf("--:--") >= 0)
        for (var i = 0; i < labels.length; ++i) verify(labels[i].indexOf("1970") < 0 && labels[i].indexOf("JAN") < 0, labels[i])
    }

    // ---- the ceiling -------------
    function sceneKey(id) { var p = findChild(part("scenes"), "scene-" + id); verify(p !== null, id); return p }
    function test_the_ceiling_is_a_tile_and_a_level_beside_the_lamps() {
        open("normal", roomFirst, "", false, 0, { start: "both" })
        var c = tile("bedroom_main")
        compare(c.label, "CEILING"); compare(c.state, "on"); compare(c.width, 126); compare(c.height, 118)
        compare(c.parent.parent.x, 230)
        verify(part("ceiling-level").item !== null)
        compare(findChild(part("ceiling-level"), "ceiling-level-value").text, "50")
        // A tap on the tile is one command for the ceiling light.
        tap(center(c))
        compare(transportModel.sent, 1); compare(transportModel.kind, "light"); compare(transportModel.activeId, "bedroom_main")
        tryCompare(tile("bedroom_main"), "state", "off")
        tap(center(tile("bedroom_main")))
        tryCompare(tile("bedroom_main"), "state", "on")
        // The ceiling's level: one command on release, to the ceiling's group.
        transportModel.resultMs = 300
        var track = findChild(part("ceiling-level"), "ceiling-level-track")
        var where = track.mapToItem(test, track.width * 0.3, track.height / 2)
        mousePress(test, where.x, where.y); mouseMove(test, where.x + 20, where.y)
        compare(transportModel.sent, 2)
        mouseRelease(test, where.x + 20, where.y)
        compare(transportModel.sent, 3); compare(transportModel.kind, "level"); compare(transportModel.activeId, "bedroom_ceiling")
        tryCompare(host.item.ceiling, "pending", false)
        verify(host.item.ceiling.level !== 50)
    }

    function test_a_bedroom_without_the_ceiling_shows_none() {
        // Before the ceiling is set up the gateway reports no ceiling light: no tile and no level.
        open("normal", roomFirst, "", false, 0, { start: "both" })
        transportModel.reported = [transportModel.reported[0], transportModel.reported[1]]
        tryVerify(function() { return findChild(host.item, "light-bedroom_main") === null })
        compare(part("ceiling-level").item, null)
        verify(room() !== null); compare(tile("bedroom_left").height, 42)
        // Without room power either, the lamps are two tiles across the top.
        open("normal", everything)
        transportModel.reported = [transportModel.reported[0], transportModel.reported[1]]
        tryVerify(function() { return findChild(host.item, "light-bedroom_main") === null })
        tryCompare(tile("bedroom_right"), "width", 172)
        compare(tile("bedroom_right").parent.parent.x, 184)
    }

    // ---- holding a scene saves it (scene-save-v1) ------------------------------
    function hold(p, ms) { mousePress(test, p.x, p.y); wait(ms); mouseRelease(test, p.x, p.y) }
    function said(name) { var p = findChild(part("hint"), name); verify(p !== null, name); return p }
    function test_a_held_scene_asks_and_yes_saves_the_room_as_it_is() {
        open("normal", roomFirst, "", false, 0, { start: "both" })
        compare(said("save-hint").text, "HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE")
        var evening = center(sceneKey("evening"))
        mousePress(test, evening.x, evening.y); wait(400)
        verify(findChild(sceneKey("evening"), "scene-hold").progress > 0)
        compare(said("save-hint").text, "KEEP HOLDING TO SAVE EVENING")
        wait(800)
        verify(host.item.saveSheet.open)
        mouseRelease(test, evening.x, evening.y)
        compare(transportModel.sent, 0); compare(sceneSave.asked, [])
        compare(findChild(host.item, "save-title").text, "Save as the new Evening?")
        compare(findChild(host.item, "save-body").text, "Do you want to save this as the new setting?")
        var rows = host.item.saveSheet.rows
        compare(rows.length, 2)
        compare(rows[0].label, "Lamps"); compare(rows[0].value, "70 · warm")
        compare(rows[1].label, "Ceiling"); compare(rows[1].value, "50")
        compare(findChild(host.item, "save-remark").visible, false)
        tap(center(findChild(host.item, "save-yes")))
        verify(!host.item.saveSheet.open)
        compare(sceneSave.asked, ["room evening save"])
        tryCompare(said("save-hint"), "text", "EVENING SAVED · ")
        verify(said("save-undo").visible)
        compare(transportModel.sent, 0)                                   // saving sends nothing to a light
        tap(center(said("save-undo-area")))
        compare(sceneSave.asked, ["room evening save", "room evening undo"])
        tryCompare(said("save-hint"), "text", "EVENING PUT BACK")
    }

    function test_letting_go_early_does_nothing_and_a_tap_still_applies_the_scene() {
        open("normal", roomFirst, "", false, 0, { start: "both" })
        var night = center(sceneKey("night"))
        hold(night, 700)
        verify(!host.item.saveSheet.open); compare(transportModel.sent, 0); compare(sceneSave.asked, [])
        tap(night)
        compare(transportModel.sent, 1); compare(transportModel.kind, "scene"); compare(transportModel.activeId, "night")
        verify(!host.item.saveSheet.open)
        tryCompare(sceneKey("night"), "state", "active")
        // Cancel and a tap outside save nothing.
        var morning = center(sceneKey("morning"))
        hold(morning, 1200)
        verify(host.item.saveSheet.open)
        tap(center(findChild(host.item, "save-cancel")))
        verify(!host.item.saveSheet.open)
        hold(morning, 1200)
        tap(Qt.point(200, 60))
        verify(!host.item.saveSheet.open)
        compare(sceneSave.asked, [])
    }

    function test_all_off_does_not_save_and_no_hold_without_the_gateway() {
        open("normal", roomFirst, "", false, 0, { start: "both" })
        hold(center(sceneKey("all_off")), 1300)
        verify(!host.item.saveSheet.open)
        compare(transportModel.sent, 1); compare(transportModel.activeId, "all_off")    // held is a tap on All off
        // A gateway that keeps no saved scenes: no hint, and a hold is a tap.
        open("normal", roomFirst, "", false, 0, { start: "both", save: "off" })
        verify(!part("hint").visible)
        hold(center(sceneKey("evening")), 1300)
        verify(!host.item.saveSheet.open)
        compare(transportModel.sent, 1); compare(transportModel.activeId, "evening")
    }

    function test_an_offline_room_is_named_and_keeps_its_scene_levels() {
        open("normal", roomFirst, "", false, 0, { start: "both" })
        // The room cannot be read (Home Assistant reports its lights unavailable): the sheet keeps each part at the
        // scene's level and says so.
        transportModel.scenario = "unavailable"
        tryCompare(host.item.level, "roomState", "unavailable")
        part("lights-tab").ask("evening", "Evening")
        verify(host.item.saveSheet.open)
        var rows = host.item.saveSheet.rows
        compare(rows[0].value, "70*"); compare(rows[1].value, "50*")
        compare(findChild(host.item, "save-remark").text, "* Lamps and Ceiling are offline, so they keep the Evening levels they had.")
        tap(center(findChild(host.item, "save-cancel")))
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
    function test_the_frame_layers_the_bedroom_as_every_room() {
        open("normal", ["level", "scenes", "tv"])
        frameLayers()
        compare(transportModel.doorbellRing("ring", false), "")
        verify(!host.item.doorbell.present); compare(part("doorbell-card").item, null)
    }
    function test_with_the_doorbell_binding_the_bedroom_shows_the_ring_card() {
        open("normal", ["level", "scenes", "tv", "doorbell"])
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

    // ---- the TV's titles (tv-titles-v1): the SEARCH page ---------------------------------------
    // The page's own logic is tested once for every surface (tst_tvtitles.qml); here, that the
    // bedroom has it only with the capability, and is wired to its TV.
    readonly property var withTitles: ["level", "scenes", "tv", "room", "apps", "tvtitles"]
    function test_without_the_tv_titles_capability_the_bedroom_is_lights_and_tv() {
        // Every set of bindings the bedroom has had: none of them brings a third page.
        var sets = [[], ["level", "scenes", "tv"], ["level", "scenes", "tv", "room", "apps"], ["level", "scenes", "tv", "room", "apps", "tvtext"]]
        for (var i = 0; i < sets.length; ++i) {
            open("normal", sets[i])
            compare(host.item.tabs, sets[i].indexOf("tv") >= 0 ? ["lights", "tv"] : ["lights"])
            verify(findChild(host.item, "nav-search") === null)
            verify(!host.item.titles.present); verify(!host.item.titles.advertised)
            verify(part("search").item === null)                 // the page is not even created
            verify(!part("tv-find-dock").visible); verify(!host.item.findKeyboard.open)
            verify(!host.item.searchShown)
            // Nothing can put the surface on a page it does not have.
            host.item.tab = "search"
            verify(!part("tv-find-dock").visible); verify(part("search").item === null)
            if (sets[i].indexOf("tv") >= 0) {
                host.item.tab = "tv"
                tryVerify(function() { return part("tv").item !== null })
                verify(!findChild(part("tv").item, "hero-titled").visible)
                verify(findChild(part("tv").item, "hero-label").visible)
            }
            compare(transportModel.titleSearches, []); compare(transportModel.titleOpens, []); compare(transportModel.titleThumbAsks, [])
        }
        // Advertised, but the bedroom's gateway has no titles: still LIGHTS and TV.
        host.source = ""
        transportModel.features = withTitles; transportModel.reset("normal"); transportModel.titleReported = false
        host.source = "qrc:/surfaces/bedroom/Surface.qml"
        waitForRendering(host.item)
        compare(host.item.tabs, ["lights", "tv"])
        verify(findChild(host.item, "nav-search") === null)
    }
    function test_with_the_tv_titles_capability_the_bedroom_is_lights_tv_and_search() {
        open("normal", withTitles)
        transportModel.titleMs = 30; transportModel.titleNow = "2026-12-06T22:42:00"
        tryVerify(function() { return host.item.titles.present })
        compare(host.item.tabs, ["lights", "tv", "search"])
        compare(host.item.tab, "lights")                         // it opens where it always did
        compare(part("nav-lights").width, part("nav-search").width)
        mouseClick(part("nav-search"))
        compare(host.item.tab, "search")
        tryVerify(function() { return part("search").item !== null })
        var page = part("search").item
        compare(host.item.titles.tab, "recents")                 // it opens on Recents, with no keyboard
        verify(!host.item.findKeyboard.open)
        mouseClick(part("titles-tab-search"))
        // In the bedroom's content area and tokens, for the bedroom's TV.
        compare(page.width, 356); compare(page.height, 521)
        compare(host.item.titles.tvId, "bedroom_tv"); compare(page.tvName, "BEDROOM TV")
        verify(!part("lights-tab").visible)
        // The keyboard is up by itself, docked above the navigation, in the bedroom's sheet colour.
        var kb = host.item.findKeyboard
        verify(kb.open); tryCompare(kb, "y", 569 - 300)
        verify(Qt.colorEqual(kb.sheet, "#140A0F"))
        // One search, its results, a sheet, one open: then the TV page says what was opened.
        var keys = "harbor"
        for (var i = 0; i < keys.length; ++i) mouseClick(findChild(kb, "kb-key-" + keys.charAt(i)))
        mouseClick(findChild(kb, "kb-send"))
        compare(transportModel.titleSearches, ["harbor"])
        tryCompare(host.item.titles, "search", "found")
        compare(part("search-state").text, "6 FOUND")
        mouseClick(part("result-1"))
        tryVerify(function() { return findChild(host.item, "offer-0") !== null })
        compare(part("sheet-open-on").text, "OPEN ON BEDROOM TV")
        mouseClick(part("offer-0"))
        compare(transportModel.titleOpens, ["rfLanternfish0004"])
        compare(host.item.tab, "tv")
        tryVerify(function() { return part("tv").item !== null && host.item.titles.report.opened !== null })
        var remote = part("tv").item
        tryVerify(function() { return findChild(remote, "hero-titled").visible })
        compare(findChild(remote, "hero-titled-label").text, "OPENED FROM HERE · NETFLIX · 10:42 PM")
        compare(findChild(remote, "hero-titled-title").text, "Lanternfish")
        // The recents are the bedroom TV's, three to a row.
        mouseClick(part("nav-search")); mouseClick(part("titles-tab-recents"))
        tryVerify(function() { return findChild(host.item, "recent-rfLanternfish0004") !== null && part("recent-rfRecentMarsh0012").y > 0 })
        compare(part("recents-heading").children[0].text, "BEDROOM TV")
        compare(part("when-recent-rfLanternfish0004").text, "OPENED HERE")
        compare(part("recent-rfRecentMarsh0012").x, part("recent-rfLanternfish0004").x)   // the fourth under the first
        // The lights are untouched by any of it.
        compare(transportModel.sent, 0)
    }
    function test_power_off_takes_the_title_off_the_card() {
        open("normal", withTitles)
        transportModel.titleAlready()
        host.item.tab = "tv"
        tryVerify(function() { return part("tv").item !== null && findChild(part("tv").item, "hero-titled").visible })
        var remote = part("tv").item
        // Power off is tapped: the title goes at once (power comes first on the card, and a TV
        // that is off never shows one), and the gateway drops it.
        mouseClick(findChild(remote, "tv-power"))
        compare(transportModel.tvSent, ["power_off"])
        verify(!findChild(remote, "hero-titled").visible)
        tryCompare(host.item.titles, "heroKind", "")
        tryCompare(findChild(remote, "hero-title"), "text", "Off")
    }
}
