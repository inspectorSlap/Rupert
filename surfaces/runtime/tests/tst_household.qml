import QtQuick
import QtTest
// Rupert.Home's pack through its real QML, with the simulator's groceries (FakeGroceries) and house (FakeHouse). These
// are simulator checks: they say nothing of touch or pictures on the tablet.
TestCase {
    id: test
    name: "HouseholdPack"
    width: 400; height: 640
    visible: true
    when: windowShown
    Loader { id: host; anchors.fill: parent }

    function open(groceries, rooms, phase) {
        host.source = ""
        transportModel.features = []; transportModel.reset("normal")
        screenBrightness.phase = phase || "awake"; screenBrightness.available = true; panelWindow.exposed = true
        fixtures.capabilities = []; fixtures.tab = ""; fixtures.wakeCover = false; fixtures.nowIso = "2026-12-13T16:41:00"
        appearance.mode = "dark"; appearance.kept = 0
        shopModel.show(groceries || "ready", true); houseModel.reset()
        sceneSave.reset(); sceneSave.room = "household"; sceneSave.answerMs = 40
        if (rooms !== 0) houseModel.show(rooms || 3, "normal")
        host.source = "qrc:/surfaces/household/Surface.qml"
        compare(host.status, Loader.Ready); waitForRendering(host.item)
        tryVerify(function() { return host.item.house.rooms.length === (rooms === 0 ? 0 : rooms || 3) })
    }
    function part(name) { var p = findChild(host.item, name); verify(p !== null, name); return p }
    function seen(name) { var p = null; tryVerify(function() { p = findChild(host.item, name); return p !== null && p.visible }, 2000, name); return p }
    function tap(item) { if (typeof item === "string") item = seen(item); var p = item.mapToItem(test, item.width / 2, item.height / 2); mouseClick(test, p.x, p.y) }
    function go(page) { host.item.go(page); wait(30) }
    function did(what) { return shopModel.asked.indexOf(what) >= 0 }
    function sent() { return houseModel.asked.join(" | ") }
    function settled() { tryVerify(function() { return houseModel.enabled }) }
    function item(id) { return shopModel.plan.items.filter(function(x) { return x.id === id })[0] }

    // ---- home ------------------------------------------------------------------------------------------------
    function test_home_tells_the_groceries_and_the_house_at_a_glance() {
        open()
        compare(part("home-day").text, "Sunday"); compare(part("home-shop-day").text, "Next shop Saturday, Dec 19"); compare(part("home-groceries-line").text, "12 items, about $63 · 1 to check at home"); compare(part("home-house-line").text, "5 lights on · 1 TV on")
        compare(findChild(part("home-room-kitchen"), "home-room-words").text, "4 of 5 on"); verify(findChild(part("home-room-kitchen"), "home-tv").visible); verify(!findChild(part("home-room-familyroom"), "home-tv").visible)
    }
    function test_a_rooms_lights_are_one_tap_from_home() {
        open(); tap("home-room-kitchen"); compare(sent(), "kitchen room power false"); settled()
        compare(findChild(part("home-room-kitchen"), "home-room-words").text, "Off")
        tap("home-room-familyroom"); compare(houseModel.asked[1], "familyroom room power true"); settled(); verify(host.item.house.room("familyroom").lit)
        compare(host.item.house.room("bedroom").words, "On")                                     // no other room moved
    }
    function test_off_for_the_whole_house_asks_once_more() {
        open(); tap("home-lights-off"); compare(sent(), ""); compare(findChild(part("home-lights-off"), "key-words").text, "Tap again")
        tap("home-lights-off"); compare(sent(), "house room power false"); settled(); compare(host.item.house.lightsOn, 0); compare(host.item.house.tvsOn, 1); verify(!part("home-lights-off").enabled)
        tap("home-tvs-off"); tap("home-tvs-off"); compare(houseModel.asked[1], "house tv power false"); settled(); compare(host.item.house.tvsOn, 0)
        open(); tap("home-lights-off"); tryCompare(part("home-lights-off"), "asking", false, 6000); compare(sent(), "")                    // and forgets it was asked
    }
    function test_six_rooms_fit_and_each_is_its_own() {
        open("ready", 6); verify(part("home-room-porch").visible); verify(!part("home-room-porch").enabled)            // nothing there answers
        tap("home-room-garage"); compare(sent(), "garage room power true")
    }
    function test_without_the_house_or_groceries_nothing_is_offered() {
        open("off", 0); compare(part("home-groceries-line").text, "Not here yet"); verify(!part("home-lights-off").enabled); verify(!part("home-tvs-off").visible)
        go("groceries"); verify(part("no-plan").visible); verify(!part("add-something").enabled); go("house"); verify(!part("house-lights-off").visible)
    }

    // ---- lights and TVs -------------------------------------------------------------------------------------------
    function test_every_room_has_its_switch_its_scenes_and_its_tvs_off() {
        open(); tap("home-house"); compare(host.item.tab, "house")
        tap("switch-familyroom"); compare(sent(), "familyroom room power true"); settled()
        tap(findChild(part("house-room-bedroom"), "scene-reading")); compare(houseModel.asked[1], "bedroom room scene reading"); settled()
        var tv = findChild(part("house-room-kitchen"), "tv-kitchen"); compare(findChild(tv, "tv-words").text, "TV off"); tap(tv); compare(houseModel.asked[2], "kitchen tv power false"); settled()
        compare(findChild(tv, "tv-words").text, "Off"); tap(tv); compare(houseModel.asked.length, 3)               // it cannot turn one on
        compare(findChild(findChild(part("house-room-bedroom"), "tv-bedroom"), "tv-words").text, "—"); tap(findChild(part("house-room-bedroom"), "tv-bedroom")); compare(houseModel.asked.length, 3)
    }
    function test_one_request_at_a_time_and_what_was_not_confirmed_says_so() {
        open(); go("house"); houseModel.outcome = "never"; tap("switch-kitchen"); verify(!part("switch-bedroom").enabled); tap("switch-bedroom"); compare(houseModel.asked.length, 1)
        compare(host.item.house.room("kitchen").words, "Turning off"); compare(host.item.house.room("bedroom").words, "On")
        open(); go("house"); houseModel.outcome = "unknown"; tap("switch-kitchen"); settled(); compare(findChild(part("house-room-kitchen"), "room-words").text, "Not confirmed"); compare(findChild(part("house-room-bedroom"), "room-words").text, "On")
        tap(findChild(part("house-room-kitchen"), "tv-kitchen")); settled(); compare(findChild(findChild(part("house-room-kitchen"), "tv-kitchen"), "tv-words").text, "Still on")
        tap("house-lights-off"); tap("house-lights-off"); settled(); compare(findChild(part("house-lights-off"), "key-words").text, "Not confirmed")
    }
    function test_a_rooms_own_lights() {
        open(); go("house"); tap("open-kitchen"); compare(host.item.tab, "room"); var row = seen("light-counter")
        compare(findChild(row, "light-value").text, "70%")
        wait(60); var p = row.mapToItem(test, 0, 32); mousePress(test, p.x + 250, p.y); verify(findChild(row, "light-area").pressed)
        for (var x = 240; x >= 108; x -= 12) mouseMove(test, p.x + x, p.y, 5)
        compare(houseModel.asked.length, 0); compare(findChild(row, "light-value").text, "30%")
        mouseRelease(test, p.x + 108, p.y); compare(sent(), "kitchen counter level 30"); settled()
        mouseClick(test, p.x + 100, p.y); compare(houseModel.asked[1], "kitchen counter power false"); settled()
        tap("mode-kitchen-evening"); compare(houseModel.asked[2], "kitchen kitchen mode evening"); settled()
        tap("tone-corner_lamp-blue"); compare(houseModel.asked[3], "kitchen corner_lamp tone blue"); settled()
        tap("room-off"); compare(houseModel.asked[4], "kitchen room power false"); settled(); verify(!part("room-off").enabled)
        tap("room-back"); compare(host.item.tab, "house")
    }
    // Holding a scene saves it as the room is now (scene-save-v1), on a room's page and on its card.
    function hold(item, ms) { var p = item.mapToItem(test, item.width / 2, item.height / 2); mousePress(test, p.x, p.y); wait(ms); mouseRelease(test, p.x, p.y) }
    function test_a_held_scene_on_a_rooms_page_is_saved_with_undo() {
        open(); go("house"); tap("open-kitchen")
        var hint = seen("room"), said = findChild(part("room"), "save-hint")
        compare(said.text, "HOLD A SCENE TO SAVE THE LIGHTS AS THEY ARE")
        var dinner = findChild(part("room"), "scene-dinner")
        hold(dinner, 600)                                                   // let go early: nothing
        verify(!host.item.saveSheet.open); compare(houseModel.asked.length, 0); compare(sceneSave.asked, [])
        hold(dinner, 1200)
        verify(host.item.saveSheet.open); compare(houseModel.asked.length, 0)
        compare(findChild(host.item, "save-title").text, "Save as the new Dinner?")
        compare(findChild(host.item, "save-body").text, "Do you want to save this as the new setting?")
        var rows = host.item.saveSheet.rows
        compare(rows.length, 5); compare(rows[0].label, "Ceiling"); compare(rows[0].value, "100")
        compare(rows[3].value, "35 · warm"); compare(rows[4].value, "off")
        tap(findChild(host.item, "save-yes"))
        compare(sceneSave.asked, ["kitchen dinner save"])
        tryCompare(said, "text", "DINNER SAVED · ")
        var undo = findChild(part("room"), "save-undo-area"); verify(findChild(part("room"), "save-undo").visible)
        tap(undo); compare(sceneSave.asked, ["kitchen dinner save", "kitchen dinner undo"])
        tryCompare(said, "text", "DINNER PUT BACK")
        tap(dinner); compare(sent(), "kitchen room scene dinner")             // a tap still applies it
    }
    function test_a_held_scene_on_a_rooms_card_and_never_a_fixed_one() {
        open(); go("house")
        var card = part("house-room-bedroom")
        hold(findChild(card, "scene-reading"), 1200)
        verify(host.item.saveSheet.open)
        compare(findChild(host.item, "save-title").text, "Save as the new Reading?")
        tap(findChild(host.item, "save-cancel")); verify(!host.item.saveSheet.open); compare(sceneSave.asked, [])
        hold(findChild(card, "scene-reading"), 1200); tap(findChild(host.item, "save-yes"))
        compare(sceneSave.asked, ["bedroom reading save"])
        tryCompare(findChild(card, "save-hint"), "text", "READING SAVED · ")
        verify(!findChild(card, "room-words").visible)
        // A gateway that keeps no saved scenes: a hold is a tap.
        open(); sceneSave.on = false; go("house")
        hold(findChild(part("house-room-bedroom"), "scene-relax"), 1200)
        verify(!host.item.saveSheet.open); compare(sent(), "bedroom room scene relax")
    }
    function test_a_lost_link_keeps_the_rooms_and_takes_no_touch() {
        open(); go("house"); houseModel.drop(); compare(host.item.house.rooms.length, 3); verify(!part("switch-kitchen").enabled); compare(host.item.house.room("kitchen").words, "—")
        tap("switch-kitchen"); compare(sent(), "")
    }

    // ---- groceries ---------------------------------------------------------------------------------------------------
    function sets() { return shopModel.asked.filter(function(a) { return /^(set|line|want) /.test(a) }).join(" | ") }
    function remark(key) { return findChild(seen("item-" + key), "product-remark").text }
    function spots() { return host.item.shop.rows.map(function(r) { return r.kind === "head" ? r.spot : "" }).join(",") }
    function test_the_plan_and_the_list_are_one_list() {
        open(); tap("home-groceries"); compare(host.item.tab, "groceries"); compare(part("groceries").visible, true)
        tryVerify(function() { return part("headline").visible && part("headline").mapToItem(test, 0, 0).y >= 108 })
        // The crackers and the puffcorn are in the plan and on the list: once here. The candles are only on the list.
        compare(spots(), "mine,,check,,fresh,,,usual,,,,,,,ahead,,adds,,suggest,,,wait,,off,"); compare(host.item.shop.things.length, 16)
        compare(remark("icrackers"), "Still have some at home?"); compare(findChild(seen("item-icrackers"), "product-price").text, "$3.89"); compare(findChild(seen("item-icrackers"), "product-was").text, "$4.89")
        compare(part("many-icrackers").text, "1"); compare(seen("many-iplantain").text, "2 lb"); verify(host.item.shop.asterisk)
        var gone = host.item.shop; compare(gone.remark(gone.byKey.ipizza)[0], "Taken off"); compare(gone.remark(gone.byKey.icutlets)[0], "New to you"); compare(gone.remark(gone.byKey.icider)[0], "You buy it in December")
        compare(gone.remark(gone.byKey.itowels)[0], "Enough for 6 weeks"); compare(gone.remark(gone.byKey["l:birthday candles"])[0], "Added today")
    }
    function test_a_number_is_bought_plus_puts_on_and_minus_takes_off() {
        open("early"); go("groceries"); tap("more-iplantain"); compare(sets(), "set iplantain true 2.5"); compare(part("many-iplantain").text, "2.5 lb")
        tap("less-iplantain"); tap("less-iplantain"); compare(part("many-iplantain").text, "1.5 lb"); shopModel.asked = []
        // The crackers are on the list as well: both say the same.
        tap("more-icrackers"); compare(sets(), "set icrackers true 2 | line lcrackers 2"); shopModel.asked = []
        tap("less-icrackers"); tap("less-icrackers"); compare(sets(), "set icrackers true 1 | line lcrackers 1 | set icrackers false 1 | line lcrackers 0")
        verify(!host.item.shop.byKey.icrackers.on); compare(remark("icrackers"), "Taken off"); verify(!part("less-icrackers").visible)
    }
    function test_what_is_taken_off_stays_in_its_place_and_plus_puts_it_back() {
        open(); go("groceries"); var list = part("next-shop"), was = spots(); list.contentY = 270; var at = list.contentY; wait(50)
        tap("less-ibars"); compare(list.contentY, at); compare(spots(), was); verify(!item("ibars")["in"]); tap("more-ibars"); verify(item("ibars")["in"]); compare(list.contentY, at)
        // One added by hand too, though nothing is left of it at home.
        list.positionViewAtBeginning(); tap("less-l:birthday candles"); compare(shopModel.list.filter(function(l) { return l.id === "lcandles" }).length, 0); compare(spots(), was)
        tap("more-l:birthday candles"); verify(did("want  Birthday candles 1")); verify(host.item.shop.byKey["l:birthday candles"].on); tryVerify(function() { return !host.item.shop.byKey["l:birthday candles"].coming })
        // Opened again, what is off is below.
        tap("less-icrackers"); go("home"); go("groceries"); verify(spots().indexOf("check") < 0); compare(host.item.shop.byKey.icrackers.spot, "off")
    }
    function test_an_idea_is_not_on_it_until_plus() {
        open(); var n = host.item.shop.count; go("groceries"); part("next-shop").positionViewAtEnd(); wait(50); compare(host.item.shop.byKey.icutlets.spot, "suggest"); tap("more-icutlets")
        verify(did("set icutlets true 1")); compare(host.item.shop.count, n + 1); compare(part("page-sub").text.indexOf((n + 1) + " items"), 0); compare(host.item.shop.byKey.icutlets.spot, "suggest")
        go("home"); compare(host.item.shop.byKey.icutlets.spot, "adds")
    }
    function test_one_thing_up_close_acts_at_once() {
        open("early"); go("groceries"); var row = seen("item-iplantain"); var p = row.mapToItem(test, 140, 20); mouseClick(test, p.x, p.y)
        verify(part("sheet").visible); compare(part("sheet-name").text, "Plantains"); compare(part("sheet-amount").text, "2 lb")
        tap("more"); compare(part("sheet-amount").text, "2.5 lb"); compare(item("iplantain").quantity, 2.5); tap("sheet-done"); verify(!part("sheet").visible)
        host.item.item = "iberries"; wait(30); compare(part("sheet-why").text, "Good for 4 days"); tap("swap-pfrozen"); verify(did("swap iberries pfrozen")); verify(!part("sheet").visible)
        host.item.item = "ipopcorn"; wait(30); tap("less"); compare(part("sheet-amount").text, "Not on the list"); verify(!part("less").enabled); tap("more"); compare(part("sheet-amount").text, "1"); mouseClick(test, 200, 20); verify(!part("sheet").visible)
        host.item.item = "l:birthday candles"; wait(30); compare(part("sheet-name").text, "Birthday candles"); tap("more"); verify(did("line lcandles 2")); tap("sheet-done")
    }
    function test_a_new_plan_being_made_keeps_the_last_one_in_sight() {
        open(); go("groceries"); verify(!part("making").visible); shopModel.plan = { day: "2026-12-17", state: "making", headline: null, listed: false, items: shopModel.plan.items }
        compare(part("page-title").text !== "", true); compare(host.item.shop.longDay, "Thursday, Dec 17"); verify(part("making").visible); verify(seen("item-icrackers").visible)
        open("making"); go("groceries"); compare(host.item.shop.count, 3)                                              // nothing planned yet: what people added is there
        open("empty"); go("groceries"); verify(part("no-plan").visible); verify(part("add-something").enabled)
    }
    function test_adding_finds_what_is_known_then_the_store() {
        open(); go("groceries"); tap("add-something"); compare(host.item.tab, "add")
        "rizo".split("").forEach(function(c) { part("add-keyboard").insert(c) }); tryVerify(function() { return did("find rizo") })
        tap("more-pfamily"); verify(did("want pfamily Rizo Crackers, Family Size 1")); tryVerify(function() { return findChild(part("found-pfamily"), "product-remark").text === "On the next shop" })
        tap("more-pfamily"); verify(did("line lnew3 2")); compare(seen("many-pfamily").text, "2"); compare(seen("many-pcrackers").text, "1")       // on it already: the same number
        tap("less-pcrackers"); verify(did("set icrackers false 1")); tap("more-pcrackers"); verify(did("set icrackers true 1"))
        part("add-keyboard").open = false; wait(250); tap("look-at-store"); verify(did("store rizo")); compare(part("store-words").text, "Looking at the store, up to a minute")
        tryCompare(part("store-words"), "text", "That is all the store has"); verify(seen("more-pstore").enabled)
        part("add-keyboard").text = "birthday  napkins "; part("add-keyboard").submit(); verify(did("want  birthday napkins 1")); compare(part("add-line").text, "")
        compare(part("said-words").text, "birthday napkins is on the next shop"); part("add-keyboard").text = "Lemons"; part("add-keyboard").submit(); compare(part("said-words").text, "Lemons is on it already")
        tap("add-back"); compare(host.item.tab, "groceries"); compare(host.item.shop.rows[0].spot, "mine")
    }
    function test_a_store_search_that_finds_nothing_offers_the_words_as_written() {
        open(); go("groceries"); tap("add-something"); shopModel.storeSays = "nothing"; part("add-keyboard").text = "zq  crackers"; wait(400)
        verify(!part("add-as-written").visible); part("add-keyboard").open = false; wait(250); tap("look-at-store"); tryCompare(part("store-words"), "text", "The store has nothing like it")
        shopModel.refused("limit"); compare(part("said-words").text, "No more store searches today")
        compare(part("written-words").text, "Add “zq crackers” as written"); tap("add-as-written"); verify(did("want  zq crackers 1")); compare(part("add-line").text, ""); verify(!part("add-as-written").visible)
        shopModel.refused("limit"); compare(part("said-words").text, "That is more than the list holds"); shopModel.storeSays = "done"
    }
    function test_away_says_so_and_still_takes_a_change() {
        open("away"); go("groceries"); compare(host.item.shop.note, "2 changes wait to go out"); part("next-shop").contentY = 80; wait(50); tap("less-icrackers"); verify(did("set icrackers false 1"))
        shopModel.waiting = 0; compare(host.item.shop.note, "Rupert is away · as of today")
        shopModel.enabled = false; tap("more-icrackers"); verify(!item("icrackers")["in"])      // no gateway: nothing changes
    }
    function test_a_refused_change_says_why() { open(); go("groceries"); shopModel.refused("gone"); compare(part("said-words").text, "That changed while you were looking") }
    function test_a_photo_is_asked_for_when_it_shows_and_none_is_a_bag() {
        open(); verify(did("fetch Photocrackers000")); var n = shopModel.asked.filter(function(a) { return a === "fetch Photocrackers000" }).length; compare(n, 1)
        verify(!did("fetch Photocider000000"))                                                                        // far down the page: not yet
    }

    // ---- the other shops ---------------------------------------------------------------------------------------------
    function cell(day) { return findChild(part("days"), "day-" + day) }
    function test_rupert_suggests_a_day_and_a_person_moves_it_or_keeps_it() {
        open(); compare(part("home-suggestion").text, "Rupert suggests Thursday"); go("groceries"); verify(seen("suggestion").visible)
        compare(part("suggestion-day").text, "How about Thursday instead?"); compare(part("suggestion-why").text, "You will be out of milk and blueberries before Saturday."); compare(findChild(part("move-shop"), "key-words").text, "Move to Thursday"); compare(findChild(part("keep-shop"), "key-words").text, "Keep Saturday")
        tap("keep-shop"); verify(did("day 2026-12-19")); verify(!part("suggestion").visible); verify(!part("making").visible); compare(part("page-title").text, "Saturday, Dec 19")
        open(); go("groceries"); tap("move-shop"); verify(did("day 2026-12-17")); compare(host.item.shop.longDay, "Thursday, Dec 17"); verify(part("making").visible); verify(!part("suggestion").visible); verify(host.item.shop.byKey.icrackers.on)
        go("home"); verify(!part("home-suggestion").visible)
    }
    function test_when_a_thing_is_needed_is_said() {
        open(); var s = host.item.shop; compare(s.remark(s.byKey.imilk).join(), "Needed by Thursday,amber"); compare(s.byKey.irolls.spot, "wait"); compare(s.remark(s.byKey.irolls)[0], "You have enough for two weeks.")
    }
    function test_the_schedule_moves_the_shop_and_guesses_the_next() {
        open(); go("groceries"); tap("shop-tab-schedule"); compare(host.item.tab, "schedule"); compare(part("schedule-day").text, "Saturday, Dec 19")
        compare(host.item.shop.days.length, 15); compare(host.item.shop.days[0].day, "2026-12-13"); compare(host.item.shop.days[14].day, "2026-12-27")
        tryVerify(function() { return cell("2026-12-19") !== null && cell("2026-12-17") !== null }); verify(cell("2026-12-17").suggested); verify(cell("2026-12-19").on)
        compare(findChild(part("later-2026-12-26"), "later-day").text, "About Saturday, Dec 26"); compare(findChild(part("later-2026-12-26"), "later-due").text, "Usually due: Milk, Plantains, Greek Yogurt, Blueberries")
        compare(findChild(part("wait-irolls"), "product-remark").text, "You have enough for two weeks.")
        wait(50); tap(cell("2026-12-18")); verify(did("day 2026-12-18")); compare(part("schedule-day").text, "Friday, Dec 18"); compare(part("schedule-sum").text, "Rupert is fitting the list to the day")
        var n = shopModel.asked.length; tap(cell("2026-12-18")); compare(shopModel.asked.length, n)               // it is there already, and nothing is suggested
        shopModel.enabled = false; tap(cell("2026-12-19")); compare(shopModel.asked.length, n)
    }
    function test_past_orders_are_bought_from_again() {
        open(); go("groceries"); tap("shop-tab-orders"); var first = seen("order-o1209"); compare(findChild(first, "order-day").text, "Wednesday, Dec 9"); compare(findChild(first, "order-cents").text, "$112.40"); compare(findChild(first, "order-count").text, "6 items · Greengrocer")
        var s = host.item.shop; compare(s.counted(s.orders[3]), "22 items, 3 without a price"); compare(s.cost(s.orders[3]), "$98.76"); compare(s.counted(s.orders[4]), "1 item"); compare(s.cost(s.orders[4]), "")
        tap(first); compare(host.item.tab, "order"); verify(did("order o1209")); compare(findChild(part("order-page"), "page-title").text, "Wednesday, Dec 9"); compare(findChild(part("order-page"), "page-sub").text, "6 items, $112.40")
        compare(findChild(seen("bought-0"), "product-detail").text, "2.4 lb · paid $1.66"); compare(findChild(seen("bought-2"), "product-detail").text, "2 × 12 ct · paid $7.98"); compare(findChild(part("bought-0"), "product-remark").text, "On the next shop")
        tap("more-bought-0"); verify(did("set iplantain true 2.5"))                                              // on it: the same number as there
        tap("more-bought-2"); verify(did("set irolls true 1")); compare(findChild(part("bought-2"), "product-remark").text, "On the next shop")
        part("order-items").positionViewAtEnd(); wait(50); compare(findChild(part("bought-5"), "product-detail").text, "3 · price not known"); tap("more-bought-5"); verify(did("want  Gift Card Envelope 1"))
        tap(findChild(part("order-page"), "back")); compare(host.item.tab, "orders"); compare(host.item.shop.bought.length, 0)
    }
    function test_an_order_is_asked_for_again_after_the_link_was_down() {
        open(); shopModel.orderArrives = false; go("orders"); tap("order-o1209"); compare(part("order-waits").text, "Getting it")
        shopModel.enabled = false; compare(part("order-waits").text, "Not connected to home."); shopModel.orderArrives = true; shopModel.enabled = true; tryVerify(function() { return host.item.shop.bought.length === 6 })
    }
    function test_before_rupert_sends_them_there_are_no_tabs() {
        open("early"); go("groceries"); verify(!part("shop-tab-schedule").visible); verify(!part("suggestion").visible); verify(!part("home-suggestion").visible); compare(part("next-shop").height, 528)
        open("bare"); go("orders"); verify(part("no-orders").visible)
    }

    // ---- the Instacart cart (groceries-cart-v1) ------------------------------------------------------
    function carts() { return shopModel.asked.filter(function(w) { return w.indexOf("cart ") === 0 }) }
    function test_the_list_is_the_cart_with_rupert_s_ideas_below() {
        open("cart"); var s = host.item.shop
        compare(part("home-cart-sum").text, "8 items, about $42"); compare(part("home-cart-read").text, "On Instacart, read at " + s.clockOf("2026-12-13T21:12:00Z")); compare(part("home-cart-ideas").text, "Rupert has 12 ideas, 1 on sale")
        verify(!part("home-shop-day").visible)
        tap("home-groceries"); compare(findChild(part("groceries"), "page-title").text, "The list"); verify(seen("head-added")); verify(seen("head-cart")); compare(part("shop-tab-groceries").says, "List")
        // A number is what the cart holds; Rupert only adds a note: a sale, how long it keeps, no price.
        compare(s.remark(s.byKey["c:ccheese"])[0], "On sale to Dec 26"); compare(s.remark(s.byKey["c:cpeppers"])[0], "Good for 5 days"); compare(s.remark(s.byKey["c:ctaco"])[0], "Price not known")
        compare(s.unpricedWords, "1 without a price is left out of the sum")
        // What is in the cart is not an idea; the plan's other things are, each off until +.
        verify(s.byKey.iberries === undefined); verify(!s.byKey.iplantain.on); compare(s.byKey.iplantain.spot, "listed"); compare(s.byKey.icutlets.spot, "idea"); verify(seen("jump-to-ideas").visible)
        compare(part("jump-words").text, "12 ideas, 1 on sale"); tap("jump-to-ideas"); verify(seen("ideas"))
    }
    function test_plus_puts_an_idea_in_the_cart_and_it_says_so_until_it_is_there() {
        open("cart"); go("groceries"); var s = host.item.shop
        verify(s.more("iplantain")); compare(carts().join(" | "), "cart - Plantains 2"); verify(s.byKey.iplantain === undefined)
        var added = s.things.filter(function(x) { return x.kind === "cart" && x.name === "Plantains" })[0]; compare(added.spot, "added"); compare(s.remark(added)[0], "Going to Instacart"); compare(s.choices(added), ["Take back"])
        compare(s.count, 9)
    }
    function test_minus_at_one_says_so_first_then_takes_it_off() {
        open("cart"); go("groceries"); var s = host.item.shop
        verify(s.less("c:ctaco")); compare(carts().length, 0); compare(s.remark(s.byKey["c:ctaco"])[0], "− again takes it off Instacart")
        verify(s.less("c:ctaco")); compare(carts().join(" | "), "cart ctaco Taco Seasoning, Mild 0"); compare(s.remark(s.byKey["c:ctaco"])[0], "Coming off Instacart"); verify(!s.byKey["c:ctaco"].on)
        verify(s.more("c:ctaco")); compare(carts()[1], "cart ctaco Taco Seasoning, Mild 1")                         // + puts it back
        verify(s.less("c:cberries")); compare(carts()[2], "cart cberries Blueberries 1"); compare(s.remark(s.byKey["c:cberries"])[0], "Going to Instacart · was 2")
        s.less("c:ccheese"); tryCompare(s, "armed", "", 6000); compare(s.remark(s.byKey["c:ccheese"])[0], "On sale to Dec 26")    // and forgets it was asked
    }
    function test_one_going_is_taken_back_and_one_that_did_not_go_is_tried_again() {
        open("cart"); go("groceries"); var s = host.item.shop
        compare(s.remark(s.byKey["c:wpotatoes"])[0], "Didn’t reach Instacart. Instacart did not find it at this store."); compare(s.choices(s.byKey["c:wpotatoes"]), ["Try again", "Take back"])
        tap("choice-c:wkcups-take-back"); compare(carts().join(" | "), "cart - Harbor Street Coffee Pods 0")
        verify(s.chose("c:wpotatoes", "Try again")); compare(carts()[1], "cart - Sweet Potatoes 3"); compare(s.byKey["c:wpotatoes"].going, "going")
        compare(s.remark(s.byKey["c:cyogurt"])[0], "Going to Instacart · was 2"); verify(s.chose("c:cyogurt", "Take back")); compare(carts()[2], "cart cyogurt Greek Yogurt, Plain, Nonfat 2")
    }
    function test_everything_on_this_tablet_s_list_goes_to_the_cart_in_one_go() {
        open("cart-listed"); go("groceries"); var s = host.item.shop
        compare(s.listed.length, 29); part("next-shop").positionViewAtIndex(s.rows.length - 6, ListView.Beginning); var key = seen("send-listed"); compare(findChild(key, "key-words").text, "Add these 29 to the cart")
        tap(key); compare(carts().length, 29); compare(part("said-words").text, "29 things are going to Instacart"); tryCompare(s.listed, "length", 0)
        verify(carts().indexOf("cart - Birthday candles 1") >= 0); verify(carts().indexOf("cart - Plantains 2") >= 0); verify(carts().indexOf("cart - Apple Cider 1") < 0)    // Rupert's other ideas stay ideas
        shopModel.enabled = false; verify(!s.sendListed())
    }
    function test_before_the_cart_is_here_the_list_is_as_it_was_and_says_so() {
        open(); go("groceries"); verify(!host.item.shop.carted); verify(seen("cart-unread")); compare(part("page-title").text, "Saturday, Dec 19"); compare(part("shop-tab-groceries").says, "Next shop")
        part("next-shop").positionViewAtEnd(); wait(50); tap("more-icutlets"); verify(did("set icutlets true 1")); compare(carts().length, 0)
    }
    function test_an_emptied_cart_says_the_order_went_in_and_it_is_the_newest_past_order() {
        open("cart-empty"); go("groceries"); compare(findChild(seen("cart-emptied"), "card-title").text, "The last order went in yesterday."); compare(part("page-sub").text, "Nothing on it yet")
        go("orders"); var first = seen("order-o1212"); compare(findChild(first, "order-count").text, "29 items, 2 without a price · as it was on the list"); compare(findChild(first, "order-cents").text, "about $134")
        open("cart-never"); go("groceries"); compare(findChild(seen("cart-never"), "card-title").text, "Instacart’s cart hasn’t been read yet."); compare(part("page-sub").text, "Not read yet")
        // The first read did not work: the same, never "the last order went in".
        open("cart-failed"); shopModel.cart = { state: "failed", readAt: null, rows: [], asListed: [] }; go("groceries"); verify(seen("cart-never")); verify(host.item.shop.rows.every(function(x) { return x.kind !== "emptied" })); compare(host.item.shop.sum, "Not read yet")
        open("cart-failed"); go("groceries"); verify(findChild(part("groceries"), "head-word-cart").text.indexOf("not read since") === 0)
    }
    function test_adding_by_name_puts_it_in_the_cart() {
        open("cart"); var s = host.item.shop; verify(s.add("pstore", "Something the Store Has, Family Size")); compare(carts().join(" | "), "cart - Something the Store Has, Family Size 1")
        verify(s.add("pcheese", "Mexican Fancy Shredded Cheese")); compare(carts().length, 1); compare(part("said-words").text, "Mexican Fancy Shredded Cheese is on it already")
    }

    // ---- light and dark, and the rest ---------------------------------------------------------------------------------------
    function test_light_or_dark_is_chosen_in_settings_and_kept() {
        open(); compare(String(host.item.backdrop), "#07070b".toString()); host.item.settingsOpen = true; tap("look-light"); compare(appearance.mode, "light"); compare(appearance.kept, 1)
        compare(String(host.item.backdrop), "#f4f5f7"); tap("look-dark"); compare(appearance.kept, 2); compare(String(host.item.backdrop), "#07070b")
    }
    function test_the_resting_screen_tells_the_house_and_the_next_shop_and_takes_no_touch() {
        open("ready", 3, "dim"); verify(part("rest-clock").visible); compare(part("rest-house").text, "5 lights on · 1 TV on"); compare(part("rest-shop").text, "Next shop Sat, Dec 19")
        mouseClick(test, 80, 480); compare(sent(), ""); compare(host.item.tab, "home")
    }
    function test_settings_and_the_page_keep_out_of_each_others_way() {
        open(); go("house"); host.item.settingsOpen = true; tap("settings-close"); compare(host.item.tab, "house"); verify(!host.item.settingsOpen)
    }
}
