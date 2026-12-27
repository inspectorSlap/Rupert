import QtQuick
// Simulator stand-in for GroceriesCapability (runtime/household.h), with the same names. The products are the contract's
// examples (protocol/groceries/examples.json) and the like; nothing in it is the household's. Photos are drawn stand-ins.
QtObject {
    id: fake
    property var plan: undefined
    property var list: []
    property var shops: ({})
    property var order: ({})
    property var cart: ({})
    property bool away: false
    property string fetchedAt: ""
    property int waiting: 0
    property bool enabled: true
    property var found: ({})
    property var pictures: ({})
    property bool arrives: true
    property var asked: []
    signal refused(string reason)
    readonly property var art: ["lanternfish", "comet", "x"]
    function p(id, section, name, size, cents, more) {
        var row = { id: "i" + id, product: "p" + id, name: name, size: size, section: section, "in": section !== "maybe", quantity: 1, unit: "each", cents: cents, usual: cents, best: cents === null ? null : cents - 60,
                    regular: null, sale_ends: null, dated: false, "new": false, picture: ("Photo" + id + "0000000000000000").slice(0, 16), why: null, keeps_days: null, swap: null, weeks: null, bought: 9, of: 14, kin: [] }
        for (var k in more || {}) row[k] = more[k]
        return row
    }
    function made() {
        return [
            p("crackers", "check", "Rizo Fresh Stacks The Original Crackers", "11.8 oz", 389, { regular: 489, sale_ends: "2026-12-26", kin: [{ product: "pfamily", name: "Rizo Crackers, Family Size" }] }),
            p("pizza", "check", "Da Forno Pizza, Rising Crust, Four Cheese, Original", "24.6 oz", 749, { "in": false, dated: true }),
            p("plantain", "fresh", "Plantains", null, 69, { unit: "lb", quantity: 2, keeps_days: 5 }),
            p("berries", "fresh", "Blueberries", "1 pt", 399, { keeps_days: 4, why: "They won’t last to Friday", swap: { product: "pfrozen", name: "Frozen Blueberries" } }),
            p("towels", "ahead", "Paper Towels, Double Rolls", "6 ct", 1299, { quantity: 2, weeks: 6 }),
            p("popcorn", "usual", "Light Cloud White Cheddar Puffcorn", "4 oz", 379), p("bars", "usual", "Nana Pop Frozen Bananas in Dark Chocolate & Peanut Butter", "8 oz", 639),
            p("lemons", "usual", "Lemons", null, 69, { quantity: 3 }), p("pasta", "usual", "Spaghetti", "16 oz", 229, { picture: null }),
            p("yogurt", "usual", "Greek Yogurt, Plain, Nonfat", "32 oz", 549), p("rolls", "usual", "Dinner Rolls", "12 ct", 399, { "in": false }), p("milk", "usual", "Milk, 2%", "1 gal", 419),
            p("potatoes", "adds", "Sweet Potatoes", null, 129, { unit: "lb", quantity: 3, why: "For the holiday dinner" }),
            p("cutlets", "adds", "Chicken Cutlets, Buffalo Style", "20 oz", 899, { "in": false, "new": true, why: "Dinner in ten minutes", bought: 0, best: null, usual: null }),
            p("cider", "maybe", "Apple Cider", "64 oz", 499, { why: "You buy it in December" })]
    }
    function line(id, product, name, size, cents, picture, at) { return { id: "l" + id, product: product, name: name, size: size, quantity: 1, unit: "each", cents: cents, regular: null, sale_ends: null, dated: false, picture: picture, added_at: at, waiting: false } }
    function lines() {
        return [line("crackers", "pcrackers", "Rizo Fresh Stacks The Original Crackers", "11.8 oz", 489, "Photocrackers000", "2026-12-13T15:00:00Z"),
                line("puff", "ppopcorn", "Light Cloud White Cheddar Puffcorn", "4 oz", 379, "Photopopcorn0000", "2026-12-11T15:00:00Z"),
                line("candles", null, "Birthday candles", null, null, null, "2026-12-13T16:00:00Z")]
    }
    function reset() { plan = undefined; shops = ({}); order = ({}); cart = ({}); list = []; away = false; fetchedAt = ""; waiting = 0; enabled = true; found = ({}); pictures = ({}); arrives = true; asked = []; confirms = true; there.stop(); store.stop() }
    function show(state, online) {
        reset(); enabled = online !== false
        if (state === "off") return
        fetchedAt = "2026-12-13T16:30:00Z"; list = state === "empty" ? [] : lines()
        plan = state === "none" || state === "empty" ? null : { day: "2026-12-19", state: state === "making" ? "making" : "ready", headline: "Christmas is before your next shop, so this one has to cover it.", listed: state === "listed", items: state === "making" ? [] : made() }
        if (["early", "none", "empty"].indexOf(state) < 0) shops = others(state)
        if (state === "away") { away = true; waiting = 2 }
        if (state.indexOf("cart") === 0) carted(state)
    }
    // The Instacart cart (groceries-cart-v1). cart: read, with an add going, one going down, one that did not go; cart-empty:
    // read after the order went in; cart-never: not read yet; cart-failed: the last read did not work; cart-listed: 29 things on
    // this tablet's list and not in the cart.
    function c(id, row, product, name, size, cents, quantity, more) {
        var r = { id: id, row: row, product: product, name: name, size: size, quantity: quantity, held: row === null ? 0 : quantity, unit: "each", cents: cents, regular: null, sale_ends: null, dated: false,
                  picture: product === null ? null : ("Photo" + product.slice(1) + "0000000000000000").slice(0, 16), keeps_days: null, item: null, line: null, going: null, why: null }
        for (var k in more || {}) r[k] = more[k]
        return r
    }
    function carted(state) {
        var rows = [c("ccutlets", "ccutlets", "pcutlets2", "Thin Sliced Chicken Cutlets", "1.2 lb", 959, 1),
                    c("ccheese", "ccheese", "pcheese", "Mexican Fancy Shredded Cheese", "8 oz", 249, 1, { regular: 329, sale_ends: "2026-12-26" }),
                    c("cpeppers", "cpeppers", "ppeppers", "Mixed Peppers, 3 Pack", "16 oz", 499, 1, { keeps_days: 5 }),
                    c("cberries", "cberries", "pberries", "Blueberries", "1 pt", 399, 2, { item: "iberries", keeps_days: 4 }),
                    c("ctaco", "ctaco", null, "Taco Seasoning, Mild", "1 oz", null, 1),
                    c("cyogurt", "cyogurt", "pyogurt", "Greek Yogurt, Plain, Nonfat", "32 oz", 549, 1, { item: "iyogurt", held: 2, going: "going" }),
                    c("cmilk", "cmilk", "pmilk", "Milk, 2%", "1 gal", 419, 1, { item: "imilk" })]
        var adds = [c("wkcups", null, "pkcups", "Harbor Street Coffee Pods", "10 ct", 749, 1, { regular: 999, sale_ends: "2026-12-26", going: "going" }),
                    c("wpotatoes", null, "ppotatoes", "Sweet Potatoes", null, 129, 3, { unit: "lb", item: "ipotatoes", going: "failed", why: "Instacart did not find it at this store." })]
        if (state === "cart-listed") {
            rows = rows.slice(0, 3)
            var extra = [["bread", "Whole Wheat Bread"], ["butter", "Butter, Unsalted"], ["eggs", "Large Brown Eggs, 12 Count"], ["oj", "Orange Juice, No Pulp"], ["rice", "Jasmine Rice"], ["beans", "Black Beans"],
                         ["tortillas", "Flour Tortillas"], ["salsa", "Salsa, Medium"], ["onions", "Yellow Onions"], ["garlic", "Garlic"], ["carrots", "Baby Carrots"], ["apples", "Crisp Apples"],
                         ["coffee", "Ground Coffee, Medium Roast"], ["cereal", "Oat Cereal"], ["soap", "Dish Soap"]]
            plan = { day: plan.day, state: plan.state, headline: plan.headline, listed: plan.listed,
                     items: made().map(function(x) { var y = JSON.parse(JSON.stringify(x)); if (x.section !== "maybe" && !x["new"]) y["in"] = true; return y })
                            .concat(extra.map(function(e, n) { return p(e[0], "usual", e[1], null, 199 + 37 * n) })) }
        } else rows = rows.concat(adds)
        cart = { state: state === "cart-never" ? "never" : state === "cart-failed" ? "failed" : "read", readAt: state === "cart-never" ? null : "2026-12-13T21:12:00Z",
                 rows: state === "cart-never" || state === "cart-empty" ? [] : rows, asListed: ["o1212"] }
        if (state === "cart-empty") { list = []; plan = { day: plan.day, state: plan.state, headline: plan.headline, listed: false, items: plan.items.map(function(x) { var y = JSON.parse(JSON.stringify(x)); y["in"] = false; return y }) } }
        var next = {}; for (var k in shops) next[k] = shops[k]
        next.orders = [{ id: "o1212", day: "2026-12-12", store: "Greengrocer", count: 29, cents: 13412, unpriced: 2, pictures: ["Photoberries0000", "Photocrackers000", "Photomilk0000000"] }].concat(shops.orders || [])
        shops = next
    }
    function setCart(changes) {
        if (!enabled || cart.state === undefined || changes.length === 0) return false
        var rows = cart.rows.slice()
        changes.forEach(function(a) {
            note("cart " + (a.row || "-") + " " + a.name + " " + a.quantity)
            var at = -1
            for (var i = 0; i < rows.length && at < 0; ++i) if (a.row ? rows[i].row === a.row : rows[i].row === null && (a.product ? rows[i].product === a.product : rows[i].name === a.name)) at = i
            var r = at >= 0 ? JSON.parse(JSON.stringify(rows[at])) : c("w" + rows.length + "add", null, a.product || null, a.name, a.size || null, a.cents === undefined ? null : a.cents, 0,
                                                                     { picture: a.picture || null, item: a.item || null, line: a.line || null, regular: a.regular || null, sale_ends: a.sale_ends || null, keeps_days: a.keeps_days || null, unit: a.unit })
            r.quantity = a.quantity; r.going = "going"; r.why = null
            if (at >= 0) rows[at] = r; else rows.push(r)
        })
        cart = { state: cart.state, readAt: cart.readAt, rows: rows, asListed: cart.asListed }
        return true
    }
    // What goes with the plan (groceries-shops-v1). "early": a RupertHome from before it.
    function others(state) {
        function o(id, day, cents, count, art, unpriced) { return { id: id, day: day, store: "Greengrocer", count: count, cents: cents, unpriced: unpriced || 0, pictures: art.map(function(a) { return ("Photo" + a + "0000000000000000").slice(0, 16) }) } }
        function n(id) { return { product: "p" + id, name: made().filter(function(x) { return x.id === "i" + id })[0].name } }
        return { suggest: state === "making" ? null : { day: "2026-12-17", why: "You will be out of milk and blueberries before Saturday." },
                 later: [{ day: "2026-12-26", due: [n("milk"), n("plantain"), n("yogurt"), n("berries")] }, { day: "2027-01-02", due: [n("crackers"), n("popcorn")] }],
                 when: state === "making" ? [] : [{ id: "imilk", by: "2026-12-17", wait: false, why: "The last one was bought on the 5th." }, { id: "irolls", by: null, wait: true, why: "You have enough for two weeks." }],
                 orders: state === "bare" ? [] : [o("o1209", "2026-12-09", 11240, 6, ["plantain", "berries", "bars", "yogurt", "crackers"]), o("o1205", "2026-12-05", 6815, 14, ["crackers", "lemons", "towels", "yogurt", "popcorn"]),
                          o("o1129", "2026-11-29", 15402, 31, ["popcorn", "cutlets", "crackers", "plantain", "pizza"]), o("o1121", "2026-11-21", 9876, 22, ["milk", "bars", "cider"], 3), o("o1114", "2026-11-14", 0, 1, [], 1)] }
    }
    function setDay(day) {
        if (!enabled || !plan) return false
        note("day " + day)
        plan = { day: day, state: day === plan.day ? plan.state : "making", headline: plan.headline, listed: plan.listed, items: plan.items }
        var next = {}; for (var k in shops) next[k] = shops[k]; next.suggest = null; shops = next; return true
    }
    property bool orderArrives: true
    function openOrder(id) {
        if (!enabled) return false
        note("order " + id)
        function b(of, quantity, unit, paid) { var x = made().filter(function(m) { return m.id === "i" + of })[0]; return { product: x.product, name: x.name, size: x.size, quantity: quantity, unit: unit, paid: paid, picture: x.picture } }
        if (orderArrives) order = { id: id, items: id !== "o1209" ? [] : [b("plantain", 2.4, "lb", 166), b("berries", 1, "each", 399), b("rolls", 2, "each", 798), b("cider", 1, "each", 499), b("milk", 1, "each", 419), { product: null, name: "Gift Card Envelope", size: null, quantity: 3, unit: "each", paid: null, picture: null }] }
        return true
    }
    function closeOrder() { order = ({}) }
    function note(words) { asked = asked.concat([words]) }
    function change(items) { plan = { day: plan.day, state: plan.state, headline: plan.headline, listed: plan.listed, items: items } }
    function setItem(id, taken, quantity) {
        if (!enabled) return false
        note("set " + id + " " + taken + " " + quantity)
        change(plan.items.map(function(x) { if (x.id !== id) return x; var y = JSON.parse(JSON.stringify(x)); y["in"] = taken; y.quantity = quantity; return y })); return true
    }
    function swap(id, product) {
        if (!enabled) return false
        note("swap " + id + " " + product)
        change(plan.items.map(function(x) { if (x.id !== id) return x; var y = JSON.parse(JSON.stringify(x)); y.name = (x.swap || x.kin[0]).name; y.product = product; y.swap = null; y.kin = []; y.keeps_days = null; y.why = null; return y })); return true
    }
    function toList() { if (!enabled) return false; note("to_list"); plan = { day: plan.day, state: plan.state, headline: plan.headline, listed: true, items: plan.items }; return true }
    function want(product, name, quantity) {
        if (!enabled) return false
        note("want " + product + " " + name + " " + quantity)
        var l = line("new" + list.length, product === "" ? null : product, name, null, null, null, "2026-12-13T16:41:00Z"); l.quantity = quantity; l.waiting = true
        list = list.concat([l]); if (confirms) there.restart(); return true
    }
    property bool confirms: true
    property Timer there: Timer { interval: 60; onTriggered: fake.list = fake.list.map(function(x) { var y = JSON.parse(JSON.stringify(x)); y.waiting = false; return y }) }
    function setLine(id, quantity) { if (!enabled) return false; note("line " + id + " " + quantity); if (list.some(function(l) { return l.id === id && l.waiting })) return false; list = list.filter(function(l) { return l.id !== id || quantity > 0 }).map(function(l) { if (l.id !== id) return l; var y = JSON.parse(JSON.stringify(l)); y.quantity = quantity; return y }); return true }
    function known(text) {
        var words = text.toLowerCase().split(" "), seen = {}, out = []
        made().concat([p("family", "usual", "Rizo Crackers, Family Size", "17.8 oz", 669, { regular: 749 })]).forEach(function(x) {
            if (words.every(function(w) { return (" " + x.name.toLowerCase()).indexOf(" " + w) >= 0 })) out.push({ product: x.product, name: x.name, size: x.size, cents: x.cents, regular: x.regular, sale_ends: x.sale_ends, dated: x.dated, picture: x.picture })
        })
        return out
    }
    function find(text, atStore) {
        if (!enabled) return false
        var words = text.replace(/\s+/g, " ").trim(); if (words.length < 2) return false
        note((atStore ? "store " : "find ") + words)
        found = { text: words, state: atStore ? "looking" : "known", products: known(words) }
        if (atStore) store.restart()
        return true
    }
    property string storeSays: "done"       // done | failed | never | nothing (done, with nothing new)
    property Timer store: Timer {
        interval: 80
        onTriggered: if (fake.storeSays !== "never") fake.found = { text: fake.found.text, state: fake.storeSays === "nothing" ? "done" : fake.storeSays, products: fake.found.products.concat(fake.storeSays === "done" ? [{ product: "pstore", name: "Something the Store Has, Family Size", size: "20 oz", cents: 599, regular: null, sale_ends: null, dated: false, picture: null }] : []) }
    }
    function forget() { found = ({}) }
    function fetch(handle) {
        if (!enabled || pictures[handle] !== undefined) return false
        note("fetch " + handle)
        if (!arrives) return true
        var next = {}; for (var k in pictures) next[k] = pictures[k]
        var n = 0; for (var i = 0; i < handle.length; ++i) n += handle.charCodeAt(i)
        next[handle] = photos.length > 0 ? photos[n % photos.length] : ""
        pictures = next; return true
    }
    property var photos: []
}
